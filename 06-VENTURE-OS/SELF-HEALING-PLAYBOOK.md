# Brain v2 - Bounded Self-Healing Playbook

Engineering self-healing is **deterministic first (0 LLM tokens), bounded LLM recovery second (max 2 attempts), Founder escalation third**. Never auto-edit `AGENTS-CORE.md`, CI security gates, or existing test assertions.

## Standard Recovery Recipes

1. **Stalled Subagent (`waiting_for_dependents` or silent > 5 min on small edit):**
   - Inspect live subagents -> check `git diff` -> kill stalled worker -> execute directly in Lead if `< 150` lines -> record 1-sentence lesson via `lesson.py`.
2. **CI Workflow Failure (`push` or `workflow_dispatch`):**
   - Pull ONLY failed lines (`gh run view <id> --log-failed | Select-String -Pattern "error|FAIL"`) -> fix root cause -> run local `Verify Command` -> push -> watch once (`gh run watch <id> --exit-status`). Stop after 2 attempts.
3. **Stale Scheduled Job / Secret Mismatch:**
   - Check GitHub Secrets + backend function status -> trigger manual `workflow_dispatch` -> if cross-platform secret sync is needed without CLI, use Hybrid Browser Secret Sync (pre-fill Name only, Founder enters Value, verify via workflow run).
4. **Production AI Quota / 503 Storm:**
   - Immediately trip deterministic circuit breaker (`deterministic_local` / `ocr-circuit=open`) -> investigate root cause -> restore only after live verification.
5. **Agent Approaching Quota or Context Ceiling (`120k-150k`):**
   - Never switch models mid-session (destroys prompt cache). Write `HANDOFF.md` (`<= 40` lines) + starter prompt targeting the next available agent in `ops/FLEET-STATUS.json` `fallbackChain`, and flip quota state in Action Center (`127.0.0.1:4321`).
