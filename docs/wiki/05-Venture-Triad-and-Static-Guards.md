# 05 — Venture Triad & Zero-Cost Static Guards

When launching any new software product, `06-VENTURE-OS/new-venture.py` stamps out a **Three-Workspace Venture Triad** (23 pre-wired files) in under 1 second and registers it in `active-projects.md`.

```powershell
python "$env:USERPROFILE\.claude\brain\06-VENTURE-OS\new-venture.py" my-product --domain="DevTools" --region="Global"
```

## The Three Linked Workspaces
1. **`<slug>-platform/` (Engineering):**
   - `HANDOFF.md`, `ops/CONTROL_BOARD.md`, `ops/DECISION_QUEUE.md`, `ops/STORY_AND_PITCH_LOG.md` (5-field raw milestone facts: Friction, Bet, Hard Proof, Product Value, Story Hook).
   - `_scratch/` (gitignored temporary artifacts) and `_archive/` (quarantine before deletion).
   - `.github/dependabot.yml` + `.github/workflows/ci-static-guards.yml` (`gitleaks`, `oxlint`, `pnpm audit --audit-level=high`).
   - Deterministic Node scripts: `check-no-em-dash.mjs`, `check-portability.mjs`, `check-rls-guard.mjs` (`0` tables in `public` + every `CREATE TABLE` enables RLS).
2. **`<slug>-social-media-manager/` (Growth & Story):**
   - Consumes raw verified facts from `STORY_AND_PITCH_LOG.md` and `PUBLIC_SAFE` briefs.
   - Enforces a strict one-way state machine: `BRIEFED -> DRAFTED -> QA_PASSED -> FOUNDER_APPROVED -> PUBLISHED`.
3. **`<slug>-startup-partnership-advisor/` (BD, Grants, VCs & Enterprise):**
   - Tracks A (Cloud Credits), B (Grants/Accelerators), C (VCs), D (B2B Pilots) in `PIPELINE.md`.
   - Bidirectional `channel/` (`OUTBOX-TO-SOCIAL.md` & `INBOX-FROM-SOCIAL.md`) with mandatory `Confidentiality: PUBLIC_SAFE | INTERNAL_ONLY_DO_NOT_POST` tags.
