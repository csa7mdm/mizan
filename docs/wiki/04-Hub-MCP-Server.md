# 04 — 4-Tool Local Hub MCP Server (`hub-mcp`)

`hub-mcp/index.mjs` is a zero-dependency, **`stdio`-only** Model Context Protocol (MCP) server built on Node 24's native `node:sqlite` (`DatabaseSync` + FTS5 porter unicode61 tokenizer).

## Why Strictly 4 Tools & `stdio`-Only?
1. **Token Hygiene:** Every MCP tool definition is injected into the model's fixed prefix on every turn. Capping the Hub at **4 lean tools** keeps context overhead near zero.
2. **Zero Network Attack Surface:** Unlike HTTP/SSE MCP servers vulnerable to browser DNS Rebinding and CSRF, `stdio` opens zero TCP ports.
3. **Zero Native Build Pain on Windows:** Uses Node 24's built-in `node:sqlite` — no `better-sqlite3`, no `node-gyp`, no `npm install`.

## Tool Reference

| Tool | Purpose |
| :--- | :--- |
| `brain_search_lessons(query, limit?)` | Ranked FTS5 search across `LESSONS.md` and `LESSONS-ARCHIVE.md`. |
| `brain_search_components(query, limit?)` | Ranked FTS5 search across `shared-components/CATALOG.md` before designing new modules. |
| `brain_get_ops_state()` | Reads 5-agent quota states, active `BROADCAST.md`, pending `DECISION-QUEUE.json`, and unread directives. |
| `brain_log_decision(project, title, context, options, recommendation)` | Appends a blocking decision to `ops/DECISION-QUEUE.json` and triggers the optional push-only alert webhook. |

## Connecting Clients
- **Claude Code:** `claude mcp add brain-hub -- node "$env:USERPROFILE\.claude\brain\hub-mcp\index.mjs"`
- **Cursor / Antigravity / OpenCode:** Add `"brain-hub": { "command": "node", "args": ["C:\\Users\\<user>\\.claude\\brain\\hub-mcp\\index.mjs"] }` to your MCP config.
- **Verify:** `node hub-mcp/selftest.mjs`
