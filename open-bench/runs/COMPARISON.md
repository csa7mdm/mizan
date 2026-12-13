# Open-Bench-2027 Phase 2 Comparison

Generated: `2026-12-13T22:36:35.676Z` | Runs compared: **6** | Unknown telemetry = `null`.

## Summary Table

| Run | Adapter | Model | Pass | Median Wall | Total Wall | Fresh In | Cached In | Out | Thinking | Tok/Pass | Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| run-006 | claude | `haiku (low)` | **10/10** (100%) | 3.62s | 36.06s | 10393 | 0 | 1248 | null | 1164.1 | complete |
| run-003 | opencode | `opencode/deepseek-v4.1-flash-free` | **10/10** (100%) | 2.97s | 48.11s | 95443 | 109696 | 1492 | 1987 | 9693.5 | complete |
| run-004 | codex | `gpt-6.1-sol (low)` | **10/10** (100%) | 26.98s | 271.88s | 101875 | 173184 | 756 | 90 | 10263.1 | complete |
| run-005 | agy | `gemini-4-neon-medium (medium)` | **10/10** (100%) | 15.31s | 153.43s | 306190 | 0 | 6139 | 5378 | 31232.9 | complete |
| run-002 | ollama | `qwen2.5:7b` | **8/10** (80%) | 2.42s | 39.88s | 1145 | null | 622 | null | 220.88 | complete |
| run-001 | ollama | `qwen2.5-coder:7b` | **6/10** (60%) | 2.77s | 45.11s | 1145 | null | 697 | null | 307 | complete |

## Failed Tasks by Run

- **run-006** (`claude/haiku`): none (10/10 passed).
- **run-003** (`opencode/opencode/deepseek-v4.1-flash-free`): none (10/10 passed).
- **run-004** (`codex/gpt-6.1-sol`): none (10/10 passed).
- **run-005** (`agy/gemini-4-neon-medium`): none (10/10 passed).
- **run-002** (`ollama/qwen2.5:7b`): `t05-csv-sum` (json mismatch), `t06-js-flatten-depth` (case 1 failed)
- **run-001** (`ollama/qwen2.5-coder:7b`): `t05-csv-sum` (json mismatch), `t08-topo-sort` (json mismatch), `t09-js-parse-query` (case 3 failed), `t10-diff-patch-count` (json mismatch)
