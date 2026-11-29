#!/usr/bin/env python3
"""봉인 단어 · Sealed Word — 방장용 로컬 서버.

하는 일
  - 이 폴더의 게임 파일을 http://127.0.0.1:8793 에서 제공한다.
  - 유사도 판정(LLM)을 대신 불러 준다:  /api/score  /api/top  /api/match  /api/bot
  - 판정 결과는 cache.json에 남겨, 같은 단어 쌍은 언제나 같은 점수를 받는다.

LLM은 방장 브라우저만 부른다. 참가자 기기는 PeerJS로 방장에게 붙을 뿐 이 서버에 오지 않는다.
API는 이 맥(127.0.0.1)에서 온 요청만 받는다. 키는 브라우저로 내려보내지 않는다.

실행
  python3 server.py                 # Gemini (키체인 GEMINI_API_KEY)
  LLM=claude python3 server.py      # 내 Claude 요금제의 Haiku (터미널에서 `claude` 로그인 필요)
  python3 server.py --lan           # 참가 링크를 GitHub Pages 대신 같은 와이파이 주소(http://<맥 IP>:8793)로

환경변수
  PORT(8793)  LLM(gemini|claude)  GEMINI_MODEL(gemini-3.5-flash-lite)  CLAUDE_MODEL(haiku)
  GEMINI_KEYCHAIN_SERVICE(GEMINI_API_KEY)  MAX_CALLS(1500, 서버 한 번 실행당 LLM 호출 한도)
  SHARE_URL  참가 링크의 바탕 주소 (기본: GitHub Pages 주소, --lan이면 와이파이 주소)
"""
import http.server
import json
import os
import re
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("PORT", "8793"))
LAN = "--lan" in sys.argv
PROVIDER = os.environ.get("LLM", "gemini").strip().lower()
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite")
CLAUDE_MODEL = os.environ.get("CLAUDE_MODEL", "haiku")
SERVICE = os.environ.get("GEMINI_KEYCHAIN_SERVICE", "GEMINI_API_KEY")
MAX_CALLS = int(os.environ.get("MAX_CALLS", "1500"))
PAGES_URL = "https://allampaca-max.github.io/sealed-word/"   # 참가자가 여는 게임 화면 (GitHub Pages)
SHARE_URL = os.environ.get("SHARE_URL", "").strip()   # 참가 링크의 바탕 주소를 바꾸고 싶을 때
CACHE_PATH = os.path.join(ROOT, "cache.json")
LOOPBACK = {"127.0.0.1", "::1", "::ffff:127.0.0.1"}
OK_HOSTS = {f"127.0.0.1:{PORT}", f"localhost:{PORT}", f"[::1]:{PORT}"}

LANG_NAME = {"ko": "Korean", "en": "English"}

# ───────────────────────── 단어 다루기 ─────────────────────────

def norm(w):
    """비교용: 유니코드 정규화, 소문자, 공백·양끝 문장부호 제거."""
    w = unicodedata.normalize("NFC", str(w or "")).strip().lower()
    w = re.sub(r"\s+", "", w)
    return w.strip(".,!?;:'\"`~()[]{}<>·…-_")


def clean_word(w, limit=40):
    w = unicodedata.normalize("NFC", str(w or "")).strip()
    w = re.sub(r"\s+", " ", w)
    return w[:limit]


def contains_secret(word, secret):
    """'행복' 비밀에 '행복감'처럼 비밀을 통째로 품은 말(자동 공개 후보에서 뺀다)."""
    a, b = norm(word), norm(secret)
    return len(b) >= 2 and b in a and a != b


# ───────────────────────── 캐시 ─────────────────────────

_cache_lock = threading.Lock()
try:
    with open(CACHE_PATH, encoding="utf-8") as f:
        CACHE = json.load(f)
except (OSError, ValueError):
    CACHE = {}
CACHE.setdefault("score", {})
CACHE.setdefault("match", {})


def cache_get(kind, key):
    with _cache_lock:
        return CACHE[kind].get(key)


def cache_put_many(kind, items):
    with _cache_lock:
        CACHE[kind].update(items)
        tmp = CACHE_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(CACHE, f, ensure_ascii=False)
        os.replace(tmp, CACHE_PATH)


# ───────────────────────── LLM 호출 ─────────────────────────

_key = None
_key_lock = threading.Lock()
_calls = 0
_calls_lock = threading.Lock()


class LimitError(Exception):
    pass


def gemini_key():
    global _key
    with _key_lock:
        if _key is None:
            out = subprocess.run(["security", "find-generic-password", "-s", SERVICE, "-w"],
                                 capture_output=True, text=True)
            if out.returncode != 0 or not out.stdout.strip():
                raise RuntimeError(f"키체인에서 '{SERVICE}' 항목을 읽지 못했습니다.")
            _key = out.stdout.strip()
        return _key


def call_gemini(system, user, temperature, max_tokens):
    payload = {
        "systemInstruction": {"parts": [{"text": system}]},
        "contents": [{"role": "user", "parts": [{"text": user}]}],
        "generationConfig": {"temperature": temperature, "maxOutputTokens": max_tokens,
                             "responseMimeType": "application/json"},
    }
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent"
    req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), method="POST",
                                 headers={"Content-Type": "application/json", "x-goog-api-key": gemini_key()})
    with urllib.request.urlopen(req, timeout=40) as r:
        data = json.load(r)
    cands = data.get("candidates") or []
    if not cands:
        raise RuntimeError("Gemini가 빈 응답을 보냈습니다.")
    return "".join(p.get("text", "") for p in (cands[0].get("content") or {}).get("parts") or [])


def call_claude(system, user, temperature, max_tokens):
    # Claude Code의 비대화(headless) 모드. 터미널에서 `claude`로 한 번 로그인해 두어야 한다.
    # 이 앱 안에서 띄운 경우를 위해 Claude Code 세션용 환경변수는 떼고 부른다.
    env = {k: v for k, v in os.environ.items()
           if not (k.startswith("CLAUDE_CODE_") or k.startswith("CLAUDE_AGENT_SDK") or k in ("CLAUDECODE", "ANTHROPIC_BASE_URL"))}
    cmd = ["claude", "-p", "--model", CLAUDE_MODEL,
           "--system-prompt", system + "\nReply with the JSON object only, no prose, no code fences.",
           "--tools", "", "--strict-mcp-config", "--setting-sources", "",
           "--no-session-persistence", "--disable-slash-commands", "--output-format", "json", user]
    out = subprocess.run(cmd, capture_output=True, text=True, timeout=90, env=env, cwd=tempfile.gettempdir())
    try:
        data = json.loads(out.stdout)
    except ValueError:
        raise RuntimeError("claude CLI 응답을 읽지 못했습니다: " + (out.stdout or out.stderr)[:200])
    if data.get("is_error"):
        raise RuntimeError("claude CLI: " + str(data.get("result"))[:200])
    return str(data.get("result", ""))


def llm_json(system, user, temperature=0.0, max_tokens=700, tag="-"):
    global _calls
    with _calls_lock:
        if _calls >= MAX_CALLS:
            raise LimitError(f"이번 서버 실행의 호출 한도({MAX_CALLS})를 넘었습니다.")
        _calls += 1
        n = _calls
    t0 = time.time()
    fn = call_claude if PROVIDER == "claude" else call_gemini
    last = None
    for attempt in range(2):
        try:
            text = fn(system, user, temperature, max_tokens)
            t = text.strip()
            if t.startswith("```"):
                t = t.strip("`").split("\n", 1)[-1]
            try:
                obj = json.loads(t)
            except ValueError:
                i, j = t.find("{"), t.rfind("}")
                if i < 0 or j < i:
                    raise ValueError("JSON이 없습니다: " + text[:120])
                obj = json.loads(t[i:j + 1])
            if isinstance(obj, list):   # 배열만 돌려준 경우: 어느 키로 읽어도 되게
                obj = {"r": obj, "w": obj, "same": obj, "g": obj}
            if not isinstance(obj, dict):
                raise ValueError("JSON 객체가 아닙니다: " + text[:120])
            print(f"[llm #{n}] {tag} {time.time() - t0:.2f}s", flush=True)
            return obj
        except (ValueError, urllib.error.URLError, subprocess.TimeoutExpired) as e:
            last = e
            if isinstance(e, urllib.error.HTTPError) and e.code not in (429, 500, 502, 503, 504):
                break
            time.sleep(0.6)
    raise last


# ───────────────────────── 프롬프트 ─────────────────────────

SCORE_SYS = """You are the similarity judge of a party word game (like Semantle, but judged by you).
A player hides a SECRET noun. Another player offers HINT words. Score how similar/related each hint is to the secret, 0-100.
Judge with three lenses and combine them:
 1) meaning - overlap of dictionary definition and conceptual features;
 2) context - how often the two words show up together in the same sentence or situation;
 3) relation - how directly they are linked (synonym, kind-of, part-of, cause/effect, typical place/use, iconic association).
Scale (be consistent and strict):
 100 = the same word (never give 100 otherwise)
 93-99 = near-synonym, or practically the same concept
 85-92 = extremely strong, iconic link (what most people would say first)
 70-84 = clearly and closely related
 50-69 = related, same topic
 30-49 = loose or indirect link
 10-29 = weak link
 0-9 = unrelated
Hints may be in any language and may be proper nouns (people, places, titles, brands are fine).
For each hint also report:
 noun: true if it is, or can be used as, a noun or noun phrase - proper nouns count, and so do Korean noun stems such as 투명, 행복, 공부
   (they are nouns in the dictionary even though 투명하다 is an adjective). false only for words given in verb/adjective/adverb form
   (달리다, 예쁜, 빨리), whole sentences, or gibberish.
 same: true ONLY if the hint is literally the secret word: identical apart from spacing/case/punctuation, a plural or other inflection of it,
   or the dictionary translation of the secret into another language (e.g. secret 우산 / hint umbrella).
   A DIFFERENT word with a similar meaning in the same language (synonym, slang, nickname, abbreviation, compound) is NOT same:
   score it normally (often 90-99) with same=false.
Return JSON: {"r":[{"w":"<hint as given>","noun":true,"same":false,"m":0-100,"c":0-100,"l":0-100,"s":0-100}, ...]} in the same order as the hints.
m, c, l are your three lens scores; s is your overall score."""

TOP_SYS = """You help run a word-association game. Given a SECRET noun, list the words most similar or related to it, best first.
Rules: single common nouns in the requested language; never the secret itself, never a spelling variant, inflection or translation of it,
never a compound word or phrase that contains the secret; never any word from the EXCLUDE list.
Put near-synonyms and the most iconic associations first.
Return JSON: {"w":["...","...", ...]} with exactly 8 words."""

MATCH_SYS = """You referee a word-guessing game. For each GUESS decide whether it names the SECRET word.
Count as the same: identical apart from spacing, case or punctuation; singular/plural or other inflection; an accepted spelling variant;
an obvious typo of the secret that is not itself a different real word; or a direct translation of the secret into another language with the same meaning.
Do NOT count synonyms, related words, broader or narrower words, or compounds.
Return JSON: {"same":[true/false, ...]} in the same order as the guesses."""

BOT_GUESS_SYS = """You are a player in a word-guessing party game. A secret common noun is hidden.
You see clue words with similarity scores (0-100) to the secret; 100 would be the secret itself, 85+ is an extremely strong link.
Some clues were chosen to mislead, so weigh the high-scoring clues most, and think about what single word sits closest to all of them.
Return JSON: {"g":["best guess","second","third"]} - single nouns in the requested language, not any clue word and not any already-wrong guess."""

BOT_HINT_SYS = """You are the hider in a word game. You know the SECRET noun. You must offer one clue word (a noun; proper nouns allowed) at a time.
Each clue gets a similarity score to the secret (0-100). Your hint turn ends early, in your favor, once a clue reaches the TARGET score.
So aim for a clue that should reach the target yet keeps the secret ambiguous - strongly tied to the secret but also to other words.
Never use the secret itself, its spelling variants, inflections, translations, or ANY word that contains the secret's letters inside it
(secret 사다리 -> 사다리차 is forbidden; secret ladder -> stepladder is forbidden). Never repeat a used clue.
Return JSON: {"w":"<one clue>"}"""


def lang_name(lang):
    return LANG_NAME.get(lang, "Korean")


def score_rows(obj):
    """{"r":[...]} 말고도 {"r":{...}}, [...], {"w":..,"s":..} 같은 모양을 받아 준다."""
    if isinstance(obj, list):
        r = obj
    elif isinstance(obj, dict):
        r = obj.get("r", obj.get("results", obj.get("hints")))
        if r is None and ("s" in obj or "score" in obj):
            r = [obj]
        elif isinstance(r, dict):
            r = [r]
    else:
        r = None
    return [x for x in (r or []) if isinstance(x, dict)]


def parse_score_row(row):
    """모델이 돌려준 한 줄을 정리. 쓸 수 없으면 None."""
    if not isinstance(row, dict):
        return None

    def num(v):
        try:
            return max(0, min(100, int(round(float(v)))))
        except (TypeError, ValueError):
            return None
    m, c, l = num(row.get("m")), num(row.get("c")), num(row.get("l"))
    s = num(row.get("s", row.get("score", row.get("total"))))
    if s is None and None not in (m, c, l):
        s = round((m + c + l) / 3)
    if s is None:
        return None
    same = bool(row.get("same")) or s >= 100
    return {"noun": bool(row.get("noun", True)), "same": same, "s": 100 if same else min(s, 99),
            "m": s if m is None else m, "c": s if c is None else c, "l": s if l is None else l}


def score_words(secret, words, anchors, lang):
    """words 각각의 유사도. 캐시에 없는 것만 LLM에 묻는다."""
    secret = clean_word(secret)
    out, todo = {}, []
    for w in words:
        w = clean_word(w)
        if not w:
            continue
        if norm(w) == norm(secret):
            out[w] = {"w": w, "noun": True, "same": True, "s": 100, "m": 100, "c": 100, "l": 100}
            continue
        hit = cache_get("score", norm(secret) + "|" + norm(w))
        if hit:
            out[w] = dict(hit, w=w)
        elif w not in todo:
            todo.append(w)
    if todo:
        anc = [a for a in (anchors or []) if a.get("w") and isinstance(a.get("s"), (int, float))][-12:]
        user = f"SECRET: {secret}  (secret language: {lang_name(lang)})\n"
        if anc:
            user += "ALREADY SCORED for this secret (stay consistent with these): " + \
                    ", ".join(f"{clean_word(a['w'])}={int(a['s'])}" for a in anc) + "\n"
        user += "HINTS: " + json.dumps(todo, ensure_ascii=False)
        fresh = {}
        for attempt in range(2):
            obj = llm_json(SCORE_SYS, user, 0.0, 300 + 120 * len(todo), tag=f"score {secret}←{','.join(todo)}")
            rows = score_rows(obj)
            got = {}
            for i, w in enumerate(todo):
                # 모델이 순서를 섞었을 때를 대비해 같은 단어를 먼저 찾는다
                row = next((r for r in rows if norm(r.get("w")) == norm(w)), rows[i] if i < len(rows) else None)
                rec = parse_score_row(row)
                if rec is None:
                    break
                got[w] = rec
            if len(got) == len(todo):
                break
            print(f"[score] 읽을 수 없는 응답 (시도 {attempt + 1}): {json.dumps(obj, ensure_ascii=False)[:300]}", file=sys.stderr, flush=True)
            if attempt == 1:
                raise RuntimeError("판정 결과가 비었습니다.")
        for w, rec in got.items():
            fresh[norm(secret) + "|" + norm(w)] = dict(rec, w=w)
            out[w] = dict(rec, w=w)
        cache_put_many("score", fresh)
    return [out[clean_word(w)] for w in words if clean_word(w) in out]


def top_word(secret, exclude, lang):
    """비밀과 가장 가까운 말(이미 나온 말 제외)과 그 점수."""
    ex = [clean_word(x) for x in (exclude or []) if clean_word(x)][:60]
    user = (f"SECRET: {clean_word(secret)}\nLANGUAGE: {lang_name(lang)}\n"
            f"EXCLUDE: {json.dumps(ex, ensure_ascii=False)}")
    obj = llm_json(TOP_SYS, user, 0.0, 200, tag=f"top {secret}")
    exn = {norm(x) for x in ex}
    cands = []
    for w in obj.get("w") or []:
        w = clean_word(w)
        if w and norm(w) not in exn and norm(w) != norm(secret) and not contains_secret(w, secret) \
                and norm(w) not in {norm(c) for c in cands}:
            cands.append(w)
    # 예전에 이 비밀 단어로 점수를 매긴 말들 중 높은 것도 후보에 넣는다 (같은 쌍은 같은 점수)
    pref = norm(secret) + "|"
    with _cache_lock:
        known = sorted(((v.get("w") or k[len(pref):], v.get("s", 0)) for k, v in CACHE["score"].items()
                        if k.startswith(pref) and not v.get("same") and v.get("noun", True)), key=lambda x: -x[1])
    taken = {norm(c) for c in cands}
    for w, _ in known:
        if len(cands) >= 12:
            break
        if norm(w) not in exn and norm(w) not in taken and not contains_secret(w, secret):
            cands.append(w)
            taken.add(norm(w))
    if not cands:
        raise RuntimeError("가까운 말을 찾지 못했습니다.")
    scored = [r for r in score_words(secret, cands[:12], [], lang) if not r["same"] and r["noun"]]
    if not scored:
        raise RuntimeError("가까운 말을 찾지 못했습니다.")
    scored.sort(key=lambda r: -r["s"])
    return scored[0]


def match_guesses(secret, guesses, lang):
    secret = clean_word(secret)
    res, todo = {}, []
    for g in guesses:
        g = clean_word(g)
        if not g:
            res[g] = False
        elif norm(g) == norm(secret):
            res[g] = True
        else:
            hit = cache_get("match", norm(secret) + "|" + norm(g))
            if hit is not None:
                res[g] = bool(hit)
            elif g not in todo:
                todo.append(g)
    if todo:
        user = f"SECRET: {secret}  ({lang_name(lang)})\nGUESSES: {json.dumps(todo, ensure_ascii=False)}"
        obj = llm_json(MATCH_SYS, user, 0.0, 60 + 12 * len(todo), tag=f"match {secret}")
        same = obj.get("same") or []
        fresh = {}
        for i, g in enumerate(todo):
            v = bool(same[i]) if i < len(same) else False
            res[g] = v
            fresh[norm(secret) + "|" + norm(g)] = v
        cache_put_many("match", fresh)
    return [bool(res.get(clean_word(g), False)) for g in guesses]


def bot_move(body):
    lang = body.get("lang", "ko")
    clues = [f"{clean_word(h.get('w'))}={int(h.get('s', 0))}" for h in (body.get("hints") or []) if h.get("w")][:40]
    if body.get("kind") == "hint":
        user = (f"SECRET: {clean_word(body.get('secret'))}\nTARGET: {int(body.get('threshold', 95))}\n"
                f"CLUES ALREADY USED (word=score): {', '.join(clues) or '(none)'}\n"
                f"Answer in {lang_name(lang)}.")
        obj = llm_json(BOT_HINT_SYS, user, 0.9, 80, tag="bot hint")
        w = obj.get("w")
        if isinstance(w, list):
            w = w[0] if w else ""
        return {"w": clean_word(w)}
    wrong = [clean_word(w) for w in (body.get("wrong") or []) if w][:40]
    user = (f"LANGUAGE of the secret: {lang_name(lang)}\nCLUES (word=score): {', '.join(clues) or '(none)'}\n"
            f"ALREADY WRONG: {', '.join(wrong) or '(none)'}")
    obj = llm_json(BOT_GUESS_SYS, user, 0.7, 120, tag="bot guess")
    return {"g": [clean_word(g) for g in (obj.get("g") or []) if clean_word(g)][:3]}


def lan_ip():
    """이 맥의 와이파이 주소 (패킷은 보내지 않는다)."""
    try:
        sk = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sk.connect(("10.255.255.255", 1))
        ip = sk.getsockname()[0]
        sk.close()
        return ip
    except OSError:
        return None


def share_base():
    if SHARE_URL:
        return SHARE_URL if SHARE_URL.endswith("/") else SHARE_URL + "/"
    if LAN:
        ip = lan_ip()
        if ip:
            return f"http://{ip}:{PORT}/"
    return PAGES_URL


# ───────────────────────── 같은 와이파이 중계 (WebRTC 없이) ─────────────────────────
# 폰이 이 맥에서 게임 화면을 받았다면(--lan), 게임 메시지도 이 서버를 거쳐 주고받는다.
# 방장 쪽(/relay/host/*)은 이 맥에서만, 참가자 쪽(/relay/guest/*)은 같은 와이파이에서 쓸 수 있다.
# 중계는 AI를 부르지 않는다. 긴 대기(long-poll) 방식이라 별도 라이브러리가 필요 없다.

RELAY = {}                      # 방 코드 → {"hq": [방장에게 갈 일], "host_seen": t, "guests": {gid: {"q": [], "seen": t}}}
RELAY_CV = threading.Condition()
POLL_SEC = 10                   # 한 번 기다리는 최대 시간
GUEST_TTL = 16                  # 이만큼 소식이 없으면 참가자가 나간 것으로 본다
HOST_TTL = 25                   # 이만큼 방장 소식이 없으면 참가자 쪽에 '방장 끊김'
MAX_GUESTS = 16


def relay_gc_locked():
    now = time.time()
    for code in list(RELAY):
        room = RELAY[code]
        if now - room["host_seen"] > 600:
            del RELAY[code]
            continue
        for gid, g in list(room["guests"].items()):
            if now - g["seen"] > GUEST_TTL:
                del room["guests"][gid]
                room["hq"].append({"t": "leave", "gid": gid})
                RELAY_CV.notify_all()


def relay_call(path, body, local):
    code = str(body.get("code", ""))[:8].upper()
    if not re.fullmatch(r"[A-Z0-9]{4}", code):
        return 400, {"error": "bad code"}
    with RELAY_CV:
        relay_gc_locked()
        room = RELAY.get(code)
        now = time.time()
        if path.startswith("/relay/host/"):
            if not local:
                return 403, {"error": "forbidden"}
            if path == "/relay/host/open":
                # 새로 열거나 방장 탭이 새로 열리면 방을 새로 만든다. 예전 참가자는 다시 들어온다(reset).
                RELAY[code] = {"hq": [], "host_seen": now, "guests": {}}
                RELAY_CV.notify_all()
                return 200, {"ok": True}
            if room is None:
                return 200, {"reopen": True}
            room["host_seen"] = now
            if path == "/relay/host/send":
                for item in (body.get("out") or [])[:500]:
                    if isinstance(item, dict):
                        g = room["guests"].get(item.get("gid"))
                        if g is not None and isinstance(item.get("m"), dict):
                            g["q"].append(item["m"])
                RELAY_CV.notify_all()
                return 200, {"ok": True}
            if path == "/relay/host/close":
                RELAY.pop(code, None)
                RELAY_CV.notify_all()
                return 200, {"ok": True}
            if path == "/relay/host/poll":
                deadline = now + POLL_SEC
                while not room["hq"]:
                    left = deadline - time.time()
                    if left <= 0:
                        break
                    RELAY_CV.wait(min(left, 2.0))
                    if RELAY.get(code) is not room:
                        return 200, {"reopen": True}
                    room["host_seen"] = time.time()
                    relay_gc_locked()
                ev, room["hq"] = room["hq"], []
                return 200, {"ev": ev}
            return 404, {"error": "not found"}
        if path == "/relay/guest/join":
            if room is None or now - room["host_seen"] > HOST_TTL:
                return 404, {"error": "notfound"}
            if len(room["guests"]) >= MAX_GUESTS:
                return 429, {"error": "full"}
            gid = secrets.token_hex(8)
            room["guests"][gid] = {"q": [], "seen": now}
            return 200, {"gid": gid}
        gid = str(body.get("gid", ""))
        g = room["guests"].get(gid) if room else None
        if g is None:
            return 200, {"reset": True}
        g["seen"] = now
        if path == "/relay/guest/send":
            m = body.get("m")
            if isinstance(m, dict):
                room["hq"].append({"t": "msg", "gid": gid, "m": m})
                RELAY_CV.notify_all()
            return 200, {"ok": True}
        if path == "/relay/guest/poll":
            deadline = now + POLL_SEC
            while not g["q"]:
                left = deadline - time.time()
                if left <= 0:
                    break
                RELAY_CV.wait(min(left, 2.0))
                if RELAY.get(code) is not room or room["guests"].get(gid) is not g:
                    return 200, {"reset": True}
            ms, g["q"] = g["q"], []
            g["seen"] = time.time()
            return 200, {"ms": ms, "host": time.time() - room["host_seen"] < HOST_TTL}
        return 404, {"error": "not found"}


# ───────────────────────── HTTP ─────────────────────────

class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _json(self, code, obj):
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _local(self):
        # 이 맥에서, 이 서버 주소로 직접 연 페이지만. (같은 와이파이 기기·터널·다른 사이트는 막는다)
        return self.client_address[0] in LOOPBACK and self.headers.get("Host") in OK_HOSTS

    def do_GET(self):
        path = self.path.split("?")[0]
        if path in ("/cache.json", "/cache.json.tmp", "/server.py") or path.startswith("/.") or "/." in path:
            return self._json(404, {"error": "not found"})
        if path == "/relay/ping":
            return self._json(200, {"ok": True})
        if path == "/api/health":
            if not self._local():
                return self._json(403, {"ok": False, "error": "forbidden"})
            model = CLAUDE_MODEL if PROVIDER == "claude" else GEMINI_MODEL
            return self._json(200, {"ok": True, "provider": PROVIDER, "model": model,
                                    "calls": _calls, "max": MAX_CALLS, "cached": len(CACHE["score"]),
                                    "share": share_base()})
        super().do_GET()

    def do_POST(self):
        path = self.path.split("?")[0]
        if path.startswith("/relay/"):
            try:
                n = int(self.headers.get("Content-Length", "0"))
                if n <= 0 or n > 600_000:
                    return self._json(413, {"error": "too large"})
                body = json.loads(self.rfile.read(n))
                if not isinstance(body, dict):
                    return self._json(400, {"error": "bad body"})
                local = self._local() and self.headers.get("X-SW") == "1"
                code, obj = relay_call(path, body, local)
            except (ValueError, OSError) as e:
                code, obj = 400, {"error": str(e)[:100]}
            try:
                return self._json(code, obj)
            except (BrokenPipeError, ConnectionResetError):
                return None   # 폰이 기다리던 중 화면을 닫음
        if not self.path.startswith("/api/"):
            return self._json(404, {"error": "not found"})
        if not self._local() or self.headers.get("X-SW") != "1":
            return self._json(403, {"error": "forbidden"})
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if n <= 0 or n > 100_000:
                return self._json(413, {"error": "too large"})
            body = json.loads(self.rfile.read(n))
            lang = body.get("lang") if body.get("lang") in LANG_NAME else "ko"
            if self.path == "/api/score":
                words = [w for w in (body.get("words") or []) if isinstance(w, str)][:8]
                return self._json(200, {"r": score_words(body.get("secret"), words, body.get("anchors"), lang)})
            if self.path == "/api/top":
                return self._json(200, top_word(body.get("secret"), body.get("exclude"), lang))
            if self.path == "/api/match":
                gs = [g if isinstance(g, str) else "" for g in (body.get("guesses") or [])][:8]
                return self._json(200, {"same": match_guesses(body.get("secret"), gs, lang)})
            if self.path == "/api/bot":
                return self._json(200, bot_move(dict(body, lang=lang)))
            return self._json(404, {"error": "not found"})
        except LimitError as e:
            return self._json(429, {"error": str(e)})
        except urllib.error.HTTPError as e:
            detail = e.read()[:300].decode("utf-8", "replace")
            print(f"[llm] HTTP {e.code}: {detail}", file=sys.stderr, flush=True)
            return self._json(502, {"error": f"LLM HTTP {e.code}"})
        except Exception as e:  # noqa: BLE001
            print(f"[api] {self.path} error: {e}", file=sys.stderr, flush=True)
            return self._json(500, {"error": str(e)[:200]})

    def log_message(self, fmt, *args):
        line = fmt % args
        if " 200 " not in line and " 304 " not in line:
            sys.stderr.write("[http] " + line + "\n")


def main():
    bind = "0.0.0.0" if LAN else "127.0.0.1"
    httpd = http.server.ThreadingHTTPServer((bind, PORT), Handler)
    model = CLAUDE_MODEL if PROVIDER == "claude" else GEMINI_MODEL
    print(f"봉인 단어 서버: http://127.0.0.1:{PORT}/   (LLM: {PROVIDER} · {model}, 캐시 {len(CACHE['score'])}쌍)", flush=True)
    print(f"  심판 모드: http://127.0.0.1:{PORT}/?referee   ·  참가 링크: {share_base()}?join=코드", flush=True)
    if LAN:
        print(f"  같은 와이파이 기기: {share_base() or 'http://<이 맥의 IP>:%d/' % PORT}  (판정 API는 이 맥에서만)", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
