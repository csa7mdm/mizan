import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_SUMMARY_CHARS,
  SURFACE_SCHEMA,
  createSurfaceCard,
  formatForSurface,
  validateSurfaceAction,
  validateSurfaceCard,
} from "./surface-protocol.mjs";

test("createSurfaceCard enforces <=100-char summary and valid schema", () => {
  const longText = "A".repeat(140);
  const card = createSurfaceCard({
    id: "gate-42",
    kind: "approval",
    title: "Deploy PR #14",
    summary: longText,
    actions: ["approve", "deny", "defer"],
  });
  assert.equal(card.schema, SURFACE_SCHEMA);
  assert.equal(card.summary.length, MAX_SUMMARY_CHARS);
  assert.ok(card.summary.endsWith("..."));
  assert.equal(validateSurfaceCard(card).ok, true);
});

test("validateSurfaceCard rejects oversized summaries and unknown verbs", () => {
  const bad = {
    schema: SURFACE_SCHEMA,
    id: "x",
    kind: "approval",
    summary: "x".repeat(101),
    actions: ["nuke"],
  };
  const res = validateSurfaceCard(bad);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes("exceeds 100")));
  assert.ok(res.errors.some((e) => e.includes("invalid verb")));
});

test("formatForSurface renders HUD, voice, push, spatial, and CLI adapters from one card", () => {
  const card = createSurfaceCard({
    id: "r2-01",
    kind: "approval",
    title: "Mizan Core",
    summary: "PR #14 passed 3-OS CI. Merge to main?",
    actions: ["approve", "deny", "defer"],
  });
  const hud = formatForSurface(card, "hud");
  assert.ok(hud.line2.length <= 100);
  assert.deepEqual(hud.chips, ["approve", "deny", "defer"]);

  const voice = formatForSurface(card, "voice");
  assert.match(voice, /Say approve, deny, or defer/);

  const push = formatForSurface(card, "push");
  assert.equal(push.category, "mizan.approval");

  const spatial = formatForSurface(card, "spatial");
  assert.equal(spatial.envelope, "mizan.spatial.event.v1");
  assert.equal(spatial.priority, "high");

  const cli = formatForSurface(card, "cli");
  assert.match(cli, /\[APPROVAL\] Mizan Core:/);
});

test("validateSurfaceAction checks cardId and allowed action verb", () => {
  assert.equal(validateSurfaceAction({ cardId: "r2-01", action: "approve" }).ok, true);
  assert.equal(validateSurfaceAction({ cardId: "r2-01", action: "drop-table" }).ok, false);
});
