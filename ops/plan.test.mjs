// `mizan plan` from the packed npm files, the way a user gets it.
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("mizan plan runs from the packed files and writes only to the data folder", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-plan-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const [{ files }] = JSON.parse(execSync("npm pack --dry-run --json --ignore-scripts", { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  const listed = files.map((f) => f.path).sort();
  assert.ok(!listed.some((f) => f.includes("/target/")), "build output must not be packed");
  const pkg = path.join(tmp, "node_modules", "mizan-os");
  for (const f of listed) fs.cpSync(path.join(ROOT, f), path.join(pkg, f));

  // A project with its own ops/ folder: Mizan must not build or log inside it.
  const project = path.join(tmp, "project");
  fs.mkdirSync(path.join(project, "ops"), { recursive: true });
  fs.writeFileSync(path.join(project, "tasks.json"), JSON.stringify([
    { id: "A", est_tokens: 100, write_files: ["a.md"] },
    { id: "B", est_tokens: 100, write_files: ["b.md"] },
    { id: "C", est_tokens: 100, write_files: ["a.md"] },
  ]));
  const home = path.join(tmp, "home");
  fs.mkdirSync(home);
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.BRAIN_ROOT;
  delete env.MIZAN_BRAIN_ROOT;
  // rustup and cargo look in the home folder, so point them at the real one.
  env.RUSTUP_HOME ??= path.join(os.homedir(), ".rustup");
  env.CARGO_HOME ??= path.join(os.homedir(), ".cargo");
  const plan = (extra = {}) => spawnSync(process.execPath, [path.join(pkg, "bin", "mizan.mjs"), "plan", "tasks.json"], { cwd: project, env: { ...env, ...extra }, encoding: "utf8" });

  const PATH = Object.keys(env).find((k) => k.toUpperCase() === "PATH");
  const noRust = plan({ [PATH]: tmp });
  assert.equal(noRust.status, 1);
  assert.match(noRust.stderr, /needs Rust/);

  if (spawnSync("cargo", ["--version"]).status !== 0) return t.diagnostic("cargo is not installed: skipped the build");
  const res = plan();
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.equal(out.tasks_in, 3);
  assert.equal(out.execution_units, 2, "A and C write the same file, so one worker does both");
  assert.ok(fs.existsSync(path.join(home, ".mizan", "benchmarks", "dag-telemetry.jsonl")));
  assert.deepEqual(fs.readdirSync(project).sort(), ["ops", "tasks.json"]);
  assert.deepEqual(fs.readdirSync(path.join(project, "ops")), []);
  assert.deepEqual(fs.readdirSync(pkg, { recursive: true }).filter((f) => fs.statSync(path.join(pkg, f)).isFile()).map((f) => f.replaceAll("\\", "/")).sort(), listed);
});
