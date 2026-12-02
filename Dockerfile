# Mizan OSS / Enterprise Air-Gapped Container (Node 24 Zero-Dep)
FROM node:24-alpine

RUN apk add --no-cache git
WORKDIR /app

COPY package.json ./
COPY bin/ ./bin/
COPY action-center/ ./action-center/
COPY hub-mcp/ ./hub-mcp/
COPY ops/distill-lesson.mjs ops/feed-sync.mjs ops/session-hook.mjs ops/POLICY.example.json ./ops/
COPY feed/ ./feed/
COPY knowledge/ ./knowledge/

ENV NODE_ENV=production \
    BRAIN_ROOT=/data/brain \
    BRAIN_AC_PORT=4321

RUN mkdir -p /data/brain/ops && chown -R node:node /app /data/brain
USER node

EXPOSE 4321
VOLUME ["/data/brain"]

CMD ["node", "action-center/server.mjs"]
