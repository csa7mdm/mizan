# Open-Bench-2027 Specification (v0.1, Phase 1)

## 1. Purpose
Open-Bench-2027 is an open, bring-your-own-key (BYOK) benchmark measuring how efficiently an agent or model setup turns tokens and quota into **verified** task passes. Phase 1 runs exclusively on free and local models (Ollama loopback and approved OpenCode free IDs) with zero paid API calls.

## 2. Shared Library Check
Checked `E:\workspace\shared-components\CATALOG.md`:
- Reuse `mizan-verify` pattern (deterministic checks, fail-closed receipts, zero-dep Node 24).
- Reuse `llm-client` provider/model naming (`provider/model`, local-first, skip paid unless allowed).
- Reuse `card-render` (1080x1080 visual cards) and `mizan-publisher` (Collision Guard + dry-run preflight) for campaign drafts.
- Reuse Mizan Hub MCP (`brain-hub`) and `mizan-dag` for future multi-task scheduling.
- No existing reusable benchmark runner exists in the catalog; `work/runner.mjs` is a minimal Phase 1 candidate.

## 3. Task Format
Tasks live in `work/tasks/<id>.json` (UTF-8, BOM-free). Constraints:
- **Input budget:** `prompt` + system wrapper MUST be <= 2,000 estimated tokens (`ceil(chars / 4) <= 2000`).
- **Deterministic checker only:** No LLM judge. Supported checker types in v0.1:
  - `json_equal`: extracts JSON from output (fenced block or raw) and compares canonicalized structure against `expected`.
  - `js_function`: extracts a pure JS function from output, executes it inside an isolated `node:vm` context with a 1,000 ms timeout and zero `fs`/`process`/`require` access, and asserts deep equality on all `cases`.
  - `exact`: trims output and compares strictly against `expected`.
- **Schema:**
```json
{
  "id": "t01-json-normalize",
  "title": "Normalize log lines to sorted JSON",
  "category": "data-extract",
  "max_input_tokens": 2000,
  "prompt": "...",
  "checker": { "type": "json_equal", "expected": [] },
  "selftest": { "valid_output": "...", "invalid_output": "..." }
}
```

## 4. Metrics & Honesty Rules
Every task row records these fields separately (never merged, never fabricated):
- `passed`: boolean (`true` only when deterministic checker succeeds).
- `wall_ms`: integer milliseconds of end-to-end adapter execution.
- `tokens`:
  - `fresh_in`: uncached input tokens (`integer | null`).
  - `cached_in`: cache-read input tokens (`integer | null`).
  - `out`: generated output tokens (`integer | null`).
  - `thinking`: reasoning/thinking tokens if reported separately (`integer | null`).
- **Unknown = `null`:** If an adapter does not report a token bucket (e.g., Ollama does not report `cached_in` or separate `thinking`), emit `null`, never `0`.
- **Derived summary:** `pass_rate` (`passed / total`), `median_wall_ms`, and `tokens_per_pass` (`(sum fresh_in + sum out) / passed`, or `null` when `passed === 0` or token totals are incomplete).

## 5. Result JSON Schema (`runs/<run-id>/results.json`)
```json
{
  "schema_version": "open-bench.v0.1",
  "run_id": "run-001",
  "started_at": "ISO-8601 UTC",
  "finished_at": "ISO-8601 UTC",
  "setup": {
    "adapter": "ollama | opencode",
    "model": "qwen2.5-coder:7b",
    "endpoint": "http://127.0.0.1:11434",
    "node_version": "v24.19.0",
    "platform": "win32"
  },
  "summary": {
    "total": 10,
    "passed": 0,
    "failed": 0,
    "pass_rate": 0,
    "total_wall_ms": 0,
    "median_wall_ms": 0,
    "fresh_in_total": null,
    "cached_in_total": null,
    "out_total": null,
    "thinking_total": null,
    "tokens_per_pass": null
  },
  "tasks": [
    {
      "task_id": "t01-json-normalize",
      "category": "data-extract",
      "passed": false,
      "checker_type": "json_equal",
      "checker_detail": "string",
      "wall_ms": 0,
      "exit_code": 0,
      "timed_out": false,
      "tokens": { "fresh_in": null, "cached_in": null, "out": null, "thinking": null },
      "usage_source": "ollama_api | opencode_json | none",
      "error": null
    }
  ]
}
```

## 6. BYOK & Zero-Leak Rule
- API keys (Phase 2+) are read solely from local environment variables on the user's machine.
- The runner NEVER logs, prints, persists, or transmits any environment variable, key, bearer token, or host username.
- Phase 1 adapters enforce:
  - `ollama`: loopback only (`127.0.0.1` or `localhost`); rejects remote hosts.
  - `opencode`: explicit `-m` required; only approved `opencode/*-free` IDs allowed; empty stdin file; hard timeout; owned process-tree termination only.
- Paid providers (Gemini API, Codex, Claude, Antigravity) are disabled in Phase 1.

## 7. Submission Protocol (PR-First)
1. Contributor runs the suite locally with their own setup/keys (`BYOK`).
2. Contributor opens a GitHub PR adding **one** file: `submissions/<YYYY-MM-DD>-<github-handle>-<setup-slug>.json` matching `open-bench.v0.1`.
3. Automated CI verifies JSON schema, task IDs, SHA-256 of the public task pack, zero secrets/PII, and honest `null` handling.
4. No leaderboard entry is merged without a matching schema-valid result file and reproducible setup metadata.

## 8. Public Tasks vs. Private Holdout
- **Public pack (`work/tasks/`):** 10 transparent tasks for local development, sanity checks, and community auditing.
- **Private holdout (Phase 2):** A separate hidden task pack of identical schema and difficulty distribution, rotated periodically and never committed to the public repo, to detect prompt memorization or overfitting. Public PRs earn a `public-verified` tag; holdout-tested setups earn a `holdout-verified` tag.

## 9. Mizan Integration
1. **CLI (`mizan bench`):** Add subcommand `mizan bench run|list|verify|selftest` calling `runner.mjs` with zero external deps and writing ledger-compatible rows.
2. **MCP Tool (`brain-hub`):** Expose read-only `bench_summary` (reads latest `runs/*/results.json`) and gated `bench_run_local` (local Ollama / free OpenCode only, never paid dispatch) over stdio MCP.
3. **Social Spoke (`growth/social-media-agent`):** Emit milestone drafts to `CONTENT-QUEUE.md` (`DRAFTED` state only) citing verified numbers from `runs/*/results.json`, routed through `ops/social-hub/GLOBAL-PUBLISH-CALENDAR.json` Collision Guard and `mizan-publisher` preflight.
