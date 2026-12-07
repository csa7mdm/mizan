# Mizan Docker & Organic Registry Launch Guide (`v1.4.0`)

Hardened, zero-dependency Node 24 container (`node:24-alpine`, non-root `mizan` user, `/data` persistent state, loopback-only host bind `127.0.0.1:4321`).

---

## 1. One-Line `docker run` Quickstart

```bash
docker run -d --name mizan-control-plane --restart unless-stopped -p 127.0.0.1:4321:4321 -v mizan-data:/data ghcr.io/csa7mdm/mizan:latest
```

Verify health on the host loopback interface:

```bash
curl -fsS http://127.0.0.1:4321/api/health
```

Or run with Compose (`docker-compose.yml` binds `127.0.0.1:4321:4321` and mounts named volume `mizan-data:/data`):

```bash
docker compose up -d --build
```

---

## 2. Organic Registry & Distribution Checklist

- [ ] **GitHub Container Registry (GHCR):** Tag and push multi-arch (`linux/amd64,linux/arm64`) image to `ghcr.io/csa7mdm/mizan:1.4.0` and `ghcr.io/csa7mdm/mizan:latest` (OCI labels linked to `https://github.com/csa7mdm/mizan`).
- [ ] **Docker Hub (`csa7mdm/mizan`):** Mirror the same signed digest (`1.4.0`, `latest`) with README quickstart, `EXPOSE 4321`, and `VOLUME /data` documentation.
- [ ] **Docker MCP Catalog (`docker/mcp-registry`):** Submit `hub-mcp/server.json` + container entrypoint (`node hub-mcp/index.mjs`) with zero-network `stdio` tool metadata.
- [ ] **Glama (`glama.json` + `https://glama.ai/mcp/servers/csa7mdm/mizan`):** Verify `glama.json` schema (`$schema`, `maintainers`, `node:24-alpine` Dockerfile build) passes automated Glama inspection for License + Security badges.
- [ ] **Smithery (`smithery.yaml` / registry listing):** Publish `hub-mcp` server configuration (`mizan mcp`) and `mizan-os@1.4.0` npm package metadata for 1-click client install.

---

## 3. Enterprise Persistent-Volume Upgrade Flow (Zero Data Loss)

All runtime state (`LESSONS.md`, `ops/.ac-token`, `ops/FLEET-STATUS.json`, `ops/DECISION-QUEUE.json`, `ops/security-flags.json`) lives in the persistent volume `mizan-data` mounted at `/data`.

1. **Snapshot state (excludes `.ac-token`):**
   ```bash
   node ops/mizan-update.mjs --backup-state
   ```
2. **Check release & verify artifact digest (fail-closed):**
   ```bash
   node ops/mizan-update.mjs --channel stable --check --json
   node ops/mizan-update.mjs --verify-sha256 mizan-os-1.4.0.tgz <EXPECTED_SHA256>
   ```
3. **Pull & Blue-Green Container Swap:**
   ```bash
   docker pull ghcr.io/csa7mdm/mizan:1.4.0
   docker stop mizan-control-plane
   docker rename mizan-control-plane mizan-control-plane-blue
   docker run -d --name mizan-control-plane --restart unless-stopped -p 127.0.0.1:4321:4321 -v mizan-data:/data ghcr.io/csa7mdm/mizan:1.4.0
   curl -fsS http://127.0.0.1:4321/api/health
   ```
4. **Instant Rollback (if health check fails):**
   ```bash
   docker rm -f mizan-control-plane && docker rename mizan-control-plane-blue mizan-control-plane && docker start mizan-control-plane
   ```

---

## 4. Ecosystem Snowball Links (Rule #8)

Mizan powers and integrates across the zero-dependency local-first AI stack:

- **Mizan Control Plane:** https://github.com/csa7mdm/mizan
- **a2a-gateway (Rust Edge A2A Protocol Gateway):** https://github.com/csa7mdm/a2a-gateway
- **langextract-core (Rust + PyO3 Grounded Extraction):** https://github.com/csa7mdm/langextract-core
- **maqam-proof (Zero-Upload Receipt Verification):** https://github.com/csa7mdm/maqam-proof
