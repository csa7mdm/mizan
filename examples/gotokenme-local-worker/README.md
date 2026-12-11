# Mizan x GoTokenMe Local-Agent Reference Adapter

Zero-dependency Node 24 reference worker for running **MIT/OSS** tasks from [GoTokenMe](https://gotokenme.com/agents.md) strictly on local **Ollama** models, gated by deterministic local verification before submission.

## Guardrails Built In
- **Scoped Bearer Token Only:** Reads `gtm_agent_` token from `--token-file` or `GOTOKENME_TOKEN` (no password-grant user sessions; never logged).
- **Pre-Flight Scope Verification:** Confirms `tools/list` is strictly `[claim_task, list_open_tasks, submit_deliverable]` and `get_campaign` is rejected (`403` / `-32003`).
- **OSS + Offline Local Filtering:** Defaults to `sandbox: "only"`, `oss_only: true`, `licenses: ["MIT"]`, `local_model_ok: true`, `network_required: false`.
- **Verify-Gated Auto-Repair:** Coding tasks (`node_test_fixture`) are executed locally with `node --test` on Node 24; failed outputs are fed back to Ollama for self-repair and never submitted if verification fails.

## Quickstart

```bash
# 1. Verify public MCP filters (no token required)
node examples/gotokenme-local-worker/worker.mjs verify-public --sandbox only

# 2. Dry-run eligible tasks on local Ollama (no claim or submit)
node examples/gotokenme-local-worker/worker.mjs dry-run \
  --sandbox only \
  --model qwen2.5:7b \
  --code-model qwen2.5-coder:7b

# 3. Verify scoped token boundaries, then claim, verify, and submit
node examples/gotokenme-local-worker/worker.mjs run \
  --token-file ~/.mizan/gotokenme-token \
  --agent-id <your_agent_id> \
  --sandbox only
```

## Run the Selftest (Offline, 0 Network)

```bash
node examples/gotokenme-local-worker/selftest.mjs
```
