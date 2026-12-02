# Brain v2 Local Hub MCP (`hub-mcp`)

Zero-dependency, **stdio-only** MCP server using Node 24's built-in `node:sqlite` (FTS5). Immune to browser DNS rebinding and CSRF because it opens zero network ports.

## Tools (Strictly 4 to protect prefix budget)
1. `brain_search_lessons(query, limit?)` — FTS5 search over `LESSONS.md` + `LESSONS-ARCHIVE.md`.
2. `brain_search_components(query, limit?)` — FTS5 search over `shared-components/CATALOG.md`.
3. `brain_get_ops_state()` — Reads 5-agent quota states, active broadcast, pending decisions, and unread directives.
4. `brain_log_decision(project, title, context, options, recommendation)` — Logs a blocking decision to `ops/DECISION-QUEUE.json` (and triggers optional push-only alert in `ops/.notify-webhook`).

## Client Setup
- **Claude Code:**
  ```powershell
  claude mcp add brain-hub -- node "$env:USERPROFILE\.claude\brain\hub-mcp\index.mjs"
  ```
- **Cursor / Antigravity / OpenCode (`mcp.json` / `opencode.json`):**
  ```json
  {
    "brain-hub": {
      "command": "node",
      "args": ["C:\\Users\\<you>\\.claude\\brain\\hub-mcp\\index.mjs"]
    }
  }
  ```

## Self-Test
```powershell
node hub-mcp/selftest.mjs
```
