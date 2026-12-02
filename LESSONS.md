# Lessons

Learned from real sessions. Capped at 30 active lessons (~1k cached tokens); oldest rotates to `LESSONS-ARCHIVE.md`.

<!-- ai-os:lessons:start -->
- [tool] Archive unused skills out of every agent's scan path instead of disabling them in config; disabled skills are still scanned and bloat the fixed prompt prefix.
- [tool] Never switch models mid-session inside a live thread; switching invalidates the prompt cache and re-bills full context. Checkpoint to HANDOFF.md and shift cleanly.
- [process] For small 1-2 file edits (<150 lines), execute directly in the Lead instead of delegating to a subagent; forbid nested subagents in leaf workers.
- [security] Never trust localhost blindly: enforce Host/Origin allowlists and Bearer token auth on local agent dashboards, and run local MCP servers over stdio only.
- [process] Put temporary artifacts strictly in _scratch/ (gitignored) and move suspected dead files to _archive/ for human approval instead of auto-deleting.
<!-- ai-os:lessons:end -->
