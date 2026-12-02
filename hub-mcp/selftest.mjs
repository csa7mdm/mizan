import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const currentRoot = process.env.BRAIN_ROOT || path.resolve(__dirname, "..");
const hasLiveFixtures =
  fs.existsSync(path.join(currentRoot, "LESSONS.md")) &&
  fs.existsSync(path.join(currentRoot, "ops", "FLEET-STATUS.json")) &&
  fs.existsSync(path.join(currentRoot, "knowledge", "MOBILE-PLAYBOOK.md"));

let tempRoot = null;
let targetRoot = currentRoot;
if (!hasLiveFixtures) {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-hub-selftest-"));
  fs.mkdirSync(path.join(tempRoot, "ops"), { recursive: true });
  fs.mkdirSync(path.join(tempRoot, "knowledge"), { recursive: true });
  fs.writeFileSync(
    path.join(tempRoot, "LESSONS.md"),
    "# Lessons\n- [tool] In PowerShell, git commit -F <file> avoids here-string pathspec errors. (2026-12-01)\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(tempRoot, "knowledge", "MOBILE-PLAYBOOK.md"),
    "# Mobile Playbook\n## Wireless ADB\n- Use adb wireless debugging over Tailscale or LAN pairing.\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(tempRoot, "ops", "FLEET-STATUS.json"),
    JSON.stringify({
      agents: [
        { id: "antigravity", quotaState: "green", planTier: "pro", fallbackChain: ["claude-code"] },
        { id: "claude-code", quotaState: "green", planTier: "pro", fallbackChain: ["codex"] },
        { id: "codex", quotaState: "green", planTier: "plus", fallbackChain: ["opencode"] },
        { id: "opencode", quotaState: "green", planTier: "free-tier", fallbackChain: ["antigravity"] },
        { id: "cursor", quotaState: "yellow-conserve", planTier: "entry", fallbackChain: ["antigravity"] },
      ],
    }, null, 2),
    "utf8",
  );
  targetRoot = tempRoot;
}

const proc = spawn(process.execPath, [path.join(__dirname, "index.mjs")], {
  stdio: ["pipe", "pipe", "inherit"],
  env: { ...process.env, BRAIN_ROOT: targetRoot },
});

const rl = readline.createInterface({ input: proc.stdout });
const pending = new Map();
let nextId = 1;

rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.id && pending.has(msg.id)) {
    const { resolve } = pending.get(msg.id);
    pending.delete(msg.id);
    resolve(msg);
  }
});

function call(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, { resolve });
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

try {
  const init = await call("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "selftest", version: "1.0" } });
  assert.equal(init.result.serverInfo.name, "brain-v2-hub-mcp");

  const list = await call("tools/list");
  assert.equal(list.result.tools.length, 4, "Expected strictly 4 MCP tools");

  const lRes = await call("tools/call", { name: "brain_search_lessons", arguments: { query: "powershell git commit", limit: 3 } });
  const lData = JSON.parse(lRes.result.content[0].text);
  assert.ok(lData.count >= 1, "Expected at least 1 lesson hit");

  const kbRes = await call("tools/call", { name: "brain_search_lessons", arguments: { query: "adb wireless debugging", limit: 5 } });
  const kbData = JSON.parse(kbRes.result.content[0].text);
  assert.ok(kbData.hits.some((h) => String(h.source).startsWith("kb:")), "Expected FTS5 hit from knowledge/ playbooks");

  const cRes = await call("tools/call", { name: "brain_search_components", arguments: { query: "dotnet", limit: 3 } });
  const cData = JSON.parse(cRes.result.content[0].text);
  assert.ok(Array.isArray(cData.hits), "Expected hits array from components search");

  const oRes = await call("tools/call", { name: "brain_get_ops_state", arguments: {} });
  const oData = JSON.parse(oRes.result.content[0].text);
  assert.equal(oData.fleetQuotas.length, 5, "Expected 5 fleet agents in ops state");

  console.log(`hub-mcp selftest PASSED (4 tools, lessons_hits=${lData.count}, comp_hits=${cData.count}, fleet=${oData.fleetQuotas.length})`);
} finally {
  proc.kill();
  if (tempRoot) {
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {}
  }
}
