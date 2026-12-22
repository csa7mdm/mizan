#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { prepareWorkspace, recordNextSessionSignal } from "./prepare-workspace.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-prep-"));
const tmpBrain = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-prep-brain-"));
try {
  // Hermetic knowledge dir: the public repo does not ship private knowledge/*.md files
  fs.mkdirSync(path.join(tmpBrain, "knowledge"), { recursive: true });
  for (const f of ["supabase.md", "social-publishing.md"]) fs.writeFileSync(path.join(tmpBrain, "knowledge", f), `# ${f}\n`);

  // Synthetic project with Node + Supabase + git repo
  fs.mkdirSync(path.join(tmp, ".git", "info"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "supabase"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "package.json"), JSON.stringify({
    name: "demo-saas",
    dependencies: { react: "^19.0.0", "@supabase/supabase-js": "^2.0.0", stripe: "^17.0.0" },
    devDependencies: { "@playwright/test": "^1.50.0" },
  }));

  // Record a cross-session MCP signal
  const sig = recordNextSessionSignal(tmp, ["figma", "playwright"]);
  assert.deepEqual(sig.mcps, ["figma", "playwright"]);

  // Prepare workspace with a first-prompt hint for social publishing
  const { toolbox, toolboxPath, gitExcluded } = prepareWorkspace(tmp, { prompt: "Need to publish a LinkedIn thread about our release", brainRoot: tmpBrain });
  assert.ok(fs.existsSync(toolboxPath), ".mizan/toolbox.json written");
  assert.ok(toolbox.domains.includes("node"));
  assert.ok(toolbox.domains.includes("frontend"), "sniffed react from package.json");
  assert.ok(toolbox.domains.includes("payments"), "sniffed stripe from package.json");
  assert.ok(toolbox.domains.includes("playwright"), "sniffed @playwright/test from package.json");
  assert.ok(toolbox.detectedPackages.includes("react/next"));
  assert.ok(toolbox.domains.includes("supabase"));
  assert.ok(toolbox.domains.includes("social"));
  assert.ok(toolbox.projectOnDemandMcps.includes("supabase_mcp"));
  assert.ok(toolbox.projectOnDemandMcps.includes("figma"), "carried over cross-session signal");
  assert.ok(toolbox.projectOnDemandMcps.includes("playwright"), "carried over cross-session signal");
  assert.ok(toolbox.cliTools.some((t) => t.name === "mizan-publisher"), "surfaces zero-token CLI for social");
  assert.ok(toolbox.knowledgeFiles.some((f) => f.endsWith("supabase.md")), "links domain knowledge");
  assert.ok(toolbox.knowledgeFiles.some((f) => f.endsWith("social-publishing.md")), "links social knowledge");

  // Verify .git/info/exclude protects git status
  const exclude = fs.readFileSync(path.join(tmp, ".git", "info", "exclude"), "utf8");
  assert.match(exclude, /\.mizan\//);
  assert.equal(gitExcluded, false, "already excluded by recordNextSessionSignal");

  console.log(`PASS: ops/prepare-workspace-selftest.mjs (domains=${toolbox.domains.join(",")}, onDemandMcps=${toolbox.projectOnDemandMcps.length}, knowledge=${toolbox.knowledgeFiles.length})`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(tmpBrain, { recursive: true, force: true });
}
