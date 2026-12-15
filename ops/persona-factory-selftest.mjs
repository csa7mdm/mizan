#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  auditCalendar,
  checkSlot,
  compileBrief,
  exportA2AAgentCard,
  findPersonas,
  loadPersonas,
  normalizePlatform,
  scaleCheck,
  syncPersonaRegistry,
  verifyPersonaRegistry,
} from "./persona-factory.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-persona-test-"));
const calFile = path.join(tmp, "cal.json");

try {
  // 1. Account-isolated canonical normalization
  assert.equal(normalizePlatform("facebook"), "facebook_personal");
  assert.equal(normalizePlatform("facebook_personal"), "facebook_personal");
  assert.equal(normalizePlatform("facebook_page"), "facebook_page");
  assert.notEqual(normalizePlatform("facebook_personal"), normalizePlatform("facebook_page"));
  assert.notEqual(normalizePlatform("linkedin_personal"), normalizePlatform("linkedin_page"));
  assert.equal(normalizePlatform("instagram_reels"), "instagram");
  assert.equal(normalizePlatform("instagram_carousel"), "instagram");
  assert.equal(normalizePlatform("x_thread"), "x");

  // 2. Fixture calendar with cross-alias collision
  fs.writeFileSync(
    calFile,
    JSON.stringify({
      collisionRules: {
        linkedin_personal: { minHoursBetweenPosts: 8, maxPerDay: 2 },
        facebook_personal: { minHoursBetweenPosts: 3, maxPerDay: 3 },
      },
      published: [
        { id: "P1", project: "appA", platform: "facebook", date: "2026-12-14T19:00:00Z" },
        { id: "P2", project: "appB", platforms: ["linkedin"], scheduledAt: "2026-12-14T10:00:00Z" },
      ],
      scheduled: [
        { id: "S1", project: "appC", platforms: ["facebook_personal"], scheduledAt: "2026-12-14T20:00:00Z" },
      ],
    }),
    "utf8",
  );

  // 3. Audit catches cross-alias collision
  const audit = auditCalendar(calFile);
  assert.equal(audit.collisionCount, 1);
  assert.equal(audit.crossProjectCollisions, 1);
  assert.ok(audit.rawAliasDrift.includes("facebook->facebook_personal"));

  // 4. Fail-closed slot check rejects colliding LinkedIn post & proposes next valid slot
  const blocked = checkSlot({ platform: "li", atIso: "2026-12-14T12:00:00Z", project: "appA", calPath: calFile });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.conflicts.length, 1);
  assert.ok(blocked.nextValidIso !== null);

  // 5. Clean slot passes
  const clear = checkSlot({ platform: "linkedin", atIso: "2026-12-14T19:00:00Z", project: "appA", calPath: calFile });
  assert.equal(clear.ok, true);

  // 6. Brief compilation blocks on collision & succeeds on clean slot
  const bFail = compileBrief({
    personaId: "practical-educator",
    task: "Ship EP02",
    platform: "linkedin",
    atIso: "2026-12-14T11:00:00Z",
    calPath: calFile,
  });
  assert.equal(bFail.ok, false);
  assert.equal(bFail.blockedBy, "COLLISION_GUARD");

  const bOk = compileBrief({
    personaId: "engineering-builder",
    task: "Ship benchmark",
    platform: "linkedin",
    atIso: "2026-12-14T20:00:00Z",
    calPath: calFile,
  });
  assert.equal(bOk.ok, true);
  assert.equal(bOk.wireBrief.SLOT.verified, true);

  // 7. Scale-check stays single hub at low volume
  const sc = scaleCheck(calFile, 15);
  assert.equal(sc.recommendation, "STAY_SINGLE_HUB_WITH_DETERMINISTIC_LOCK");

  // 8. Builtin zero-PII templates + classified registry sync & find
  const list = loadPersonas(path.join(tmp, "empty-personas"));
  assert.ok(list.length >= 8);
  const regOut = path.join(tmp, "PERSONA-REGISTRY.json");
  const syncRes = syncPersonaRegistry(path.join(tmp, "empty-personas"), regOut);
  assert.equal(syncRes.ok, true);
  assert.ok(fs.existsSync(regOut));
  const mediaMatches = findPersonas({ domain: "media-studio", personasDir: path.join(tmp, "empty-personas") });
  assert.equal(mediaMatches.length, 1);
  assert.equal(mediaMatches[0].id, "video-audio-producer");

  // 9. APRS v1.0 cryptographic verification + tamper detection
  const vOk = verifyPersonaRegistry(regOut);
  assert.equal(vOk.ok, true);
  assert.equal(vOk.schema, "mizan.aprs.v1");
  const tampered = JSON.parse(fs.readFileSync(regOut, "utf8"));
  tampered.personas[0].allowedTools.push("rm-rf-root");
  fs.writeFileSync(regOut, JSON.stringify(tampered), "utf8");
  const vBad = verifyPersonaRegistry(regOut);
  assert.equal(vBad.ok, false);
  assert.equal(vBad.mismatches.length, 1);

  // 10. A2A v1.0 AgentCard export interoperability
  const card = exportA2AAgentCard("video-audio-producer", path.join(tmp, "empty-personas"));
  assert.equal(card.ok, true);
  assert.equal(card.agentCard.schema, "a2a.agent-card.v1");
  assert.ok(card.agentCard.extensions["mizan.aprs.v1"].sha256.length === 64);

  console.log("persona-factory-selftest: 12/12 PASS");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
