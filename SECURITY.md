# Security Policy

Mizan is designed around a **zero-trust localhost** model because AI coding agents have shell and filesystem authority.

## Built-in Protections
- **Action Center (`action-center/server.mjs`):**
  - Enforces strict `Host` allowlist (`127.0.0.1`, `localhost`, `[::1]`, Tailscale `100.64.0.0/10`, `*.ts.net`) to block **DNS Rebinding** (`403 Forbidden`).
  - Enforces strict `Origin` validation (`403 Forbidden`), timing-safe `Authorization: Bearer <token>` (`401 Unauthorized`), and `429` auth lockout at the top of the HTTP handler **before any route dispatch or state-mutating operation** (token stored in gitignored `ops/.ac-token`).
  - Allowlists local CLI actions (`verify`, `doctor`, `audit`, `sync-dry-run`) using `execFile` (no arbitrary shell execution).
- **Agent-to-Control-Plane Boundary:**
  - Isolates `readonly` vs `write` worker modes, scans untrusted markdown fail-closed (`ops/distill-lesson.mjs`), verifies `Ed25519` signatures on external feeds, and blocks silent self-modification of rules or CI gates. See the full [Security & Threat Model](docs/wiki/07-Security-Model.md) (including Tool-Response Prompt Injection).
- **Work log (`ops/agent-log.mjs`, `ops/work-hook.mjs`):**
  - Hooks only observe. They never block or approve an agent's action, and nothing leaves the machine unless you choose a shared folder.
  - Limits of the hash chain and of the secret filter: [docs/AGENT-LOG.md](docs/AGENT-LOG.md#limits).
- **Local Hub MCP (`hub-mcp/index.mjs`):**
  - Uses **`stdio` transport only** (zero network ports exposed).
  - Strictly parameterized SQLite FTS5 queries.

## Reporting a Vulnerability
Report suspected vulnerabilities privately via [GitHub Security Advisories](https://github.com/csa7mdm/mizan/security/advisories/new) or email `mailto:cs.a7md.m@gmail.com`. We acknowledge reports within 48 hours.
