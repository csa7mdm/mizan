# {{TITLE}} (`{{SLUG}}-platform`) - HANDOFF

- **Updated:** {{DATE}}
- **Domain / Region:** {{DOMAIN}} / {{REGION}}
- **Triad Siblings:**
  - Social Media: `{{SOCIAL_DIR}}`
  - Startup & Partnerships: `{{ADVISOR_DIR}}`

## Goal
Initial venture scaffold created via Brain v2 `new-venture.py`.

## Done
- Three-Workspace Venture Triad initialized with zero-cost static guardrails (`oxlint`, `gitleaks`, `pnpm audit`, `check:rls`, `check:portability`, `check:em-dash`).
- `ops/` control files (`CONTROL_BOARD.md`, `DECISION_QUEUE.md`, `STORY_AND_PITCH_LOG.md`) ready.

## Next
1. Run `Pre-Flight Kickoff Gate` before starting Milestone 1.
2. Define core domain schema and MVP acceptance criteria.

## Decisions (Including Rejected Approaches)
- Keep experimental features on short-lived `lab` preview channels; gate any Founder-only modules at build time (`VITE_ENABLE_FOUNDER_LAB === 'true'`).

## Verify Command
```powershell
node scripts/check-no-em-dash.mjs; node scripts/check-portability.mjs; node scripts/check-rls-guard.mjs
```
