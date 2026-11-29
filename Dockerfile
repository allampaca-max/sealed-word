# 봉인 단어 · 클라우드 서버 (Cloud Run). 의존성 없음: Node 내장 모듈만 쓴다.
FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY index.html style.css app.js engine.js host.js i18n.js words.js ./
# cache.json(맥에서 쌓인 판정 결과)이 있으면 처음 점수의 바탕으로 쓴다
COPY prompts.json cache.json* ./
COPY assets/ ./assets/
COPY cloud/ ./cloud/
USER node
CMD ["node", "cloud/server.js"]
