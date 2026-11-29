#!/bin/bash
# 방장 비밀번호를 만들어 이 맥의 키체인에 넣고, 서버(Secret Manager)에는 해시만 올린다.
# 비밀번호는 화면에 나오지 않는다. 보려면: 키체인 접근(Keychain Access)에서 'sealed-word-host' 검색,
# 또는  security find-generic-password -s sealed-word-host -w
#
#   cloud/set-password.sh            무작위 비밀번호 (abcde-fghij-kmnpq 모양)
#   cloud/set-password.sh --choose   직접 정하기 (입력이 화면에 보이지 않음)
#
# 바꾼 뒤에는 cloud/deploy.sh 로 다시 올려야 서버에 반영된다. 예전 기기의 30일 인증도 함께 풀린다.
set -euo pipefail
cd "$(dirname "$0")/.."
KC_SERVICE="sealed-word-host"
SECRET="sealed-word-pass-hash"

if [ "${1:-}" = "--choose" ]; then
  read -rs -p "새 방장 비밀번호: " PW; echo
  read -rs -p "한 번 더: " PW2; echo
  [ "$PW" = "$PW2" ] || { echo "두 번 입력한 것이 달라요."; exit 1; }
  [ "${#PW}" -ge 8 ] || { echo "8자 이상으로 해 주세요."; exit 1; }
  unset PW2
else
  PW="$(node cloud/auth.js gen)"
fi

security add-generic-password -U -a sealed-word -s "$KC_SERVICE" -l "봉인 단어 방장 비밀번호" -w "$PW"
HASH="$(printf %s "$PW" | node cloud/auth.js hash)"
unset PW

if gcloud secrets describe "$SECRET" >/dev/null 2>&1; then
  printf %s "$HASH" | gcloud secrets versions add "$SECRET" --data-file=- >/dev/null
else
  printf %s "$HASH" | gcloud secrets create "$SECRET" --data-file=- --replication-policy=automatic >/dev/null
fi
unset HASH
echo "방장 비밀번호를 키체인 '$KC_SERVICE'에 저장했고, 해시를 Secret Manager '$SECRET'에 올렸어요."
echo "서버에 반영하려면: cloud/deploy.sh"
