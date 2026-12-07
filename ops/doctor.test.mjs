/**
 * Focused unit test for `mizan doctor --json` (issue #11).
 * Run with: node --test ops/doctor.test.mjs
 * (also picked up by `mizan test`.)
 */

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runDoctorChecks } from "./doctor.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "bin", "mizan.mjs");

function assertShape(result) {
  assert.equal(typeof result.ok, "boolean");
  assert.ok(Array.isArray(result.checks));
  assert.ok(result.checks.length > 0);
  for (const check of result.checks) {
    assert.equal(typeof check.name, "string");
    assert.ok(["pass", "fail"].includes(check.status));
    assert.equal(typeof check.detail, "string");
  }
  assert.equal(
    result.ok,
    result.checks.every((check) => check.status === "pass")
  );
}

test("runDoctorChecks returns the { ok, checks } shape", () => {
  assertShape(runDoctorChecks(ROOT));
});

test("runDoctorChecks reports failure for an incomplete tree", () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-doctor-"));
  try {
    const result = runDoctorChecks(empty);
    assertShape(result);
    assert.equal(result.ok, false);
    const layout = result.checks.find((check) => check.name === "repo-layout");
    assert.equal(layout.status, "fail");
    assert.match(layout.detail, /missing:/);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test("mizan doctor --json prints valid JSON with the expected shape", () => {
  const res = spawnSync(process.execPath, [CLI, "doctor", "--json"], {
    encoding: "utf8",
    cwd: ROOT,
  });
  assert.equal(res.status, 0);
  assert.equal(res.stderr, "");
  const result = JSON.parse(res.stdout);
  assertShape(result);
  assert.equal(result.ok, true);
});

test("mizan doctor prints a human-readable list without --json", () => {
  const res = spawnSync(process.execPath, [CLI, "doctor"], {
    encoding: "utf8",
    cwd: ROOT,
  });
  assert.equal(res.status, 0);
  assert.match(res.stdout, /PASS node-version/);
  assert.doesNotMatch(res.stdout.trimStart(), /^\{/);
});
