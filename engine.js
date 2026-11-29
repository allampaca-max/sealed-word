/* 봉인 단어 — 규칙 엔진. DOM·네트워크·LLM 없음.
 *
 * 흐름
 *   envelope : 봉투 하나를 고르고(1라운드), 그 안의 5단어 중 비밀 단어 하나를 고른다.
 *   pick     : 2라운드 시작 전, 봉투에 남은 4단어 중 하나를 고른다.
 *   hint     : 출제자가 힌트(명사)를 하나씩 낸다 → 방장이 LLM으로 유사도를 받아 applyScore.
 *              기준 이상이면 곧바로 끝, 개수를 다 쓰거나 시간이 끝나면 '가장 가까운 말'을 자동 공개(applyTop).
 *   guess    : 출제자를 뺀 모두가 답을 하나씩 적고, 모두 내거나 시간이 끝나면 방장이 판정(applyJudge).
 *   result   : 맞힌 사람 +1(2라운드 +2). 아무도 못 맞히면 출제자가 1·2·3차에 따라 +1·+2·+3(2라운드 두 배)하고 다음 차로.
 *              누가 맞히거나 3차가 끝나면 다음 출제자. 모두 한 번씩 내면 다음 라운드, 2라운드가 끝나면 over.
 *
 * LLM 결과는 방장(app.js)이 비동기로 받아서 apply* 함수로 넣는다. 그동안 pending/closing/judging이 켜져 있다.
 */
(function (root) {
  'use strict';

  const COLORS = ['crimson', 'navy', 'forest', 'mustard', 'plum', 'teal', 'copper'];
  const OPTIONS = {
    players: [2, 3, 4, 5, 6, 7],
    hintMin: [5, 10, 15],
    maxHints: [5, 10],
    threshold: [80, 85, 90, 95],
    guessMin: [1, 3, 5],
    wordLang: ['ko', 'en'],
  };
  const DEFAULTS = { players: 4, hintMin: 10, maxHints: 10, threshold: 95, guessMin: 3, wordLang: 'ko' };
  const ROUNDS = 2, STAGES = 3, ENV_EXTRA = 2, ENV_SIZE = 5, MAX_WORD = 24;

  class RuleError extends Error {
    constructor(code) { super(code); this.code = code; this.name = 'RuleError'; }
  }
  const fail = (code) => { throw new RuleError(code); };

  function cleanSettings(o) {
    o = o || {};
    const s = {};
    for (const k of Object.keys(OPTIONS)) {
      const v = typeof DEFAULTS[k] === 'number' ? +o[k] : o[k];
      s[k] = OPTIONS[k].includes(v) ? v : DEFAULTS[k];
    }
    return s;
  }

  // 비교용 정규화 (server.py의 norm과 같게)
  function norm(w) {
    let s = String(w == null ? '' : w);
    if (s.normalize) s = s.normalize('NFC');
    s = s.trim().toLowerCase().replace(/\s+/g, '');
    return s.replace(/^[.,!?;:'"`~()[\]{}<>·…\-_]+|[.,!?;:'"`~()[\]{}<>·…\-_]+$/g, '');
  }
  function cleanWord(w) {
    let s = String(w == null ? '' : w);
    if (s.normalize) s = s.normalize('NFC');
    return s.replace(/[\u0000-\u001f]/g, '').trim().replace(/\s+/g, ' ');
  }
  const charLen = (s) => Array.from(s).length;
  // 비밀 단어와 그 번역(단어 은행의 짝)
  const secretForms = (st) => [st.cur.secret, st.alt && st.alt[st.cur.secret]].filter(Boolean);
  // 같은 말로 치는 것: 정규화해서 같거나, 영어 복수형
  function sameWord(g, w) {
    const a = norm(g), b = norm(w);
    if (!a || !b) return false;
    if (a === b) return true;
    if (/^[a-z-]+$/.test(b)) return a === b + 's' || a === b + 'es' || (b.endsWith('y') && a === b.slice(0, -1) + 'ies');
    return false;
  }
  // '사다리' 비밀에 '사다리차'처럼 비밀이 통째로 들어간 말 (한글 2자·영문 4자 이상일 때만 본다)
  function containsSecret(word, secret) {
    const a = norm(word), b = norm(secret);
    if (!b || a === b) return false;
    const long = /[\uac00-\ud7a3]/.test(b) ? charLen(b) >= 2 : b.length >= 4;
    return long && a.indexOf(b) >= 0;
  }

  function shuffle(a, rng) {
    rng = rng || Math.random;
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  const seatsOf = (st) => Array.from({ length: st.n }, (_, i) => i);
  const guessers = (st) => seatsOf(st).filter((s) => s !== st.hider);
  const secretNow = (st, seat) => st.secret[seat][st.round - 1];

  function newGame(settings, bank, rng) {
    rng = rng || Math.random;
    const s = cleanSettings(settings);
    const n = s.players;
    const li = s.wordLang === 'en' ? 1 : 0;
    const need = (n + ENV_EXTRA) * ENV_SIZE;
    if (!bank || bank.length < need) throw new Error('word bank too small');
    const pool = shuffle(bank.map((_, i) => i), rng);
    const envs = [], alt = {};
    for (let e = 0; e < n + ENV_EXTRA; e++) {
      const idx = pool.slice(e * ENV_SIZE, (e + 1) * ENV_SIZE);
      envs.push(idx.map((i) => bank[i][li]));
      idx.forEach((i) => { alt[bank[i][li]] = bank[i][1 - li]; }); // 다른 언어로 옮긴 말 (정답·힌트 판정용)
    }
    return {
      id: Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4),
      settings: s, n, names: new Array(n).fill(''),
      phase: 'envelope', round: 1,
      envs, alt, envTaken: new Array(envs.length).fill(-1), envOf: new Array(n).fill(-1),
      secret: Array.from({ length: n }, () => [null, null]),
      order: [], oi: 0, hider: -1, stage: 0,
      board: [], stageHints: 0, pending: null, closing: null, endWhy: null,
      guesses: new Array(n).fill(null), judging: false, outcome: null,
      cur: null, turns: [],
      scores: new Array(n).fill(0),
      ready: [], logNo: 0, result: null,
    };
  }

  // ───────── 봉투 · 비밀 단어 ─────────
  function applyEnvelope(st, seat, idx, rng) {
    if (st.phase !== 'envelope') fail('phase');
    if (st.envOf[seat] >= 0) fail('done');
    idx = +idx;
    if (!(idx >= 0 && idx < st.envs.length) || st.envTaken[idx] >= 0) fail('taken');
    st.envTaken[idx] = seat;
    st.envOf[seat] = idx;
    st.logNo++;
    maybeStartRound(st, rng);
  }

  function applyPick(st, seat, word, rng) {
    if (st.phase !== 'envelope' && st.phase !== 'pick') fail('phase');
    const e = st.envOf[seat];
    if (e < 0) fail('noEnv');
    if (secretNow(st, seat) != null) fail('done');
    const w = st.envs[e].find((x) => x === word);
    if (w == null) fail('notInEnv');
    if (st.round === 2 && st.secret[seat][0] === w) fail('used');
    st.secret[seat][st.round - 1] = w;
    st.logNo++;
    maybeStartRound(st, rng);
  }

  // 시간 끝: 봉투·단어를 아직 안 고른 사람은 무작위로
  function autoSetup(st, rng) {
    rng = rng || Math.random;
    if (st.phase !== 'envelope' && st.phase !== 'pick') return;
    for (const seat of seatsOf(st)) {
      if (st.envOf[seat] < 0) {
        const free = st.envTaken.map((t, i) => (t < 0 ? i : -1)).filter((i) => i >= 0);
        const idx = free[Math.floor(rng() * free.length)];
        st.envTaken[idx] = seat; st.envOf[seat] = idx;
      }
      if (secretNow(st, seat) == null) {
        const opts = st.envs[st.envOf[seat]].filter((w) => w !== st.secret[seat][0]);
        st.secret[seat][st.round - 1] = opts[Math.floor(rng() * opts.length)];
      }
    }
    st.logNo++;
    maybeStartRound(st, rng);
  }

  function maybeStartRound(st, rng) {
    if (!seatsOf(st).every((s) => secretNow(st, s) != null)) return;
    st.order = shuffle(seatsOf(st), rng);
    st.oi = 0;
    beginTurn(st);
  }

  function beginTurn(st) {
    st.hider = st.order[st.oi];
    st.stage = 1;
    st.board = [];
    st.cur = { round: st.round, hider: st.hider, secret: secretNow(st, st.hider), stages: [] };
    beginStage(st);
  }

  function beginStage(st) {
    st.phase = 'hint';
    st.stageHints = 0;
    st.pending = null;
    st.closing = null;
    st.endWhy = null;
    st.guesses = new Array(st.n).fill(null);
    st.judging = false;
    st.outcome = null;
    st.ready = [];
    st.logNo++;
  }

  // ───────── 힌트 ─────────
  // 형식 검사만 하고 '판정 중'으로 둔다. 돌려준 단어로 방장이 LLM에 묻는다.
  function checkHint(st, seat, word) {
    if (st.phase !== 'hint') fail('phase');
    if (seat !== st.hider) fail('notHider');
    if (st.pending || st.closing) fail('busy');
    const raw = cleanWord(word);
    if (!raw) fail('empty');
    if (charLen(raw) > MAX_WORD) fail('long');
    const forms = secretForms(st);
    if (forms.some((f) => sameWord(raw, f))) fail('same');
    if (forms.some((f) => containsSecret(raw, f))) fail('contains');
    if (st.board.some((b) => norm(b.w) === norm(raw))) fail('dup');
    st.pending = { w: raw };
    st.logNo++;
    return raw;
  }

  // r = { noun, same, s, m, c, l } (서버 판정). 돌려주는 값: 'ok' | 'noun' | 'same' | 'stale'
  function applyScore(st, word, r) {
    if (st.phase !== 'hint' || !st.pending || st.pending.w !== word) return 'stale';
    st.pending = null;
    st.logNo++;
    if (!r || r.noun === false) return 'noun';
    if (r.same) return 'same';
    const s = clampScore(r.s);
    st.board.push({ w: word, s, m: clampScore(r.m, s), c: clampScore(r.c, s), l: clampScore(r.l, s), stage: st.stage, auto: false });
    st.stageHints++;
    if (s >= st.settings.threshold) endHints(st, 'hit');
    else if (st.stageHints >= st.settings.maxHints) endHints(st, 'max');
    return 'ok';
  }
  function clampScore(x, d) {
    const v = Math.round(+x);
    if (!isFinite(v)) return d == null ? 0 : d;
    return Math.max(0, Math.min(99, v));
  }

  function clearPending(st) {
    if (st.pending) { st.pending = null; st.logNo++; }
  }

  function endHints(st, why) {
    st.endWhy = why;
    if (why === 'hit') startGuess(st);
    else { st.closing = 'top'; st.logNo++; }
  }

  function hintTimeout(st) {
    if (st.phase !== 'hint' || st.closing) return;
    st.pending = null;
    endHints(st, 'time');
  }

  // 가장 가까운 말 자동 공개. rec가 없으면(판정 실패) 공개 없이 넘어간다.
  function applyTop(st, rec) {
    if (st.phase !== 'hint' || st.closing !== 'top') return;
    if (rec && rec.w) {
      const s = clampScore(rec.s);
      st.board.push({ w: cleanWord(rec.w), s, m: clampScore(rec.m, s), c: clampScore(rec.c, s), l: clampScore(rec.l, s), stage: st.stage, auto: true });
    }
    st.closing = null;
    startGuess(st);
  }

  // ───────── 추측 ─────────
  function startGuess(st) {
    st.phase = 'guess';
    st.guesses = new Array(st.n).fill(null);
    st.judging = false;
    st.logNo++;
  }

  // 빈 문자열은 '모르겠음(패스)'. 판정 전까지는 고쳐 낼 수 있다.
  function applyGuess(st, seat, word) {
    if (st.phase !== 'guess') fail('phase');
    if (seat === st.hider) fail('hider');
    if (st.judging) fail('busy');
    const w = cleanWord(word);
    if (charLen(w) > MAX_WORD) fail('long');
    st.guesses[seat] = w;
    st.logNo++;
    return allGuessed(st);
  }
  const allGuessed = (st) => guessers(st).every((s) => st.guesses[s] != null);

  function guessTimeout(st) {
    if (st.phase !== 'guess' || st.judging) return;
    for (const s of guessers(st)) if (st.guesses[s] == null) st.guesses[s] = '';
    st.logNo++;
  }

  // 방장이 판정을 시작할 때. 정확히 같은 답은 여기서 바로, 나머지는 LLM에 묻는다.
  function beginJudge(st) {
    if (st.phase !== 'guess' || st.judging) return null;
    guessTimeout(st);
    st.judging = true;
    st.logNo++;
    const exact = new Array(st.n).fill(false), ask = [];
    const forms = secretForms(st);
    for (const s of guessers(st)) {
      const g = st.guesses[s];
      if (!g) continue;
      if (forms.some((f) => sameWord(g, f))) exact[s] = true;
      else ask.push(s);
    }
    return { exact, ask };
  }

  // correct[seat] = true/false
  function applyJudge(st, correct) {
    if (st.phase !== 'guess' || !st.judging) return;
    const mult = st.round;
    const pts = new Array(st.n).fill(0);
    const ok = new Array(st.n).fill(false);
    const solvers = guessers(st).filter((s) => !!correct[s] && !!st.guesses[s]);
    solvers.forEach((s) => { ok[s] = true; pts[s] += 1 * mult; });
    if (!solvers.length) pts[st.hider] += st.stage * mult;
    pts.forEach((p, i) => { st.scores[i] += p; });
    const last = solvers.length > 0 || st.stage >= STAGES;
    st.cur.stages.push({ stage: st.stage, guesses: st.guesses.slice(), correct: ok, pts, endWhy: st.endWhy, upto: st.board.length });
    st.outcome = { solved: solvers.length > 0, solvers, pts, last };
    st.judging = false;
    st.phase = 'result';
    st.ready = [];
    st.logNo++;
  }

  // ───────── 결과 다음 ─────────
  function next(st) {
    if (st.phase !== 'result') return;
    if (!st.outcome.last) {
      st.stage++;
      beginStage(st);
      return;
    }
    st.turns.push(Object.assign({}, st.cur, { board: st.board.slice() }));
    st.oi++;
    if (st.oi < st.n) { beginTurn(st); return; }
    if (st.round < ROUNDS) {
      st.round++;
      st.phase = 'pick';
      st.hider = -1; st.stage = 0; st.board = []; st.cur = null; st.outcome = null;
      st.guesses = new Array(st.n).fill(null);
      st.logNo++;
      return;
    }
    finish(st);
  }

  function finish(st) {
    st.phase = 'over';
    st.hider = -1;
    const order = seatsOf(st).sort((a, b) => st.scores[b] - st.scores[a] || a - b);
    const ranking = order.map((seat) => ({ seat, score: st.scores[seat], rank: 1 + order.filter((o) => st.scores[o] > st.scores[seat]).length }));
    st.result = { ranking };
    st.logNo++;
  }

  // 방장이 판정 도중 새로고침했다가 이어 열 때: 진행 중이던 LLM 일을 다시 걸 수 있게 정리
  function recover(st) {
    if (!st) return;
    st.pending = null;
    if (st.phase === 'guess') st.judging = false;
  }

  // ───────── 각자 보는 화면 정보 ─────────
  function viewFor(st, seat) {
    const showSecret = st.cur && (seat === st.hider || (st.phase === 'result' && st.outcome && st.outcome.last));
    const r = st.round;
    return {
      id: st.id, settings: st.settings, n: st.n, names: st.names.slice(),
      phase: st.phase, round: r, me: seat, logNo: st.logNo,
      envTaken: st.envTaken.slice(), envCount: st.envs.length,
      myEnv: st.envOf[seat] >= 0 ? st.envs[st.envOf[seat]].slice() : null,
      hasEnv: st.envOf.map((e) => e >= 0),
      mySecret: st.secret[seat].slice(),
      picked: st.secret.map((x) => x[r - 1] != null),
      order: st.order.slice(), oi: st.oi, hider: st.hider, stage: st.stage,
      secret: showSecret ? st.cur.secret : null,
      board: st.board.map((b) => Object.assign({}, b)),
      stageHints: st.stageHints,
      pending: st.pending ? { w: seat === st.hider ? st.pending.w : null } : null,
      closing: st.closing, endWhy: st.endWhy,
      guessIn: st.guesses.map((g) => g != null),
      myGuess: st.guesses[seat],
      judging: st.judging,
      // 지난 차의 답은 공개된 것이다
      stages: st.cur ? st.cur.stages.map((x) => Object.assign({}, x)) : [],
      outcome: st.phase === 'result' ? Object.assign({}, st.outcome) : null,
      scores: st.scores.slice(),
      turns: st.turns.map((t) => Object.assign({}, t)),
      ready: st.ready.slice(),
      result: st.result,
    };
  }

  root.SW = {
    COLORS, OPTIONS, DEFAULTS, ROUNDS, STAGES, ENV_EXTRA, ENV_SIZE, MAX_WORD,
    RuleError, cleanSettings, norm, cleanWord, containsSecret, sameWord, shuffle, guessers,
    newGame, applyEnvelope, applyPick, autoSetup,
    checkHint, applyScore, clearPending, hintTimeout, applyTop,
    applyGuess, allGuessed, guessTimeout, beginJudge, applyJudge,
    next, recover, viewFor,
  };
})(typeof window !== 'undefined' ? window : this);
