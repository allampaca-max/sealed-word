/* 봉인 단어 · 클라우드 서버 (Cloud Run).
 *
 * 맥이 없어도 되는 판: 게임 진행(GameHost)을 이 서버가 방마다 하나씩 돌린다. 사람은 모두 참가자다.
 *  - 페이지: 이 폴더의 게임 파일 (정해 둔 것만)
 *  - 방 열기: 방장 비밀번호가 있어야 한다 (/cloud/login → 30일 표, /cloud/create)
 *  - 참가: 방 코드만 있으면 된다. 주고받기는 같은 와이파이 중계와 같은 모양(/relay/guest/*)의 긴 대기 방식이라
 *          WebRTC가 필요 없다. LTE·다른 와이파이에서도 그냥 된다.
 *  - AI 판정은 서버 안에서만 부른다 (cloud/llm.js). 참가자 기기는 판정을 부를 수 없다.
 *
 * 환경변수
 *   PORT(8080) HOST(0.0.0.0)
 *   GEMINI_API_KEY  HOST_PASS_HASH (Secret Manager)   GEMINI_MODEL(gemini-3.5-flash-lite)  MAX_CALLS_DAY(3000)  ROOM_MAX_CALLS(3000)
 *   DEV_PASSWORD    로컬 시험용. HOST=127.0.0.1이고 HOST_PASS_HASH가 없을 때만 쓴다.
 *
 * 인스턴스는 하나만 (--max-instances 1). 방은 메모리에만 있어서, 서버가 다시 뜨면 진행 중인 방은 사라진다.
 */
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const { SW } = require('../engine.js');
const { SW_WORDS: BANK } = require('../words.js');
const { SWHost } = require('../host.js');
const llm = require('./llm.js');
const { hashPassword, makeAuth, makeLimiter } = require('./auth.js');

const PORT = +process.env.PORT || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const POLL_MS = 10000;          // 한 번 기다리는 최대 시간
const GUEST_TTL = 16000;        // 이만큼 소식이 없으면 나간 것으로 본다
const MAX_GUESTS = 16;          // 한 방에 동시에 붙을 수 있는 연결
const MAX_ROOMS = 12;
const ROOM_MAX_CALLS = +process.env.ROOM_MAX_CALLS || 3000;  // 한 방이 부를 수 있는 AI 호출 (5인 한 판에 150~360번)
const IDLE_LOBBY = 30 * 60e3;   // 아무도 없는 대기실은 30분 뒤 닫는다
const IDLE_GAME = 3 * 3600e3;   // 아무도 없는 진행 중 방은 3시간 뒤
const BODY_MAX = 64 * 1024;

// ───────── 방장 비밀번호 ─────────
let auth = makeAuth(process.env.HOST_PASS_HASH || '');
const limiter = makeLimiter();
async function setupDevAuth() {
  if (auth.enabled || !process.env.DEV_PASSWORD) return;
  if (HOST !== '127.0.0.1') { console.error('DEV_PASSWORD는 HOST=127.0.0.1에서만 씁니다. 무시합니다.'); return; }
  auth = makeAuth(await hashPassword(process.env.DEV_PASSWORD));
  console.log('로컬 시험용 비밀번호(DEV_PASSWORD)로 방을 열 수 있습니다.');
}

// ───────── 시계: 모든 방의 GameHost가 함께 쓴다 ─────────
const ticks = new Set();
setInterval(() => { for (const f of ticks) { try { f(); } catch (e) { console.error(e); } } }, 250);
const addTick = (f) => { ticks.add(f); return () => ticks.delete(f); };

// ───────── 방 ─────────
const rooms = new Map();   // code → Room
const rid = () => crypto.randomBytes(8).toString('hex');
function makeCode() {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  for (;;) {
    let s = '';
    for (let i = 0; i < 4; i++) s += A[crypto.randomInt(A.length)];
    if (!rooms.has(s)) return s;
  }
}

class Room {
  constructor(code, settings, soloBots) {
    this.code = code;
    this.guests = new Map();   // gid → { q, seen, seat, waiter, wake }
    this.bySeat = new Map();   // seat → gid
    this.calls = 0;
    this.soloBots = soloBots || 0;
    this.lastAlive = Date.now();
    this.closed = false;
    const { GameHost } = SWHost.create({ SW, BANK, addTick, api: (p, b) => this.api(p, b) });
    const net = {
      send: (seat, m) => this.sendSeat(seat, m),
      connected: (seat) => this.bySeat.has(seat),
      remap: (map) => this.remap(map),
      forget: (seat) => { const gid = this.bySeat.get(seat); if (gid) { this.bySeat.delete(seat); const g = this.guests.get(gid); if (g) g.seat = null; } },
    };
    this.host = new GameHost({ code, settings, referee: true, net, persist: false });
  }

  async api(p, body) {
    if (++this.calls > ROOM_MAX_CALLS) { const e = new Error('room limit'); e.code = 'limit'; throw e; }
    return llm.handle(p, body);
  }

  // 화면 정보는 매번 통째로 가니, 아직 안 가져간 예전 화면은 버린다
  sendSeat(seat, m) {
    const gid = this.bySeat.get(seat);
    const g = gid && this.guests.get(gid);
    if (!g) return;
    if (m.t === 'view' || m.t === 'lobby') g.q = g.q.filter((x) => x.t !== 'view' && x.t !== 'lobby');
    g.q.push(m);
    if (g.q.length > 100) g.q.splice(0, g.q.length - 100);
    this.wake(g);
  }
  sendGid(g, m) { g.q.push(m); this.wake(g); }
  // 같은 순간에 쌓인 것은 한 번에 보낸다
  wake(g) {
    if (!g.waiter || g.wake) return;
    g.wake = true;
    setImmediate(() => { g.wake = false; if (g.waiter && g.q.length) g.waiter.finish(); });
  }
  remap(map) {
    const by = new Map();
    for (const [seat, gid] of this.bySeat) {
      const nw = map[seat];
      const g = this.guests.get(gid);
      if (nw == null) { if (g) g.seat = null; continue; }
      by.set(nw, gid);
      if (g) g.seat = nw;
    }
    this.bySeat = by;
  }

  join() {
    if (this.guests.size >= MAX_GUESTS) return null;
    const gid = rid();
    this.guests.set(gid, { q: [], seen: Date.now(), seat: null, waiter: null, wake: false });
    this.lastAlive = Date.now();
    return gid;
  }

  onGuestMessage(gid, g, m) {
    if (m.t === 'hello') {
      const seat = this.host.onHello(String(m.cid || '').slice(0, 40), String(m.name || '').slice(0, 12));
      if (seat < 0) { this.sendGid(g, { t: 'full' }); return; }
      const oldGid = this.bySeat.get(seat);
      if (oldGid && oldGid !== gid) { const og = this.guests.get(oldGid); if (og) og.seat = null; }
      if (g.seat != null && g.seat !== seat && this.bySeat.get(g.seat) === gid) this.bySeat.delete(g.seat);
      this.bySeat.set(seat, gid);
      g.seat = seat;
      this.host.onJoin(seat);
      // 봇과 연습: 방을 연 사람이 들어오면 봇을 앉히고 바로 시작
      if (this.soloBots && !this.host.state) {
        for (let i = 0; i < this.soloBots; i++) this.host.addBot();
        this.soloBots = 0;
        this.host.tryStart();
      }
      return;
    }
    if (g.seat == null || this.bySeat.get(g.seat) !== gid) { this.sendGid(g, { t: 'rehello' }); return; }
    this.host.handle(g.seat, m);
  }

  dropGuest(gid) {
    const g = this.guests.get(gid);
    if (!g) return;
    this.guests.delete(gid);
    if (g.waiter) g.waiter.finish({ reset: true });
    if (g.seat != null && this.bySeat.get(g.seat) === gid) {
      this.bySeat.delete(g.seat);
      this.host.onDrop(g.seat);
    }
  }

  gc(now) {
    for (const [gid, g] of this.guests) if (!g.waiter && now - g.seen > GUEST_TTL) this.dropGuest(gid);
    if (this.guests.size) { this.lastAlive = now; return false; }
    const st = this.host.state;
    const idle = st && st.phase !== 'over' ? IDLE_GAME : IDLE_LOBBY;
    return now - this.lastAlive > idle;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const g of this.guests.values()) if (g.waiter) g.waiter.finish({ reset: true });
    this.guests.clear();
    this.host.destroy();
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (room.gc(now)) { room.close(); rooms.delete(code); log(`방 ${code} 닫음 (빈 방)`); }
  }
}, 2000);

function log(s) { if (!process.env.QUIET) console.log(s); }

// ───────── 정적 파일: 정해 둔 것만, 메모리에 올려 두고 준다 ─────────
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.png': 'image/png',
};
const STATIC = new Map();
function loadStatic() {
  const add = (url, rel, long) => {
    const file = path.join(ROOT, rel);
    const body = fs.readFileSync(file);
    const etag = '"' + crypto.createHash('sha1').update(body).digest('base64url').slice(0, 16) + '"';
    STATIC.set(url, { body, etag, type: TYPES[path.extname(rel)] || 'application/octet-stream', long });
  };
  add('/', 'index.html', false);
  add('/index.html', 'index.html', false);
  for (const f of ['style.css', 'app.js', 'engine.js', 'host.js', 'i18n.js', 'words.js']) add('/' + f, f, false);
  for (const f of fs.readdirSync(path.join(ROOT, 'assets'))) {
    if (/^[\w.-]+\.(jpg|webp|svg|png)$/.test(f) && fs.statSync(path.join(ROOT, 'assets', f)).isFile()) add('/assets/' + f, 'assets/' + f, true);
  }
}

function sendStatic(req, res, item) {
  const headers = {
    'Content-Type': item.type, ETag: item.etag,
    'Cache-Control': item.long ? 'public, max-age=86400' : 'no-cache',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  };
  if (req.headers['if-none-match'] === item.etag) { res.writeHead(304, headers); res.end(); return; }
  headers['Content-Length'] = item.body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : item.body);
}

function sendJson(res, code, obj) {
  if (res.writableEnded || res.destroyed) return;
  const raw = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8', 'Content-Length': raw.length,
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  });
  res.end(raw);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    req.on('data', (c) => {
      n += c.length;
      if (n > BODY_MAX) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('bad body');
        resolve(body);
      } catch (e) { reject(Object.assign(new Error('bad body'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

const clientKey = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '?').slice(0, 200);
const roomOf = (body) => rooms.get(String(body.code || '').toUpperCase().slice(0, 4));

// ───────── API ─────────
async function handlePost(req, res, p) {
  if (req.headers['x-sw'] !== '1') return sendJson(res, 403, { error: 'forbidden' });
  const body = await readBody(req);

  if (p === '/cloud/login') {
    const who = clientKey(req);
    if (!auth.enabled) return sendJson(res, 503, { error: 'off' });
    if (limiter.blocked(who)) return sendJson(res, 429, { error: 'slow' });
    if (!(await auth.verify(body.password))) {
      limiter.fail(who);
      log('방장 비밀번호 틀림');
      return sendJson(res, 401, { error: 'wrong' });
    }
    return sendJson(res, 200, auth.issue());
  }
  if (p === '/cloud/me') return sendJson(res, 200, { ok: auth.check(body.token) });
  if (p === '/cloud/create') {
    if (!auth.check(body.token)) return sendJson(res, 401, { error: 'auth' });
    if (rooms.size >= MAX_ROOMS) {
      // 아무도 없는 방부터 정리
      for (const [code, room] of rooms) if (!room.guests.size) { room.close(); rooms.delete(code); if (rooms.size < MAX_ROOMS) break; }
      if (rooms.size >= MAX_ROOMS) return sendJson(res, 503, { error: 'busy' });
    }
    const settings = SW.cleanSettings(body.settings || {});
    const code = makeCode();
    rooms.set(code, new Room(code, settings, body.solo ? settings.players - 1 : 0));
    log(`방 ${code} 열림${body.solo ? ' (봇과 연습)' : ''} · 방 ${rooms.size}개`);
    return sendJson(res, 200, { code });
  }

  if (p === '/relay/guest/join') {
    const room = roomOf(body);
    if (!room) return sendJson(res, 404, { error: 'notfound' });
    const gid = room.join();
    if (!gid) return sendJson(res, 429, { error: 'full' });
    return sendJson(res, 200, { gid });
  }
  if (p === '/relay/guest/send' || p === '/relay/guest/poll') {
    const room = roomOf(body);
    const gid = String(body.gid || '');
    const g = room && room.guests.get(gid);
    if (!g) return sendJson(res, 200, { reset: true });
    g.seen = Date.now();
    if (p === '/relay/guest/send') {
      const m = body.m;
      if (m && typeof m === 'object' && !Array.isArray(m) && typeof m.t === 'string') {
        try { room.onGuestMessage(gid, g, m); } catch (e) { console.error('message', e); }
      }
      return sendJson(res, 200, { ok: true });
    }
    // 긴 대기: 보낼 게 생기거나 10초가 지나면 답한다
    if (g.waiter) g.waiter.finish();
    let done = false;
    const w = {
      finish(over) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (g.waiter === w) g.waiter = null;
        g.seen = Date.now();
        if (over) return sendJson(res, 200, over);
        const ms = g.q;
        g.q = [];
        sendJson(res, 200, { ms, host: true });
      },
    };
    const timer = setTimeout(() => w.finish(), POLL_MS);
    g.waiter = w;
    res.on('close', () => { if (!done) { done = true; clearTimeout(timer); if (g.waiter === w) g.waiter = null; } });
    if (g.q.length) w.finish();
    return undefined;
  }
  return sendJson(res, 404, { error: 'not found' });
}

const server = http.createServer(async (req, res) => {
  const p = (req.url || '/').split('?')[0];
  try {
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (p === '/relay/ping') return sendJson(res, 200, { ok: true, cloud: true });
      if (p === '/api/health') {
        return sendJson(res, 200, { ok: llm.ready(), cloud: true, provider: 'gemini', model: llm.MODEL, auth: auth.enabled, rooms: rooms.size });
      }
      if (p === '/healthz') return sendJson(res, 200, { ok: true, rooms: rooms.size });
      const item = STATIC.get(p);
      if (item) return sendStatic(req, res, item);
      return sendJson(res, 404, { error: 'not found' });
    }
    if (req.method === 'POST') return await handlePost(req, res, p);
    res.writeHead(405, { Allow: 'GET, HEAD, POST' });
    res.end();
  } catch (e) {
    if (e.status) return sendJson(res, e.status, { error: e.message });
    console.error('[http]', p, e);
    return sendJson(res, 500, { error: 'server error' });
  }
});
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

async function main() {
  loadStatic();
  await setupDevAuth();
  if (!auth.enabled) console.error('경고: 방장 비밀번호(HOST_PASS_HASH)가 없어 방을 열 수 없습니다.');
  if (!llm.ready()) console.error('경고: GEMINI_API_KEY가 없어 판정을 할 수 없습니다.');
  server.listen(PORT, HOST, () => console.log(`봉인 단어 클라우드 서버: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}/  (AI ${llm.MODEL}, 판정 캐시 ${llm.stats().cached}쌍)`));
}
process.on('SIGTERM', () => { log('종료 신호 받음'); server.close(); setTimeout(() => process.exit(0), 500); });
main();

module.exports = { rooms, server };
