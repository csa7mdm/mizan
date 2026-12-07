#!/usr/bin/env node
/**
 * Isolated selftest for ops/init-sync.mjs (`mizan init` & `mizan sync`).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { END, START, applyManaged, initRepo, syncRepo } from "./init-sync.mjs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-init-sync-"));
try {
  const repoDir = path.join(tmpRoot, "sample-venture");
  const telemetry = path.join(tmpRoot, "telemetry.jsonl");
  fs.mkdirSync(repoDir, { recursive: true });

  // 1. initRepo creates ops/, _scratch/, _archive/, and .gitignore managed block
  const r1 = initRepo(repoDir, { telemetryPath: telemetry });
  assert.equal(fs.existsSync(path.join(repoDir, "ops", "STATE.md")), true);
  assert.equal(fs.existsSync(path.join(repoDir, "ops", "project.json")), true);
  assert.equal(fs.existsSync(path.join(repoDir, "_scratch", ".gitkeep")), true);
  assert.equal(fs.existsSync(path.join(repoDir, "_archive", ".gitkeep")), true);
  assert.equal(r1.gitignoreUpdated, true);

  // Verify BOM-free JSON
  const rawProj = fs.readFileSync(path.join(repoDir, "ops", "project.json"));
  assert.notEqual(rawProj[0], 0xef, "project.json must not have UTF-8 BOM");
  const parsedProj = JSON.parse(rawProj.toString("utf8"));
  assert.equal(parsedProj.schema, "mizan.project.v1");

  // 2. Second init without --force fails closed
  assert.throws(() => initRepo(repoDir, { telemetryPath: telemetry }), /already exist/i);

  // 3. init with --force succeeds
  const rForce = initRepo(repoDir, { force: true, telemetryPath: telemetry });
  assert.ok(rForce.created.length >= 6);

  // 4. syncRepo preserves custom repo content above & below managed markers
  const agentsPath = path.join(repoDir, "AGENTS.md");
  fs.writeFileSync(agentsPath, "# Custom Repo Header\n\nDo not lose this line.\n", "utf8");
  const s1 = syncRepo(repoDir, { telemetryPath: telemetry });
  assert.equal(s1.written.length, 2);

  const after1 = fs.readFileSync(agentsPath, "utf8");
  assert.match(after1, /# Custom Repo Header/);
  assert.match(after1, /Do not lose this line\./);
  assert.ok(after1.includes(START) && after1.includes(END));

  // Append custom footer after END marker and verify second sync is idempotent and preserves footer
  fs.writeFileSync(agentsPath, after1 + "\n## Custom Footer\nKeep me.\n", "utf8");
  syncRepo(repoDir, { telemetryPath: telemetry });
  const after2 = fs.readFileSync(agentsPath, "utf8");
  assert.match(after2, /## Custom Footer/);
  assert.match(after2, /Keep me\./);
  syncRepo(repoDir, { telemetryPath: telemetry });
  const after3 = fs.readFileSync(agentsPath, "utf8");
  assert.equal(after3, after2, "syncRepo must be byte-identical on repeat runs");

  // 5. applyManaged replaces in-place without duplicating markers
  const replaced = applyManaged(after3, "Updated body");
  assert.equal(replaced.split(START).length - 1, 1);
  assert.equal(replaced.split(END).length - 1, 1);

  // 6. Telemetry emitted valid mizan.event.v1 rows
  const lines = fs.readFileSync(telemetry, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.ok(lines.length >= 4);
  assert.ok(lines.every((row) => row.schema === "mizan.event.v1" && row.tool === "mizan-init-sync"));

  console.log("PASS: ops/init-sync-selftest.mjs (init, --force, idempotent MIZAN markers, mizan.event.v1)");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
