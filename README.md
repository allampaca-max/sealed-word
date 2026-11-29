# 봉인 단어 · Sealed Word

2~7명이 각자 기기에서 하는 단어 추리 게임. 내 단어는 봉투 속에 숨기고, 남의 단어는 힌트와 **유사도**로 알아냅니다. 유사도는 AI 심판(LLM)이 매깁니다.

**▶ 참가하기 / Join: https://allampaca-max.github.io/sealed-word/** (방 코드 4자리를 넣으면 됩니다. 방은 방장 맥에서만 열 수 있어요.)

- 방장 맥에서 `server.py`를 켜 두면, 그 맥의 브라우저가 판정을 맡습니다. **AI는 방장 맥만 부릅니다.**
- 참가자는 방 코드로 들어옵니다. **같은 와이파이**에서는 방장 맥 주소로 열어서 메시지도 맥의 `server.py`를 거쳐 오가고(WebRTC 없음), **밖에서는** GitHub Pages 화면을 열고 PeerJS(WebRTC)로 방장 맥에 직접 붙습니다. 어느 쪽이든 참가자 기기는 AI를 부르지 못합니다.
- 이 저장소에는 키가 없습니다. 키는 방장 맥의 키체인에만 있고, Pages는 HTML/JS/그림만 내려줍니다. 그래서 Pages 주소에서는 누구도 방을 열 수 없습니다.
- 2~7인, 화면 언어 한국어/English(사람마다 달라도 됨), 봉투 단어 한국어/English(방 설정).
- 설정: 힌트 시간 5/10/15분, 힌트 개수 5/10개, 기준 유사도 80/85/90/95%, 정답 시간 1/3/5분.
- 빈 자리는 AI 봇으로 채울 수 있고, **봇과 연습**도 됩니다(봇도 같은 AI로 힌트를 내고 답을 맞힘).
- **이 맥은 심판만:** 맥은 판정만 하고 사람은 모두 폰으로 하는 방(아래).
- 끊김 후 자동 재연결, 방장 **이어하기**, 일시정지, 이모지, 지난 출제 다시 보기.

## 방장: 켜기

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

**코드를 고쳤다면 push까지 하세요.** 방장은 맥의 파일로, 참가자는 Pages의 파일로 게임을 돌리므로 둘이 달라지면 어긋날 수 있습니다. `main`에 push하면 1분쯤 뒤 Pages가 바뀝니다.

## 이 맥은 심판만 (모두 폰으로)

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

The host runs `python3 server.py` on their Mac and opens http://127.0.0.1:8793 (or http://127.0.0.1:8793/?referee to make the Mac a referee only, so everyone plays from phones; the first to join leads). Only the host's Mac calls the AI (Gemini by default, or the host's Claude plan via `LLM=claude`, which needs a one-time `claude` login in a terminal); no key is in this repo. Guests join with the 4-character code: on the same Wi-Fi, run the server with `--lan` and open the Mac's address, so messages go through `server.py` with no WebRTC needed; from elsewhere, open **https://allampaca-max.github.io/sealed-word/** and connect over WebRTC (PeerJS's free TURN relays didn't respond as of 2026-11, so some mobile networks may not connect). Rooms can't be created from the Pages address. Display language is per player; envelope words are Korean or English per room.

## 파일

| 파일 | 내용 |
|---|---|
| `server.py` | 방장용 로컬 서버: 게임 파일 제공 + 유사도·가장 가까운 말·정답 판정·봇 AI (`/api/*`), 판정 캐시 |
| `index.html`, `style.css` | 화면 |
| `engine.js` | 규칙 엔진(DOM·네트워크·AI 없음) |
| `words.js` | 봉투 단어(한/영 짝 약 300개, 뜻이 둘로 갈리는 말은 뺌) |
| `app.js` | 진행·AI 호출·봇·네트워크(방장 + 참가자 최대 6, 심판 방은 참가자 최대 7)·심판 화면·그리기 |
| `i18n.js` | 한/영 문구와 규칙 |
| `assets/` | 로비 그림·봉랍 아바타 7개·봉투·책상 천(Codex로 생성, 원본 PNG와 프롬프트는 `assets/src/`), 아이콘 |
| `tests/` | 규칙 테스트 |

```bash
/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc words.js engine.js tests/engine.test.js
```

## 알아 둘 점

- 남의 봉투와 비밀 단어는 각자의 화면으로 보내지 않습니다. 다만 판정을 맡은 방장 브라우저는 전부 알고 있으니, 방장이 개발자 도구를 열면 볼 수는 있습니다.
- AI 점수는 같은 쌍이라도 처음 매길 때마다 몇 점씩 흔들릴 수 있어서, 처음 매긴 값을 캐시에 고정합니다. 캐시를 지우려면 `cache.json`을 지우세요.
- AI 점수로는 95%가 거의 동의어에서만 나옵니다. 원래 규칙은 95%지만, 처음엔 90%로 해 보는 것도 좋습니다.
- Pages로 들어오는 경우(밖에서)는 WebRTC 직접 연결이 필요합니다. 중계 서버 없이 되는지는 양쪽 네트워크에 달려 있어서, 회사·학교 망이나 일부 통신사 망에서는 안 될 수 있습니다. 같은 와이파이에서는 `--lan`으로 맥을 거치면 이 문제가 없습니다.
