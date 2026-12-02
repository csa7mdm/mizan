# Token-Optimal Engineering & Multi-Agent Playbook

How to get **maximum engineering quality at minimum token & quota cost** across the 5-agent fleet.

## 1. Context & Prefix Hygiene (Zero Quality Loss)
- **Keep fixed first-turn prefix < 15k tokens:** Archive unused skills instead of keeping 100+ skills enabled.
- **Keep `LESSONS.md` <= 30 active bullets** and search deeper history + `knowledge/*.md` on demand via `hub-mcp` (`brain_search_lessons`).
- **Never switch models mid-session:** Switching breaks prompt cache and multiplies input token cost. Instead, write a `<= 40`-line `HANDOFF.md` at 120k–150k context and start a fresh thread on the fallback agent.

## 2. Reading & Command Discipline
- **Read by range, never whole huge files:** Search first (`grep`/symbol search), then read only the target line range. Never read `node_modules/`, `bin/`, `obj/`, `Library/`, `Temp/`, or lockfiles.
- **Quiet command execution (`quiet-run`):** For builds, tests, installs, or `adb logcat` (>40 lines), redirect full output to a log file and inspect only exit code, error lines, and tail.
- **No polling loops:** Never sleep/poll subagents or background tasks; each poll turn replays full conversation context. Wait reactively for completion notifications.

## 3. Model & Fleet Routing (Cost vs. Quality Matrix)
- **Frontier models (Claude Opus/Sonnet, Codex, Antigravity Pro):** Architecture, subtle debugging, security/RLS audits, final verification.
- **Fast / Free-tier models (Flash subagents, OpenCode `$0`, Ollama Local `$0`):** Mechanical multi-file searches, boilerplate generation, docs drafts, bulk browser batches — always verify-gated before merge.
- **Small 1–2 file edits (<150 lines):** Execute directly instead of paying subagent cold-start overhead.
- **Quota Guard:** Always respect `FLEET-STATUS.json` (`green` / `yellow-conserve` / `red-exhausted`); never burn Cursor Entry Plan on bulk work.
- **Codex CLI on Windows (Latest Models Trick):** The npm-installed `codex` CLI can lag behind the bundled `codex.exe` shipped inside the ChatGPT / OpenAI Codex Desktop app (`Get-AppxPackage OpenAI.Codex`). If the npm CLI rejects a newer model (`model_not_in_accessible_catalog`), always fall back to the desktop app's bundled `codex.exe` (Mizan's Action Center auto-detects and prefers it on Windows).

## 4. Remote & Mobile Control Efficiency
- Use `action-center/server.mjs` (`/mcp`, strictly 5 lean Control-Plane tools) via Cloudflare Tunnel or Tailscale Funnel for ChatGPT / Claude Mobile instead of pasting raw logs into mobile chat.
- Log recurring interactions to `ops/ACTIVITY-LOG.jsonl` (on disk, zero context overhead) and promote only high-signal lessons into `LESSONS.md` or `knowledge/*.md`.
