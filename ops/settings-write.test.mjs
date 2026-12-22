import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { installPack } from "./install-pack.mjs";
import { toggleMcp } from "./switchboard.mjs";

const BROKEN = '{"keep":1,"projects":{"a":1},}';
const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-settings-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

for (const [agent, rel] of [["claude-code", ".claude.json"], ["antigravity", ".gemini/antigravity/mcp_config.json"], ["cursor", ".cursor/mcp.json"]]) {
  test(`${agent}: a settings file Mizan cannot read is left as it is`, (t) => {
    const homeDir = temp(t);
    const file = path.join(homeDir, rel);
    const call = (enabled) => toggleMcp({ agent, mcp: "real", enabled, homeDir, brainRoot: homeDir });
    write(file, JSON.stringify({ keep: 1, mcpServers: { real: { command: "x" } } }));
    call(false);
    const vault = path.join(homeDir, "ops", "disabled-mcps.json");
    const saved = fs.readFileSync(vault, "utf8");

    for (const text of [BROKEN, "[]", "null"]) {
      fs.writeFileSync(file, text);
      for (const enabled of [true, false]) assert.throws(() => call(enabled), /cannot read/i);
      assert.equal(fs.readFileSync(file, "utf8"), text);
      assert.equal(fs.readFileSync(vault, "utf8"), saved);
    }

    // Once the file is fixed, the saved server comes back and nothing else changes.
    fs.writeFileSync(file, '\uFEFF{"keep":1}');
    assert.equal(call(true).changed, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { keep: 1, mcpServers: { real: { command: "x" } } });
  });
}

test("a broken list of disabled servers is not overwritten", (t) => {
  const homeDir = temp(t);
  const file = path.join(homeDir, ".claude.json");
  const vault = path.join(homeDir, "ops", "disabled-mcps.json");
  write(file, JSON.stringify({ mcpServers: { real: { command: "x" } } }));
  write(vault, BROKEN);
  const before = fs.readFileSync(file, "utf8");
  assert.throws(() => toggleMcp({ agent: "claude-code", mcp: "real", enabled: false, homeDir, brainRoot: homeDir }), /cannot read/i);
  assert.equal(fs.readFileSync(vault, "utf8"), BROKEN);
  assert.equal(fs.readFileSync(file, "utf8"), before);
});

test("a missing or empty settings file still works", (t) => {
  const homeDir = temp(t);
  const file = path.join(homeDir, ".claude.json");
  write(path.join(homeDir, "ops", "disabled-mcps.json"), JSON.stringify({ disabled: { "claude-code": { a: { command: "a" }, b: { command: "b" } } } }));
  toggleMcp({ agent: "claude-code", mcp: "a", enabled: true, homeDir, brainRoot: homeDir });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { mcpServers: { a: { command: "a" } } });
  fs.writeFileSync(file, "");
  toggleMcp({ agent: "claude-code", mcp: "b", enabled: true, homeDir, brainRoot: homeDir });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { mcpServers: { b: { command: "b" } } });
});

test("install-pack changes nothing when the project's settings cannot be read", (t) => {
  const repo = temp(t);
  const brainRoot = temp(t);
  const pack = path.join(brainRoot, "06-VENTURE-OS", "packs", "tiny");
  write(path.join(pack, "agent.json"), JSON.stringify({ id: "tiny", version: "1.0.0" }));
  write(path.join(pack, "hooks", "verify-lock-hook.mjs"), "");
  const install = () => installPack({ repoPath: repo, packId: "tiny", brainRoot });
  const file = path.join(repo, ".claude", "settings.json");
  write(file, BROKEN);
  assert.throws(install, /cannot read/i);
  assert.equal(fs.readFileSync(file, "utf8"), BROKEN);
  assert.deepEqual(fs.readdirSync(repo, { recursive: true }).map(String).sort(), [".claude", path.join(".claude", "settings.json")]);

  fs.writeFileSync(file, '{"keep":1}');
  install();
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(after.keep, 1);
  assert.ok(after.hooks.PreToolUse.length);
});
