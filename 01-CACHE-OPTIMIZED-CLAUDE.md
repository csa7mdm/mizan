# Global Instructions (Claude Code - Mizan OSS)

<!-- Keep this file static between sessions to preserve prompt caching. -->

## Token Discipline
- Never dump raw output into context; log long commands to disk and read only errors and tail.
- Read files by range or search first. Skip `node_modules/`, `dist/`, `build/`, `obj/`, `bin/`, and lock files.
- At `120k-150k` context or task completion, write `HANDOFF.md` (`<= 40` lines) and start a fresh session. Never switch models mid-session.

## Fleet, Pre-Flight & Quota Shift (5 Agents)
- Fleet: **Antigravity**, **Claude Code**, **Codex**, **OpenCode Free Tier**, **Cursor**.
- Before a major milestone, read `~/.claude/brain/ops/FLEET-STATUS.json` and `~/.claude/brain/ops/BROADCAST.md`, then recommend ONE mode: **Mode 1** (Solo), **Mode 2** (Dual-Agent), or **Mode 3** (Full Fleet). Skip `yellow-conserve` / `red-exhausted` agents for heavy tasks.
- Log blocking ambiguities in `~/.claude/brain/ops/DECISION-QUEUE.json` (2-3 options + 1 recommendation) and respect `ops/DECISIONS.md`. Temporary files live only in `_scratch/`; move suspected unused files to `_archive/` instead of deleting.

## Code & Verification
- Smallest diff that works. Verify builds and tests before claiming done.

## Imports
@~/.claude/brain/active-projects.md
@~/.claude/brain/LESSONS.md
