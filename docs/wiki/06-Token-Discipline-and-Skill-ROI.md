# 06 — Token Discipline, Kaizen & Skill ROI

Mizan treats token efficiency as a **measurable engineering discipline** (Japanese *Kaizen* — continuous, data-driven improvement), not guesswork.

## Hard Budgets
- **Fixed First-Turn Prefix Cap:** `< 15,000` tokens per agent. Archive unused skills out of every agent's scan directory (never merely disable in config).
- **Session Context Ceiling:** Soft alert at `120k`, mandatory `HANDOFF.md` (`<= 40` lines) + fresh thread at `150k`.
- **Active Lessons Cap:** Strictly `30` active lessons in `LESSONS.md` (~1k cached tokens); oldest rotates to `LESSONS-ARCHIVE.md`.
- **Direct Execution Rule:** For small 1–2 file edits (`< 150` lines), execute directly in the Lead instead of delegating to a subagent.

## Weekly 0-Token Health Audit (`scripts/weekly-health.py`)
Runs automatically every Sunday at `09:00` via Windows Task Scheduler (`BrainV2-WeeklyHealthAudit`) and writes `07-WEEKLY-OS-HEALTH.md` + `ops/health-snapshot.json`:
1. **5-Agent Prefix Budget:** Flags any agent exceeding `15k` estimated tokens.
2. **30-Day Skill ROI:** Scans local `.jsonl` transcripts (streaming line-by-line) to rank active skills by real invocations vs. byte cost, proposing consolidation or archival of zero-use skills.
3. **Dynamic Model Registry Probe:** Runs `opencode models` to verify all tracked free-tier and local Ollama models, auto-falling back only if a primary free-tier model is deprecated, and surfacing newly available free models.
4. **Portfolio Pulse:** Checks `HANDOFF.md` age and `git status` cleanliness across every project in `active-projects.md`.

## NotebookLM Collaboration (`scripts/export-notebooklm-pack.py`)
Compile your entire engineering history (`LESSONS.md`, `DECISIONS.md`, `07-WEEKLY-OS-HEALTH.md`, and `docs/wiki/`) into a clean source pack for **NotebookLM** to generate Audio Overviews, Mind Maps, and cited Q&A at `0` LLM tokens.
