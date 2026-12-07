#!/usr/bin/env node
/**
 * Isolated selftest for ops/paths.mjs and BOM-safe ops/kernel-plugin.mjs registry reading.
 * Runs inside a child process with temp HOME/USERPROFILE and temp brainRoot so the live machine is untouched.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

if (process.env.MIZAN_PATHS_SELFTEST_CHILD !== "1") {
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-paths-home-"));
  try {
    const res = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
      stdio: "inherit",
      env: {
        ...process.env,
        MIZAN_PATHS_SELFTEST_CHILD: "1",
        HOME: tempHome,
        USERPROFILE: tempHome,
        MIZAN_WORKSPACE: "",
        TEST_COMP_ENV: "",
      },
    });
    process.exit(res.status ?? 1);
  } finally {
    try { fs.rmSync(tempHome, { recursive: true, force: true }); } catch {}
  }
}

const { readRegistry, resolveComponent } = await import("./paths.mjs");
const { loadAiOsPluginConfig } = await import("./kernel-plugin.mjs");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-paths-brain-"));
const homeDir = os.homedir();

try {
  // 1. Missing plugins.json -> {} and null component
  assert.deepEqual(readRegistry(root), {});
  assert.equal(resolveComponent("shared-components", { envVar: "TEST_COMP_ENV", brainRoot: root }), null);

  // Create candidate dirs
  const homeWsComp = path.join(homeDir, "workspace", "shared-components");
  const regWsDir = path.join(root, "custom-ws");
  const regWsComp = path.join(regWsDir, "shared-components");
  const regComp = path.join(root, "explicit-shared");
  const envComp = path.join(root, "env-shared");
  const fakeExe = path.join(root, "Core.Kernel.exe");
  for (const d of [homeWsComp, regWsComp, regComp, envComp]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(fakeExe, "stub", "utf8");

  // 2. ~/workspace/<name> fallback
  assert.equal(
    resolveComponent("shared-components", { envVar: "TEST_COMP_ENV", brainRoot: root }),
    path.resolve(homeWsComp),
  );

  // 3. BOM-prefixed plugins.json with workspace.path beats ~/workspace
  fs.mkdirSync(path.join(root, "ops"), { recursive: true });
  const regPath = path.join(root, "ops", "plugins.json");
  const bomPayload = "\uFEFF" + JSON.stringify({
    workspace: { path: regWsDir },
    "ai-os": { exe: fakeExe, url: "http://127.0.0.1:7411/" },
  });
  fs.writeFileSync(regPath, bomPayload, "utf8");
  assert.equal(readRegistry(root).workspace.path, regWsDir);
  assert.equal(
    resolveComponent("shared-components", { envVar: "TEST_COMP_ENV", brainRoot: root }),
    path.resolve(regWsComp),
  );
  // loadAiOsPluginConfig also strips UTF-8 BOM cleanly
  const aios = loadAiOsPluginConfig(root);
  assert.equal(aios.installed, true);
  assert.equal(aios.url, "http://127.0.0.1:7411");

  // 4. Registry component entry beats workspace.path
  fs.writeFileSync(
    regPath,
    JSON.stringify({ workspace: { path: regWsDir }, "shared-components": { path: regComp } }),
    "utf8",
  );
  assert.equal(
    resolveComponent("shared-components", { envVar: "TEST_COMP_ENV", brainRoot: root }),
    path.resolve(regComp),
  );

  // 5. Env var wins over registry entry
  process.env.TEST_COMP_ENV = envComp;
  assert.equal(
    resolveComponent("shared-components", { envVar: "TEST_COMP_ENV", brainRoot: root }),
    path.resolve(envComp),
  );
  delete process.env.TEST_COMP_ENV;

  // 6. Invalid JSON -> {} without throwing, missing component -> null
  fs.writeFileSync(regPath, "{not valid json", "utf8");
  assert.deepEqual(readRegistry(root), {});
  assert.equal(resolveComponent("nonexistent-comp", { brainRoot: root }), null);

  console.log("PASS: ops/paths-selftest.mjs (env > registry > workspace > ~/workspace > null + UTF-8 BOM)");
} finally {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
}
