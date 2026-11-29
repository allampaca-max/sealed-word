/* 규칙 엔진 테스트. macOS 내장 JavaScriptCore로 실행:
 *   /System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc words.js engine.js tests/engine.test.js
 * (브라우저에서는 tests/index.html 을 열면 같은 테스트가 돈다.)
 */
(function (G) {
  const SW = G.SW, BANK = G.SW_WORDS;
  const out = typeof print === 'function' ? print : (s) => console.log(s);
  let pass = 0, failN = 0;
  function test(name, fn) {
    try { fn(); pass++; } catch (e) { failN++; out('FAIL ' + name + ': ' + (e && e.message) + (e && e.stack ? '\n' + e.stack.split('\n').slice(0, 4).join('\n') : '')); }
  }
  function eq(a, b, msg) {
    const A = JSON.stringify(a), B = JSON.stringify(b);
    if (A !== B) throw new Error((msg || '') + ' expected ' + B + ' got ' + A);
  }
  function ok(v, msg) { if (!v) throw new Error(msg || 'not ok'); }
  function throws(fn, code) {
    try { fn(); } catch (e) {
      if (e instanceof SW.RuleError) { if (code && e.code !== code) throw new Error('expected ' + code + ' got ' + e.code); return; }
      throw e;
    }
    throw new Error('expected RuleError ' + (code || ''));
  }
  const seeded = (seed) => () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

  // n명이 봉투 i번을 골라 첫 단어를 비밀로 정한 상태
  function setup(n, settings) {
    const rng = seeded(11);
    const st = SW.newGame(Object.assign({ players: n }, settings || {}), BANK, rng);
    for (let s = 0; s < n; s++) {
      SW.applyEnvelope(st, s, s, rng);
      SW.applyPick(st, s, st.envs[s][0], rng);
    }
    return st;
  }
  const S = (s, extra) => Object.assign({ noun: true, same: false, s, m: s, c: s, l: s }, extra || {});
  function hint(st, w, s, extra) {
    const word = SW.checkHint(st, st.hider, w);
    return SW.applyScore(st, word, S(s, extra));
  }
  function guessAll(st, fnWord) {
    for (const s of SW.guessers(st)) SW.applyGuess(st, s, fnWord(s));
    const j = SW.beginJudge(st);
    const correct = j.exact.slice();
    return correct;
  }

  test('설정 정리', () => {
    eq(SW.cleanSettings({ players: 9, threshold: 77, wordLang: 'fr' }), SW.DEFAULTS);
    eq(SW.cleanSettings({ players: '7', hintMin: 5, maxHints: 5, threshold: 80, guessMin: 1, wordLang: 'en' }),
      { players: 7, hintMin: 5, maxHints: 5, threshold: 80, guessMin: 1, wordLang: 'en' });
  });

  test('단어 은행: 7인에 충분하고 겹치지 않음', () => {
    ok(BANK.length >= (7 + SW.ENV_EXTRA) * SW.ENV_SIZE * 3, 'bank ' + BANK.length);
    const ko = new Set(BANK.map((p) => SW.norm(p[0]))), en = new Set(BANK.map((p) => SW.norm(p[1])));
    eq(ko.size, BANK.length, '한국어 중복');
    eq(en.size, BANK.length, '영어 중복');
    const st = SW.newGame({ players: 7 }, BANK, seeded(3));
    eq(st.envs.length, 9);
    const all = st.envs.flat();
    eq(new Set(all).size, all.length, '봉투끼리 겹침');
    const en7 = SW.newGame({ players: 7, wordLang: 'en' }, BANK, seeded(3));
    ok(/^[a-z -]+$/.test(en7.envs[0][0]), '영어 단어');
  });

  test('봉투: 하나씩, 남이 가진 봉투는 못 고름', () => {
    const st = SW.newGame({ players: 3 }, BANK, seeded(1));
    SW.applyEnvelope(st, 0, 2);
    throws(() => SW.applyEnvelope(st, 1, 2), 'taken');
    throws(() => SW.applyEnvelope(st, 0, 1), 'done');
    throws(() => SW.applyPick(st, 1, st.envs[1][0]), 'noEnv');
    throws(() => SW.applyPick(st, 0, st.envs[1][0]), 'notInEnv');
    SW.applyPick(st, 0, st.envs[2][3]);
    throws(() => SW.applyPick(st, 0, st.envs[2][1]), 'done');
    eq(st.phase, 'envelope');
    const v1 = SW.viewFor(st, 1);
    eq(v1.myEnv, null, '남의 봉투 단어는 안 보임');
    ok(JSON.stringify(v1).indexOf(st.envs[2][3]) < 0, '남의 비밀이 새지 않음');
  });

  test('모두 고르면 1라운드 시작, 순서는 모든 자리 한 번씩', () => {
    const st = setup(4);
    eq(st.phase, 'hint');
    eq(st.round, 1);
    eq(st.order.slice().sort(), [0, 1, 2, 3]);
    eq(st.hider, st.order[0]);
    eq(st.stage, 1);
  });

  test('시간 끝 자동 선택', () => {
    const st = SW.newGame({ players: 3 }, BANK, seeded(5));
    SW.applyEnvelope(st, 1, 0);
    SW.autoSetup(st, seeded(9));
    eq(st.phase, 'hint');
    ok(st.envOf.every((e) => e >= 0));
    eq(new Set(st.envOf).size, 3);
    for (let s = 0; s < 3; s++) ok(st.envs[st.envOf[s]].includes(st.secret[s][0]));
  });

  test('힌트 검사: 출제자만, 빈칸·중복·비밀 그대로·너무 김', () => {
    const st = setup(3);
    const h = st.hider, other = (h + 1) % 3;
    throws(() => SW.checkHint(st, other, '사과'), 'notHider');
    throws(() => SW.checkHint(st, h, '   '), 'empty');
    throws(() => SW.checkHint(st, h, ' ' + st.cur.secret.toUpperCase() + ' '), 'same');
    throws(() => SW.checkHint(st, h, 'ㄱ'.repeat(SW.MAX_WORD + 1)), 'long');
    eq(hint(st, '해리 포터', 40), 'ok');
    throws(() => SW.checkHint(st, h, '해리포터'), 'dup');
    SW.checkHint(st, h, '바람개비');
    throws(() => SW.checkHint(st, h, '구름'), 'busy');
    const vOther = SW.viewFor(st, other), vH = SW.viewFor(st, h);
    eq(vOther.pending, { w: null }, '판정 중 단어는 출제자만');
    eq(vH.pending, { w: '바람개비' });
    eq(vOther.secret, null, '비밀은 출제자만');
    eq(vH.secret, st.cur.secret);
  });

  test('비밀이 통째로 들어간 힌트는 거절', () => {
    ok(SW.containsSecret('사다리차', '사다리'));
    ok(SW.containsSecret('Umbrella stand', 'umbrella'));
    ok(!SW.containsSecret('산책', '산'), '한 글자 비밀은 안 봄');
    ok(!SW.containsSecret('category', 'cat'), '짧은 영어 비밀은 안 봄');
    ok(!SW.containsSecret('사다리', '사다리'), '같은 말은 same에서 거른다');
    const st = setup(2);
    const sec = st.cur.secret;
    throws(() => SW.checkHint(st, st.hider, sec + '나라'), Array.from(SW.norm(sec)).length >= 2 || /[a-z]{4,}/.test(SW.norm(sec)) ? 'contains' : undefined);
  });

  test('명사가 아니거나 같은 말이면 개수에 안 셈', () => {
    const st = setup(2);
    eq(hint(st, '달리다', 5, { noun: false }), 'noun');
    eq(hint(st, 'samething', 100, { same: true }), 'same');
    eq(st.board.length, 0);
    eq(st.stageHints, 0);
    eq(SW.applyScore(st, '없는말', S(50)), 'stale');
  });

  test('기준 이상이면 곧바로 추측으로', () => {
    const st = setup(3, { threshold: 90 });
    hint(st, '하나', 40);
    hint(st, '둘', 89);
    eq(st.phase, 'hint');
    hint(st, '셋', 90);
    eq(st.phase, 'guess');
    eq(st.endWhy, 'hit');
    eq(st.board.length, 3);
  });

  test('개수 다 쓰면 가장 가까운 말 자동 공개 후 추측', () => {
    const st = setup(3, { maxHints: 5 });
    for (let i = 0; i < 5; i++) hint(st, 'w' + i, 10 + i);
    eq(st.phase, 'hint');
    eq(st.closing, 'top');
    eq(st.endWhy, 'max');
    throws(() => SW.checkHint(st, st.hider, 'more'), 'busy');
    SW.applyTop(st, { w: '가까운말', s: 88 });
    eq(st.phase, 'guess');
    eq(st.board[5], { w: '가까운말', s: 88, m: 88, c: 88, l: 88, stage: 1, auto: true });
  });

  test('시간 끝: 판정 중이던 힌트는 버리고 자동 공개', () => {
    const st = setup(2);
    hint(st, 'a', 30);
    SW.checkHint(st, st.hider, 'b');
    SW.hintTimeout(st);
    eq(st.pending, null);
    eq(st.closing, 'top');
    eq(SW.applyScore(st, 'b', S(99)), 'stale');
    SW.applyTop(st, null);
    eq(st.phase, 'guess');
    eq(st.board.length, 1, '공개 실패면 그냥 넘어감');
  });

  test('추측: 출제자는 못 냄, 판정 전엔 고칠 수 있음, 남의 답은 안 보임', () => {
    const st = setup(3, { threshold: 80 });
    hint(st, 'x', 85);
    const h = st.hider, [a, b] = SW.guessers(st);
    throws(() => SW.applyGuess(st, h, 'z'), 'hider');
    eq(SW.applyGuess(st, a, '틀린답'), false);
    SW.applyGuess(st, a, '고친답');
    eq(SW.viewFor(st, b).myGuess, null);
    ok(JSON.stringify(SW.viewFor(st, b)).indexOf('고친답') < 0, '남의 답이 새지 않음');
    eq(SW.viewFor(st, b).guessIn[a], true);
    eq(SW.applyGuess(st, b, ''), true);
  });

  test('맞히면 맞힌 사람 +1, 출제자 차례 끝', () => {
    const st = setup(3, { threshold: 80 });
    hint(st, 'x', 85);
    const h = st.hider, [a, b] = SW.guessers(st);
    const secret = st.cur.secret;
    const j = (SW.applyGuess(st, a, ' ' + secret + ' '), SW.applyGuess(st, b, '아무거나'), SW.beginJudge(st));
    eq(j.exact[a], true);
    eq(j.ask, [b]);
    throws(() => SW.applyGuess(st, b, 'late'), 'busy');
    SW.applyJudge(st, j.exact);
    eq(st.phase, 'result');
    eq(st.scores[a], 1); eq(st.scores[b], 0); eq(st.scores[h], 0);
    eq(st.outcome.last, true);
    eq(SW.viewFor(st, b).secret, secret, '끝나면 모두에게 공개');
    SW.next(st);
    eq(st.phase, 'hint');
    eq(st.hider, st.order[1]);
    eq(st.turns.length, 1);
    eq(st.board.length, 0, '새 출제자는 빈 보드');
  });

  test('아무도 못 맞히면 출제자 1·2·3점, 3차 뒤 다음 출제자', () => {
    const st = setup(2, { threshold: 80 });
    const h = st.hider, g = 1 - h;
    for (let stage = 1; stage <= 3; stage++) {
      eq(st.stage, stage);
      hint(st, 'h' + stage, 81);
      const c = guessAll(st, () => '오답' + stage);
      SW.applyJudge(st, c);
      eq(st.outcome.last, stage === 3);
      ok(SW.viewFor(st, g).secret == null || stage === 3, '3차 전에는 비밀 비공개');
      SW.next(st);
    }
    eq(st.scores[h], 1 + 2 + 3);
    eq(st.scores[g], 0);
    eq(st.hider, g);
    eq(st.turns[0].stages.length, 3);
    eq(st.turns[0].board.map((b) => b.w), ['h1', 'h2', 'h3'], '보드는 차를 넘어 이어짐');
  });

  test('번역·복수형은 정답이고 힌트로는 못 씀', () => {
    ok(SW.sameWord('Umbrellas', 'umbrella'));
    ok(SW.sameWord('berries', 'berry'));
    ok(!SW.sameWord('parasol', 'umbrella'));
    const st = setup(3, { threshold: 80 });
    const sec = st.cur.secret, alt = st.alt[sec];
    ok(alt && alt !== sec, '번역 짝이 있어야 함');
    throws(() => SW.checkHint(st, st.hider, alt.toUpperCase()), 'same');
    hint(st, 'zzz', 85);
    const [a, b] = SW.guessers(st);
    SW.applyGuess(st, a, alt); SW.applyGuess(st, b, sec + ' ');
    const j = SW.beginJudge(st);
    eq([j.exact[a], j.exact[b]], [true, true]);
    eq(j.ask, []);
  });

  test('2차에서 보드 유지, 이전 차 답 공개', () => {
    const st = setup(3, { threshold: 80 });
    hint(st, 'one', 82);
    SW.applyJudge(st, guessAll(st, (s) => 'g' + s));
    SW.next(st);
    eq(st.stage, 2);
    eq(st.board.length, 1);
    const v = SW.viewFor(st, SW.guessers(st)[0]);
    eq(v.stages.length, 1);
    eq(v.stages[0].guesses.filter(Boolean).length, 2);
    throws(() => SW.checkHint(st, st.hider, 'ONE'), 'dup');
  });

  test('2라운드: 남은 4단어 중에서, 점수 두 배, 끝나면 순위', () => {
    const st = setup(2, { threshold: 80 });
    // 1라운드: 둘 다 1차에 맞힘
    for (let t = 0; t < 2; t++) {
      hint(st, 'r1t' + t, 85);
      const sec = st.cur.secret;
      SW.applyJudge(st, guessAll(st, () => sec));
      SW.next(st);
    }
    eq(st.phase, 'pick');
    eq(st.round, 2);
    const s0 = st.secret[0][0];
    throws(() => SW.applyPick(st, 0, s0), 'used');
    SW.applyPick(st, 0, st.envs[st.envOf[0]].find((w) => w !== s0));
    SW.applyPick(st, 1, st.envs[st.envOf[1]][4]);
    eq(st.phase, 'hint');
    const before = st.scores.slice();
    // 2라운드 첫 출제: 아무도 못 맞힘 → 출제자 +2
    const h = st.hider;
    hint(st, 'r2', 85);
    SW.applyJudge(st, guessAll(st, () => 'nope'));
    eq(st.scores[h] - before[h], 2);
    SW.next(st);
    hint(st, 'r2b', 85);
    // 맞히면 +2
    const sec = st.cur.secret, g = SW.guessers(st)[0];
    SW.applyJudge(st, guessAll(st, () => sec));
    eq(st.scores[g] - before[g], 2);
    SW.next(st);
    hint(st, 'r2c', 85);
    const sec2 = st.cur.secret;
    SW.applyJudge(st, guessAll(st, () => sec2));
    SW.next(st);
    eq(st.phase, 'over');
    eq(st.turns.length, 4);
    const rk = st.result.ranking;
    ok(rk[0].score >= rk[1].score);
    eq(rk[0].rank, 1);
  });

  test('동점은 같은 순위', () => {
    const st = setup(3);
    st.scores = [3, 5, 3];
    st.round = 2; st.oi = 2; st.phase = 'result'; st.outcome = { last: true }; st.cur = { stages: [] };
    SW.next(st);
    eq(st.result.ranking.map((r) => [r.seat, r.rank]), [[1, 1], [0, 2], [2, 2]]);
  });

  test('무작위 전체 게임 (2~7인)', () => {
    for (let n = 2; n <= 7; n++) {
      const rng = seeded(100 + n);
      const st = SW.newGame({ players: n, maxHints: 5, threshold: 85 }, BANK, rng);
      SW.autoSetup(st, rng);
      let guard = 0;
      while (st.phase !== 'over' && guard++ < 5000) {
        if (st.phase === 'pick') { SW.autoSetup(st, rng); continue; }
        if (st.phase === 'hint') {
          if (st.closing === 'top') { SW.applyTop(st, rng() < 0.9 ? { w: 'top' + guard, s: 80 } : null); continue; }
          const w = SW.checkHint(st, st.hider, 'w' + guard);
          SW.applyScore(st, w, S(Math.floor(rng() * 100)));
          continue;
        }
        if (st.phase === 'guess') {
          const sec = st.cur.secret;
          for (const s of SW.guessers(st)) if (rng() < 0.8) SW.applyGuess(st, s, rng() < 0.25 ? sec : 'x' + s);
          const j = SW.beginJudge(st);
          SW.applyJudge(st, j.exact);
          continue;
        }
        if (st.phase === 'result') { SW.next(st); continue; }
        throw new Error('stuck ' + st.phase);
      }
      eq(st.phase, 'over', 'n=' + n);
      eq(st.turns.length, 2 * n);
      eq(st.turns.filter((t) => t.round === 1).map((t) => t.hider).sort(), Array.from({ length: n }, (_, i) => i));
      for (let s = 0; s < n; s++) ok(st.secret[s][0] !== st.secret[s][1], '같은 단어 두 번');
      const tot = st.scores.reduce((a, b) => a + b, 0);
      const fromTurns = st.turns.reduce((a, t) => a + t.stages.reduce((x, sg) => x + sg.pts.reduce((p, q) => p + q, 0), 0), 0);
      eq(tot, fromTurns, '점수 합 = 기록 합');
    }
  });

  out((failN ? '✗ ' : '✓ ') + pass + ' passed, ' + failN + ' failed');
})(typeof window !== 'undefined' ? window : globalThis);
