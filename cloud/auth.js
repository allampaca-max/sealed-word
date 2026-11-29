/* 봉인 단어 · 방장 비밀번호.
 *
 * 서버는 비밀번호 원문을 모른다. 환경변수 HOST_PASS_HASH에 scrypt 해시만 있다 (Cloud Run에서는 Secret Manager).
 * 맞는 비밀번호를 넣으면 30일짜리 표(token)를 준다. 표는 해시에서 끌어낸 열쇠로 서명하므로,
 * 비밀번호를 바꾸면 예전 표는 모두 무효가 된다.
 *
 * 명령줄 (cloud/set-password.sh가 쓴다)
 *   node cloud/auth.js gen     무작위 비밀번호 하나 (abcde-fghij-kmnpq 모양)
 *   node cloud/auth.js hash    표준입력의 비밀번호 → 해시
 */
'use strict';
const crypto = require('node:crypto');

const N = 16384, R = 8, PAR = 1, KEYLEN = 32;
const TOKEN_DAYS = 30;

function scrypt(pw, salt, n, r, p) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(pw).normalize('NFC'), salt, KEYLEN, { N: n, r, p, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, N, R, PAR);
  return `scrypt$${N}$${R}$${PAR}$${salt.toString('base64')}$${key.toString('base64')}`;
}

function parseHash(h) {
  const m = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([A-Za-z0-9+/=]+)\$([A-Za-z0-9+/=]+)$/.exec(String(h || '').trim());
  if (!m) return null;
  return { n: +m[1], r: +m[2], p: +m[3], salt: Buffer.from(m[4], 'base64'), key: Buffer.from(m[5], 'base64') };
}

function genPassword() {
  const A = 'abcdefghjkmnpqrstuvwxyz23456789';
  const part = () => Array.from({ length: 5 }, () => A[crypto.randomInt(A.length)]).join('');
  return `${part()}-${part()}-${part()}`;
}

function makeAuth(hashStr) {
  const H = parseHash(hashStr);
  const tokenKey = H ? crypto.createHash('sha256').update('sealed-word-token|' + String(hashStr).trim()).digest() : null;
  const sign = (payload) => crypto.createHmac('sha256', tokenKey).update(payload).digest('base64url');
  return {
    enabled: !!H,
    async verify(pw) {
      if (!H || typeof pw !== 'string' || !pw.trim() || pw.length > 200) return false;
      const key = await scrypt(pw.trim(), H.salt, H.n, H.r, H.p);
      return key.length === H.key.length && crypto.timingSafeEqual(key, H.key);
    },
    issue() {
      const exp = Date.now() + TOKEN_DAYS * 864e5;
      const payload = 'h.' + exp;
      return { token: payload + '.' + sign(payload), exp };
    },
    check(token) {
      if (!H || typeof token !== 'string' || token.length > 200) return false;
      const m = /^(h\.(\d{10,16}))\.([A-Za-z0-9_-]+)$/.exec(token);
      if (!m || +m[2] < Date.now()) return false;
      const want = Buffer.from(sign(m[1])), got = Buffer.from(m[3]);
      return want.length === got.length && crypto.timingSafeEqual(want, got);
    },
  };
}

// 틀린 시도 제한: 한 곳에서 10분에 5번, 전체 1시간에 30번
function makeLimiter() {
  const per = new Map();
  let all = [];
  const HOUR = 3600e3, TEN = 600e3;
  return {
    blocked(who) {
      const now = Date.now();
      all = all.filter((t) => now - t < HOUR);
      const mine = (per.get(who) || []).filter((t) => now - t < TEN);
      if (mine.length) per.set(who, mine); else per.delete(who);
      return all.length >= 30 || mine.length >= 5;
    },
    fail(who) {
      const now = Date.now();
      all.push(now);
      per.set(who, (per.get(who) || []).concat(now));
      if (per.size > 5000) per.clear();
    },
  };
}

module.exports = { hashPassword, makeAuth, makeLimiter, genPassword };

if (require.main === module) {
  const cmd = process.argv[2];
  if (cmd === 'gen') process.stdout.write(genPassword());
  else if (cmd === 'hash') {
    let input = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => { input += d; });
    process.stdin.on('end', async () => {
      const pw = input.replace(/\r?\n$/, '').trim();
      if (!pw) { console.error('비밀번호가 비었습니다.'); process.exit(1); }
      process.stdout.write(await hashPassword(pw));
    });
  } else {
    console.error('사용법: node cloud/auth.js gen | hash');
    process.exit(2);
  }
}
