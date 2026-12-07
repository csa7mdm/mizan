#!/usr/bin/env node
/**
 * Isolated Selftest for Mizan Dynamic Capability Router & Continuous Intel Updater.
 * Zero paid LLM tokens, 100% isolated in temp dir.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { selectRoute, recordRouteOutcome } from "./route-task.mjs";
import { updateRouterIntel } from "./update-router-intel.mjs";

const tmpBrain = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-router-test-"));
const opsDir = path.join(tmpBrain, "ops");
fs.mkdirSync(opsDir, { recursive: true });

try {
  // Seed router + fleet status (claude-code red-exhausted, codex green, opencode green)
  fs.writeFileSync(
    path.join(opsDir, "CAPABILITY-ROUTER.json"),
    JSON.stringify({
      schema: "mizan-capability-router-v1",
      policy: { minRunsForAutoRecommendation: 5, degradedPassRateThreshold: 0.6 },
      capabilities: {
        "deep-refactor": {
          primary: "claude-code",
          fallbackChain: ["antigravity", "codex"],
          cliMap: { "claude-code": "claude", codex: "codex" },
          costTier: "pro",
          requiresVerifyGate: false,
        },
        "boilerplate-docs": {
          primary: "opencode",
          fallbackChain: ["codex"],
          cliMap: { opencode: "opencode", codex: "codex" },
          costTier: "$0",
          requiresVerifyGate: true,
        },
      },
    }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(opsDir, "FLEET-STATUS.json"),
    JSON.stringify({
      agents: [
        { id: "claude-code", quotaState: "red-exhausted" },
        { id: "antigravity", quotaState: "green" },
        { id: "codex", quotaState: "green" },
        { id: "opencode", quotaState: "green" },
      ],
    }),
    "utf8"
  );
  fs.writeFileSync(path.join(opsDir, "DECISION-QUEUE.json"), JSON.stringify({ items: [] }), "utf8");

  // 1. Quota-aware fallback: deep-refactor primary is red -> must fall back to antigravity
  const r1 = selectRoute({ capability: "deep-refactor", brainRoot: tmpBrain });
  assert.equal(r1.ok, true);
  assert.equal(r1.selectedAgent, "antigravity");
  assert.equal(r1.fellBack, true);

  // 2. $0 routing: boilerplate-docs -> opencode with verify gate required
  const r2 = selectRoute({ capability: "boilerplate-docs", brainRoot: tmpBrain });
  assert.equal(r2.ok, true);
  assert.equal(r2.selectedAgent, "opencode");
  assert.equal(r2.costTier, "$0");
  assert.equal(r2.requiresVerifyGate, true);

  // 3. Record 5 degraded outcomes for opencode (1 pass, 4 fails = 20% < 60%)
  recordRouteOutcome({ brainRoot: tmpBrain, capability: "boilerplate-docs", agent: "opencode", passed: true, durationMs: 1200 });
  for (let i = 0; i < 4; i++) {
    recordRouteOutcome({ brainRoot: tmpBrain, capability: "boilerplate-docs", agent: "opencode", passed: false, durationMs: 1500 });
  }

  // 4. Run continuous updater (offline mode) -> must update stats, write ROUTER-BRIEF.md, and queue swap decision!
  const upd = await updateRouterIntel({ brainRoot: tmpBrain, offline: true });
  assert.equal(upd.ok, true);
  assert.equal(upd.recommendations.length, 1);
  assert.equal(upd.recommendations[0].currentPrimary, "opencode");
  assert.equal(upd.recommendations[0].recommendedPrimary, "codex");
  assert.equal(upd.queuedDecisions, 1);

  const briefText = fs.readFileSync(path.join(opsDir, "ROUTER-BRIEF.md"), "utf8");
  assert.ok(briefText.includes("ACTION RECOMMENDED"), "ROUTER-BRIEF.md must surface swap recommendation");

  const queue = JSON.parse(fs.readFileSync(path.join(opsDir, "DECISION-QUEUE.json"), "utf8"));
  assert.equal(queue.items[0].id, "DEC-ROUTE-BOILERPLATE-DOCS");
  assert.equal(queue.items[0].status, "pending");

  console.log("PASS: ops/router-selftest.mjs (quota fallback + $0 routing + outcome ledger + degraded-rate decision queue + ROUTER-BRIEF.md)");
} finally {
  fs.rmSync(tmpBrain, { recursive: true, force: true });
}
