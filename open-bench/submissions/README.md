# Open-Bench-2027 Submissions (PR-First)

Submit a verified BYOK benchmark run in 3 steps:

1. Run the 10-task public suite locally with your own model/keys:
   ```bash
   node open-bench/work/runner.mjs --selftest
   node open-bench/work/runner.mjs --adapter ollama --model qwen2.5:7b --run-id my-run --out open-bench/runs/my-run
   ```
2. Copy your `results.json` to `open-bench/submissions/<YYYY-MM-DD>-<github-handle>-<setup-slug>.json`, add `"task_pack_sha256"` (from `node open-bench/work/validate-submission.mjs --hash-pack`), and scrub any local machine paths or tokens.
3. Validate locally and open a Pull Request:
   ```bash
   node open-bench/work/validate-submission.mjs open-bench/submissions/<your-file>.json
   ```

CI automatically verifies schema integrity, canonical task-pack SHA-256, deterministic pass counts, honest `null` token buckets, and zero PII/secret leaks.
