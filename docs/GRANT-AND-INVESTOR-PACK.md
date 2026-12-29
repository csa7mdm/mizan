# Mizan OS v1.4.0: Grant & Investor Pack

> **Evidence Standard:** Every historical and technical metric in this document comes strictly from `README.md`, `ops/CLOUD-BENEFITS.md`, and `benchmarks/testing-squad-v1.4.0-20261207.json`. No revenue or external user counts are claimed or invented; forward-looking figures are explicitly marked `[Simulated / Target]`.

---

## 1. Executive Summary
**Mizan OS** (`v1.4.0`, under parent entity **Maqam** / `https://maqam.dev`) is a zero-dependency, local-first multi-agent control plane and fair-quota orchestrator for **Claude Code**, **Codex CLI**, **Cursor**, **OpenCode**, and **Antigravity**. It replaces SaaS lock-in, prompt-prefix bloat, and exposed localhost dashboards with a hardened Node 24 control plane, `stdio` SQLite FTS5 knowledge hub, and automated 6-pillar QA verification.

---

## 2. Technical Moat
- **Zero-Dependency Native Core:** Built on Node 24 standard library (`node:sqlite` FTS5, `node:crypto` Ed25519, `node:http`) with zero runtime npm dependencies, avoiding supply-chain drift and external SaaS outages.
- **Empirical Prefix Reduction:** Cuts installed skills per agent from `1,247-1,265` down to `6-11`, reducing fixed prefix tokens from `50,644+` down to `278-2,986` tokens (~94% reduction, keeping fixed prefixes well under the `15k` ceiling).
- **Verified 6-Pillar QA Squad (`benchmarks/testing-squad-v1.4.0-20261207.json`):**
  - **64/64 checks passing** (`0` failed, `0` defects) in `18,129ms` (~18.1s) on ephemeral isolated server execution.
  - **Browser E2E (`22/22` PASS):** `49ms` `domContentLoadedMs`, `116ms` `fullyLoadedMs`, `0px` mobile horizontal overflow at `375x812` across all 6 EN/AR (`ltr`/`rtl`) views (`operate`, `arena`, `ops`), `0` duplicate IDs, `0` unnamed WCAG buttons/controls, `0` console/page/HTTP errors.
  - **Concurrent Stress (`0%` error rate, `788 KB` server RSS delta):** `/api/health` at `2,670.02 RPS` (`p95=25.2ms`), `/api/state` at `1,037.41 RPS` (`p95=20.12ms`), security/QR pair at `1,396.98 RPS` (`p95=8.96ms`), and FTS5 knowledge search at `1,227.93 RPS` (`p95=11.41ms`).
  - **Subsystem Truth (`8/8` PASS):** `hub-mcp`, `qr-totp`, `lesson-distill-trigger`, `mizan-update`, `lint-hygiene`, `viz-render`, `performance-sim`, and `map-eval`.
- **Cryptographic Knowledge & Diff Integrity:** 7-stage fail-closed lesson distiller with Shannon entropy + regex secret scanning, Ed25519 signature verification, and SHA-256 invalidated-on-edit diff receipts (`PASS` automatically flips to `STALE` on edit).
- **Automated Zero-Token Operations:** Weekly OS health & skill ROI audits run at `0` LLM tokens; new Three-Workspace Venture Triads (`23` files) bootstrap in `< 1` second.

---

## 3. Unit Economics (`$0/mo` Baseline Infrastructure)
Mizan's local-first architecture requires `$0/mo` server infrastructure for individual developers and local teams. Verified live credits and zero-cost compute tiers (`ops/CLOUD-BENEFITS.md`):
- **Local Control Plane Baseline:** `$0/mo` (runs locally on Windows/macOS/Linux or self-hosted Docker).
- **Verified Live Cloud & AI Credits:**
  - **Google AI Ultra + GCP Credits:** `$145.43` active credits + `$40/month` recurring Gen AI/Cloud credits; Always-Free `e2-micro` VM (`$1.00` hard budget alert).
  - **Microsoft for Startups:** `$200.00` live Azure credit (for Azure AI Foundry / Container Apps), with `[Target]` upgrade path to `$1,000-$5,000` upon portal domain/entity verification.
  - **OpenAI Verified Organization (`Maqam`):** `$5` prepaid balance (`Auto-reload = OFF`) + free daily shared-traffic non-PII pool (up to `250,000` flagship tokens/day and `2,500,000` mini/nano tokens/day, `$1.00/mo` hard cap).
  - **Zero-Cost GPU Offload:** Hugging Face ZeroGPU Spaces (`$0`) and Google Colab compute units (included) offload TTS, Whisper transcription, and open-model benchmarks.
- **Credit Pipeline `[Simulated / Target]`:** Google for Startups Start Tier (`$2,000` target GCP credits) and AWS Activate Founders (`$1,000` target credits).

---

## 4. Security & Compliance Posture
- **OWASP API Fuzzing (`testing-squad-v1.4.0-20261207.json`, `0` defects):**
  - **DNS Rebinding & CSRF:** Malicious `Host` headers (`evil.com`, `127.0.0.1.evil.com`) and untrusted `Origin` headers rejected with HTTP `403`.
  - **Authentication & Replay:** Missing, empty, wrong-length, and forged same-length Bearer tokens rejected with HTTP `401`; one-time QR pairing codes invalidated after first consumption (immediate replay -> `401`).
  - **Input & Traversal Hardening:** Malformed JSON (`400`), oversized `1.2MB` body (`413`), non-HTTPS / `javascript:` webhook URIs (`400`), and dotdot path traversal blocked with `0` leaked token bytes.
  - **Fail-Closed State:** Corrupt security flags or missing TOTP secret when `requireTotpLocal=true` fail closed with HTTP `503`.
- **Offline 2FA & Zero-PII Policy:** Localhost and remote Tunnel/Tailscale access protected by 60s QR pairing + offline RFC 6238 TOTP (`requireTotpLocal` tested `401` without TOTP -> `200` with valid TOTP). Shared cloud token pools strictly enforce a Zero-PII / non-financial data boundary.

---

## 5. Commercial Path (Open-Core Strategy)
1. **Bottom-Up Adoption (MIT open-source core):** Free local-first distribution via `npm`, Docker (`node:24-alpine`), and GitHub under the MIT license (see `LICENSE`), for anyone, including commercial use.
2. **B2B Architecture & Security Audits `[Target]`:** Paid hardening, multi-agent workflow optimization, and custom verification harness engagements via Maqam (`https://maqam.dev`).
3. **Mizan Cloud Commercial License `[Target]`:** Paid licensing for Mizan Cloud, the separate hosted enterprise edition, for teams requiring SSO/SAML/RBAC, team-shared Hub MCP stores, policy-as-code immutable audit trails, and air-gapped on-premises deployment (`README.md` Enterprise roadmap). The open-source core in this repository stays MIT.

*(Note: Revenue, customer counts, and enterprise pipeline conversions are currently `$0` / unlaunched; all commercial tiers represent planned monetization paths.)*

---

## 6. Runway & Ask (Founder Placeholder)
- **Current Stage:** Bootstrapped `v1.4.0` shipped product with verified local test suite and live zero-cost cloud baseline.
- **Runway:** `[FOUNDER PLACEHOLDER: Insert current monthly burn & runway months]`
- **Grant / Investment Ask:** `[FOUNDER PLACEHOLDER: Insert target non-dilutive grant or seed amount, milestone allocation, and 6-12 month targets]`
- **Contact:** `ahmed@maqam.dev` | `https://maqam.dev`
