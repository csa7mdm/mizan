# Mizan OSS / Enterprise Air-Gapped Container (Node 24 Zero-Dep)
FROM node:24-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54

RUN apk add --no-cache git \
    && addgroup -S mizan \
    && adduser -S -G mizan mizan

LABEL io.modelcontextprotocol.server.name="io.github.csa7mdm/mizan"

WORKDIR /app

COPY package.json LICENSE README.md bootstrap.sh ./
COPY bin/ ./bin/
COPY action-center/ ./action-center/
COPY hub-mcp/ ./hub-mcp/
COPY ops/*.mjs ops/POLICY.example.json ops/UI-FEATURES.json ./ops/
COPY ops/recipes/ ./ops/recipes/
COPY feed/ ./feed/
COPY knowledge/BROWSER-PLAYBOOK.md knowledge/MOBILE-PLAYBOOK.md knowledge/TOKEN-OPTIMAL-PLAYBOOK.md ./knowledge/

ENV NODE_ENV=production \
    MIZAN_BRAIN_ROOT=/data \
    BRAIN_ROOT=/data \
    BRAIN_AC_PORT=4321 \
    BRAIN_AC_HOST=0.0.0.0

RUN mkdir -p /data/ops /data/benchmarks /data/_scratch \
    && chown -R mizan:mizan /app /data

USER mizan

EXPOSE 4321
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4321/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "action-center/server.mjs"]
