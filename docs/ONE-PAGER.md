# Mizan OS v1.4.0: Enterprise & Partner One-Pager

**Local-First Multi-Agent Control Plane & Fair-Quota Orchestrator**

## The Problem
Engineering teams running 3 to 5 AI coding agents in parallel face three systemic bottlenecks:
- **Multi-Agent Chaos:** Overlapping file edits, uncoordinated terminals, infinite retry loops, and zero unified observability.
- **Silent Token Bloat:** Stacked MCP tool schemas and bloated instruction files consume tens of thousands of fixed prefix tokens before a single line of code is written.
- **Unverified LLM Edits:** Localhost dashboards exposed to DNS rebinding/CSRF, stale verification claims after subsequent edits, and no deterministic pre-merge quality gate.

## The Solution: Mizan OS v1.4.0
Mizan unifies **Claude Code**, **Codex CLI**, **Cursor**, **OpenCode**, and **Antigravity** under one hardened, zero-dependency control plane:
- **Zero-Dep Local Control Plane:** Node 24 native HTTP + SSE server (`127.0.0.1:4321`) with bilingual EN/AR (RTL) UI, Founder Lab vs. Public Demo switcher (`Alt+D`), and worktree isolation.
- **5-Agent Fleet & Pure-Rust `mizan-dag`:** Quota-aware routing across 5 agents paired with a zero-crate, `forbid(unsafe_code)` Rust DAG conflict-merging scheduler.
- **6-Pillar QA Squad (`mizan qa`):** Ephemeral Browser E2E, RTL/mobile layout check, WCAG 2.2 AA audit, stress benchmarking, OWASP API fuzzing, and subsystem truth verification.
- **Offline QR/TOTP Security:** Zero-dep ISO 18004 SVG QR 60-second one-time pairing codes plus offline RFC 6238 TOTP 2FA and Host/Origin CSRF guards.
- **Hub-MCP SQLite FTS5:** 8-tool `stdio` MCP server (`node:sqlite` FTS5) indexing rules, lessons, and playbooks at zero upfront prefix tokens.

## Verified Metrics (Measured on Mizan OS v1.4.0)
| Capability | Verified Benchmark |
| :--- | :--- |
| **6-Pillar QA Suite** | **64/64 PASS** (`0` defects) in **~17s** (`17.0s-18.1s`) |
| **UI Navigation Load** | **107ms** nominal (`95ms-116ms` measured `fullyLoadedMs`) |
| **Control Plane API (`/api/state`)** | **1,514 RPS**, `p95 = 12.6ms`, `0%` errors |
| **Security & QR Endpoint** | **1,591 RPS**, `p95 = 8.2ms`, `0%` errors |
| **OWASP Security Fuzzing** | **28/28 PASS** (`403` Host/Origin, `401` auth/replay, `400`/`413` parser, `0` token leaks) |
| **Prompt Prefix Diet** | **-64.9%** prompt prefix reduction (up to **~94%** fleet-wide reduction vs. unoptimized baselines) |
| **Rust `mizan-dag` Scheduler** | **1.6ms** 5,000-run Monte Carlo schedule (zero external crates) |

## Deployment & Licensing
- **Distribution:** `npm` (`mizan-os@1.4.0`), hardened non-root `node:24-alpine` Docker (`ghcr.io/csa7mdm/mizan:1.4.0`), and Cloudflare Tunnel HTTPS pairing (`mizan.maqam.dev`).
- **License:** The open core (local control plane, Hub MCP, guards, continuity and measurement tools) is **MIT**. Hosted team services and enterprise governance (SSO/SAML, RBAC, team-shared hubs, policy management, air-gapped on-prem support) are a separate **Commercial Enterprise License** `[Target]`.

## Contact
- **Founder / Maintainer:** Ahmed Mustafa (Maqam)
- **Email:** `ahmed@maqam.dev`
- **Web:** `https://maqam.dev`
