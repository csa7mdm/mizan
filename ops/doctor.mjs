#!/usr/bin/env node
/**
 * Mizan doctor - environment/health checks (`ops/doctor.mjs`).
 * Usage:
 *   node ops/doctor.mjs         Human-readable check list
 *   node ops/doctor.mjs --json  Machine-readable JSON for CI pipelines:
 *                               { ok: boolean, checks: [{ name, status, detail }] }
 * Exit code is 0 when every required check passes, 1 on any hard failure.
 *
 * Invoked by the CLI as `mizan doctor [--json]` (see bin/mizan.mjs).
 * Zero dependencies: Node.js built-ins only, like the rest of the repo.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REQUIRED_NODE_MAJOR = 24;
const REQUIRED_ENTRIES = [
  "bin/mizan.mjs",
  "hub-mcp/index.mjs",
  "action-center/server.mjs",
  "ops/",
];

function checkNodeVersion() {
  const match = /^v(\d+)\./.exec(process.version);
  const major = match ? Number(match[1]) : 0;
  const pass = major >= REQUIRED_NODE_MAJOR;
  return {
    name: "node-version",
    status: pass ? "pass" : "fail",
    detail: pass
      ? `Node ${process.version}`
      : `Node ${process.version} (requires >= ${REQUIRED_NODE_MAJOR}.0.0)`,
  };
}

function checkRepoLayout(root = ROOT) {
  const missing = REQUIRED_ENTRIES.filter(
    (entry) => !fs.existsSync(path.join(root, entry))
  );
  return {
    name: "repo-layout",
    status: missing.length === 0 ? "pass" : "fail",
    detail:
      missing.length === 0
        ? "bin/mizan.mjs, hub-mcp/index.mjs, action-center/server.mjs, ops/ present"
        : `missing: ${missing.join(", ")}`,
  };
}

function checkGit() {
  const res = spawnSync("git", ["--version"], { encoding: "utf8" });
  const ok = res.status === 0;
  return {
    name: "git",
    status: ok ? "pass" : "fail",
    detail: ok ? res.stdout.trim() : "git not found on PATH",
  };
}

export function runDoctorChecks(root = ROOT) {
  const checks = [checkNodeVersion(), checkRepoLayout(root), checkGit()];
  return { ok: checks.every((check) => check.status === "pass"), checks };
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const asJson = process.argv.slice(2).includes("--json");
  const result = runDoctorChecks();
  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const check of result.checks) {
      console.log(
        `${check.status === "pass" ? "PASS" : "FAIL"} ${check.name}: ${check.detail}`
      );
    }
    const passed = result.checks.filter((c) => c.status === "pass").length;
    console.log(
      result.ok
        ? `doctor: ${passed}/${result.checks.length} checks passed`
        : `doctor: ${passed}/${result.checks.length} checks passed, see failures above`
    );
  }
  process.exit(result.ok ? 0 : 1);
}
