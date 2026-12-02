# 07 — Security & Threat Model

Local AI agent dashboards and MCP servers have shell, filesystem, and API-key authority. Mizan rejects the broken **"localhost is trusted"** assumption.

## Threats Mitigated by Design

| Threat Vector | How Attackers Exploit Typical Tools | Mizan Mitigation |
| :--- | :--- | :--- |
| **DNS Rebinding** | Malicious website rebinds its domain to `127.0.0.1` to bypass CORS and hit local dashboards/MCPs. | Strict `Host` allowlist (`127.0.0.1`, `localhost`, `[::1]`, Tailscale `100.64.0.0/10`, `*.ts.net`); all others get `403 Forbidden`. |
| **Cross-Site Request Forgery (CSRF)** | External web page sends silent `POST` requests to localhost agent APIs. | Strict `Origin` validation (`403 Forbidden`) + mandatory `Authorization: Bearer` token verified with `crypto.timingSafeEqual`. |
| **Exposed HTTP MCP / RCE** | Unauthenticated HTTP/SSE MCP endpoints or unsanitized `exec()` calls. | `hub-mcp` uses **`stdio` transport only** (zero network ports) and strictly parameterized SQLite queries + allowlisted paths. |
| **Cloud Relay Plaintext Exposure** | Public tunnels terminating TLS at a third-party edge or chat bots carrying source code. | Remote mobile access uses **Tailscale WireGuard E2EE**; optional push webhooks send **only** Decision ID and title (zero code/secrets). |
| **Secret Leaks to Git** | Accidental commits of tokens or API keys. | `ops/.ac-token` & `ops/.notify-webhook` are gitignored + dual secret scanning (`lesson.py scan` + `hooks/pre-commit` + CI `gitleaks`). |
| **Goodhart's Law Self-Modification** | Autonomous agents weakening tests or security gates to pass metrics. | Agents may never auto-edit `AGENTS-CORE.md`, CI security gates, or test assertions without explicit Founder review. |
