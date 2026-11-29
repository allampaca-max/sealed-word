#!/bin/bash
# 봉인 단어 클라우드 서버를 Cloud Run에 올린다 (지금 gcloud에 설정된 프로젝트).
# 처음 한 번은 cloud/set-password.sh 로 방장 비밀번호를 만들어 둔다.
#
#   cloud/deploy.sh                  기본: us-central1, 서비스 이름 sealed-word
#   REGION=asia-northeast3 cloud/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."
SERVICE="${SERVICE:-sealed-word}"
REGION="${REGION:-us-central1}"
KEY_SECRET="sealed-word-gemini-key"
PASS_SECRET="sealed-word-pass-hash"
PROJECT="$(gcloud config get-value project 2>/dev/null)"
SA="sealed-word@${PROJECT}.iam.gserviceaccount.com"

gcloud secrets describe "$PASS_SECRET" >/dev/null 2>&1 || { echo "먼저 cloud/set-password.sh 로 방장 비밀번호를 만드세요."; exit 1; }

# Gemini 키: 이 맥의 키체인(GEMINI_API_KEY) → Secret Manager. 화면에는 나오지 않는다.
if ! gcloud secrets describe "$KEY_SECRET" >/dev/null 2>&1; then
  security find-generic-password -s GEMINI_API_KEY -w | tr -d '\n' \
    | gcloud secrets create "$KEY_SECRET" --data-file=- --replication-policy=automatic >/dev/null
  echo "Gemini 키를 Secret Manager '$KEY_SECRET'에 올렸어요."
fi

# 이 서비스 전용 계정: 두 비밀만 읽을 수 있고 다른 권한은 없다
if ! gcloud iam service-accounts describe "$SA" >/dev/null 2>&1; then
  gcloud iam service-accounts create sealed-word --display-name="Sealed Word (Cloud Run)" >/dev/null
  echo "서비스 계정 $SA 를 만들었어요."
fi
for s in "$KEY_SECRET" "$PASS_SECRET"; do
  gcloud secrets add-iam-policy-binding "$s" --member="serviceAccount:$SA" \
    --role=roles/secretmanager.secretAccessor --condition=None >/dev/null
done

gcloud run deploy "$SERVICE" --source . --region "$REGION" --service-account "$SA" \
  --allow-unauthenticated --max-instances 1 --concurrency 200 --memory 512Mi --cpu 1 --timeout 60 \
  --set-secrets "GEMINI_API_KEY=${KEY_SECRET}:latest,HOST_PASS_HASH=${PASS_SECRET}:latest" \
  --set-env-vars "GEMINI_MODEL=${GEMINI_MODEL:-gemini-3.5-flash-lite}" \
  --quiet

URL="$(gcloud run services describe "$SERVICE" --region "$REGION" --format='value(status.url)')"
echo
echo "게임 주소: $URL"
