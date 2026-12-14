import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  acquireExclusiveLock,
  auditSyncBoundary,
  calcEstimatedWaf,
  CoalescedBatchWriter,
  evaluateDriveHeadroom,
  runDiskGuard,
} from "./disk-guard.mjs";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-disk-guard-"));

try {
  // 1. WAF nonlinearity verification
  const wafHealthy = calcEstimatedWaf(0.30, 0.40);
  const wafTight = calcEstimatedWaf(0.095, 0.75);
  assert.ok(wafHealthy < 1.6, `Expected healthy WAF < 1.6, got ${wafHealthy}`);
  assert.ok(wafTight > 2.8, `Expected tight-headroom WAF > 2.8, got ${wafTight}`);

  // 2. Headroom warning & critical thresholds
  const hr = evaluateDriveHeadroom([
    { mount: "C:", fs: "NTFS", sizeGb: 930.5, freeGb: 88.6 },
    { mount: "D:", fs: "NTFS", sizeGb: 223.6, freeGb: 36.7 },
    { mount: "X:", fs: "NTFS", sizeGb: 500.0, freeGb: 25.0 },
  ]);
  assert.equal(hr.drives.find((d) => d.mount === "C:").status, "warn");
  assert.equal(hr.drives.find((d) => d.mount === "D:").status, "ok");
  assert.equal(hr.drives.find((d) => d.mount === "X:").status, "critical");
  assert.ok(hr.hazards.some((h) => h.code === "SSD_WAF_CLIFF_WARN" && h.target === "C:"));
  assert.ok(hr.hazards.some((h) => h.code === "SSD_WAF_CRITICAL" && h.target === "X:"));

  // 3. Git inside sync boundary detection
  const fakeSyncRepo = path.join(tmpDir, "OneDrive", "my-app");
  fs.mkdirSync(path.join(fakeSyncRepo, ".git"), { recursive: true });
  const bRes = auditSyncBoundary(fakeSyncRepo);
  assert.equal(bRes.inSyncBoundary, true);
  assert.equal(bRes.hasGit, true);
  assert.equal(bRes.hazard?.code, "GIT_IN_SYNC_BOUNDARY");

  // 4. Exclusive single-writer lock mutual exclusion + release
  const lockFile = path.join(tmpDir, "writer.lock");
  const lock1 = acquireExclusiveLock(lockFile);
  assert.equal(lock1.acquired, true);
  const lock2 = acquireExclusiveLock(lockFile);
  assert.equal(lock2.acquired, false, "Second writer must be blocked while first holds lock");
  lock1.release();
  const lock3 = acquireExclusiveLock(lockFile);
  assert.equal(lock3.acquired, true, "Lock must be re-acquirable after release");
  lock3.release();

  // 5. CoalescedBatchWriter measurable write-op reduction
  const logFile = path.join(tmpDir, "coalesced.jsonl");
  const writer = new CoalescedBatchWriter(logFile, { flushIntervalMs: 5000, maxBufferBytes: 128 * 1024 });
  for (let i = 0; i < 500; i++) {
    writer.append(JSON.stringify({ i, ts: 1700000000 + i, ev: "agent.step" }) + "\n");
  }
  writer.flush();
  const st = writer.stats();
  assert.equal(st.appendCalls, 500);
  assert.equal(st.flushCount, 1);
  assert.equal(st.writeOpReductionPct, 99.8);
  const writtenLines = fs.readFileSync(logFile, "utf8").trim().split("\n");
  assert.equal(writtenLines.length, 500);

  // 6. Integrated runDiskGuard (without slow process scan in unit test)
  const report = runDiskGuard({
    targetDir: fakeSyncRepo,
    includeProcesses: false,
    fingerprint: { drives: [{ mount: "C:", fs: "NTFS", sizeGb: 930.5, freeGb: 88.6 }] },
  });
  assert.equal(report.ok, true);
  assert.equal(report.hazardsCount, 2);

  console.log(
    `disk-guard selftest PASSED (waf=${wafHealthy}->${wafTight}x, headroom=warn+crit, git_sync_guard=ok, lock=ok, coalesced_reduction=${st.writeOpReductionPct}%)`
  );
} finally {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {}
}
