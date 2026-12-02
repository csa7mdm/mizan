# Security Policy

Mizan is designed around a **zero-trust localhost** model because AI coding agents have shell and filesystem authority.

## Built-in Protections
- **Action Center (`action-center/server.mjs`):**
  - Enforces strict `Host` allowlist (`127.0.0.1`, `localhost`, `[::1]`, Tailscale `100.64.0.0/10`, `*.ts.net`) to block **DNS Rebinding** (`403 Forbidden`).
  - Enforces strict `Origin` validation to block **CSRF** (`403 Forbidden`).
  - Requires timing-safe `Authorization: Bearer <token>` on all `/api/*` endpoints (`401 Unauthorized`), stored in gitignored `ops/.ac-token`.
  - Allowlists local CLI actions (`verify`, `doctor`, `audit`, `sync-dry-run`) using `execFile` (no arbitrary shell execution).
- **Local Hub MCP (`hub-mcp/index.mjs`):**
  - Uses **`stdio` transport only** (zero network ports exposed).
  - Strictly parameterized SQLite FTS5 queries.

## Reporting a Vulnerability
Please report security issues privately via GitHub Security Advisories on `csa7mdm/mizan` rather than opening a public issue. We will respond within 72 hours.
