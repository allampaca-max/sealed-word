/* 봉인 단어 — 게임 진행자(GameHost)와 봇 자리(BotSeat). DOM 없음.
 *
 * 같은 코드를 두 곳에서 쓴다.
 *  - 브라우저: 맥에서 server.py로 연 방장·심판 화면 (app.js가 create()로 만든다)
 *  - 클라우드 서버: cloud/server.js가 방마다 하나씩 돌린다 (모두가 참가자로 붙는 심판 방)
 *
 * create(env)에 넘기는 것
 *   SW       규칙 엔진 (engine.js)
 *   BANK     봉투 단어 (words.js)
 *   api      (path, body) => Promise<결과>   path: 'api/score' | 'api/top' | 'api/match' | 'api/bot'
 *            실패하면 throw. 한도 초과면 err.code = 'limit'
 *   addTick  (f) => 해제 함수                250ms 안팎 간격으로 f를 부른다
 *   save     (key, value)                    persist 켠 진행자의 저장 (없어도 됨)
 */
(function (root) {
  'use strict';

  const EMOTES = ['👍', '😏', '😱', '🤔', '🔥', 'ㅋㅋ'];
  const REF_SEATS = 7;   // 심판 방 대기실의 자리 수 (시작할 때 들어온 사람 수로 줄인다)
  const PHASE_MS = { envelope: 90000, pick: 60000, result: 25000 };
  const rand = (a, b) => a + Math.random() * (b - a);

  function create(env) {
    const SW = env.SW;
    const BANK = env.BANK;
    const api = env.api;
    const save = env.save || (() => {});

    function randomBankWord(lang, usedNorms, secret) {
      const li = lang === 'en' ? 1 : 0;
      const opts = BANK.map((p) => p[li]).filter((w) => !usedNorms.has(SW.norm(w)) && SW.norm(w) !== SW.norm(secret));
      return opts[Math.floor(Math.random() * opts.length)];
    }

    // ───────── 게임 진행자: 방장 브라우저(맥) 또는 클라우드 서버에서 돈다 ─────────
    // seats[i] = null(빈 자리) | { name, cid, bot }
    // referee: 이 브라우저는 판정만 하고 자리를 차지하지 않는다. 사람은 모두 참가자로 들어오고,
    //          가장 앞 자리의 연결된 사람이 '진행자'(설정·봇·시작·대기실로)를 맡는다.
    class GameHost {
      constructor(o) {
        this.code = o.code || '';
        this.referee = !!o.referee;
        this.saveKey = o.saveKey || 'sw.host';
        this.settings = SW.cleanSettings(o.settings);
        this.n = this.referee ? REF_SEATS : this.settings.players;
        this.seats = new Array(this.n).fill(null);
        if (!this.referee) this.seats[0] = { name: o.myName || '', cid: 'host', bot: false };
        this.net = o.net || null;      // { send(seat, msg), connected(seat) }
        this.onLocal = o.onLocal || (() => {});
        this.onSettings = o.onSettings || null;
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
        this.untick = env.addTick(() => this.tick());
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
              if (st || !lead || !Object.prototype.hasOwnProperty.call(SW.OPTIONS, m.k) || m.k === 'players') return;
              this.settings = SW.cleanSettings(Object.assign({}, this.settings, { [m.k]: m.v }));
              if (this.onSettings) this.onSettings(this.settings);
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

    // ───────── 봇 자리: 진행자와 같은 곳에서 돌고, 힌트·답은 AI에게 묻는다 ─────────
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

    return { GameHost, BotSeat };
  }

  root.SWHost = { create, EMOTES, REF_SEATS, PHASE_MS };
})(typeof window !== 'undefined' ? window : this);
