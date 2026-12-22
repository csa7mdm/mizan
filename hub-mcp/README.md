# Brain v2 Local Hub MCP (`hub-mcp`)

Zero-dependency, **stdio-only** MCP server using Node 24's built-in `node:sqlite` (FTS5). Immune to browser DNS rebinding and CSRF because it opens zero network ports.

## Tools (8; a short list protects the prefix budget)
1. `brain_search_lessons(query, limit?)`: FTS5 search over `LESSONS.md` + `LESSONS-ARCHIVE.md`.
2. `brain_search_components(query, limit?)`: FTS5 search over `shared-components/CATALOG.md`.
3. `brain_get_ops_state()`: Reads 5-agent quota states, active broadcast, pending decisions, and unread directives.
4. `brain_log_decision(project, title, context, options, recommendation)`: Logs a blocking decision to `ops/DECISION-QUEUE.json` (and triggers optional push-only alert in `ops/.notify-webhook`).
5. `mizan_report(task, ...)`: The model states what it did. Stored as a claim, never as proof.
6. `brain_disk_guard(...)`: Warns about low disk space and Git folders inside synced folders.
7. `bench_summary(...)` and 8. `bench_run_local(...)`: Read or run the open benchmark.

## Client Setup (Automatic: No Manual JSON Edits)
`mizan connect` lists the agents on this machine and lets you choose. From source:
```powershell
node "$env:USERPROFILE\.claude\brain\hub-mcp\connect.mjs"
node "$env:USERPROFILE\.claude\brain\hub-mcp\connect.mjs" --agents codex,antigravity --hooks --dry-run
node "$env:USERPROFILE\.claude\brain\hub-mcp\connect.mjs" --status
```
Optional flags: `--agents claude,opencode,codex,cursor,antigravity`, `--hooks`, `--remove`, `--json`.

The Action Center Switchboard can toggle remote MCP servers you have already configured in OpenCode's global `~/.config/opencode/opencode.json`. To connect only when needed, add the server with `"disabled": true` (or `"enabled": false` in legacy config), turn it on in the Switchboard, then start a new OpenCode session. OpenCode connects directly to the remote server and sends the arguments of any tools you call. Use OpenCode's own settings for JSONC and project configuration.

## Remote Streamable HTTP MCP (ChatGPT / Claude Mobile)
`action-center/server.mjs` exposes `/mcp` (Streamable HTTP MCP, protected by Bearer token from `ops/.ac-token`, restricted to **5 safe Control-Plane tools** with zero shell execution):
- `brain_fleet_status`
- `brain_list_decisions`
- `brain_resolve_decision`
- `brain_send_directive`
- `brain_set_agent_quota`

Expose via **Cloudflare Tunnel** (`cloudflared tunnel --url http://127.0.0.1:4321`, or set `BRAIN_AC_ALLOWED_HOSTS=your.domain.com` for named tunnels) or **Tailscale Funnel** (`tailscale funnel 4321`).

## Self-Tests
```powershell
node hub-mcp/selftest.mjs
node action-center/mcp-selftest.mjs
```
