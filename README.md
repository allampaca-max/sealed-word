# 봉인 단어 · Sealed Word

2~7명이 각자 기기에서 하는 단어 추리 게임. 내 단어는 봉투 속에 숨기고, 남의 단어는 힌트와 **유사도**로 알아냅니다. 유사도는 AI 심판(LLM)이 매깁니다.

**▶ 게임 주소 / Play: https://sealed-word-891688565838.us-central1.run.app** (친구는 받은 링크나 방 코드로 바로 참가. 방은 방장 비밀번호가 있어야 열 수 있어요.)

- 2~7인, 화면 언어 한국어/English(사람마다 달라도 됨), 봉투 단어 한국어/English(방 설정).
- 설정: 힌트 시간 5/10/15분, 힌트 개수 5/10개, 기준 유사도 80/85/90/95%, 정답 시간 1/3/5분.
- 빈 자리는 AI 봇으로 채울 수 있고, **봇과 연습**도 됩니다(봇도 같은 AI로 힌트를 내고 답을 맞힘).
- 끊김 후 자동 재연결(같은 자리로), 일시정지, 이모지, 지난 출제 다시 보기.

## 클라우드 판 (기본)

Google Cloud Run(us-central1)의 서버 하나가 게임 화면·진행·AI 판정·메시지 중계를 모두 맡습니다. **맥이 꺼져 있어도 됩니다.**

- 모두 같은 https 주소로 들어오고 메시지도 그 서버를 거쳐 오갑니다(WebRTC 없음). 집 와이파이든 LTE든 상관없습니다.
- 게임 진행도 서버가 합니다. 누가 폰을 잠그거나 다른 앱으로 넘어가도 판은 서버에 남아 있고, 돌아오면 같은 자리로 이어집니다(그동안 시계는 멈춤).
- **방 만들기·봇과 연습은 방장 비밀번호**가 있어야 합니다. 한 번 넣으면 그 기기에서 30일 동안 다시 묻지 않습니다. 참가는 코드나 링크만 있으면 됩니다.
- 비밀번호 원문은 방장 맥의 키체인(`sealed-word-host`)에만 있습니다. 서버는 scrypt 해시만 가집니다(Secret Manager `sealed-word-pass-hash`). Gemini 키도 Secret Manager(`sealed-word-gemini-key`)에 있고 브라우저로는 내려가지 않습니다. 참가자 기기는 AI를 부를 수 없습니다.
- 방은 서버 메모리에만 있습니다. 서버가 다시 뜨면(새로 배포했거나, 한동안 아무도 접속하지 않아 내려갔다가 다시 뜰 때) 열려 있던 방은 사라지고 화면에 "방이 닫혔어요"가 뜹니다. 게임 중에는 접속이 계속 이어져 있어서 서버가 내려가지 않습니다.
- 한도: AI 호출 하루 3000번(`MAX_CALLS_DAY`)·방 하나당 3000번(`ROOM_MAX_CALLS`), 동시에 열린 방 12개, 틀린 비밀번호는 10분에 5번(전체 1시간에 30번)까지.

### 방장이 할 일

1. 비밀번호 보기: 맥의 **키체인 접근**(Keychain Access)에서 `sealed-word-host` 검색 → 암호 보기. 또는 터미널에서 `security find-generic-password -s sealed-word-host -w`
2. 폰에서 게임 주소 → **방 만들기** → 비밀번호. Safari가 저장하겠냐고 물으면 저장해 두면 다음부터 자동 완성됩니다.
3. 방이 열리면 **링크 복사**로 친구들에게 보냅니다. 먼저 들어온 사람(나)이 진행자로 설정·봇 추가·시작을 합니다. 인원은 들어온 사람 수(2~7명).

### 고치고 다시 올리기

```bash
cloud/deploy.sh                  # 지금 폴더의 코드를 빌드해서 Cloud Run에 올림 (2~4분)
cloud/set-password.sh            # 방장 비밀번호를 새로 (무작위). 이어서 cloud/deploy.sh
cloud/set-password.sh --choose   # 직접 정하기
```

- 지금 `gcloud`에 설정된 프로젝트에 올립니다. 서비스 이름 `sealed-word`, 전용 서비스 계정 `sealed-word@…`(두 비밀만 읽을 수 있음), 인스턴스는 하나(`--max-instances 1`).
- 비밀번호를 바꾸면 예전 기기들의 30일 인증도 함께 풀립니다.
- 로컬 시험: `HOST=127.0.0.1 PORT=8795 DEV_PASSWORD=아무거나 GEMINI_API_KEY=$(security find-generic-password -s GEMINI_API_KEY -w) node cloud/server.js` 후 http://127.0.0.1:8795
- 비용: Cloud Run은 요청을 처리하는 동안만 과금되는 방식이라, 가끔 하는 정도면 무료 사용량 안에 들 가능성이 큽니다. AI는 방장의 Gemini 키로 부릅니다.

## 맥 판 (예전 방식, 그대로 됩니다)

방장 맥에서 `server.py`를 켜 두고 그 맥의 브라우저가 판정을 맡는 방식입니다. 인터넷 서버 없이 집에서만 할 때 씁니다. 참가자는 같은 와이파이 주소(`--lan`)나 GitHub Pages(https://allampaca-max.github.io/sealed-word/)로 들어옵니다.

### 방장: 켜기

```bash
cd sealed-word
python3 server.py
```

| 열 주소 (방장 맥에서) | 하는 일 |
|---|---|
| http://127.0.0.1:8793 | 로비. 방 만들기(방장도 같이 플레이) · 봇과 연습 |
| http://127.0.0.1:8793/?referee | **심판 방.** 이 맥은 판정만, 사람은 모두 폰으로 |

로비에 `판정 엔진 연결됨`이 보이면 준비 완료입니다. 방장 화면의 링크 복사는 Pages 주소(`https://allampaca-max.github.io/sealed-word/?join=코드`)로 나옵니다.

| 실행 | AI |
|---|---|
| `python3 server.py` | Gemini (키체인의 `GEMINI_API_KEY`, 기본 `gemini-3.5-flash-lite`) |
| `LLM=claude python3 server.py` | 내 Claude 요금제의 Haiku (`claude -p`). 터미널에서 `claude`를 한 번 실행해 로그인해 두어야 함 |

- 판정 한 번에 Gemini Flash-Lite로 약 1초. Claude CLI는 매번 프로그램을 새로 띄우므로 더 느리고, 요금제 사용량에서 빠집니다.
- 한 번 매긴 단어 쌍은 `cache.json`에 저장되어 다음부터는 AI를 부르지 않고 같은 점수를 씁니다(저장소에는 올리지 않음).
- `MAX_CALLS`(기본 1500): 서버 한 번 켤 때 AI 호출 한도.
- `--lan`: **집에서 할 때 권장.** 참가 링크가 같은 와이파이 주소(`http://<맥 IP>:8793`)로 나오고, 그 주소로 들어온 폰은 게임 메시지도 맥을 거쳐 주고받습니다. WebRTC 직접 연결이 필요 없어서 공유기와 상관없이 됩니다. AI 판정은 여전히 이 맥에서 온 요청만 받습니다.
- `SHARE_URL=…`: 참가 링크의 바탕 주소를 직접 정할 때.

`server.py`를 인터넷에 직접 열거나 터널로 내보내지 마세요. AI 호출은 방장 맥 안에서만 일어나도록 만들어져 있습니다.

**코드를 고쳤다면 push까지 하세요.** 맥 판에서 방장은 맥의 파일로, 참가자는 Pages의 파일로 게임을 돌리므로 둘이 달라지면 어긋날 수 있습니다. `main`에 push하면 1분쯤 뒤 Pages가 바뀝니다. 클라우드 판은 `cloud/deploy.sh`로 따로 올립니다.

### 이 맥은 심판만 (모두 폰으로)

맥 브라우저가 자리를 차지하지 않고 판정만 맡는 방입니다. 사람은 전부 폰으로 들어옵니다.

1. 맥: `python3 server.py`를 켜고 **http://127.0.0.1:8793/?referee** 를 열어 둡니다(로비의 "이 맥은 심판만" 버튼과 같음).
2. 폰: 심판 화면의 참가 링크(`https://allampaca-max.github.io/sealed-word/?join=코드`)를 열고 이름을 넣습니다. 방 코드는 이 맥에서 늘 같으니 폰에 즐겨찾기해 두세요.
3. **가장 먼저 들어온 사람이 진행자**가 되어 폰에서 설정 변경·봇 추가·시작·"대기실로"를 합니다. 진행자가 나가면 다음 사람이 이어받습니다. 인원은 들어온 사람 수(2~7명).

- **집에서:** `python3 server.py --lan`으로 켜고, 폰은 심판 화면의 와이파이 주소로 들어옵니다. 메시지가 맥의 서버를 거쳐 오가므로 확실히 됩니다.
- **밖에서:** `--lan` 없이 켜면 링크가 Pages 주소로 나오고, 폰과 집 맥이 WebRTC로 직접 연결해야 합니다. PeerJS의 무료 중계(TURN) 서버가 응답하지 않아서(2026-11 확인) 통신사·공유기 조합에 따라 연결이 안 될 수 있고, 그러면 폰에 "직접 연결이 막혔어요"가 뜹니다.
- 심판 화면에는 누구의 단어도 나오지 않습니다. 게임하는 사람 중 누구도 판정 브라우저를 갖지 않으니 몰래 엿볼 방법도 없습니다.
- 심판 탭이 새로고침되거나 닫혀도, 다시 `?referee`를 열면 진행 중이던 게임이 이어지고 폰들은 알아서 다시 붙습니다.
- **오래 켜 둘 때:** 탭은 닫지 말고 맥이 잠들지 않게 두세요(`caffeinate -dis`). 크롬은 설정 → 성능 → 메모리 절약에서 `127.0.0.1`을 "항상 활성 상태로 유지"에 넣어 두면 안전합니다. 숨은 탭에서도 시계와 연결 유지는 워커가 깨워서 돌립니다.

## 규칙 (이 구현 기준)

1. 2라운드. 라운드마다 모두 한 번씩 출제자가 되고, 순서는 라운드마다 무작위.
2. 시작하면 봉투(인원+2개, 먼저 고른 사람 것)를 하나 고르고, 안의 명사 5개 중 하나를 1라운드 비밀 단어로.
3. 출제자는 힌트(명사, 고유명사 가능)를 하나씩 내고, 비밀 단어와의 유사도가 모두에게 공개됩니다. AI는 ① 뜻 겹침 ② 같은 문맥에 함께 나오는 정도 ③ 관계(동의어·부분·용도 등)를 보고 0~100으로 매깁니다.
4. 기준 유사도 이상인 힌트가 나오면 힌트 끝. 기준 미달로 개수를 다 쓰거나 시간이 끝나면 비밀 단어와 **가장 가까운 말**이 자동 공개되고 힌트 끝.
5. 출제자를 뺀 모두가 답을 하나씩 적고 동시에 공개. 맞힌 사람 +1, 맞힌 사람이 있으면 그 출제자 차례 끝.
6. 아무도 못 맞히면 출제자가 1차 +1, 2차 +2, 3차 +3을 받고 다음 차 힌트로. 3차까지 못 맞히면 공개하고 다음 출제자.
7. 2라운드는 봉투에 남은 4개 중 하나로, **점수 두 배**. 끝나고 점수가 가장 높은 사람이 우승(동점 공동 우승).

원래 규칙에 없어서 정한 것:

- 힌트로 받지 않는 것: 비밀 단어 자체, 활용형(복수형 등), 다른 언어로 옮긴 말, 비밀 단어가 통째로 들어간 말(사다리 → 사다리차), 명사가 아닌 말, 이미 나온 힌트. 받지 않은 힌트는 개수에 넣지 않습니다. 동의어는 됩니다.
- 한 출제자의 힌트 보드는 2·3차로 이어지고 지난 차 오답도 남습니다. 차마다 힌트 개수와 시간은 새로.
- 자동 공개는 보드에 아직 없는 말 중 가장 가까운 말.
- 정답 인정: 띄어쓰기·대소문자·활용형·뻔한 오타, 그리고 다른 언어로 옮긴 말(봉투 단어의 한/영 짝). 동의어는 오답. 판정 전까지 답을 고칠 수 있고, 비우면 패스.
- AI 판정 중, 누가 끊긴 동안에는 시계가 멈춥니다. 봉투 고르기 90초, 2라운드 단어 고르기 60초가 지나면 무작위로 정해집니다.

## English

A word-deduction party game for 2–7 players on their own devices. Hide your word in a sealed envelope and work out everyone else's from their clues and an AI-judged similarity score. Same rules as above: two rounds, everyone hides once per round, up to 3 stages per hider (hider scores 1/2/3 when nobody solves it), round 2 doubles every score.

**Cloud version (default):** one Cloud Run service (us-central1) serves the page, runs every game, calls the AI and relays messages, so no Mac needs to be on and it works on any network (no WebRTC). Creating a room or practicing with bots needs the host password (remembered on that device for 30 days); friends join with just the link or 4-character code. The password lives only in the host Mac's keychain (`sealed-word-host`); the server holds a scrypt hash, and the Gemini key sits in Secret Manager, never in the browser. Rooms live in memory, so a server restart or redeploy closes open rooms. Redeploy with `cloud/deploy.sh`; rotate the password with `cloud/set-password.sh`.

**Mac version (still works):** the host runs `python3 server.py` on their Mac and opens http://127.0.0.1:8793 (or `/?referee` so everyone plays from phones). Only the host's Mac calls the AI (Gemini by default, or the host's Claude plan via `LLM=claude`). Guests on the same Wi-Fi use the Mac's address with `--lan`; from elsewhere they open https://allampaca-max.github.io/sealed-word/ and connect over WebRTC, which may fail on some mobile networks (PeerJS's free TURN relays didn't respond as of 2026-11).

## 파일

| 파일 | 내용 |
|---|---|
| `index.html`, `style.css` | 화면 |
| `engine.js` | 규칙 엔진(DOM·네트워크·AI 없음) |
| `host.js` | 게임 진행자·봇. 맥 판은 브라우저에서, 클라우드 판은 서버에서 같은 코드가 돈다 |
| `app.js` | 화면 그리기·네트워크(PeerJS, 중계)·맥 판의 방장/심판 화면·클라우드 판의 비밀번호와 방 열기 |
| `words.js` | 봉투 단어(한/영 짝 약 300개, 뜻이 둘로 갈리는 말은 뺌) |
| `i18n.js` | 한/영 문구와 규칙 |
| `prompts.json` | AI 판정·봇 프롬프트 (server.py와 cloud/llm.js가 함께 씀) |
| `cloud/server.js` | 클라우드 서버: 정해 둔 파일만 제공, 방마다 진행자 하나, 비밀번호, 긴 대기 방식 중계 (Node 내장 모듈만) |
| `cloud/llm.js` | 클라우드 서버의 AI 판정 (server.py의 판정 부분을 옮긴 것), 판정 캐시 |
| `cloud/auth.js` | 방장 비밀번호 해시·30일 인증·틀린 시도 제한 |
| `cloud/deploy.sh`, `cloud/set-password.sh` | Cloud Run에 올리기, 방장 비밀번호 만들기 |
| `Dockerfile`, `.gcloudignore` | Cloud Run 빌드 |
| `server.py` | 맥 판의 로컬 서버: 게임 파일 + AI(`/api/*`) + 같은 와이파이 중계, 판정 캐시 |
| `assets/` | 로비 그림·봉랍 아바타 7개·봉투·책상 천(Codex로 생성, 원본 PNG와 프롬프트는 `assets/src/`), 아이콘 |
| `tests/` | 규칙 테스트 |

```bash
/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc words.js engine.js tests/engine.test.js
```

## 알아 둘 점

- 남의 봉투와 비밀 단어는 각자의 화면으로 보내지 않습니다. 클라우드 판은 서버만 전부 알고 있어서 누구도 엿볼 수 없습니다. 맥 판은 판정을 맡은 방장 브라우저가 전부 알고 있으니, 방장이 개발자 도구를 열면 볼 수는 있습니다(심판 방이면 아무도 못 봄).
- AI 점수는 같은 쌍이라도 처음 매길 때마다 몇 점씩 흔들릴 수 있어서, 처음 매긴 값을 캐시에 고정합니다. 맥 판은 `cache.json`에, 클라우드 판은 서버 메모리에 둡니다(배포할 때 맥의 `cache.json`이 있으면 그것을 바탕으로 시작).
- AI 점수로는 95%가 거의 동의어에서만 나옵니다. 원래 규칙은 95%지만, 처음엔 90%로 해 보는 것도 좋습니다.
- 맥 판에서 Pages로 들어오는 경우(밖에서)는 WebRTC 직접 연결이 필요해서 일부 망에서는 안 될 수 있습니다. 클라우드 판과, 맥 판의 `--lan`은 이 문제가 없습니다.
