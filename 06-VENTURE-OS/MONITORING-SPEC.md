# Brain v2 - Monitoring & Weekly Audit Specification

All periodic monitoring runs at **0 LLM tokens** via `~\.claude\brain\scripts\audit.py` (scheduled weekly via Windows Task Scheduler) and outputs both:
- `~\.claude\brain\07-WEEKLY-OS-HEALTH.md` (human-readable digest)
- `~\.claude\brain\ops\health-snapshot.json` (machine-readable feed for Action Center v1 and future Hub MCP / mobile notifications)

## Tracked Metrics
1. **5-Agent Fixed Prefix Budget:** Entry file bytes + active skill count per agent (`Antigravity`, `Claude Code`, `Codex`, `OpenCode`, `Cursor`) -> RED alert if `> 15,000` estimated tokens.
2. **Session Efficiency:** Median & p90 peak tokens, sessions exceeding `150k` without checkpoint, mid-session model switches.
3. **Skill ROI Table:** Active skills ranked by actual invocations in recent transcripts vs. byte cost -> flags zero-use skills for archival and frequently co-used skills for tailored consolidation proposals (Founder-approved).
4. **Dynamic Model Registry Check:** Runs `opencode models` to verify all models in `MODEL-REGISTRY.json` (`opencode/*`, `ollama/*`) are still active; flags deprecated free-tier models for fallback and lists newly available free-tier candidates.
5. **Cross-Project Portfolio Pulse:** For every project in `active-projects.md`, reports `git status` cleanliness and `HANDOFF.md` age in days.
