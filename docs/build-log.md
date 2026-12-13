# Mizan OS v1.4.0 Engineering Build Log

Raw verified milestone log for Mizan OS (`v1.4.0`), derived directly from repository commits and telemetry reports.

---

## Wave 0: Prefix Diet & Context Hygiene (`009c78b`)
- Trimmed `LESSONS.md` from `40` entries to `14` universal invariants (hard cap `20`, target `<= 15`).
- Deduplicated `LESSONS-ARCHIVE.md` and extracted domain-specific rules into `knowledge/` (`windows-exfat.md`, `windows-quirks.md`, `mizan-ui.md`, `safy.md`), keeping them indexed via `hub-mcp` at `0` upfront prefix tokens.
- Added Tier-1 Visual Grammar to `AGENTS-CORE.md` and aligned `TOKEN-OPTIMAL-PLAYBOOK.md`.
- Measured outcome: `-64.9%` prompt prefix reduction (with `README.md` documenting ~94% end-to-end fleet prefix savings from `50,644+` down to `278-2,986` fixed tokens).

---

## Wave 1 & Wave 2: Security Quartet, Proxy, `mizan-dag` & `mizan-verify` (`525de44`, `eca8299`, `284997e`, `07eb784`, `cfdee92`, `37bc01c`)
- **P1 Security Quartet (`525de44`):** Removed stdout token leak, bound Tailscale IP explicitly (never `0.0.0.0`), removed `shell:true` codex fallback, enforced fail-closed `400` on unregistered `projectPath`, dropped `*.trycloudflare.com` wildcard, and added Host/Origin CSRF allowlists to `mizan-lens`.
- **Blue-Green Hot-Swap Proxy (`ops/mizan-proxy.mjs`):** Zero-dependency Node 24 proxy (`:4321` -> `:4322/:4323`) with `/api/health` readiness gate and `0ms` rollback.
- **Observability & Guards:** Shipped `ops/usage-core.mjs` (`mizan.event.v1`), `ops/circuit-breaker.mjs` (3-gram loop detection + JSONL noise filtering), `ops/preflight-injector.mjs`, `ops/openai-free-pool.mjs` (PII/secret scrubber), and PWA `manifest.json`.
- **Pure-Rust `mizan-dag` (`eca8299`):** Built zero-crate (`forbid(unsafe_code)`) Rust DAG scheduler executing `5,000` Monte Carlo schedule runs in `1.6ms-2.71ms` (`264 KB` binary, `0` LLM tokens).
- **CLI & Verification (`284997e`, `wave1-telemetry.jsonl`):** Shipped `mizan verify/init/sync` CLI; `mizan-verify` fast mode passed `10/10` checks; repo-entry probe verified `30/30` PASS after `ai-os-core` retirement (`37bc01c`).

---

## Wave A: QR/TOTP, Hub-MCP, Docker/Update, Testing Squad 64/64, Cloudflare Tunnel & Super-View (`c1b3fa0` .. `fa29253`)
- **Offline QR Pairing + TOTP (`c1b3fa0`, `d0b51f6`):** Built zero-dep `ops/qr-totp.mjs` (ISO 18004 SVG QR v1-10, RFC 6238 offline TOTP 2FA, 60s single-use pairing codes). Fixed stale-token `429` lockout loop and cached Tailscale IP for a `9.2x` QR pairing speedup.
- **Hub-MCP 4x Optimization (`c1b3fa0`):** Recursive `25/25` knowledge indexing with section/table chunking, Arabic normalization, `27.5ms` warm SQLite disk cache, FTS5 fallback, and `ops/lesson-distill-trigger.mjs`.
- **Docker & Verified Updates (`c1b3fa0`, `6ed9782`):** Added `ops/mizan-update.mjs` (ETag + SHA-256 verification + blue-green swap), hardened non-root `node:24-alpine` `Dockerfile`/`docker-compose.yml`, and remediated all `5/5` Codex Wave A security audit findings (fail-closed TOTP/flags, hub-mcp isolation, `.dockerignore`). Wired `23/23` `mizan test` suites PASS.
- **6-Pillar Mizan Testing Squad (`dfbc6f2`, `benchmarks/testing-squad-v1.4.0-20261207.json`):**
  - Executed `64/64` automated checks PASS (`0` defects, ~17s-18.1s wall time) across ephemeral server instances: `22/22` Browser E2E (Edge/Playwright, `0px` mobile RTL/LTR overflow across 6 modes, WCAG 2.2 AA labels), `33/33` Stress & OWASP Fuzz (`28/28` OWASP fuzz checks PASS, `0` token leaks, `/api/state` `1,037-1,514` RPS, QR/security `1,397-1,591` RPS, `/api/health` `2,670-3,995` RPS), and `8/8` subsystem truth checks.
  - Resolved 8 discovered issues including mtime-aware `fullStateCache`, clean `400`/`413` JSON parsing, ephemeral `boundPort` reporting, RTL mobile overflow, and WCAG `<select>` labels.
- **Cloudflare Tunnel Remote Pairing (`49185ca`):** Added Cloud HTTPS QR pairing (`mizan.maqam.dev`) and `CF-Connecting-IP` remote auth isolation.
- **Founder Lab vs. Public Demo Switcher & Super-View (`fa29253`):** Added 1-click Founder R&D Lab vs. Public Demo UI switcher (`Alt+D`), Zero-Leak privacy mask, live UI Origin Inspector, and `ops/UI-FEATURES.json` Super-View feature registry (`/super`).

---

## Wave B: Open-Bench-2027 Deterministic BYOK Benchmark (`feat/open-bench-2027`)
- **Zero-Dep Benchmark Core (`open-bench/`):** Added 10 deterministic public tasks (`json_equal`, `exact`, isolated `node:vm` `js_function` checkers, `<= 2k` input tokens, zero LLM judge), 5 CLI/HTTP adapters (`ollama`, `opencode/*-free`, `codex`, `claude`, `agy`) with quota-floor guards, empty stdin, hard timeout, owned process-tree kill, and honest `null` telemetry.
- **6 Verified Baseline Runs (`open-bench/submissions/`, `runs/COMPARISON.md`):** `claude/haiku` (`10/10`, `3.62s` med, `1,164` tok/pass), `opencode/deepseek-v4.1-flash-free` (`10/10`, `2.97s` med, `9,694` tok/pass, `$0`), `codex/gpt-6.1-sol` (`10/10`, `26.98s` med, `10,263` tok/pass), `agy/gemini-4-neon-medium` (`10/10`, `15.31s` med, `31,233` tok/pass), `ollama/qwen2.5:7b` (`8/10`, `2.42s` med, `221` tok/pass, `$0`), and `ollama/qwen2.5-coder:7b` (`6/10`, `2.77s` med, `307` tok/pass, `$0`).
- **PR-First CI, Codex Audit Remediation & MCP/CLI Integration:** Hardened `runner.mjs` (native `.exe` shim unwrapping + stdin `-` transport + file-backed bounded timeout + strict null honesty), `validate-submission.mjs` (full summary recomputation, `public-verified` enforcement, strict key allowlists, email/drive-path redaction), `compare.mjs` (submissions fallback + deduplication + no-clobber), and `bench-tool.mjs` (`run-` prefix + parent/overwrite guard). Added Day-0 hardened `.github/workflows/open-bench-pr.yml` and `mizan bench` CLI/MCP (`hub-mcp/selftest.mjs` PASS).
