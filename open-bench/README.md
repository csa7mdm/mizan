# Open-Bench-2027 (inside Mizan)

An open, zero-dependency, bring-your-own-key (BYOK) benchmark measuring how efficiently a model and CLI harness turn tokens into **verified** coding task passes.

## Why Open-Bench-2027
- **Deterministic code checkers only:** `json_equal`, `exact`, and isolated `node:vm` `js_function` tests (1,000 ms timeout, zero LLM judge).
- **Honest `null` telemetry:** `fresh_in`, `cached_in`, `out`, and `thinking` stay separate. Unknown buckets are always `null`, never invented zeros.
- **Harness-aware:** Measures the full CLI call, exposing hidden cold-prefix and MCP overhead.
- **Public pack + private holdout:** 10 transparent public tasks in `work/tasks/` (`public-verified` tag) plus a maintainer-held private holdout pack (`holdout-verified` tag) to detect overfitting.

## Verified Baseline Runs (`2026-12-13`, Windows 11, Node 24)
See full breakdown in [runs/COMPARISON.md](runs/COMPARISON.md) and validated JSON submissions in [submissions/](submissions/README.md):
- `claude / haiku (low, isolated)`: **10/10** (100%), `3.62s` median, `1,164` tok/pass
- `opencode / deepseek-v4.1-flash-free` (`$0` free): **10/10** (100%), `2.97s` median, `9,694` tok/pass
- `codex / gpt-6.1-sol (low)`: **10/10** (100%), `26.98s` median, `10,263` tok/pass
- `agy / gemini-4-neon-medium`: **10/10** (100%), `15.31s` median, `31,233` tok/pass
- `ollama / qwen2.5:7b` (`$0` local): **8/10** (80%), `2.42s` median, `221` tok/pass
- `ollama / qwen2.5-coder:7b` (`$0` local): **6/10** (60%), `2.77s` median, `307` tok/pass

## Quickstart (Zero Dependencies, Node 24)
```bash
# 1. Verify runner, deterministic checkers, and submission validator (zero model calls)
node open-bench/work/runner.mjs --selftest
node open-bench/work/compare.mjs --selftest
node open-bench/work/validate-submission.mjs --selftest

# 2. Run on a $0 local Ollama model
node open-bench/work/runner.mjs --adapter ollama --model qwen2.5:7b --run-id run-local --out open-bench/runs/run-local

# 3. View summary via Mizan CLI
node bin/mizan.mjs bench --summary
```

## Contributing a Run
Read [submissions/README.md](submissions/README.md) and [SPEC.md](SPEC.md) to submit a single-file PR validated automatically by GitHub Actions.
