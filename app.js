/* 봉인 단어 — 화면과 네트워크.
 *
 * 구조 (포인트오목·울타리·라마 리밋과 같은 틀)
 *  - 방장 브라우저가 게임 상태 전체를 들고 판정한다(GameHost). 유사도 판정(LLM)도 방장만 부른다.
 *    방장은 이 폴더의 server.py로 연 주소(127.0.0.1)에서 게임을 연다. 서버가 같은 주소로 /api/*를 제공한다.
 *  - 참가자는 어디서 연 페이지든(GitHub Pages, 같은 와이파이 주소 등) 방 코드로 PeerJS(WebRTC)를 통해 방장에게 붙는다.
 *    참가자 기기는 LLM을 부르지 않는다. 각자 자기 몫의 화면 정보(SW.viewFor)만 받는다.
 *  - 봇 자리는 방장 브라우저 안에서 돌고, 봇의 힌트·답도 같은 서버(/api/bot)로 AI에게 묻는다.
 */
(function () {
  'use strict';
  const SW = window.SW;
  const BANK = window.SW_WORDS;
  const tr = (k, p) => window.I18N.t(k, p);

  const PEER_PREFIX = 'sealedword-v1-';
  const EMOTES = ['👍', '😏', '😱', '🤔', '🔥', 'ㅋㅋ'];
  const K = {
    name: 'sw.name', host: 'sw.host', client: 'sw.client', settings: 'sw.settings', mute: 'sw.mute', sort: 'sw.sort',
    ref: 'sw.ref', refCode: 'sw.refCode', refSettings: 'sw.refSettings',
  };
  const REF_SEATS = 7;   // 심판 방 대기실의 자리 수 (시작할 때 들어온 사람 수로 줄인다)
  const PAL = {
    crimson: { base: '#c0353c', dark: '#8a1c24', soft: '#f6dcd8' },
    navy: { base: '#3b5bb5', dark: '#22377a', soft: '#dde4f7' },
    forest: { base: '#4a8a40', dark: '#2c5a26', soft: '#deedd8' },
    mustard: { base: '#d6a21c', dark: '#8a670a', soft: '#f7ecc8' },
    plum: { base: '#8a46a6', dark: '#56266d', soft: '#ecdcf3' },
    teal: { base: '#2ea3a0', dark: '#176866', soft: '#d5f0ef' },
    copper: { base: '#d8692f', dark: '#8f3f16', soft: '#f8e0d1' },
  };
  const PHASE_MS = { envelope: 90000, pick: 60000, result: 25000 };
  const colorKey = (seat) => SW.COLORS[seat];
  const pal = (seat) => PAL[colorKey(seat)] || PAL.crimson;
  const sealSrc = (seat) => `assets/seal${seat}.webp`;
  const seatVars = (seat) => { const p = pal(seat); return `--pc:${p.base};--pcd:${p.dark};--pcs:${p.soft}`; };

  // ───────── 작은 도구들 ─────────
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 저장 공간 없음 */ } };
  const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const rand = (a, b) => a + Math.random() * (b - a);
  function makeCode() {
    const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    let s = '';
    for (let i = 0; i < 4; i++) s += A[Math.floor(Math.random() * A.length)];
    return s;
  }
  function toast(msg, kind) {
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), 3600);
  }
  const fmtTime = (sec) => Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  const fmtDate = (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  function randomBankWord(lang, usedNorms, secret) {
    const li = lang === 'en' ? 1 : 0;
    const opts = BANK.map((p) => p[li]).filter((w) => !usedNorms.has(SW.norm(w)) && SW.norm(w) !== SW.norm(secret));
    return opts[Math.floor(Math.random() * opts.length)];
  }

  // ───────── 소리 (WebAudio로 즉석 합성) ─────────
  const Sound = {
    ctx: null,
    muted: !!load(K.mute, false),
    ac() {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        this.ctx = new AC();
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return this.ctx;
    },
    noise(dur, freq, q, vol, when) {
      if (this.muted) return;
      const ac = this.ac(); if (!ac) return;
      const t = ac.currentTime + (when || 0), len = Math.max(1, Math.floor(ac.sampleRate * dur));
      const buf = ac.createBuffer(1, len, ac.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
      const src = ac.createBufferSource(); src.buffer = buf;
      const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = q;
      const g = ac.createGain(); g.gain.value = vol;
      src.connect(bp).connect(g).connect(ac.destination); src.start(t);
    },
    beep(freq, dur, vol, when, type) {
      if (this.muted) return;
      const ac = this.ac(); if (!ac) return;
      const t = ac.currentTime + (when || 0);
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = type || 'sine';
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol || 0.1, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(ac.destination); o.start(t); o.stop(t + dur + 0.02);
    },
    paper() { this.noise(0.12, 2600, 0.7, 0.3); this.noise(0.09, 4200, 0.9, 0.18, 0.06); },
    score(s) { const f = 260 + s * 6; this.beep(f, 0.16, 0.07, 0, 'triangle'); if (s >= 70) this.beep(f * 1.5, 0.18, 0.05, 0.08, 'triangle'); },
    hit() { [660, 880, 1175, 1568].forEach((f, i) => this.beep(f, 0.22, 0.08, i * 0.08, 'triangle')); },
    reveal() { this.paper(); [392, 523, 659].forEach((f, i) => this.beep(f, 0.3, 0.06, 0.1 + i * 0.12)); },
    flip() { this.noise(0.05, 2300, 1.1, 0.35); this.noise(0.05, 3500, 1.1, 0.28, 0.05); },
    tick() { this.beep(1320, 0.05, 0.05); },
    turn() { this.beep(587, 0.1, 0.08); this.beep(880, 0.16, 0.08, 0.1); },
    win() { [523, 659, 784, 1047].forEach((f, i) => this.beep(f, 0.24, 0.09, i * 0.11)); },
    lose() { [392, 330, 262].forEach((f, i) => this.beep(f, 0.28, 0.07, i * 0.16)); },
  };

  // ───────── 시계: 숨은 탭에서도 느려지지 않게 워커가 깨운다 ─────────
  // 크롬은 가려진 탭의 setInterval을 1초~1분 간격으로 늦춘다. 워커의 타이머는 그렇지 않아서,
  // 심판 맥처럼 탭을 오래 뒤에 두어도 시간 초과·끊김 감지·재연결이 제때 돈다.
  const Ticker = (() => {
    const subs = new Set();
    let started = false;
    const fire = () => subs.forEach((f) => { try { f(); } catch (e) { console.error(e); } });
    function start() {
      if (started) return;
      started = true;
      try {
        const url = URL.createObjectURL(new Blob(['setInterval(function(){postMessage(0)},250)'], { type: 'text/javascript' }));
        const w = new Worker(url);
        w.onmessage = fire;
      } catch (e) { setInterval(fire, 250); }
    }
    return { add(f) { start(); subs.add(f); return () => subs.delete(f); } };
  })();
  function every(ms, f) {
    let last = 0;
    return Ticker.add(() => { const now = Date.now(); if (now - last >= ms) { last = now; f(); } });
  }

  // ───────── 판정 서버(방장 맥의 server.py) ─────────
  async function api(path, body) {
    const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SW': '1' }, body: JSON.stringify(body) });
    let data = null;
    try { data = await res.json(); } catch (e) { /* 무시 */ }
    if (!res.ok || !data) {
      const err = new Error((data && data.error) || 'HTTP ' + res.status);
      err.code = res.status === 429 ? 'limit' : 'llm';
      throw err;
    }
    return data;
  }
  async function checkLlm() {
    try {
      const res = await fetch('api/health', { cache: 'no-store' });
      const data = res.ok ? await res.json() : null;
      app.llm = data && data.ok ? data : null;
    } catch (e) { app.llm = null; }
    app.llmChecked = true;
    renderLlm();
  }

  // ───────── 게임 진행자: 방장 브라우저에서만 돈다 ─────────
  // seats[i] = null(빈 자리) | { name, cid, bot }
  // referee: 이 브라우저는 판정만 하고 자리를 차지하지 않는다. 사람은 모두 참가자로 들어오고,
  //          가장 앞 자리의 연결된 사람이 '진행자'(설정·봇·시작·대기실로)를 맡는다.
  class GameHost {
    constructor(o) {
      this.code = o.code || '';
      this.referee = !!o.referee;
      this.saveKey = o.saveKey || K.host;
      this.settings = SW.cleanSettings(o.settings);
      this.n = this.referee ? REF_SEATS : this.settings.players;
      this.seats = new Array(this.n).fill(null);
      if (!this.referee) this.seats[0] = { name: o.myName || '', cid: 'host', bot: false };
      this.net = o.net || null;      // { send(seat, msg), connected(seat) }
      this.onLocal = o.onLocal;
      this.persistOn = !!o.persist;
      this.bots = {};
      this.state = null;
      this.games = 0;
      this.deadline = 0;
      this.pausedLeft = null;
      this.pauses = {};
      this.turnKey = '';
      this.rematch = [];
      this.jobs = {};
      this.dead = false;
      this.lastTick = Date.now();
      this.untick = Ticker.add(() => this.tick());
    }
    static fromSave(data, o) {
      const h = new GameHost(Object.assign({}, o, { code: data.code, settings: data.settings, myName: data.seats[0] && data.seats[0].name, referee: !!data.referee }));
      h.seats = data.seats.map((s) => (s ? Object.assign({}, s) : null));
      h.n = h.seats.length;
      h.seats.forEach((s, i) => { if (s && s.bot) h.bots[i] = new BotSeat(h, i); });
      h.state = data.state;
      SW.recover(h.state);
      h.games = data.games || 1;
      h.rematch = data.rematch || [];
      h.turnKey = data.turnKey || '';
      if (h.state && h.state.phase !== 'over') {
        h.pausedLeft = data.msLeft != null ? Math.max(data.msLeft, 5000) : h.phaseMs();
        h.updateDisconnectPause(true);
        if (!h.isPaused()) { h.deadline = Date.now() + h.pausedLeft; h.pausedLeft = null; }
      }
      setTimeout(() => h.kick(), 400);
      return h;
    }
    destroy() { this.dead = true; this.untick(); this.bots = {}; }

    isConnected(seat) {
      const s = this.seats[seat];
      if (!s) return false;
      if ((seat === 0 && !this.referee) || s.bot) return true;
      return !!(this.net && this.net.connected(seat));
    }
    humanSeats() { return this.seats.map((s, i) => (s && !s.bot ? i : -1)).filter((i) => i >= 0); }
    names() { return this.seats.map((s) => (s ? s.name : '')); }
    allFilled() { return this.seats.every(Boolean); }

    // 진행자: 일반 방은 방장(0), 심판 방은 앞 자리부터 연결된 첫 사람
    captain() {
      if (!this.referee) return 0;
      return this.seats.findIndex((s, i) => s && !s.bot && this.isConnected(i));
    }
    onHello(cid, name) {
      if (!cid || cid === 'host') return -1;
      const have = this.seats.findIndex((s) => s && !s.bot && s.cid === cid);
      if (have >= 0) { if (name) this.seats[have].name = name; return have; }
      if (this.state) {
        const gone = this.seats.findIndex((s, i) => (this.referee || i > 0) && s && !s.bot && !this.isConnected(i));
        if (gone < 0) return -1;
        this.seats[gone].cid = cid;
        if (name) this.seats[gone].name = name;
        return gone;
      }
      const free = this.seats.findIndex((s) => !s);
      if (free < 0) return -1;
      this.seats[free] = { name: name || '', cid, bot: false };
      return free;
    }
    onJoin() {
      if (this.state) { this.state.names = this.names(); this.updateDisconnectPause(); }
      else this.push();
    }
    onDrop(seat) {
      if (!this.state) { this.seats[seat] = null; this.push(); return; }
      this.updateDisconnectPause();
    }
    updateDisconnectPause(silent) {
      const st = this.state;
      const missing = !!st && st.phase !== 'over' && this.humanSeats().some((i) => !this.isConnected(i));
      if (silent) { if (missing) this.pauses.disconnect = true; else delete this.pauses.disconnect; return; }
      this.setPause('disconnect', missing);
    }
    addBot() {
      if (this.state) return;
      const free = this.seats.findIndex((s) => !s);
      if (free < 0) return;
      this.seats[free] = { name: '', cid: 'bot' + free, bot: true };
      this.bots[free] = new BotSeat(this, free);
      this.push();
    }
    removeBot(seat) {
      if (this.state || !this.seats[seat] || !this.seats[seat].bot) return;
      this.seats[seat] = null;
      delete this.bots[seat];
      this.push();
    }

    // 빈 자리를 없애고 앞으로 당긴다(심판 방 시작 전). 참가자 연결과 봇의 자리 번호도 함께 바꾼다.
    compact() {
      const occ = this.seats.map((s, i) => (s ? i : -1)).filter((i) => i >= 0);
      const map = {};
      occ.forEach((old, nw) => { map[old] = nw; });
      this.seats = occ.map((i) => this.seats[i]);
      const bots = {};
      for (const k of Object.keys(this.bots)) { const nw = map[k]; if (nw != null) { this.bots[k].seat = nw; bots[nw] = this.bots[k]; } }
      this.bots = bots;
      if (this.net && this.net.remap) this.net.remap(map);
      this.n = this.seats.length;
    }
    canStart() {
      const filled = this.seats.filter(Boolean).length;
      return this.referee ? filled >= 2 : this.allFilled();
    }
    tryStart() {
      if (this.state || !this.canStart()) return;
      if (this.referee) {
        this.compact();
        this.settings = SW.cleanSettings(Object.assign({}, this.settings, { players: this.n }));
      }
      this.startGame();
    }
    // 심판 방: 끝난 뒤 대기실로 돌아가 사람을 바꾸거나 설정을 고칠 수 있게
    toLobby() {
      if (!this.referee) return;
      this.state = null;
      this.compact();
      while (this.seats.length < REF_SEATS) this.seats.push(null);
      this.n = this.seats.length;
      this.rematch = []; this.turnKey = ''; this.deadline = 0; this.pausedLeft = null; this.pauses = {}; this.jobs = {};
      this.push();
    }

    startGame() {
      if (!this.allFilled()) return;
      this.state = SW.newGame(this.settings, BANK);
      this.state.names = this.names();
      this.games++;
      this.rematch = [];
      this.turnKey = '';
      this.jobs = {};
      delete this.pauses.manual;
      this.afterAction();
    }

    busy() { const st = this.state; return !!st && !!(st.pending || st.closing || st.judging); }
    phaseMs() {
      const st = this.state;
      if (!st || st.phase === 'over') return 0;
      if (st.phase === 'hint') return st.settings.hintMin * 60000;
      if (st.phase === 'guess') return st.settings.guessMin * 60000;
      return PHASE_MS[st.phase] || 0;
    }
    // 시계는 단계·출제자·차가 바뀔 때만 새로 건다(한 차의 힌트 시간은 힌트 여러 개에 걸쳐 흐른다)
    keyOf(st) { return st ? [st.id, st.phase, st.round, st.oi, st.stage].join(':') : ''; }
    isPaused() { return Object.keys(this.pauses).length > 0; }
    afterAction() {
      const st = this.state;
      const key = this.keyOf(st);
      if (key !== this.turnKey) {
        this.turnKey = key;
        if (st && st.phase === 'over') delete this.pauses.manual;
        const ms = this.phaseMs();
        if (!ms) { this.deadline = 0; this.pausedLeft = null; }
        else if (this.isPaused()) { this.deadline = 0; this.pausedLeft = ms; }
        else { this.deadline = Date.now() + ms; this.pausedLeft = null; }
      }
      this.push();
      this.kick();
    }
    setPause(reason, on, by) {
      const was = this.isPaused();
      if (on) this.pauses[reason] = by == null ? true : by;
      else delete this.pauses[reason];
      const now = this.isPaused();
      if (!was && now && this.deadline) { this.pausedLeft = Math.max(0, this.deadline - Date.now()); this.deadline = 0; }
      if (was && !now && this.pausedLeft != null) { this.deadline = Date.now() + Math.max(this.pausedLeft, 3000); this.pausedLeft = null; }
      this.push();
    }
    msLeft() {
      if (this.pausedLeft != null) return this.pausedLeft;
      return this.deadline ? Math.max(0, this.deadline - Date.now()) : 0;
    }
    tick() {
      const now = Date.now(), gap = now - this.lastTick;
      this.lastTick = now;
      if (!this.state || !this.deadline) return;
      // 기기가 잠들었던 시간, AI가 판정하는 시간은 빼 준다
      if (gap > 3000) { this.deadline += gap; this.push(); return; }
      if (this.busy()) { this.deadline += gap; return; }
      if (now >= this.deadline) this.onTimeout();
    }
    onTimeout() {
      const st = this.state;
      this.deadline = 0;
      try {
        switch (st.phase) {
          case 'envelope': case 'pick': SW.autoSetup(st); break;
          case 'hint': SW.hintTimeout(st); break;
          case 'guess': this.runJudge(); return;
          case 'result': SW.next(st); break;
        }
      } catch (e) { console.error(e); }
      this.afterAction();
    }
    readyNeeded() { return this.humanSeats().filter((i) => this.isConnected(i)); }

    // 비동기 일(가장 가까운 말 찾기, 채점)을 걸어야 하면 건다
    kick() {
      const st = this.state;
      if (!st || this.dead) return;
      if (st.phase === 'hint' && st.closing === 'top' && !this.jobs.top) this.runTop(st);
      if (st.phase === 'guess' && !st.judging && !this.jobs.judge && SW.allGuessed(st)) this.runJudge();
    }

    async scoreHint(st, seat, w) {
      try {
        const res = await api('api/score', {
          secret: st.cur.secret, words: [w], lang: st.settings.wordLang,
          anchors: st.board.map((b) => ({ w: b.w, s: b.s })),
        });
        if (this.state !== st || this.dead) return;
        const out = SW.applyScore(st, w, res && res.r && res.r[0]);
        if (out === 'noun') this.sendTo(seat, { t: 'err', code: 'notNoun' });
        else if (out === 'same') this.sendTo(seat, { t: 'err', code: 'sameWord' });
        this.afterAction();
      } catch (e) {
        if (this.state !== st || this.dead) return;
        console.warn('score failed', e);
        SW.clearPending(st);
        this.sendTo(seat, { t: 'err', code: e.code === 'limit' ? 'limit' : 'llm' });
        this.push();
      }
    }
    async runTop(st) {
      this.jobs.top = true;
      let rec = null;
      const exclude = st.board.map((b) => b.w);
      for (let i = 0; i < 2 && !rec; i++) {
        try { rec = await api('api/top', { secret: st.cur.secret, exclude, lang: st.settings.wordLang }); } catch (e) { console.warn('top failed', e); if (e.code === 'limit') break; }
      }
      this.jobs.top = false;
      if (this.state !== st || this.dead) return;
      SW.applyTop(st, rec);
      this.afterAction();
    }
    async runJudge() {
      const st = this.state;
      const j = SW.beginJudge(st);
      if (!j) return;
      this.jobs.judge = true;
      this.push();
      const correct = j.exact.slice();
      if (j.ask.length) {
        try {
          const res = await api('api/match', { secret: st.cur.secret, guesses: j.ask.map((s) => st.guesses[s]), lang: st.settings.wordLang });
          j.ask.forEach((s, i) => { correct[s] = !!(res.same && res.same[i]); });
        } catch (e) { console.warn('match failed', e); }
      }
      this.jobs.judge = false;
      if (this.state !== st || this.dead) return;
      SW.applyJudge(st, correct);
      this.afterAction();
    }

    handle(seat, m) {
      if (!m || typeof m !== 'object') return;
      const st = this.state;
      try {
        const lead = seat === this.captain();
        switch (m.t) {
          case 'cfg':
            if (st || !lead || !(m.k in SW.OPTIONS) || m.k === 'players') return;
            this.settings = SW.cleanSettings(Object.assign({}, this.settings, { [m.k]: m.v }));
            if (this.referee) save(K.refSettings, this.settings);
            this.push();
            break;
          case 'addBot':
            if (lead) this.addBot();
            break;
          case 'removeBot':
            if (lead) this.removeBot(+m.seat);
            break;
          case 'start':
            if (lead) this.tryStart();
            break;
          case 'toLobby':
            if (lead && st && st.phase === 'over') this.toLobby();
            break;
          case 'env':
            if (!st) return;
            SW.applyEnvelope(st, seat, m.i);
            this.afterAction();
            break;
          case 'pick':
            if (!st) return;
            SW.applyPick(st, seat, String(m.w || ''));
            this.afterAction();
            break;
          case 'hint': {
            if (!st) return;
            const w = SW.checkHint(st, seat, String(m.w || '').slice(0, 60));
            this.push();
            this.scoreHint(st, seat, w);
            break;
          }
          case 'guess':
            if (!st) return;
            SW.applyGuess(st, seat, String(m.w == null ? '' : m.w).slice(0, 60));
            this.afterAction();
            break;
          case 'ready':
            if (!st || st.phase !== 'result') return;
            st.ready[seat] = true;
            if (this.readyNeeded().every((i) => st.ready[i])) SW.next(st);
            this.afterAction();
            break;
          case 'pause':
            if (st && st.phase !== 'over') this.setPause('manual', !!m.on, seat);
            break;
          case 'rematch':
            if (!st || st.phase !== 'over') return;
            this.rematch[seat] = true;
            if (this.humanSeats().every((i) => this.rematch[i])) this.startGame();
            else this.push();
            break;
          case 'emote':
            if (EMOTES.includes(m.e)) this.seats.forEach((s, i) => { if (s && i !== seat) this.sendTo(i, { t: 'emote', e: m.e, from: seat }); });
            break;
        }
      } catch (e) {
        if (e instanceof SW.RuleError) this.sendTo(seat, { t: 'err', code: e.code });
        else console.error(e);
      }
    }

    sendTo(seat, msg) {
      if (seat === 0 && !this.referee) this.onLocal(msg);
      else if (this.bots[seat]) this.bots[seat].send(msg);
      else if (this.net) this.net.send(seat, msg);
    }
    message(seat) {
      const common = {
        code: this.code, me: seat, n: this.n, referee: this.referee, captain: this.captain(),
        seats: this.seats.map((s, i) => (s ? { name: s.name, bot: !!s.bot, here: this.isConnected(i) } : null)),
      };
      if (!this.state) return Object.assign(common, { t: 'lobby', settings: this.settings });
      return Object.assign(common, {
        t: 'view',
        view: SW.viewFor(this.state, seat),
        msLeft: this.msLeft(),
        phaseMs: this.phaseMs(),
        paused: this.isPaused(),
        pauses: Object.assign({}, this.pauses),
        frozen: this.busy(),
        rematch: this.seats.map((_, i) => !!this.rematch[i]),
      });
    }
    // 심판 화면용: 남의 단어 없이 공개 정보만
    refMessage() {
      const st = this.state;
      return {
        t: 'ref', code: this.code, n: this.n, captain: this.captain(), settings: this.settings,
        seats: this.seats.map((s, i) => (s ? { name: s.name, bot: !!s.bot, here: this.isConnected(i) } : null)),
        paused: this.isPaused(), msLeft: this.msLeft(), busy: this.busy(),
        game: st ? { phase: st.phase, round: st.round, oi: st.oi, stage: st.stage, hider: st.hider, scores: st.scores.slice(), turns: st.turns.length, total: st.n * SW.ROUNDS, result: st.result } : null,
      };
    }
    push() {
      this.seats.forEach((s, i) => { if (s) this.sendTo(i, this.message(i)); });
      if (this.referee) this.onLocal(this.refMessage());
      if (this.persistOn) this.persist();
    }
    persist() {
      save(this.saveKey, {
        referee: this.referee,
        code: this.code, settings: this.settings, seats: this.seats, state: this.state, games: this.games,
        rematch: this.rematch, turnKey: this.turnKey, msLeft: this.msLeft(), savedAt: Date.now(),
      });
    }
  }

  // ───────── 봇 자리: 방장 브라우저 안에서 돌고, 힌트·답은 AI에게 묻는다 ─────────
  class BotSeat {
    constructor(host, seat) { this.host = host; this.seat = seat; this.done = new Set(); this.fails = 0; this.tk = ''; }
    send(m) {
      const h = this.host, seat = this.seat;
      if (m.t === 'err') {
        this.fails++;
        setTimeout(() => { if (h.bots[seat] === this && h.state && !h.dead) this.send(h.message(seat)); }, 500);
        return;
      }
      if (m.t !== 'view') return;
      const v = m.view;
      const tk = `${v.id}:${v.round}:${v.oi}:${v.stage}`;
      if (tk !== this.tk) { this.tk = tk; this.fails = 0; }
      const once = (key, ms, fn) => {
        if (this.done.has(key)) return;
        this.done.add(key);
        setTimeout(() => {
          if (h.bots[seat] !== this || h.dead || !h.state || h.state.id !== v.id) return;
          if (h.isPaused()) { this.done.delete(key); setTimeout(() => this.send(h.message(seat)), 1500); return; }
          Promise.resolve().then(() => fn(SW.viewFor(h.state, seat))).catch((e) => console.warn('bot', e));
        }, ms);
      };
      const stillMine = (pred) => h.bots[seat] === this && !h.dead && h.state && pred(SW.viewFor(h.state, seat));

      if (v.phase === 'envelope' && !v.hasEnv[seat]) {
        once(`${v.id}:env`, rand(900, 2600), (f) => {
          if (f.phase !== 'envelope' || f.hasEnv[seat]) return;
          const free = f.envTaken.map((t, i) => (t < 0 ? i : -1)).filter((i) => i >= 0);
          h.handle(seat, { t: 'env', i: free[Math.floor(Math.random() * free.length)] });
        });
      } else if ((v.phase === 'envelope' || v.phase === 'pick') && v.hasEnv[seat] && !v.picked[seat]) {
        once(`${v.id}:pick:${v.round}`, rand(1200, 3200), (f) => {
          if (!f.myEnv || f.picked[seat]) return;
          const opts = f.myEnv.filter((w) => w !== f.mySecret[0]);
          h.handle(seat, { t: 'pick', w: opts[Math.floor(Math.random() * opts.length)] });
        });
      } else if (v.phase === 'hint' && v.hider === seat && !v.pending && !v.closing) {
        once(`${tk}:h${v.board.length}:${this.fails}`, rand(2600, 5200), async (f) => {
          if (f.phase !== 'hint' || f.hider !== seat || f.pending || f.closing) return;
          let w = '';
          if (this.fails < 3) {
            try {
              const r = await api('api/bot', { kind: 'hint', secret: f.secret, threshold: f.settings.threshold, lang: f.settings.wordLang, hints: f.board.map((b) => ({ w: b.w, s: b.s })) });
              w = (r && r.w) || '';
            } catch (e) { /* 아래에서 대신 고른다 */ }
          }
          const used = new Set(f.board.map((b) => SW.norm(b.w)));
          if (!w || used.has(SW.norm(w)) || SW.norm(w) === SW.norm(f.secret)) w = randomBankWord(f.settings.wordLang, used, f.secret);
          if (!stillMine((g) => g.phase === 'hint' && g.hider === seat && !g.pending && !g.closing)) return;
          h.handle(seat, { t: 'hint', w });
        });
      } else if (v.phase === 'guess' && v.hider !== seat && !v.guessIn[seat] && !v.judging) {
        once(`${tk}:g`, rand(3500, 8000), async (f) => {
          if (f.phase !== 'guess' || f.guessIn[seat]) return;
          const wrong = [];
          f.stages.forEach((sg) => sg.guesses.forEach((g) => { if (g) wrong.push(g); }));
          const clue = new Set(f.board.map((b) => SW.norm(b.w)));
          const bad = new Set(wrong.map(SW.norm));
          let w = '';
          try {
            const r = await api('api/bot', { kind: 'guess', lang: f.settings.wordLang, wrong, hints: f.board.map((b) => ({ w: b.w, s: b.s })) });
            const opts = ((r && r.g) || []).filter((g) => g && !clue.has(SW.norm(g)) && !bad.has(SW.norm(g)));
            // 봇이 너무 잘 맞히지 않게 1~3순위 중에서 고른다
            if (opts.length) { const x = Math.random(); w = opts[x < 0.55 || opts.length === 1 ? 0 : (x < 0.85 || opts.length === 2 ? 1 : 2)]; }
          } catch (e) { /* 패스 */ }
          if (!stillMine((g) => g.phase === 'guess' && !g.guessIn[seat] && !g.judging)) return;
          h.handle(seat, { t: 'guess', w });
        });
      } else if (v.phase === 'over' && m.rematch.some(Boolean) && !m.rematch[seat]) {
        once(v.id + ':re', 700, () => h.handle(seat, { t: 'rematch' }));
      }
    }
  }

  // ───────── PeerJS 연결: 방장 쪽 (참가자 여럿) ─────────
  class HostNet {
    constructor(code, cb) {
      this.code = code; this.cb = cb;
      this.peer = null;
      this.bySeat = {};  // seat → { conn, lastSeen }
      this.lastFix = 0;
      this.unhb = every(2000, () => this.heartbeat());
      // 중개 서버와의 연결 유지: 탭이 늦춰져 PeerJS 자체 신호가 밀려도 끊기지 않게 직접 보낸다
      this.unka = every(5000, () => {
        const p = this.peer;
        if (!p || p.destroyed) return;
        if (p.disconnected) {
          if (Date.now() - this.lastFix > 4000) { this.lastFix = Date.now(); try { p.reconnect(); } catch (e) { /* 다음에 다시 */ } }
          return;
        }
        try { if (p.socket && p.socket.send) p.socket.send({ type: 'HEARTBEAT' }); } catch (e) { /* 무시 */ }
      });
    }
    remap(map) {
      const by = {};
      for (const k of Object.keys(this.bySeat)) {
        const rec = this.bySeat[k], nw = map[k];
        if (nw == null) { try { rec.conn.close(); } catch (e) { /* 무시 */ } continue; }
        rec.conn._seat = nw;
        by[nw] = rec;
      }
      this.bySeat = by;
    }
    start() {
      if (this.peer) { try { this.peer.destroy(); } catch (e) { /* 무시 */ } }
      const peer = new Peer(PEER_PREFIX + this.code, { debug: 1 });
      this.peer = peer;
      peer.on('open', () => this.cb.onOpen());
      peer.on('connection', (conn) => this.accept(conn));
      peer.on('disconnected', () => { setTimeout(() => { if (this.peer === peer && !peer.destroyed && peer.disconnected) peer.reconnect(); }, 1500); });
      peer.on('error', (err) => { if (this.peer === peer) this.cb.onError(err); });
    }
    accept(conn) {
      conn.on('data', (m) => {
        if (!m || typeof m !== 'object') return;
        if (m.t === 'hello') {
          const seat = this.cb.onHello(String(m.cid || ''), String(m.name || '').slice(0, 12));
          if (seat < 0) {
            try { conn.send({ t: 'full' }); } catch (e) { /* 무시 */ }
            setTimeout(() => { try { conn.close(); } catch (e) { /* 무시 */ } }, 600);
            return;
          }
          const old = this.bySeat[seat];
          if (old && old.conn !== conn) { try { old.conn.close(); } catch (e) { /* 무시 */ } }
          conn._seat = seat;
          this.bySeat[seat] = { conn, lastSeen: Date.now() };
          this.cb.onJoin(seat);
          return;
        }
        const seat = conn._seat, rec = seat != null ? this.bySeat[seat] : null;
        if (!rec || rec.conn !== conn) return;
        rec.lastSeen = Date.now();
        if (m.t === 'pong') return;
        this.cb.onMessage(seat, m);
      });
      const gone = () => { const seat = conn._seat; if (seat != null && this.bySeat[seat] && this.bySeat[seat].conn === conn) this.drop(seat); };
      conn.on('close', gone);
      conn.on('error', gone);
    }
    heartbeat() {
      const now = Date.now();
      for (const seat of Object.keys(this.bySeat)) {
        const rec = this.bySeat[seat];
        this.send(+seat, { t: 'ping' });
        if (now - rec.lastSeen > 9000) this.drop(+seat);
      }
    }
    drop(seat) {
      const rec = this.bySeat[seat];
      if (!rec) return;
      delete this.bySeat[seat];
      try { rec.conn.close(); } catch (e) { /* 무시 */ }
      this.cb.onDrop(seat);
    }
    connected(seat) { return !!this.bySeat[seat]; }
    // 같은 사람이 다른 길(중계)로 다시 붙었을 때: 알리지 않고 이 연결만 놓는다
    forget(seat) {
      const rec = this.bySeat[seat];
      if (!rec) return;
      delete this.bySeat[seat];
      try { rec.conn.close(); } catch (e) { /* 무시 */ }
    }
    send(seat, m) {
      const rec = this.bySeat[seat];
      if (rec && rec.conn.open) { try { rec.conn.send(m); } catch (e) { /* 끊김은 heartbeat가 처리 */ } }
    }
    destroy() {
      this.unhb(); this.unka();
      for (const seat of Object.keys(this.bySeat)) { try { this.bySeat[seat].conn.close(); } catch (e) { /* 무시 */ } }
      this.bySeat = {};
      try { this.peer && this.peer.destroy(); } catch (e) { /* 무시 */ }
    }
  }

  // ───────── PeerJS 연결: 참가자 쪽 ─────────
  class GuestNet {
    constructor(code, cid, name, h) {
      this.code = code; this.cid = cid; this.name = name; this.h = h;
      this.peer = null; this.conn = null; this.connected = false; this.ever = false;
      this.attempts = 0; this.stopped = false; this.lastSeen = 0; this.sawRoom = false;
      this.hb = setInterval(() => { if (this.connected && Date.now() - this.lastSeen > 9000) this.lost(); }, 2000);
    }
    start() {
      const peer = new Peer({ debug: 1 });
      this.peer = peer;
      peer.on('open', () => this.connect());
      peer.on('disconnected', () => { setTimeout(() => { if (!this.stopped && !peer.destroyed && peer.disconnected) peer.reconnect(); }, 1500); });
      peer.on('error', (err) => {
        if (this.stopped) return;
        if (err.type === 'peer-unavailable') { this.unavailable = true; this.lost(); }
        else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) this.h.onStatus('reconnecting');
        else console.warn('peer error', err.type, err);
      });
    }
    connect() {
      if (this.stopped) return;
      clearTimeout(this.retryT); clearTimeout(this.openT);
      if (this.conn) { const old = this.conn; this.conn = null; try { old.close(); } catch (e) { /* 무시 */ } }
      this.attempts++;
      const conn = this.peer.connect(PEER_PREFIX + this.code, { reliable: true, serialization: 'json' });
      this.conn = conn;
      conn.on('open', () => {
        if (conn !== this.conn) return;
        clearTimeout(this.openT);
        this.connected = true; this.ever = true; this.attempts = 0;
        this.lastSeen = Date.now();
        conn.send({ t: 'hello', cid: this.cid, name: this.name });
        this.h.onStatus('connected');
      });
      conn.on('data', (m) => {
        if (conn !== this.conn || !m || typeof m !== 'object') return;
        this.lastSeen = Date.now();
        if (m.t === 'ping') { try { conn.send({ t: 'pong' }); } catch (e) { /* 무시 */ } return; }
        if (m.t === 'full') { this.stop(); this.h.onStatus('full'); return; }
        this.h.onMessage(m);
      });
      conn.on('close', () => { if (conn === this.conn) this.lost(); });
      this.unavailable = false;
      // 방은 있는데(신호 서버가 상대를 찾음) 직접 연결이 9초 안에 안 열리면 '막힘'으로 본다
      this.openT = setTimeout(() => { if (conn === this.conn && !conn.open) { if (!this.unavailable) this.sawRoom = true; this.lost(); } }, 9000);
    }
    lost() {
      if (this.stopped) return;
      this.connected = false;
      if (!this.ever && this.attempts >= 4) { this.stop(); this.h.onStatus(this.sawRoom ? 'blocked' : 'notfound'); return; }
      this.h.onStatus(this.ever ? 'reconnecting' : 'connecting');
      clearTimeout(this.retryT);
      this.retryT = setTimeout(() => {
        if (this.stopped) return;
        if (this.peer.disconnected && !this.peer.destroyed) this.peer.reconnect();
        else this.connect();
      }, 2500);
    }
    send(m) { if (this.conn && this.conn.open) { try { this.conn.send(m); } catch (e) { /* 무시 */ } } }
    stop() {
      this.stopped = true;
      clearInterval(this.hb); clearTimeout(this.retryT); clearTimeout(this.openT);
      try { this.conn && this.conn.close(); } catch (e) { /* 무시 */ }
      try { this.peer && this.peer.destroy(); } catch (e) { /* 무시 */ }
    }
    destroy() { this.stop(); }
  }

  // ───────── 같은 와이파이: 방장 맥의 server.py를 거쳐 주고받기 (WebRTC 없이) ─────────
  // 폰이 이 맥에서 게임 화면을 받았다면 이 맥에 HTTP로 닿는다는 뜻이니, 메시지도 그 길로 보낸다.
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function relayPost(path, body, timeoutMs) {
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = ctl ? setTimeout(() => ctl.abort(), timeoutMs || 15000) : 0;
    try {
      const res = await fetch(path, {
        method: 'POST', cache: 'no-store', signal: ctl ? ctl.signal : undefined,
        headers: { 'Content-Type': 'application/json', 'X-SW': '1' }, body: JSON.stringify(body),
      });
      let data = null;
      try { data = await res.json(); } catch (e) { /* 무시 */ }
      if (!res.ok) { const err = new Error((data && data.error) || 'HTTP ' + res.status); err.status = res.status; throw err; }
      return data || {};
    } finally { clearTimeout(t); }
  }
  async function checkRelay() {
    try {
      const res = await fetch('relay/ping', { cache: 'no-store' });
      const data = res.ok ? await res.json() : null;
      app.relay = !!(data && data.ok);
    } catch (e) { app.relay = false; }
    return app.relay;
  }

  // 방장 쪽 중계: HostNet과 같은 모양(connected/send/forget/remap/destroy)
  class RelayHostNet {
    constructor(code, cb) {
      this.code = code; this.cb = cb;
      this.bySeat = {}; this.byGid = {};
      this.opened = ''; this.looping = false; this.stopped = false;
      this.out = []; this.flushing = false;
    }
    async start() {
      if (this.stopped || this.opened === this.code) return;
      const code = this.code;
      try {
        if (this.opened) relayPost('relay/host/close', { code: this.opened }).catch(() => {});
        await relayPost('relay/host/open', { code });
        this.opened = code;
        this.bySeat = {}; this.byGid = {};
        this.cb.onOpen();
      } catch (e) {
        console.warn('relay open failed', e);
        setTimeout(() => this.start(), 3000);
        return;
      }
      if (!this.looping) this.loop();
    }
    async loop() {
      this.looping = true;
      let backoff = 500;
      while (!this.stopped) {
        try {
          const r = await relayPost('relay/host/poll', { code: this.opened }, 20000);
          backoff = 500;
          if (r.reopen) { this.opened = ''; await this.start(); continue; }
          (r.ev || []).forEach((ev) => this.onEvent(ev));
        } catch (e) {
          if (this.stopped) break;
          await sleep(backoff);
          backoff = Math.min(backoff * 2, 5000);
        }
      }
      this.looping = false;
    }
    onEvent(ev) {
      if (ev.t === 'leave') {
        const seat = this.byGid[ev.gid];
        delete this.byGid[ev.gid];
        if (seat != null && this.bySeat[seat] === ev.gid) { delete this.bySeat[seat]; this.cb.onDrop(seat); }
        return;
      }
      const m = ev.m;
      if (ev.t !== 'msg' || !m || typeof m !== 'object') return;
      if (m.t === 'hello') {
        const seat = this.cb.onHello(String(m.cid || ''), String(m.name || '').slice(0, 12));
        if (seat < 0) { this.sendGid(ev.gid, { t: 'full' }); return; }
        const oldGid = this.bySeat[seat];
        if (oldGid != null && oldGid !== ev.gid) delete this.byGid[oldGid];
        const oldSeat = this.byGid[ev.gid];
        if (oldSeat != null && oldSeat !== seat) delete this.bySeat[oldSeat];
        this.bySeat[seat] = ev.gid; this.byGid[ev.gid] = seat;
        this.cb.onJoin(seat);
        return;
      }
      const seat = this.byGid[ev.gid];
      if (seat == null) { this.sendGid(ev.gid, { t: 'rehello' }); return; }
      this.cb.onMessage(seat, m);
    }
    connected(seat) { return this.bySeat[seat] != null; }
    send(seat, m) { const gid = this.bySeat[seat]; if (gid != null) this.sendGid(gid, m); }
    sendGid(gid, m) { this.out.push({ gid, m }); if (!this.flushing) this.flush(); }
    // 한 번에 모아 보낸다(화면 갱신 한 번 = 요청 한 번), 순서는 지킨다
    async flush() {
      this.flushing = true;
      await Promise.resolve();
      while (this.out.length && !this.stopped) {
        const batch = this.out.splice(0, this.out.length);
        try { await relayPost('relay/host/send', { code: this.opened, out: batch }); } catch (e) { /* 다시 붙으면 새 화면을 받는다 */ }
      }
      this.flushing = false;
    }
    forget(seat) { const gid = this.bySeat[seat]; if (gid != null) { delete this.bySeat[seat]; delete this.byGid[gid]; } }
    remap(map) {
      const by = {}, bg = {};
      for (const k of Object.keys(this.bySeat)) {
        const nw = map[k], gid = this.bySeat[k];
        if (nw == null) continue;
        by[nw] = gid; bg[gid] = nw;
      }
      this.bySeat = by; this.byGid = bg;
    }
    destroy() { this.stopped = true; if (this.opened) relayPost('relay/host/close', { code: this.opened }).catch(() => {}); }
  }

  // 방장: PeerJS(밖에서)와 중계(같은 와이파이)를 함께 받는다
  class MultiNet {
    constructor(code, cb) {
      const self = this;
      const wrap = (getMe) => ({
        onOpen: () => cb.onOpen(),
        onError: (e) => cb.onError(e),
        onHello: (cid, name) => cb.onHello(cid, name),
        onJoin: (seat) => { self.nets.forEach((n) => { if (n !== getMe()) n.forget(seat); }); cb.onJoin(seat); },
        onMessage: (seat, m) => cb.onMessage(seat, m),
        onDrop: (seat) => { if (!self.nets.some((n) => n !== getMe() && n.connected(seat))) cb.onDrop(seat); },
      });
      this.pnet = new HostNet(code, wrap(() => this.pnet));
      this.rnet = new RelayHostNet(code, wrap(() => this.rnet));
      this.nets = [this.pnet, this.rnet];
      this._code = code;
    }
    get code() { return this._code; }
    set code(v) { this._code = v; this.nets.forEach((n) => { n.code = v; }); }
    get peer() { return this.pnet.peer; }
    start() { this.pnet.start(); this.rnet.start(); }
    connected(seat) { return this.nets.some((n) => n.connected(seat)); }
    send(seat, m) { const n = this.nets.find((x) => x.connected(seat)); if (n) n.send(seat, m); }
    forget(seat) { this.nets.forEach((n) => n.forget(seat)); }
    remap(map) { this.nets.forEach((n) => n.remap(map)); }
    destroy() { this.nets.forEach((n) => n.destroy()); }
  }
  function makeHostNet(code) {
    if (!app.relay) return new HostNet(code, hostCallbacks());
    if (!window.Peer) return new RelayHostNet(code, hostCallbacks());   // 인터넷이 없어도 같은 와이파이는 된다
    return new MultiNet(code, hostCallbacks());
  }

  // 참가자 쪽 중계: GuestNet과 같은 모양(start/send/destroy, onStatus/onMessage)
  class RelayGuestNet {
    constructor(code, cid, name, h) {
      this.code = code; this.cid = cid; this.name = name; this.h = h;
      this.gid = null; this.stopped = false; this.attempts = 0; this.ever = false; this.connected = false;
      this.chain = Promise.resolve();
    }
    start() { this.join(); }
    setStatus(s) { if (!this.stopped) this.h.onStatus(s); }
    async join() {
      while (!this.stopped) {
        this.attempts++;
        try {
          const r = await relayPost('relay/guest/join', { code: this.code });
          this.gid = r.gid;
          this.attempts = 0;
          this.send({ t: 'hello', cid: this.cid, name: this.name });
          this.loop(r.gid);
          return;
        } catch (e) {
          if (this.stopped) return;
          if (e.status === 404 && !this.ever && this.attempts >= 4) { this.stop(); this.h.onStatus('notfound'); return; }
          this.setStatus(this.ever ? 'reconnecting' : 'connecting');
          await sleep(2000);
        }
      }
    }
    async loop(gid) {
      while (!this.stopped && this.gid === gid) {
        try {
          const r = await relayPost('relay/guest/poll', { code: this.code, gid }, 20000);
          if (this.stopped || this.gid !== gid) return;
          if (r.reset) {
            this.gid = null;
            if (this.connected) { this.connected = false; this.setStatus('reconnecting'); }
            this.join();
            return;
          }
          const hostHere = r.host !== false;
          if (hostHere && !this.connected) { this.connected = true; this.ever = true; this.setStatus('connected'); }
          if (!hostHere && this.connected) { this.connected = false; this.setStatus('reconnecting'); }
          for (const m of r.ms || []) {
            if (m.t === 'full') { this.stop(); this.h.onStatus('full'); return; }
            if (m.t === 'rehello') { this.send({ t: 'hello', cid: this.cid, name: this.name }); continue; }
            this.h.onMessage(m);
          }
        } catch (e) {
          if (this.stopped) return;
          if (this.connected) { this.connected = false; this.setStatus('reconnecting'); }
          await sleep(1500);
        }
      }
    }
    // 보내는 순서를 지킨다
    send(m) {
      if (!this.gid || this.stopped) return;
      const gid = this.gid;
      this.chain = this.chain.then(() => relayPost('relay/guest/send', { code: this.code, gid, m })).catch(() => {});
    }
    stop() { this.stopped = true; }
    destroy() { this.stop(); }
  }

  // ───────── 앱 상태 ─────────
  const app = {
    mode: 'lobby',       // lobby | host | guest | solo | referee
    screen: 'lobby',
    host: null,
    net: null,
    netStatus: '',
    msg: null,
    view: null,
    msLeft: 0, recvAt: 0, frozen: false,
    ui: freshUi(''),
    sig: {},
    overlaySig: null,
    dismissed: {},
    needed: false,
    lastTickSec: -1,
    formMode: 'create',
    llm: null, llmChecked: false, relay: false,
    sort: load(K.sort, 'time') === 'score' ? 'score' : 'time',
    seen: {},
    drafts: {},
    bump: {},
  };
  function freshUi(key) { return { key, sel: null, editing: false }; }
  function resetSigs() { app.sig = {}; app.overlaySig = null; }

  function act(m) {
    if (app.mode === 'referee') return;   // 심판 화면은 자리가 없다
    if (app.host) app.host.handle(0, m);
    else if (app.net) app.net.send(m);
  }

  function show(screen) {
    app.screen = screen;
    for (const id of ['lobby', 'room', 'game', 'referee']) $('#' + id).hidden = id !== screen;
    window.scrollTo(0, 0);
  }

  const myName = () => ($('#name').value.trim() || '').slice(0, 12);
  const seatName = (seat) => tr('seat.' + seat);
  // 이름을 비워 둔 사람은 각자 화면의 언어로 봉랍 문양 이름으로 보인다.
  function nameOf(seat, seats) {
    seats = seats || (app.msg && app.msg.seats) || [];
    const s = seats[seat];
    if (s && s.name) return s.name;
    if (app.view && app.view.names && app.view.names[seat]) return app.view.names[seat];
    return seatName(seat) + (s && s.bot ? ' ' + tr('role.bot') : '');
  }
  const nameHtml = (seat) => `<b class="nm" style="color:${pal(seat).dark}">${esc(nameOf(seat))}</b>`;
  const sealImg = (seat, cls) => `<img class="seal ${cls || ''}" src="${sealSrc(seat)}" alt="" draggable="false">`;
  const guesserSeats = (v) => Array.from({ length: v.n }, (_, i) => i).filter((i) => i !== v.hider);

  // ───────── 메시지 받기 ─────────
  function onMessage(m) {
    switch (m.t) {
      case 'lobby':
        app.msg = m;
        app.view = null;
        if (app.screen !== 'room') show('room');
        renderRoom();
        break;
      case 'view':
        onView(m);
        break;
      case 'err':
        toast(tr('err.' + m.code), 'err');
        break;
      case 'emote':
        showBubble(m.from, m.e);
        break;
    }
  }

  function uiKey(v) { return [v.id, v.phase, v.round, v.oi, v.stage].join(':'); }

  function onView(m) {
    const prev = app.view;
    app.msg = m;
    app.view = m.view;
    app.msLeft = m.msLeft || 0;
    app.recvAt = performance.now();
    app.frozen = !!(m.frozen || m.paused);
    const v = m.view;
    if (app.screen !== 'game') { show('game'); resetSigs(); }
    const key = uiKey(v);
    if (app.ui.key !== key) {
      const keepGuess = app.drafts['guess-in'];
      app.ui = freshUi(key);
      app.drafts = {};
      if (prev && prev.phase === 'guess' && v.phase === 'guess') app.drafts['guess-in'] = keepGuess;
    }
    trackScores(prev, v);
    playSounds(prev, v);
    const need = needsMe(v);
    if (need && !app.needed) {
      Sound.turn();
      if (navigator.vibrate && (!navigator.userActivation || navigator.userActivation.hasBeenActive)) navigator.vibrate(40);
    }
    app.needed = need;
    document.title = (need ? '● ' : '') + tr('doc.title');
    render();
    autoFocus(v, prev);
  }

  function trackScores(prev, v) {
    app.bump = {};
    if (!prev || prev.id !== v.id) return;
    v.scores.forEach((s, i) => { if (s > prev.scores[i]) app.bump[i] = s - prev.scores[i]; });
  }

  function playSounds(prev, v) {
    if (!prev || prev.id !== v.id) return;
    if (v.round === prev.round && v.oi === prev.oi && v.board.length > prev.board.length) {
      const nb = v.board[v.board.length - 1];
      if (nb.auto) Sound.reveal();
      else if (nb.s >= v.settings.threshold) Sound.hit();
      else Sound.score(nb.s);
    }
    if (v.phase === 'envelope' && v.envTaken.some((t, i) => t >= 0 && prev.envTaken[i] < 0)) Sound.paper();
    if (prev.phase !== 'result' && v.phase === 'result') {
      const o = v.outcome;
      if (o.solved) { if (o.solvers.includes(v.me)) Sound.win(); else Sound.flip(); }
      else if (v.hider === v.me) Sound.win();
      else Sound.lose();
    }
    if (prev.phase !== 'over' && v.phase === 'over') {
      const mine = v.result.ranking.find((r) => r.seat === v.me);
      if (mine && mine.rank === 1) Sound.win(); else Sound.reveal();
    }
  }

  function needsMe(v) {
    switch (v.phase) {
      case 'envelope': return !v.hasEnv[v.me] || !v.picked[v.me];
      case 'pick': return !v.picked[v.me];
      case 'hint': return v.hider === v.me && !v.pending && !v.closing;
      case 'guess': return v.hider !== v.me && !v.guessIn[v.me] && !v.judging;
      default: return false;
    }
  }

  // 데스크톱에서는 내 차례가 오면 입력칸에 바로 커서를 둔다
  function autoFocus(v, prev) {
    if (!matchMedia('(pointer: fine)').matches) return;
    const a = document.activeElement;
    if (a && /INPUT|TEXTAREA/.test(a.tagName) && a.id !== 'hint-in' && a.id !== 'guess-in') return;
    if (v.phase === 'hint' && v.hider === v.me && !v.pending && !v.closing) { const el = $('#hint-in'); if (el && a !== el) el.focus(); }
    if (v.phase === 'guess' && v.hider !== v.me && !v.guessIn[v.me] && !v.judging && (!prev || prev.phase !== 'guess' || app.ui.editing)) {
      const el = $('#guess-in'); if (el && a !== el) el.focus();
    }
  }

  // 입력 중인 칸이 다시 그려져도 글자와 커서를 지킨다
  function setHtml(id, html) {
    if (app.sig[id] === html) return false;
    app.sig[id] = html;
    const el = $('#' + id);
    const a = document.activeElement;
    let keep = null;
    if (a && el.contains(a) && a.id) keep = { id: a.id, s: a.selectionStart, e: a.selectionEnd };
    el.innerHTML = html;
    if (keep) {
      const n = document.getElementById(keep.id);
      if (n && !n.disabled) { n.focus(); try { n.setSelectionRange(keep.s, keep.e); } catch (e) { /* 무시 */ } }
    }
    return true;
  }

  // ───────── 그리기 ─────────
  function render() {
    if (!app.view || app.screen !== 'game') return;
    renderBar();
    renderPlayers();
    renderPhase();
    renderPanel();
    renderStage();
    renderLog();
    renderOverlay();
    updateTimer();
  }

  function renderBar() {
    const v = app.view, m = app.msg;
    $('#code-chip').textContent = app.mode === 'solo' ? tr('bar.practice') : (m.code || '');
    const net = $('#net');
    if (app.mode === 'solo') { net.textContent = ''; net.className = 'net'; }
    else if (app.mode === 'guest') {
      const ok = app.netStatus === 'connected';
      net.textContent = tr(ok ? 'net.ok' : 'net.re');
      net.className = 'net ' + (ok ? 'ok' : 'bad');
    } else {
      const humans = m.seats.filter((s, i) => i > 0 && s && !s.bot);
      const here = humans.filter((s) => s.here).length;
      net.textContent = humans.length ? tr('net.count', { a: here, b: humans.length }) : '';
      net.className = 'net ' + (humans.length ? (here === humans.length ? 'ok' : 'bad') : '');
    }
    const manual = !!(m.pauses && m.pauses.manual != null);
    const pb = $('#pause-btn');
    pb.classList.toggle('on', manual);
    pb.disabled = v.phase === 'over';
    pb.title = tr(manual ? 'bar.resume' : 'bar.pause');
    pb.setAttribute('aria-label', pb.title);
    $('#mute-btn').classList.toggle('on', !Sound.muted);
    $('#mute-btn').textContent = Sound.muted ? '♪̸' : '♪';
    let hud = '';
    if (v.phase !== 'envelope' && v.phase !== 'over') {
      hud = `<span>${tr('hud.round', { n: v.round })}</span>${v.round === 2 ? `<b class="x2">${tr('hud.x2')}</b>` : ''}`;
      if (v.hider >= 0) hud += `<span>${tr('hud.turn', { a: v.oi + 1, b: v.n })}</span><span>${tr('hud.stage', { k: v.stage })}</span>`;
    }
    setHtml('hud', hud);
  }

  function statusOf(v, i) {
    const s = app.msg.seats[i];
    if (s && !s.here) return { k: 'away', t: tr('st.away') };
    switch (v.phase) {
      case 'envelope': case 'pick':
        return v.picked[i] ? { k: 'ok', t: tr('st.ready') } : { k: 'wait', t: tr('st.choosing') };
      case 'hint': return i === v.hider ? { k: 'hider', t: tr('st.hider') } : null;
      case 'guess':
        if (i === v.hider) return { k: 'hider', t: tr('st.hider') };
        return v.guessIn[i] ? { k: 'ok', t: tr('st.done') } : { k: 'wait', t: tr('st.thinking') };
      case 'result': return i === v.hider ? { k: 'hider', t: tr('st.hider') } : null;
      default: return null;
    }
  }

  function renderPlayers() {
    const v = app.view;
    const html = Array.from({ length: v.n }, (_, i) => {
      const b = statusOf(v, i);
      const bump = app.bump[i];
      return `<li class="pl${i === v.hider ? ' hider' : ''}${i === v.me ? ' me' : ''}${b && b.k === 'away' ? ' away' : ''}" style="${seatVars(i)}" data-seat="${i}">
        ${sealImg(i)}<span class="pl-name">${esc(nameOf(i))}</span>
        <b class="pl-score${bump ? ' bump' : ''}">${v.scores[i]}${bump ? `<i class="plus">+${bump}</i>` : ''}</b>
        ${b ? `<span class="badge ${b.k}">${b.t}</span>` : ''}</li>`;
    }).join('');
    setHtml('players', html);
  }

  function renderPhase() {
    const v = app.view, m = app.msg;
    let label = '';
    switch (v.phase) {
      case 'envelope': label = tr('phase.envelope'); break;
      case 'pick': label = tr('phase.pick'); break;
      case 'hint': label = tr('phase.hint', { k: v.stage }); break;
      case 'guess': label = tr('phase.guess', { k: v.stage }); break;
      case 'result': label = tr('phase.result'); break;
      case 'over': label = tr('phase.over'); break;
    }
    const busy = m.frozen && !m.paused;
    setHtml('phase-label', esc(label) + (busy ? ` <span class="busy-dot" title="${esc(tr('phase.frozen'))}"><i class="spin"></i>${tr('phase.judging')}</span>` : ''));
    $('#phase').classList.toggle('over', v.phase === 'over');
  }

  function updateTimer() {
    const v = app.view, m = app.msg;
    if (!v || app.screen !== 'game') return;
    const total = m.phaseMs || 0;
    const left = total ? (app.frozen ? app.msLeft : Math.max(0, app.msLeft - (performance.now() - app.recvAt))) : 0;
    const sec = Math.ceil(left / 1000);
    const el = $('#timer');
    el.textContent = total ? fmtTime(sec) : '';
    el.classList.toggle('urgent', !!total && sec <= 10 && (v.phase === 'hint' || v.phase === 'guess') && !app.frozen);
    el.classList.toggle('frozen', app.frozen && !!total);
    $('#timebar').style.width = total ? Math.max(0, Math.min(100, (left / total) * 100)) + '%' : '0%';
    if (app.needed && !app.frozen && sec <= 5 && sec > 0 && sec !== app.lastTickSec) { app.lastTickSec = sec; Sound.tick(); }
  }

  // ───────── 오른쪽(모바일은 위) 행동 칸 ─────────
  function renderPanel() {
    setHtml('panel', panelHtml(app.view));
  }
  function panelHtml(v) {
    switch (v.phase) {
      case 'envelope': return envelopePanel(v);
      case 'pick': return pickPanel(v);
      case 'hint': return v.hider === v.me ? hiderHintPanel(v) : watcherHintPanel(v);
      case 'guess': return v.hider === v.me ? hiderGuessPanel(v) : guesserPanel(v);
      case 'result': return resultPanel(v);
      case 'over': return overPanel(v);
    }
    return '';
  }
  const pickedCount = (v) => v.picked.filter(Boolean).length;
  const secretSlip = (w, label, cls) => `<div class="secret-slip ${cls || ''}"><small>${label || tr('secret.label')}</small><b>${esc(w)}</b></div>`;

  function slipPicker(words, usedWord, title, sub) {
    const sel = app.ui.sel;
    return `<h3>${title}</h3><p class="hint">${sub}</p>
      <div class="slips">${words.map((w) => {
        const used = w === usedWord;
        return `<button class="slip${sel === w ? ' sel' : ''}${used ? ' used' : ''}" data-act="sel-word" data-w="${esc(w)}"${used ? ' disabled' : ''}>${esc(w)}${used ? `<small>${tr('pick.used')}</small>` : ''}</button>`;
      }).join('')}</div>
      <button class="btn primary wide" data-act="confirm-pick"${sel ? '' : ' disabled'}>${tr('env.confirm', { w: sel ? esc(sel) : '…' })}</button>`;
  }

  function envelopePanel(v) {
    if (!v.hasEnv[v.me]) return `<h3>${tr('env.title')}</h3><p class="hint">${tr('env.sub')}</p><p class="hint strong">${tr('env.tapHint')}</p>`;
    if (!v.picked[v.me]) return slipPicker(v.myEnv, null, tr('env.pickTitle'), tr('env.pickSub'));
    const sec = v.mySecret[0];
    return `${secretSlip(sec, tr('env.chosen'))}
      <p class="hint">${tr('env.rest')}: ${v.myEnv.filter((w) => w !== sec).map(esc).join(' · ')}</p>
      <p class="wait">${tr('env.waiting', { a: pickedCount(v), b: v.n })}</p>`;
  }

  function pickPanel(v) {
    if (!v.picked[v.me]) return slipPicker(v.myEnv, v.mySecret[0], tr('pick.title'), tr('pick.sub'));
    return `${secretSlip(v.mySecret[1], tr('pick.chosen'))}<p class="wait">${tr('env.waiting', { a: pickedCount(v), b: v.n })}</p>`;
  }

  function pips(v) {
    let s = '';
    for (let i = 0; i < v.settings.maxHints; i++) s += `<i class="${i < v.stageHints ? 'on' : ''}"></i>`;
    return `<span class="pips">${s}</span>`;
  }

  function hiderHintPanel(v) {
    const s = v.settings;
    const busy = !!(v.pending || v.closing);
    let status = '';
    if (v.pending) status = `<p class="judging"><i class="spin"></i>${tr('hint.judging', { w: esc(v.pending.w || '') })}</p>`;
    else if (v.closing) status = `<p class="judging"><i class="spin"></i>${tr('hint.closing')}</p>`;
    return `<div class="you-tag">${tr('hint.you')}</div>
      ${secretSlip(v.secret)}
      <form class="word-form" data-form="hint" autocomplete="off">
        <input id="hint-in" class="word-in" maxlength="24" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="send" placeholder="${esc(tr('hint.ph'))}" value="${esc(app.drafts['hint-in'] || '')}">
        <button class="btn primary" type="submit"${busy || v.closing ? ' disabled' : ''}>${tr('hint.send')}</button>
      </form>
      ${status}
      <div class="meter"><span>${tr('hint.count', { a: v.stageHints, b: s.maxHints, t: s.threshold })}</span>${pips(v)}</div>
      <p class="hint">${tr('hint.help', { t: s.threshold, m: s.maxHints })}</p>`;
  }

  function watcherHintPanel(v) {
    const s = v.settings, name = esc(nameOf(v.hider));
    const status = v.pending ? tr('hint.judgingOther', { name }) : v.closing ? tr('hint.closing') : tr('hint.waitOther', { name });
    return `<div class="watch" style="${seatVars(v.hider)}">${sealImg(v.hider, 'md')}<div><b>${(v.pending || v.closing) ? '<i class="spin"></i>' : ''}${status}</b></div></div>
      <div class="meter"><span>${tr('hint.count', { a: v.stageHints, b: s.maxHints, t: s.threshold })}</span>${pips(v)}</div>
      <p class="hint">${tr('hint.guesserHelp')}</p>`;
  }

  function guessCount(v) {
    const g = guesserSeats(v);
    return { a: g.filter((i) => v.guessIn[i]).length, b: g.length };
  }

  function prevMisses(v) {
    if (!v.stages.length) return '';
    const items = [];
    v.stages.forEach((sg) => guesserSeats(v).forEach((i) => { if (sg.guesses[i]) items.push(`<span style="${seatVars(i)}" class="miss">${esc(sg.guesses[i])}</span>`); }));
    return items.length ? `<p class="hint">${tr('guess.prev')}: ${items.join(' ')}</p>` : '';
  }

  function guesserPanel(v) {
    const title = `<h3>${tr('guess.title', { name: esc(nameOf(v.hider)) })}</h3>`;
    const c = guessCount(v);
    if (v.judging) return `${title}<p class="judging"><i class="spin"></i>${tr('guess.judging')}</p>`;
    const mine = v.myGuess;
    if (mine == null || app.ui.editing) {
      const val = app.drafts['guess-in'] != null ? app.drafts['guess-in'] : (mine || '');
      return `${title}
        <form class="word-form" data-form="guess" autocomplete="off">
          <input id="guess-in" class="word-in" maxlength="24" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="send" placeholder="${esc(tr('guess.ph'))}" value="${esc(val)}">
          <button class="btn primary" type="submit">${tr('guess.send')}</button>
        </form>
        <button class="btn ghost small" data-act="pass">${tr('guess.pass')}</button>
        <p class="wait">${tr('guess.waitAll', c)}</p>${prevMisses(v)}`;
    }
    return `${title}<p class="sent">${mine ? tr('guess.sent', { w: esc(mine) }) : tr('guess.passed')}
      <button class="btn ghost small" data-act="edit-guess">${tr('guess.edit')}</button></p>
      <p class="wait">${tr('guess.waitAll', c)}</p>${prevMisses(v)}`;
  }

  function hiderGuessPanel(v) {
    const c = guessCount(v);
    return `${secretSlip(v.secret)}
      ${v.judging ? `<p class="judging"><i class="spin"></i>${tr('guess.judging')}</p>` : `<p class="wait">${tr('guess.hider', c)}</p>`}`;
  }

  function nextLabel(v) {
    if (!v.outcome.last) return tr('res.nextStage', { k: v.stage + 1 });
    if (v.oi + 1 < v.n) return tr('res.nextTurn');
    if (v.round < SW.ROUNDS) return tr('res.nextRound');
    return tr('res.final');
  }

  function resultPanel(v) {
    const o = v.outcome, m = app.msg;
    const head = o.solved ? tr('res.solved', { names: o.solvers.map(nameHtml).join(', ') }) : tr('res.none');
    const pts = o.pts.map((p, i) => (p ? `<li style="${seatVars(i)}">${sealImg(i, 'xs')}${esc(nameOf(i))} <b>+${p}</b></li>` : '')).join('');
    const humans = m.seats.map((s, i) => (s && !s.bot && s.here ? i : -1)).filter((i) => i >= 0);
    const ready = humans.filter((i) => v.ready[i]).length;
    const mine = !!v.ready[v.me];
    return `<h3 class="res-head">${head}</h3>
      ${pts ? `<ul class="pts">${pts}</ul>` : ''}
      <p class="hint">${nextLabel(v)}</p>
      <button class="btn primary wide" data-act="ready"${mine ? ' disabled' : ''}>${mine ? tr('res.readyCount', { a: ready, b: humans.length }) : tr('res.ready')}</button>`;
  }

  function winnersOf(v) { return v.result.ranking.filter((r) => r.rank === 1).map((r) => r.seat); }

  function overPanel(v) {
    const m = app.msg;
    const w = winnersOf(v);
    const head = w.includes(v.me) && w.length === 1 ? tr('over.win') : w.length > 1 ? tr('over.tie', { names: w.map(nameHtml).join(', ') }) : tr('over.wonBy', { name: nameHtml(w[0]) });
    const humans = m.seats.map((s, i) => (s && !s.bot ? i : -1)).filter((i) => i >= 0);
    const re = humans.filter((i) => m.rematch[i]).length;
    return `<h3 class="res-head">${head}</h3>
      <button class="btn primary wide" data-act="rematch"${m.rematch[v.me] ? ' disabled' : ''}>${re ? tr('over.rematchWait', { a: re, b: humans.length }) : tr('over.rematch')}</button>
      ${m.referee && m.captain === v.me ? `<button class="btn wide" data-act="to-lobby">${tr('over.toLobby')}</button>` : ''}
      <button class="btn ghost wide" data-act="leave">${tr('btn.leave')}</button>`;
  }

  // ───────── 가운데 무대 ─────────
  function renderStage() {
    const v = app.view;
    let html = '';
    switch (v.phase) {
      case 'envelope': html = envelopeStage(v); break;
      case 'pick': html = pickStage(v); break;
      case 'hint': case 'guess': case 'result': html = boardStage(v); break;
      case 'over': html = overStage(v); break;
    }
    if (setHtml('stage', html)) countUp();
  }

  function envelopeStage(v) {
    const can = v.phase === 'envelope' && !v.hasEnv[v.me];
    // 나눠 주는 움직임과 도장 찍는 움직임은 처음 한 번만
    const deal = !app.seen['deal:' + v.id];
    app.seen['deal:' + v.id] = 1;
    const envs = Array.from({ length: v.envCount }, (_, i) => {
      const t = v.envTaken[i], mine = t === v.me;
      const stamp = t >= 0 && !app.seen[`stamp:${v.id}:${i}`];
      if (t >= 0) app.seen[`stamp:${v.id}:${i}`] = 1;
      return `<button class="env${t >= 0 ? ' taken' : ''}${mine ? ' mine' : ''}${can && t < 0 ? ' open' : ''}${deal ? ' deal' : ''}" data-act="env" data-i="${i}"${can && t < 0 ? '' : ' disabled'} style="--i:${i};${t >= 0 ? seatVars(t) : ''}">
        <img class="env-img" src="assets/envelope.webp" alt="">
        ${t >= 0 ? `<img class="env-seal${stamp ? ' stamp' : ''}" src="${sealSrc(t)}" alt="">` : ''}
        <span class="env-no">${i + 1}</span>
        ${t >= 0 ? `<span class="env-who">${mine ? tr('env.yours') : esc(nameOf(t))}</span>` : ''}
      </button>`;
    }).join('');
    return `<div class="stage-head"><div><h2>${tr('env.title')}</h2><p class="hint">${tr('env.sub')}</p></div>
      <span class="chip-light">${tr('env.count', { a: v.hasEnv.filter(Boolean).length, b: v.n })}</span></div>
      <div class="envs">${envs}</div>`;
  }

  function standings(v) {
    const order = Array.from({ length: v.n }, (_, i) => i).sort((a, b) => v.scores[b] - v.scores[a] || a - b);
    return `<ol class="rank-list">${order.map((s) => {
      const rank = 1 + order.filter((o) => v.scores[o] > v.scores[s]).length;
      return `<li style="${seatVars(s)}"><span class="rk r${rank}">${rank}</span>${sealImg(s, 'sm')}<span class="who">${esc(nameOf(s))}</span><b class="tot">${tr('score.pts', { n: v.scores[s] })}</b></li>`;
    }).join('')}</ol>`;
  }

  function pickStage(v) {
    return `<div class="stage-head"><div><h2>${tr('pick.stageTitle')}</h2></div></div>
      <div class="paper sheet">${standings(v)}</div>
      <h3 class="sec-title">${tr('pick.recap')}</h3>
      ${recapHtml(v.turns)}`;
  }

  const level = (s) => (s >= 93 ? 5 : s >= 85 ? 4 : s >= 70 ? 3 : s >= 50 ? 2 : s >= 30 ? 1 : 0);

  // 힌트 보드 (지금 출제 중인 것과 지난 출제 다시 보기에 같이 쓴다)
  function boardRows(o) {
    const { board, stages, curStage, T, sort, live } = o;
    const rows = [];
    let no = 0;
    const numbered = board.map((b) => (b.auto ? Object.assign({ no: '★' }, b) : Object.assign({ no: ++no }, b)));
    const seenKey = (b) => `${o.key}:${b.w}`;
    const row = (b) => {
      const isNew = live && !app.seen[seenKey(b)];
      if (live) app.seen[seenKey(b)] = 1;
      return `<li class="hint-row lv${level(b.s)}${b.auto ? ' auto' : ''}${!b.auto && b.s >= T ? ' hit' : ''}${isNew ? ' new' : ''}" title="${esc(tr('board.lens', { m: b.m, c: b.c, l: b.l }))}">
        <span class="no">${b.no}</span>
        <span class="w">${esc(b.w)}${b.auto ? `<small class="tag">${tr('board.auto')}</small>` : ''}</span>
        <span class="bar"><i style="--w:${b.s}%"></i><b class="thr" style="left:${T}%"></b></span>
        <span class="pct" data-s="${b.s}">${b.s}<small>%</small></span></li>`;
    };
    const divider = (k) => {
      const sg = stages[k - 1];
      if (!sg) return '';
      const items = [];
      sg.guesses.forEach((g, i) => { if (g && !sg.correct[i]) items.push(`<span class="miss" style="${seatVars(i)}" title="${esc(nameOf(i))}">${esc(g)}</span>`); });
      return `<li class="divider"><span>${tr('board.wrong', { k })}</span>${items.join('') || `<em>${tr('board.none')}</em>`}</li>`;
    };
    if (sort === 'score') {
      numbered.slice().sort((a, b) => b.s - a.s).forEach((b) => rows.push(row(b)));
      for (let k = 1; k <= stages.length; k++) if (!stages[k - 1].correct.some(Boolean)) rows.push(divider(k));
    } else {
      let st = 1;
      numbered.forEach((b) => {
        while (b.stage > st) { rows.push(divider(st)); st++; }
        rows.push(row(b));
      });
      while (st < curStage) { rows.push(divider(st)); st++; }
    }
    return rows;
  }

  function boardStage(v) {
    const s = v.settings;
    const rows = boardRows({ board: v.board, stages: v.stages.filter((sg) => v.phase !== 'result' || sg.stage < v.stage), curStage: v.stage, T: s.threshold, sort: app.sort, live: true, key: `${v.id}:${v.round}:${v.oi}` });
    if (v.pending) rows.push(`<li class="hint-row pending"><span class="no">…</span><span class="w">${v.pending.w ? esc(v.pending.w) : '• • •'}</span><span class="bar"><i></i></span><span class="pct"><i class="spin"></i></span></li>`);
    if (v.closing) rows.push(`<li class="hint-row pending auto"><span class="no">★</span><span class="w">${tr('hint.closing')}</span><span class="bar"><i></i></span><span class="pct"><i class="spin"></i></span></li>`);
    if (!rows.length) rows.push(`<li class="empty">${tr('board.empty')}</li>`);
    let why = '';
    if ((v.phase === 'guess' || v.phase === 'result') && v.endWhy) {
      if (v.endWhy === 'hit') {
        const hb = v.board.slice().reverse().find((b) => !b.auto && b.s >= s.threshold);
        why = hb ? tr('why.hit', { w: esc(hb.w), s: hb.s }) : '';
      } else why = tr('why.' + v.endWhy);
    }
    const sortBtns = ['time', 'score'].map((k) => `<button data-act="sort" data-s="${k}" aria-pressed="${app.sort === k}">${tr(k === 'time' ? 'board.sortTime' : 'board.sortScore')}</button>`).join('');
    return `<div class="board-head" style="${seatVars(v.hider)}">${sealImg(v.hider, 'md')}
        <div class="bh-text"><h2>${tr('board.title', { name: esc(nameOf(v.hider)) })}</h2>
        <small>${tr('hud.round', { n: v.round })}${v.round === 2 ? ' · ' + tr('hud.x2') : ''} · ${tr('hud.stage', { k: v.stage })} · ${tr('hint.count', { a: v.stageHints, b: s.maxHints, t: s.threshold })}</small></div>
        <div class="seg mini sort">${sortBtns}</div></div>
      ${v.phase === 'result' ? resultReveal(v) : ''}
      ${why ? `<div class="why why-${v.endWhy}">${why}</div>` : ''}
      <ol class="board paper">${rows.join('')}</ol>`;
  }

  function resultReveal(v) {
    const o = v.outcome, last = v.stages[v.stages.length - 1];
    const cards = guesserSeats(v).map((i, k) => {
      const g = last.guesses[i], ok = last.correct[i];
      return `<div class="gcard ${ok ? 'ok' : 'no'}" style="${seatVars(i)};--d:${k}">${sealImg(i, 'sm')}
        <span class="gname">${esc(nameOf(i))}</span>
        <b class="gword">${g ? esc(g) : `<i>${tr('res.pass')}</i>`}</b>
        <span class="mark">${ok ? '✓' : '✗'}</span>${o.pts[i] ? `<span class="plus">+${o.pts[i]}</span>` : ''}</div>`;
    }).join('');
    const hp = o.pts[v.hider];
    const secret = o.last && v.secret
      ? `<div class="reveal-secret" style="${seatVars(v.hider)}">${sealImg(v.hider, 'sm broken')}<small>${tr('res.secret')}</small><b>${esc(v.secret)}</b>${hp ? `<span class="plus">+${hp}</span>` : ''}</div>`
      : `<div class="reveal-sealed" style="${seatVars(v.hider)}">${sealImg(v.hider, 'sm')}<span>${tr('res.hiderKeeps', { name: esc(nameOf(v.hider)) })}</span>${hp ? `<span class="plus">+${hp}</span>` : ''}</div>`;
    return `<section class="reveal"><div class="gcards">${cards}</div>${secret}</section>`;
  }

  // 새로 들어온 힌트 점수를 0부터 세어 올린다
  function countUp() {
    $$('#stage .hint-row.new .pct').forEach((el) => {
      const s = +el.dataset.s;
      const t0 = performance.now(), dur = 700;
      const step = (t) => {
        const k = Math.min(1, (t - t0) / dur);
        el.firstChild.nodeValue = String(Math.round(s * (1 - Math.pow(1 - k, 3))));
        if (k < 1) requestAnimationFrame(step);
      };
      el.firstChild.nodeValue = '0';
      requestAnimationFrame(step);
    });
  }

  function overStage(v) {
    return `<div class="stage-head"><div><h2>${tr('over.title')}</h2></div></div>
      <div class="paper sheet"><h3>${tr('over.ranking')}</h3>${standings(v)}</div>
      <h3 class="sec-title">${tr('over.recap')}</h3>
      ${recapHtml(v.turns)}`;
  }

  function turnSummary(t) {
    const solvedAt = t.stages.find((sg) => sg.correct.some(Boolean));
    const hp = t.stages.reduce((a, sg) => a + sg.pts[t.hider], 0);
    if (solvedAt) {
      const names = solvedAt.correct.map((c, i) => (c ? nameHtml(i) : '')).filter(Boolean).join(', ');
      return tr('rc.solved', { k: solvedAt.stage, names });
    }
    return tr('rc.unsolved', { p: hp });
  }

  function recapHtml(turns) {
    if (!turns.length) return `<p class="hint">${tr('log.empty')}</p>`;
    return `<ul class="recap">${turns.map((t, idx) => `<li><button class="recap-row" data-act="show-turn" data-i="${idx}" style="${seatVars(t.hider)}">
        <span class="rc-r">${t.round}R</span>${sealImg(t.hider, 'xs')}<span class="rc-who">${esc(nameOf(t.hider))}</span>
        <b class="rc-secret">${esc(t.secret)}</b>
        <span class="rc-out">${turnSummary(t)} · ${tr('rc.hints', { n: t.board.filter((b) => !b.auto).length })}</span></button></li>`).join('')}</ul>`;
  }

  function renderLog() {
    const v = app.view;
    const html = v.turns.length ? v.turns.map((t, idx) => ({ t, idx })).reverse().map(({ t, idx }) =>
      `<li><button class="link-row" data-act="show-turn" data-i="${idx}"><i class="dot" style="${seatVars(t.hider)}"></i>${t.round}R · ${esc(nameOf(t.hider))} · <b>${esc(t.secret)}</b> — ${turnSummary(t)}</button></li>`).join('')
      : `<li class="hint">${tr('log.empty')}</li>`;
    setHtml('log', html);
  }

  function showTurn(idx) {
    const v = app.view; if (!v) return;
    const t = v.turns[idx]; if (!t) return;
    const rows = boardRows({ board: t.board, stages: t.stages, curStage: t.stages.length + 1, T: v.settings.threshold, sort: 'time', live: false, key: 'x' });
    openModal(`<h2 style="${seatVars(t.hider)}">${sealImg(t.hider, 'sm')} ${tr('board.title', { name: esc(nameOf(t.hider)) })} · <span class="secret-inline">${esc(t.secret)}</span></h2>
      <p class="hint">${tr('hud.round', { n: t.round })} · ${turnSummary(t)}</p>
      <ol class="board paper">${rows.join('')}</ol>`, true);
  }

  function showBubble(seat, e) {
    const chip = $(`#players [data-seat="${seat}"]`);
    if (!chip || app.screen !== 'game') return;
    const r = chip.getBoundingClientRect();
    const b = document.createElement('div');
    b.className = 'bubble';
    b.textContent = e === 'ㅋㅋ' ? tr('emote.lol') : e;
    b.style.left = (r.left + r.width / 2) + 'px';
    b.style.top = (r.top + window.scrollY) + 'px';
    $('#bubbles').appendChild(b);
    setTimeout(() => b.remove(), 2400);
  }

  function renderOverlay() {
    const v = app.view, m = app.msg, el = $('#overlay');
    let html = '';
    const missing = v.phase !== 'over' ? m.seats.map((s, i) => (s && !s.bot && !s.here ? i : -1)).filter((i) => i >= 0) : [];
    if (app.mode === 'guest' && app.netStatus !== 'connected') {
      html = `<div class="overlay-card paper"><h2>${tr('ov.lostTitle')}</h2><p>${tr('ov.lostBody')}</p>
        <button class="btn ghost" data-act="leave">${tr('btn.leave')}</button></div>`;
    } else if (missing.length) {
      const names = missing.map(nameHtml).join(', ');
      html = `<div class="overlay-card paper"><h2>${tr('ov.oppTitle')}</h2><p>${tr(m.seats[0] && !m.seats[0].here ? 'ov.hostBody' : 'ov.oppBody', { names, code: esc(m.code) })}</p></div>`;
    } else if (v.phase === 'over' && !app.dismissed[v.id]) {
      const w = winnersOf(v), first = v.result.ranking[0];
      const head = w.includes(v.me) && w.length === 1 ? tr('over.win') : w.length > 1 ? tr('over.tie', { names: w.map(nameHtml).join(', ') }) : tr('over.wonBy', { name: nameHtml(w[0]) });
      html = `<div class="overlay-card paper win" style="${seatVars(first.seat)}">
        <div class="win-seals">${w.map((s) => sealImg(s, 'lg')).join('')}</div>
        <h2>${head}</h2><p>${tr('over.ovBody', { n: first.score })}</p>
        <button class="btn primary" data-act="dismiss-overlay">${tr('btn.viewTable')}</button></div>`;
    } else if (m.paused && m.pauses && m.pauses.manual != null) {
      html = `<div class="overlay-card paper"><h2>${tr('ov.pausedTitle')}</h2><p>${tr('ov.pausedBody', { name: nameHtml(m.pauses.manual) })}</p><button class="btn primary" data-act="pause">${tr('bar.resume')}</button></div>`;
    }
    if (html === app.overlaySig) return;
    app.overlaySig = html;
    el.innerHTML = html;
    el.hidden = !html;
  }

  // ───────── 로비 ─────────
  function renderLlm() {
    const el = $('#llm-status');
    if (!app.llmChecked) { el.innerHTML = tr('llm.checking'); el.className = 'llm-chip'; }
    else if (app.llm) { el.innerHTML = tr('llm.ok', { model: esc(app.llm.model) }); el.className = 'llm-chip ok'; }
    else { el.innerHTML = tr('llm.none'); el.className = 'llm-chip none'; }
    const off = !app.llm;
    $('#create-btn').disabled = off;
    $('#solo-btn').disabled = off;
    $('#resume-btn').disabled = off;
    $('#ref-btn').hidden = off;
    if (off && !$('#settings-form').hidden) $('#settings-form').hidden = true;
  }

  // ───────── 대기실 ─────────
  function settingsSummary(s) {
    return tr('room.summary', { n: s.players, lang: tr('lang.' + s.wordLang), h: s.hintMin, m: s.maxHints, t: s.threshold, g: s.guessMin });
  }
  function shareUrl(code) {
    const base = (app.llm && app.llm.share) || (location.origin + location.pathname);
    return base + '?join=' + code;
  }
  // 진행자가 대기실에서 바꾸는 설정 (인원은 방을 열 때 / 심판 방은 들어온 사람 수)
  function cfgEditor(st) {
    const row = (k, opts, label, fmt) => `<div class="cfg-row"><span>${label}</span><div class="seg mini light">${opts.map((o) =>
      `<button data-act="cfg" data-k="${k}" data-v="${o}" aria-pressed="${String(st[k]) === String(o)}">${fmt(o)}</button>`).join('')}</div></div>`;
    return row('wordLang', SW.OPTIONS.wordLang, tr('set.wordLang'), (o) => tr('lang.' + o))
      + row('hintMin', SW.OPTIONS.hintMin, tr('set.hintMin'), (o) => o + tr('unit.min'))
      + row('maxHints', SW.OPTIONS.maxHints, tr('set.maxHints'), (o) => o + tr('unit.count'))
      + row('threshold', SW.OPTIONS.threshold, tr('set.threshold'), (o) => o + '%')
      + row('guessMin', SW.OPTIONS.guessMin, tr('set.guessMin'), (o) => o + tr('unit.min'));
  }

  function renderRoom() {
    const m = app.msg;
    const isHost = app.mode === 'host';
    const ref = !!(m && m.referee);
    const me = m ? m.me : (isHost ? 0 : -1);
    const lead = !!m && me >= 0 && m.captain === me;
    const code = isHost ? app.host.code : (app.net && app.net.code) || '';
    $('#room-code').textContent = code || '····';
    const showShare = !!code && (isHost || (ref && lead));
    $('#share-box').hidden = !showShare;
    if (showShare) $('#share-link').value = shareUrl(code);
    const localOnly = showShare && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(new URL(shareUrl(code)).hostname);
    $('#local-note').hidden = !localOnly;
    if (localOnly) $('#local-note').innerHTML = tr('room.localNote', { code: esc(code) });
    const seats = m ? m.seats : null;
    const n = m ? m.n : 0;
    const filled = seats ? seats.filter(Boolean).length : 0;
    let status;
    if (isHost) {
      if (app.netStatus === 'opening') status = tr('room.opening');
      else if (app.netStatus === 'waitid') status = tr('room.waitid');
      else if (seats && filled === n) status = tr('room.full');
      else status = tr('room.waiting', { a: filled, b: n });
    } else if (ref && app.netStatus === 'connected' && m) {
      status = lead ? tr('room.refLead', { a: filled }) : tr('room.refWait', { name: m.captain >= 0 ? esc(nameOf(m.captain)) : '…', a: filled });
    } else {
      status = ['connecting', 'connected', 'reconnecting', 'notfound', 'full', 'blocked'].includes(app.netStatus)
        ? tr('room.g.' + app.netStatus) : tr('room.g.default');
    }
    $('#room-status').innerHTML = status;
    // 심판 방은 앉은 자리 + 빈 자리 하나만 보여 준다
    let list = seats ? seats.map((s, i) => ({ s, i })) : [];
    if (ref) {
      const firstEmpty = list.find((x) => !x.s);
      list = list.filter((x) => x.s);
      if (firstEmpty) list.push(firstEmpty);
    }
    const canBots = isHost || lead;
    $('#room-players').innerHTML = list.map(({ s, i }) => {
      const ava = `<span class="room-ava" style="${seatVars(i)}">${sealImg(i)}</span>`;
      if (!s) {
        return `<li class="empty">${ava}<span>${tr('room.empty')}${ref ? '' : ` <small>${seatName(i)}</small>`}</span>${canBots ? `<button class="btn small" data-act="add-bot">${tr('room.addBot')}</button>` : ''}</li>`;
      }
      const role = (ref ? '' : i === 0 ? tr('role.host') : '') || (s.bot ? tr('role.bot') : tr('role.guest'));
      const leadTag = ref && m.captain === i ? ` <b class="lead-tag">${tr('role.captain')}</b>` : '';
      return `<li${s.here === false ? ' class="away"' : ''}>${ava}<span>${esc(s.name || seatName(i) + (s.bot ? ' ' + tr('role.bot') : ''))}${i === me ? ` <small>${tr('room.me')}</small>` : ''}${leadTag}</span>
        <small>${seatName(i)} · ${role}</small>${canBots && s.bot ? `<button class="icon-btn small" data-act="remove-bot" data-seat="${i}" aria-label="${tr('room.removeBot')}">✕</button>` : ''}</li>`;
    }).join('');
    const rs = $('#room-settings');
    if (m && m.settings) {
      const shown = Object.assign({}, m.settings, ref ? { players: filled } : {});
      rs.innerHTML = (lead || isHost) && (ref || isHost)
        ? `<p class="hint">${tr('room.leadNote')}</p>${cfgEditor(m.settings)}`
        : esc(settingsSummary(shown));
    } else rs.innerHTML = '';
    const sb = $('#start-btn');
    sb.hidden = !(isHost || lead);
    sb.disabled = !(seats && (ref ? filled >= 2 : filled === n));
  }

  // ───────── 시작 · 참가 · 연습 · 이어하기 ─────────
  const FORM_KEYS = ['players', 'wordLang', 'hintMin', 'maxHints', 'threshold', 'guessMin'];
  function readSettingsForm() {
    const f = $('#settings-form');
    const val = (n) => (f.querySelector(`input[name="${n}"]:checked`) || {}).value;
    const o = {};
    for (const k of FORM_KEYS) o[k] = k === 'wordLang' ? val(k) : +val(k);
    return o;
  }
  function writeSettingsForm(saved) {
    if (!saved) return;
    const f = $('#settings-form');
    const set = (n, v) => { const el = f.querySelector(`input[name="${n}"][value="${v}"]`); if (el) el.checked = true; };
    for (const k of FORM_KEYS) if (saved[k] != null) set(k, saved[k]);
  }

  function hostCallbacks() {
    return {
      onOpen: () => { app.netStatus = 'open'; if (app.host) app.host.push(); if (app.screen === 'room') renderRoom(); if (app.screen === 'referee') renderReferee(); },
      onHello: (cid, name) => (app.host ? app.host.onHello(cid, name) : -1),
      onJoin: (seat) => {
        const h = app.host; if (!h) return;
        h.onJoin(seat);
        toast(tr('toast.joined', { name: (h.seats[seat] && h.seats[seat].name) || seatName(seat) }));
      },
      onMessage: (seat, m) => { if (app.host) app.host.handle(seat, m); },
      onDrop: (seat) => {
        const h = app.host; if (!h) return;
        const nm = (h.seats[seat] && h.seats[seat].name) || seatName(seat);
        h.onDrop(seat);
        toast(tr('toast.left', { name: nm }), 'err');
      },
      onError: (err) => {
        if (err.type === 'unavailable-id') {
          // 이어 여는 방·심판 방은 같은 코드를 지킨다(예전 연결이 정리될 때까지 기다림)
          if (app.host && (app.host.state || app.host.referee)) {
            app.netStatus = 'waitid';
            if (app.screen === 'room') renderRoom();
            if (app.screen === 'referee') renderReferee();
            setTimeout(() => { if (app.net) app.net.start(); }, 3000);
          } else {
            const code = makeCode();
            app.host.code = code; app.net.code = code;
            app.net.start();
            renderRoom();
          }
        } else if (err.type === 'browser-incompatible') {
          toast(tr('toast.noRTC'), 'err');
        } else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) {
          toast(tr('toast.signal'), 'err');
          setTimeout(() => { if (app.net && app.net.peer && app.net.peer.destroyed) app.net.start(); }, 4000);
        } else {
          console.warn('peer error', err.type, err);
        }
      },
    };
  }

  function startHosting(settings) {
    if (!app.llm) { toast(tr('toast.noLlm'), 'err'); return; }
    if (!window.Peer && !app.relay) { toast(tr('toast.noPeer'), 'err'); return; }
    teardown();
    app.mode = 'host';
    const code = makeCode();
    const net = makeHostNet(code);
    app.net = net;
    app.host = new GameHost({ code, settings, myName: myName(), net, onLocal: onMessage, persist: true });
    app.netStatus = 'opening';
    show('room');
    app.host.push();
    net.start();
  }

  function resumeHosting() {
    const data = load(K.host, null);
    if (!data || !data.state) return;
    if (!app.llm) { toast(tr('toast.noLlm'), 'err'); return; }
    if (!window.Peer && !app.relay) { toast(tr('toast.noPeer'), 'err'); return; }
    teardown();
    app.mode = 'host';
    const net = makeHostNet(data.code);
    app.net = net;
    app.host = GameHost.fromSave(data, { net, onLocal: onMessage, persist: true });
    if (!app.host.seats[0].name && myName()) app.host.seats[0].name = myName();
    app.netStatus = 'opening';
    app.host.push();
    net.start();
  }

  function startSolo(settings) {
    if (!app.llm) { toast(tr('toast.noLlm'), 'err'); return; }
    teardown();
    app.mode = 'solo';
    app.host = new GameHost({ code: '', settings, myName: myName(), net: null, onLocal: onMessage, persist: false });
    for (let i = 1; i < app.host.n; i++) {
      app.host.seats[i] = { name: '', cid: 'bot' + i, bot: true };
      app.host.bots[i] = new BotSeat(app.host, i);
    }
    app.host.startGame();
  }

  // ───────── 심판 모드: 이 맥은 판정만, 사람은 모두 폰으로 ─────────
  function startReferee(settings) {
    if (!app.llm) { toast(tr('toast.noLlm'), 'err'); return; }
    if (!window.Peer && !app.relay) { toast(tr('toast.noPeer'), 'err'); return; }
    teardown();
    app.mode = 'referee';
    let code = load(K.refCode, null);
    if (!/^[A-Z0-9]{4}$/.test(code || '')) { code = makeCode(); save(K.refCode, code); }
    const net = makeHostNet(code);
    app.net = net;
    const data = load(K.ref, null);
    const o = { net, onLocal: onRefMessage, persist: true, referee: true, saveKey: K.ref };
    if (data && data.state && data.state.phase !== 'over' && data.code === code && Date.now() - data.savedAt < 24 * 3600 * 1000) {
      app.host = GameHost.fromSave(data, o);
    } else {
      app.host = new GameHost(Object.assign({ code, settings: settings || load(K.refSettings, null) || load(K.settings, null) }, o));
    }
    app.netStatus = 'opening';
    history.replaceState(null, '', location.pathname + '?referee');
    show('referee');
    app.host.push();
    net.start();
    app.refPoll = every(20000, () => { if (app.mode === 'referee') checkLlm(); });
  }

  function onRefMessage(m) {
    if (m.t !== 'ref') return;
    app.msg = m;
    if (app.screen === 'referee') renderReferee();
  }

  function renderReferee() {
    const m = app.msg;
    if (!m || m.t !== 'ref') return;
    const code = m.code;
    const link = shareUrl(code);
    const localOnly = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(new URL(link).hostname);
    const nameAt = (i) => (m.seats[i] && m.seats[i].name) || seatName(i) + (m.seats[i] && m.seats[i].bot ? ' ' + tr('role.bot') : '');
    const g = m.game;
    let status;
    if (app.netStatus === 'opening') status = tr('room.opening');
    else if (app.netStatus === 'waitid') status = tr('room.waitid');
    else if (!g) status = tr('ref.lobby', { a: m.seats.filter(Boolean).length });
    else if (g.phase === 'over') status = tr('ref.over');
    else {
      const ph = g.phase === 'hint' ? tr('phase.hint', { k: g.stage }) : g.phase === 'guess' ? tr('phase.guess', { k: g.stage })
        : g.phase === 'result' ? tr('phase.result') : g.phase === 'pick' ? tr('phase.pick') : tr('phase.envelope');
      status = g.hider >= 0
        ? tr('ref.playing', { r: g.round, a: g.oi + 1, b: m.n, ph: esc(ph), name: esc(nameAt(g.hider)) })
        : `${tr('hud.round', { n: g.round })} · ${esc(ph)}`;
      if (m.paused) status += ` · <b>${tr('ref.paused')}</b>`;
      if (m.busy) status += ` · <i class="spin"></i>${tr('phase.judging')}`;
    }
    const rows = m.seats.map((s, i) => (s ? `<li style="${seatVars(i)}"${s.here ? '' : ' class="away"'}>${sealImg(i, 'sm')}
        <span class="who">${esc(nameAt(i))}${m.captain === i ? ` <b class="lead-tag">${tr('role.captain')}</b>` : ''}</span>
        <small>${s.bot ? tr('role.bot') : s.here ? tr('net.ok') : tr('st.away')}</small>
        ${g ? `<b class="tot">${tr('score.pts', { n: g.scores[i] })}</b>` : ''}</li>` : '')).join('');
    const ai = app.llm ? tr('ref.ai', { model: esc(app.llm.model), calls: app.llm.calls, max: app.llm.max }) : '';
    $('#ref-body').innerHTML = `
      <div class="room-code">${esc(code)}</div>
      <div class="share"><input id="ref-link" readonly value="${esc(link)}"><button class="btn" data-act="copy-ref">${tr('room.copy')}</button></div>
      ${localOnly ? `<p class="hint">${tr('ref.localNote')}</p>` : ''}
      <p class="room-status">${status}</p>
      ${rows ? `<ul class="rank-list ref-list">${rows}</ul>` : `<p class="hint">${tr('ref.none')}</p>`}
      <p class="hint">${tr('ref.howto')}</p>
      <p class="hint">${tr('ref.keep')}</p>
      <p class="hint small">${ai}</p>`;
  }

  function startJoining(code) {
    app.relayReady.then(() => startJoiningNow(code));
  }
  function startJoiningNow(code) {
    if (!app.relay && !window.Peer) { toast(tr('toast.noPeer'), 'err'); return; }
    teardown();
    app.mode = 'guest';
    const map = load(K.client, {});
    const cid = map[code] || rid();
    map[code] = cid;
    save(K.client, map);
    history.replaceState(null, '', location.pathname + '?join=' + code);
    app.netStatus = 'connecting';
    app.msg = null;
    const NetClass = app.relay ? RelayGuestNet : GuestNet;   // 맥에서 받은 화면이면 맥을 거쳐서
    const net = new NetClass(code, cid, myName(), {
      onMessage,
      onStatus: (s) => {
        const was = app.netStatus;
        app.netStatus = s;
        if (s === 'connected' && was === 'reconnecting') toast(tr('toast.reconnected'));
        if (app.screen === 'room') renderRoom();
        else if (app.screen === 'game') { app.overlaySig = null; render(); }
      },
    });
    app.net = net;
    show('room');
    renderRoom();
    net.start();
  }

  function teardown() {
    if (app.refPoll) { app.refPoll(); app.refPoll = null; }
    if (app.host) { app.host.destroy(); app.host = null; }
    if (app.net) { app.net.destroy(); app.net = null; }
    app.msg = null; app.view = null; app.netStatus = '';
    resetSigs();
    app.needed = false;
    app.drafts = {};
    document.title = tr('doc.title');
  }

  function leave() {
    const v = app.view;
    const inGame = v && v.phase !== 'over' && app.mode !== 'solo';
    if (inGame && !confirm(tr(app.mode === 'host' ? 'confirm.leaveHost' : 'confirm.leaveGuest'))) return;
    if (app.mode === 'host' && (!v || v.phase === 'over')) localStorage.removeItem(K.host);
    if (app.mode === 'referee') {
      const g = app.host && app.host.state;
      if (g && g.phase !== 'over' && !confirm(tr('confirm.leaveRef'))) return;
      if (!g || g.phase === 'over') localStorage.removeItem(K.ref);
    }
    teardown();
    app.mode = 'lobby';
    history.replaceState(null, '', location.pathname);
    show('lobby');
    refreshResume();
    hideForms();
  }

  function refreshResume() {
    const data = load(K.host, null);
    const ok = data && data.state && data.state.phase !== 'over' && Date.now() - data.savedAt < 24 * 3600 * 1000;
    $('#resume-card').hidden = !ok;
    if (ok) {
      $('#resume-code').textContent = data.code;
      const names = data.seats.map((s, i) => (s && s.name) || seatName(i)).join(', ');
      const at = tr('hud.round', { n: data.state.round });
      $('#resume-meta').textContent = tr('resume.meta', { names, at, t: fmtDate(data.savedAt) });
    }
  }

  function setSettingsLabels() {
    const k = app.formMode === 'solo' ? 'Solo' : app.formMode === 'referee' ? 'Ref' : 'Room';
    $('#settings-title').textContent = tr('set.title' + k);
    $('#settings-submit').textContent = tr('set.submit' + k);
    $('#settings-note').textContent = tr('set.note' + k);
    $('#players-field').hidden = app.formMode === 'referee';
  }

  function setLang(l) {
    window.I18N.set(l);
    closeModal();
    setSettingsLabels();
    refreshResume();
    renderLlm();
    resetSigs();
    if (app.screen === 'room') renderRoom();
    if (app.screen === 'referee') renderReferee();
    if (app.screen === 'game' && app.view) {
      render();
      document.title = (app.needed ? '● ' : '') + tr('doc.title');
    }
  }

  function hideForms() { $('#settings-form').hidden = true; $('#join-form').hidden = true; }
  function showSettings(mode) {
    if (!app.llm) { toast(tr('toast.noLlm'), 'err'); return; }
    app.formMode = mode;
    $('#join-form').hidden = true;
    $('#settings-form').hidden = false;
    setSettingsLabels();
    $('#settings-form').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // ───────── 모달 ─────────
  function openModal(html, wide) {
    $('#modal-body').innerHTML = html;
    $('#modal').hidden = false;
    $('#modal .modal-box').classList.toggle('wide', !!wide);
  }
  function closeModal() { $('#modal').hidden = true; $('#modal-body').innerHTML = ''; }

  // ───────── 이벤트 ─────────
  function sendHint() {
    const v = app.view;
    if (!v || v.phase !== 'hint' || v.hider !== v.me) return;
    if (v.pending || v.closing) { toast(tr('err.busy'), 'err'); return; }
    const inp = $('#hint-in');
    const w = SW.cleanWord(inp ? inp.value : '');
    if (!w) { toast(tr('err.empty'), 'err'); return; }
    if (SW.norm(w) === SW.norm(v.secret)) { toast(tr('err.same'), 'err'); return; }
    if (SW.containsSecret(w, v.secret)) { toast(tr('err.contains'), 'err'); return; }
    if (v.board.some((b) => SW.norm(b.w) === SW.norm(w))) { toast(tr('err.dup'), 'err'); return; }
    // 한글 입력기에서 Enter가 두 번 들어오는 경우를 막는다
    const now = Date.now();
    if (app.lastSend && app.lastSend.w === w && now - app.lastSend.t < 1500) return;
    app.lastSend = { w, t: now };
    app.drafts['hint-in'] = '';
    if (inp) inp.value = '';
    act({ t: 'hint', w });
    setTimeout(() => { const el = $('#hint-in'); if (el && SW.cleanWord(el.value) === w) { el.value = ''; app.drafts['hint-in'] = ''; } }, 30);
  }
  function sendGuess(pass) {
    const v = app.view;
    if (!v || v.phase !== 'guess' || v.hider === v.me || v.judging) return;
    const inp = $('#guess-in');
    const w = pass ? '' : SW.cleanWord(inp ? inp.value : '');
    if (!pass && !w) { toast(tr('err.empty'), 'err'); return; }
    const now = Date.now();
    if (app.lastSend && app.lastSend.w === '?' + w && now - app.lastSend.t < 1500) return;
    app.lastSend = { w: '?' + w, t: now };
    app.ui.editing = false;
    app.drafts['guess-in'] = w;
    act({ t: 'guess', w });
  }

  const handlers = {
    'lang': (b) => setLang(b.dataset.lang),
    'lang-flip': () => { $('#menu').hidden = true; setLang(window.I18N.lang === 'ko' ? 'en' : 'ko'); },
    'show-create': () => showSettings('create'),
    'show-solo': () => showSettings('solo'),
    'show-referee': () => showSettings('referee'),
    'show-join': () => { $('#settings-form').hidden = true; $('#join-form').hidden = false; $('#join-code').focus(); },
    'hide-forms': hideForms,
    'resume': () => { save(K.name, myName()); resumeHosting(); },
    'discard-resume': () => { if (confirm(tr('confirm.discard'))) { localStorage.removeItem(K.host); refreshResume(); } },
    'rules': () => { $('#menu').hidden = true; openModal(tr('rules')); },
    'close-modal': closeModal,
    'copy-link': async (b) => {
      const url = $('#share-link').value;
      if (navigator.share && matchMedia('(pointer: coarse)').matches) {
        try { await navigator.share({ title: tr('doc.title'), text: tr('share.text', { code: $('#room-code').textContent }), url }); return; } catch (e) { /* 취소 */ }
      }
      let ok = false;
      try { await navigator.clipboard.writeText(url); ok = true; } catch (e) {
        const inp = $('#share-link'); inp.select();
        try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      }
      toast(tr(ok ? 'toast.copied' : 'toast.copyFail'));
      b.blur();
    },
    'add-bot': () => act({ t: 'addBot' }),
    'remove-bot': (b) => act({ t: 'removeBot', seat: +b.dataset.seat }),
    'start': () => act({ t: 'start' }),
    'cfg': (b) => act({ t: 'cfg', k: b.dataset.k, v: b.dataset.v }),
    'to-lobby': () => act({ t: 'toLobby' }),
    'copy-ref': async (b) => {
      const url = $('#ref-link').value;
      let ok = false;
      try { await navigator.clipboard.writeText(url); ok = true; } catch (e) { $('#ref-link').select(); try { ok = document.execCommand('copy'); } catch (e2) { ok = false; } }
      toast(tr(ok ? 'toast.copied' : 'toast.copyFail'));
      b.blur();
    },
    'leave': () => { $('#menu').hidden = true; closeModal(); leave(); },
    'menu': () => { $('#menu').hidden = !$('#menu').hidden; },
    'pause': () => {
      const m = app.msg; if (!m || !app.view || app.view.phase === 'over') return;
      act({ t: 'pause', on: !(m.pauses && m.pauses.manual != null) });
    },
    'mute': () => { Sound.muted = !Sound.muted; save(K.mute, Sound.muted); if (!Sound.muted) Sound.turn(); if (app.view) renderBar(); },
    'env': (b) => act({ t: 'env', i: +b.dataset.i }),
    'sel-word': (b) => { app.ui.sel = b.dataset.w; renderPanel(); },
    'confirm-pick': () => { if (app.ui.sel) act({ t: 'pick', w: app.ui.sel }); },
    'pass': () => sendGuess(true),
    'edit-guess': () => { app.ui.editing = true; renderPanel(); const el = $('#guess-in'); if (el) { el.focus(); el.select(); } },
    'ready': () => act({ t: 'ready' }),
    'sort': (b) => { app.sort = b.dataset.s === 'score' ? 'score' : 'time'; save(K.sort, app.sort); renderStage(); },
    'show-turn': (b) => showTurn(+b.dataset.i),
    'emote': (b) => { const e = b.dataset.e; act({ t: 'emote', e }); if (app.view) showBubble(app.view.me, e); },
    'rematch': () => act({ t: 'rematch' }),
    'dismiss-overlay': () => { if (app.view) { app.dismissed[app.view.id] = true; renderOverlay(); } },
  };

  document.addEventListener('click', (e) => {
    const menuOpen = !$('#menu').hidden;
    if (menuOpen && !e.target.closest('.menu-wrap')) $('#menu').hidden = true;
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const fn = handlers[b.dataset.act];
    if (fn) { e.preventDefault(); fn(b, e); }
  });
  document.addEventListener('submit', (e) => {
    const f = e.target.closest('form[data-form]');
    if (!f) return;
    e.preventDefault();
    if (f.dataset.form === 'hint') sendHint();
    else if (f.dataset.form === 'guess') sendGuess(false);
  });
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!$('#modal').hidden) closeModal();
      $('#menu').hidden = true;
    }
  });
  document.addEventListener('input', (e) => {
    const t = e.target;
    if (t.id === 'join-code') t.value = t.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
    if (t.id === 'hint-in' || t.id === 'guess-in') app.drafts[t.id] = t.value;
  });

  $('#settings-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const settings = readSettingsForm();
    save(K.settings, settings);
    save(K.name, myName());
    if (app.formMode === 'solo') startSolo(settings);
    else if (app.formMode === 'referee') { save(K.refSettings, settings); startReferee(settings); }
    else startHosting(settings);
  });
  $('#join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = $('#join-code').value.trim().toUpperCase();
    if (!/^[A-Z0-9]{4}$/.test(code)) { toast(tr('toast.code4'), 'err'); $('#join-code').focus(); return; }
    save(K.name, myName());
    startJoining(code);
  });
  $('#name').addEventListener('change', () => save(K.name, myName()));
  document.addEventListener('pointerdown', () => { if (!Sound.muted) Sound.ac(); }, { once: true });

  setInterval(updateTimer, 200);

  // ───────── 처음 열었을 때 ─────────
  window.I18N.applyStatic();
  setSettingsLabels();
  $('#name').value = load(K.name, '') || '';
  writeSettingsForm(load(K.settings, null));
  refreshResume();
  renderLlm();
  app.relayReady = checkRelay();
  const wantRef = new URLSearchParams(location.search).has('referee');
  Promise.all([checkLlm(), app.relayReady]).then(() => { if (wantRef && app.llm && app.mode === 'lobby') startReferee(null); });
  const joinParam = (new URLSearchParams(location.search).get('join') || '').toUpperCase();
  if (/^[A-Z0-9]{4}$/.test(joinParam)) {
    $('#join-code').value = joinParam;
    $('#join-form').hidden = false;
    if (myName()) startJoining(joinParam);
    else { $('#name').focus(); toast(tr('toast.enterName')); }
  }

  // 테스트·디버깅용
  window.__sw = { app, GameHost, BotSeat };
})();
