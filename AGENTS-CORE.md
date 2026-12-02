# Global Agent Instructions (Mizan OSS)

Generated from your local Mizan repo (`~/.claude/brain`). Edit `AGENTS-CORE.md` and re-run `05-APPLY-BRAIN.sh --apply --agents`.

## Token & Context Discipline
- Never dump raw command output into context. Send long output to a log file and read only errors and the tail.
- Search or read by range before reading whole files. Never read `node_modules/`, `dist/`, `build/`, `obj/`, `bin/`, or lock files.
- When a task is finished or context reaches `120k-150k` tokens, write `HANDOFF.md` (`<= 40` lines: goal, done, next, decisions, verify command) and start a fresh thread.
- Never switch models mid-session (it breaks prompt cache). Route specialized tasks through subagents or peer agents.

## Fleet & Pre-Flight Kickoff Gate (5 Agents)
- Supported Fleet: **Antigravity** (Lead/Browser/MCP), **Claude Code** (Deep multi-file/`--worktree`), **Codex** (Independent review/tests), **OpenCode Free Tier** (`$0` boilerplate/docs, verify-gated), **Cursor** (tight quota: surgical IDE edits only).
- Live Ops State: `~/.claude/brain/active-projects.md`, `~/.claude/brain/ops/FLEET-STATUS.json`, `~/.claude/brain/ops/BROADCAST.md`, `~/.claude/brain/ops/DIRECTIVES.json`, `~/.claude/brain/MODEL-REGISTRY.json`, `~/.claude/brain/ops/DECISIONS.md`. Honor any active broadcast in `ops/BROADCAST.md`.
- Before any new project or major milestone, check `FLEET-STATUS.json` and recommend ONE mode: **Mode 1** (Solo for 1-5 files), **Mode 2** (Dual-Agent Split), or **Mode 3** (Full Fleet). Never dispatch heavy work to a `yellow-conserve` or `red-exhausted` agent.
- **Decision Queue & Safe Cleanup:** Log blocking architectural ambiguities in `ops/DECISION-QUEUE.json` (2-3 options + 1 recommendation) and continue independent tasks. Temporary files live only in `_scratch/`; move suspected unused files to `_archive/` for approval instead of deleting.

## Code & Verification
- Match the repo's `.editorconfig` and existing tests. Smallest diff that works.
- Verify before saying done, or explicitly state what was not run.
- Keep active lessons in `LESSONS.md` capped at 30 one-sentence rules (`<= 220` chars, zero secrets).
