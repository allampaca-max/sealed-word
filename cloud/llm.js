/* 봉인 단어 · 클라우드 서버의 AI 판정 (server.py의 판정 부분을 Node로 옮긴 것).
 *
 * 키는 환경변수 GEMINI_API_KEY (Cloud Run에서는 Secret Manager가 넣어 준다). 브라우저로는 절대 내려가지 않는다.
 * 같은 단어 쌍은 같은 점수를 받도록 결과를 메모리에 남긴다. 시작할 때 cache.json이 있으면 그것부터 읽는다.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const P = JSON.parse(fs.readFileSync(path.join(ROOT, 'prompts.json'), 'utf8'));
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const KEY = (process.env.GEMINI_API_KEY || '').trim();
const MAX_CALLS_DAY = +process.env.MAX_CALLS_DAY || 3000;   // 하루(UTC) LLM 호출 한도
const MAX_CACHE = 50000;
const LANG_NAME = { ko: 'Korean', en: 'English' };
const QUIET = !!process.env.QUIET;

class LimitError extends Error {
  constructor(msg) { super(msg); this.code = 'limit'; }
}

// ───────── 단어 다루기 (server.py와 같은 규칙: 캐시 열쇠가 같아야 한다) ─────────
const PUNCT = new Set(".,!?;:'\"`~()[]{}<>·…-_");
function norm(w) {
  const s = String(w == null ? '' : w).normalize('NFC').trim().toLowerCase().replace(/\s+/g, '');
  let a = 0, b = s.length;
  while (a < b && PUNCT.has(s[a])) a++;
  while (b > a && PUNCT.has(s[b - 1])) b--;
  return s.slice(a, b);
}
function cleanWord(w, limit = 40) {
  return String(w == null ? '' : w).normalize('NFC').trim().replace(/\s+/g, ' ').slice(0, limit);
}
function containsSecret(word, secret) {
  const a = norm(word), b = norm(secret);
  return b.length >= 2 && a.includes(b) && a !== b;
}
const langName = (lang) => LANG_NAME[lang] || 'Korean';

// ───────── 캐시 ─────────
const CACHE = { score: new Map(), match: new Map() };
try {
  const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'cache.json'), 'utf8'));
  for (const k of ['score', 'match']) for (const [key, v] of Object.entries(c[k] || {})) CACHE[k].set(key, v);
} catch (e) { /* 처음이면 없다 */ }
function cachePut(kind, items) {
  const m = CACHE[kind];
  for (const [k, v] of Object.entries(items)) { m.delete(k); m.set(k, v); }
  while (m.size > MAX_CACHE) m.delete(m.keys().next().value);
}

// ───────── LLM 호출 ─────────
let calls = 0;
let day = new Date().toISOString().slice(0, 10);
function bump() {
  const d = new Date().toISOString().slice(0, 10);
  if (d !== day) { day = d; calls = 0; }
  if (calls >= MAX_CALLS_DAY) throw new LimitError(`오늘의 호출 한도(${MAX_CALLS_DAY})를 넘었습니다.`);
  return ++calls;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callGemini(system, user, temperature, maxTokens) {
  if (!KEY) throw new Error('GEMINI_API_KEY가 없습니다.');
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': KEY },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { temperature, maxOutputTokens: maxTokens, responseMimeType: 'application/json' },
    }),
    signal: AbortSignal.timeout(40000),
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    const err = new Error(`LLM HTTP ${res.status}`);
    err.status = res.status;
    console.error(`[llm] HTTP ${res.status}: ${detail}`);
    throw err;
  }
  const data = await res.json();
  const cand = (data.candidates || [])[0];
  if (!cand) throw new Error('Gemini가 빈 응답을 보냈습니다.');
  return ((cand.content || {}).parts || []).map((p) => p.text || '').join('');
}

function parseJson(text) {
  let t = text.trim();
  if (t.startsWith('```')) {
    t = t.replace(/^`+|`+$/g, '');
    const i = t.indexOf('\n');
    if (i >= 0) t = t.slice(i + 1);
  }
  let obj;
  try { obj = JSON.parse(t); } catch (e) {
    const i = t.indexOf('{'), j = t.lastIndexOf('}');
    if (i < 0 || j < i) throw new SyntaxError('JSON이 없습니다: ' + text.slice(0, 120));
    obj = JSON.parse(t.slice(i, j + 1));
  }
  if (Array.isArray(obj)) obj = { r: obj, w: obj, same: obj, g: obj };   // 배열만 돌려준 경우
  if (!obj || typeof obj !== 'object') throw new SyntaxError('JSON 객체가 아닙니다: ' + text.slice(0, 120));
  return obj;
}

async function llmJson(system, user, temperature = 0, maxTokens = 700, tag = '-') {
  const n = bump();
  const t0 = Date.now();
  let last = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const obj = parseJson(await callGemini(system, user, temperature, maxTokens));
      if (!QUIET) console.log(`[llm #${n}] ${tag} ${((Date.now() - t0) / 1000).toFixed(2)}s`);
      return obj;
    } catch (e) {
      last = e;
      if (e.status && ![429, 500, 502, 503, 504].includes(e.status)) break;
      await sleep(600);
    }
  }
  throw last;
}

// ───────── 판정 ─────────
function scoreRows(obj) {
  let r = null;
  if (Array.isArray(obj)) r = obj;
  else if (obj && typeof obj === 'object') {
    r = obj.r !== undefined ? obj.r : obj.results !== undefined ? obj.results : obj.hints;
    if (r == null && ('s' in obj || 'score' in obj)) r = [obj];
    else if (r && typeof r === 'object' && !Array.isArray(r)) r = [r];
  }
  return (Array.isArray(r) ? r : []).filter((x) => x && typeof x === 'object' && !Array.isArray(x));
}

function parseScoreRow(row) {
  if (!row || typeof row !== 'object') return null;
  const num = (v) => {
    if (v == null || v === '' || typeof v === 'object') return null;
    const f = Number(v);
    return Number.isFinite(f) ? Math.max(0, Math.min(100, Math.round(f))) : null;
  };
  const m = num(row.m), c = num(row.c), l = num(row.l);
  let s = num('s' in row ? row.s : 'score' in row ? row.score : row.total);
  if (s == null && m != null && c != null && l != null) s = Math.round((m + c + l) / 3);
  if (s == null) return null;
  const same = !!row.same || s >= 100;
  return {
    noun: 'noun' in row ? !!row.noun : true, same, s: same ? 100 : Math.min(s, 99),
    m: m == null ? s : m, c: c == null ? s : c, l: l == null ? s : l,
  };
}

async function scoreWords(secret, words, anchors, lang) {
  secret = cleanWord(secret);
  const out = {}, todo = [];
  for (let w of words) {
    w = cleanWord(w);
    if (!w) continue;
    if (norm(w) === norm(secret)) { out[w] = { w, noun: true, same: true, s: 100, m: 100, c: 100, l: 100 }; continue; }
    const hit = CACHE.score.get(norm(secret) + '|' + norm(w));
    if (hit) out[w] = Object.assign({}, hit, { w });
    else if (!todo.includes(w)) todo.push(w);
  }
  if (todo.length) {
    const anc = (Array.isArray(anchors) ? anchors : []).filter((a) => a && a.w && typeof a.s === 'number').slice(-12);
    let user = `SECRET: ${secret}  (secret language: ${langName(lang)})\n`;
    if (anc.length) user += 'ALREADY SCORED for this secret (stay consistent with these): ' + anc.map((a) => `${cleanWord(a.w)}=${Math.trunc(a.s)}`).join(', ') + '\n';
    user += 'HINTS: ' + JSON.stringify(todo);
    let got = {};
    for (let attempt = 0; attempt < 2; attempt++) {
      const obj = await llmJson(P.SCORE_SYS, user, 0, 300 + 120 * todo.length, `score ×${todo.length}`);
      const rows = scoreRows(obj);
      got = {};
      for (let i = 0; i < todo.length; i++) {
        const w = todo[i];
        // 모델이 순서를 섞었을 때를 대비해 같은 단어를 먼저 찾는다
        const row = rows.find((r) => norm(r.w) === norm(w)) || (i < rows.length ? rows[i] : null);
        const rec = parseScoreRow(row);
        if (!rec) break;
        got[w] = rec;
      }
      if (Object.keys(got).length === todo.length) break;
      console.error(`[score] 읽을 수 없는 응답 (시도 ${attempt + 1}): ${JSON.stringify(obj).slice(0, 300)}`);
      if (attempt === 1) throw new Error('판정 결과가 비었습니다.');
    }
    const fresh = {};
    for (const [w, rec] of Object.entries(got)) {
      fresh[norm(secret) + '|' + norm(w)] = Object.assign({}, rec, { w });
      out[w] = Object.assign({}, rec, { w });
    }
    cachePut('score', fresh);
  }
  return words.map((w) => cleanWord(w)).filter((w) => w in out).map((w) => out[w]);
}

async function topWord(secret, exclude, lang) {
  const ex = (Array.isArray(exclude) ? exclude : []).map((x) => cleanWord(x)).filter(Boolean).slice(0, 60);
  const user = `SECRET: ${cleanWord(secret)}\nLANGUAGE: ${langName(lang)}\nEXCLUDE: ${JSON.stringify(ex)}`;
  const obj = await llmJson(P.TOP_SYS, user, 0, 200, 'top');
  const exn = new Set(ex.map(norm));
  const cands = [], taken = new Set();
  for (let w of Array.isArray(obj.w) ? obj.w : []) {
    w = cleanWord(w);
    if (w && !exn.has(norm(w)) && norm(w) !== norm(secret) && !containsSecret(w, secret) && !taken.has(norm(w))) { cands.push(w); taken.add(norm(w)); }
  }
  // 예전에 이 비밀 단어로 점수를 매긴 말들 중 높은 것도 후보에 넣는다 (같은 쌍은 같은 점수)
  const pref = norm(secret) + '|';
  const known = [];
  for (const [k, v] of CACHE.score) {
    if (k.startsWith(pref) && !v.same && (!('noun' in v) || v.noun)) known.push([v.w || k.slice(pref.length), v.s || 0]);
  }
  known.sort((a, b) => b[1] - a[1]);
  for (const [w] of known) {
    if (cands.length >= 12) break;
    if (!exn.has(norm(w)) && !taken.has(norm(w)) && !containsSecret(w, secret)) { cands.push(w); taken.add(norm(w)); }
  }
  if (!cands.length) throw new Error('가까운 말을 찾지 못했습니다.');
  const scored = (await scoreWords(secret, cands.slice(0, 12), [], lang)).filter((r) => !r.same && r.noun);
  if (!scored.length) throw new Error('가까운 말을 찾지 못했습니다.');
  scored.sort((a, b) => b.s - a.s);
  return scored[0];
}

async function matchGuesses(secret, guesses, lang) {
  secret = cleanWord(secret);
  const res = {}, todo = [];
  for (let g of guesses) {
    g = cleanWord(g);
    if (!g) res[g] = false;
    else if (norm(g) === norm(secret)) res[g] = true;
    else {
      const hit = CACHE.match.get(norm(secret) + '|' + norm(g));
      if (hit !== undefined) res[g] = !!hit;
      else if (!todo.includes(g)) todo.push(g);
    }
  }
  if (todo.length) {
    const user = `SECRET: ${secret}  (${langName(lang)})\nGUESSES: ${JSON.stringify(todo)}`;
    const obj = await llmJson(P.MATCH_SYS, user, 0, 60 + 12 * todo.length, 'match');
    const same = Array.isArray(obj.same) ? obj.same : [];
    const fresh = {};
    todo.forEach((g, i) => { const v = i < same.length ? !!same[i] : false; res[g] = v; fresh[norm(secret) + '|' + norm(g)] = v; });
    cachePut('match', fresh);
  }
  return guesses.map((g) => !!res[cleanWord(g)]);
}

async function botMove(body) {
  const lang = body.lang;
  const clues = (Array.isArray(body.hints) ? body.hints : []).filter((h) => h && h.w)
    .slice(0, 40).map((h) => `${cleanWord(h.w)}=${Math.trunc(Number(h.s) || 0)}`);
  if (body.kind === 'hint') {
    const user = `SECRET: ${cleanWord(body.secret)}\nTARGET: ${Math.trunc(Number(body.threshold) || 95)}\n`
      + `CLUES ALREADY USED (word=score): ${clues.join(', ') || '(none)'}\nAnswer in ${langName(lang)}.`;
    const obj = await llmJson(P.BOT_HINT_SYS, user, 0.9, 80, 'bot hint');
    let w = obj.w;
    if (Array.isArray(w)) w = w.length ? w[0] : '';
    return { w: cleanWord(w) };
  }
  const wrong = (Array.isArray(body.wrong) ? body.wrong : []).filter(Boolean).slice(0, 40).map((w) => cleanWord(w));
  const user = `LANGUAGE of the secret: ${langName(lang)}\nCLUES (word=score): ${clues.join(', ') || '(none)'}\n`
    + `ALREADY WRONG: ${wrong.join(', ') || '(none)'}`;
  const obj = await llmJson(P.BOT_GUESS_SYS, user, 0.7, 120, 'bot guess');
  return { g: (Array.isArray(obj.g) ? obj.g : []).map((g) => cleanWord(g)).filter(Boolean).slice(0, 3) };
}

// GameHost가 부르는 모양 그대로: api('api/score', {...}) 등
async function handle(p, body) {
  body = body || {};
  const lang = LANG_NAME[body.lang] ? body.lang : 'ko';
  switch (p) {
    case 'api/score': {
      const words = (Array.isArray(body.words) ? body.words : []).filter((w) => typeof w === 'string').slice(0, 8);
      return { r: await scoreWords(body.secret, words, body.anchors, lang) };
    }
    case 'api/top': return topWord(body.secret, body.exclude, lang);
    case 'api/match': {
      const gs = (Array.isArray(body.guesses) ? body.guesses : []).map((g) => (typeof g === 'string' ? g : '')).slice(0, 8);
      return { same: await matchGuesses(body.secret, gs, lang) };
    }
    case 'api/bot': return botMove(Object.assign({}, body, { lang }));
  }
  throw new Error('unknown api ' + p);
}

module.exports = {
  handle, LimitError, MODEL,
  ready: () => !!KEY,
  stats: () => ({ calls, max: MAX_CALLS_DAY, cached: CACHE.score.size }),
  // 테스트용
  _norm: norm, _parseScoreRow: parseScoreRow, _scoreRows: scoreRows, _parseJson: parseJson,
};
