# 07 - Security & Threat Model

Local AI agent dashboards and MCP servers have shell, filesystem, and API-key authority. Mizan rejects the broken **"localhost is trusted"** assumption.

## Threats Mitigated by Design

| Threat Vector | How Attackers Exploit Typical Tools | Mizan Mitigation |
| :--- | :--- | :--- |
| **DNS Rebinding** | Malicious website rebinds its domain to `127.0.0.1` to bypass CORS and hit local dashboards/MCPs. | Strict `Host` allowlist (`127.0.0.1`, `localhost`, `[::1]`, Tailscale `100.64.0.0/10`, `*.ts.net`) enforced in `checkHostAndOrigin` before any route or state mutation; all others get `403 Forbidden`. |
| **Cross-Site Request Forgery (CSRF)** | External web page sends silent `POST` requests to localhost agent APIs. | Strict `Origin` validation (`403 Forbidden`) + mandatory `Authorization: Bearer` token verified with `crypto.timingSafeEqual` + `429` auth lockout, all before any state-mutating route executes. |
| **Exposed HTTP MCP / RCE** | Unauthenticated HTTP/SSE MCP endpoints or unsanitized `exec()` calls. | `hub-mcp` uses **`stdio` transport only** (zero network ports) and strictly parameterized SQLite queries + allowlisted paths. |
| **Tool-Response Prompt Injection (Compromised Agent -> Control Plane)** | A coding agent reads untrusted tool output (web page, GitHub issue, dependency log, or external MCP response) containing hidden instructions that try to issue control-plane directives or exfiltrate secrets. | Read-only vs write worker isolation, fail-closed `scanInboundMarkdown()` (`ops/distill-lesson.mjs`), `Ed25519` signed community feeds, and strict prohibition against silent self-modification of rules or CI gates. |
| **Cloud Relay Plaintext Exposure** | Public tunnels terminating TLS at a third-party edge or chat bots carrying source code. | Remote mobile access uses **Tailscale WireGuard E2EE**; optional push webhooks send **only** Decision ID and title (zero code/secrets). |
| **Secret Leaks to Git** | Accidental commits of tokens or API keys. | `ops/.ac-token` & `ops/.notify-webhook` are gitignored + dual secret scanning (`lesson.py scan` + `hooks/pre-commit` + CI `gitleaks`). |
| **Goodhart's Law Self-Modification** | Autonomous agents weakening tests or security gates to pass metrics. | Agents may never auto-edit `AGENTS-CORE.md`, CI security gates, or test assertions without explicit Founder review. |

## Agent-to-Control-Plane Trust Boundary

Network-level guards (Host allowlists, Origin checks, Bearer tokens) stop external browsers and local attackers from hitting the Action Center, but **the trust boundary does not stop at the network layer**.

When a local agent consumes untrusted external content through a tool response, a prompt injection can attempt to pivot from the agent's context into control-plane actions. Mizan enforces defense-in-depth at this boundary:

1. **Pre-Mutation Request Gate:** In `action-center/server.mjs`, `checkHostAndOrigin`, `Bearer` token verification (`crypto.timingSafeEqual`), and `429` lockout run at the top of the HTTP handler before any route dispatch or state-mutating operation.
2. **Least-Privilege Worker Modes & Untrusted Content Scanning:** Workers default to scoped roles (`readonly` vs `write`), external markdown and lessons pass through fail-closed `scanInboundMarkdown()` (`ops/distill-lesson.mjs`), and shared knowledge feeds require `Ed25519` signature verification.
3. **No Silent Self-Modification:** Agents cannot silently rewrite global rules, security policies, or test assertions to bypass checks.

### Adjacent Security Layers & Roadmap

- **Secrets-in-Context Isolation (Adjacent Layer):** Keeping live API keys and credentials completely out of an agent's prompt context is an adjacent, complementary layer to Mizan's runtime control plane (for example, dedicated secret-isolation layers such as `1claw`, discussed in [GitHub Discussion #1](https://github.com/csa7mdm/mizan/discussions/1)).
- **Planned Hardening (Community Welcome):** Explicit human-approval or cryptographic signing gates for high-impact control-plane directives initiated by a worker process. Contributions, threat-model reviews, and integration ideas are welcome in [GitHub Discussions](https://github.com/csa7mdm/mizan/discussions).
