#!/usr/bin/env node
/**
 * Mizan Zero-Dependency CLI Entrypoint (`bin/mizan.mjs`)
 * Usage:
 *   mizan start                Start the hardened Action Center (127.0.0.1:4321)
 *   mizan connect [args...]    Auto-connect hub-mcp across Claude Code, OpenCode, Codex, Cursor
 *   mizan sync-feed [args...]  Sync Ed25519-signed community knowledge feed
 *   mizan distill [args...]    Run fail-closed Privacy Distiller (--preview/--sign/--verify/--scan-md)
 *   mizan test                 Run all isolated selftest suites
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const [cmd = "help", ...rest] = process.argv.slice(2);

// When installed globally or via npx inside node_modules, store mutable ops state in ~/.mizan
function resolveBrainEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  if (!env.BRAIN_ROOT && ROOT.replace(/\\/g, "/").includes("/node_modules/")) {
    const homeState = path.join(os.homedir(), ".mizan");
    fs.mkdirSync(path.join(homeState, "ops"), { recursive: true });
    env.BRAIN_ROOT = homeState;
  }
  return env;
}

function runNode(relScript, args = [], extraEnv = {}) {
  const res = spawnSync(process.execPath, [path.join(ROOT, relScript), ...args], {
    stdio: "inherit",
    cwd: ROOT,
    env: resolveBrainEnv(extraEnv),
  });
  return res.status ?? 1;
}

if (cmd === "start") {
  const extra = {};
  const pIdx = rest.indexOf("--port");
  if (pIdx >= 0 && rest[pIdx + 1]) {
    extra.BRAIN_AC_PORT = String(rest[pIdx + 1]);
  }
  process.exit(runNode("action-center/server.mjs", [], extra));
} else if (cmd === "connect") {
  process.exit(runNode("hub-mcp/connect.mjs", rest));
} else if (cmd === "mcp") {
  process.exit(runNode("hub-mcp/index.mjs", rest));
} else if (cmd === "sync-feed") {
  const args = rest.length ? rest : ["--source", path.join(ROOT, "feed", "lessons")];
  process.exit(runNode("ops/feed-sync.mjs", args));
} else if (cmd === "distill") {
  process.exit(runNode("ops/distill-lesson.mjs", rest));
} else if (cmd === "test") {
  for (const s of ["hub-mcp/selftest.mjs", "ops/distill-selftest.mjs", "action-center/mcp-selftest.mjs"]) {
    const code = runNode(s);
    if (code !== 0) process.exit(code);
  }
  process.exit(0);
} else {
  console.log(
    "Mizan — Local-First Multi-Agent Control Plane (Zero-Dep Node 24)\n\n" +
      "Commands:\n" +
      "  mizan start                Start hardened Action Center (127.0.0.1:4321)\n" +
      "  mizan mcp                  Run zero-dep stdio SQLite FTS5 Hub MCP server\n" +
      "  mizan connect [--dry-run]  Auto-wire hub-mcp into Claude Code, OpenCode, Codex, Cursor\n" +
      "  mizan sync-feed [--source] Sync Ed25519-signed community lessons into knowledge/community/\n" +
      "  mizan distill [flags]      Run Fail-Closed Privacy Distiller (--preview/--sign/--verify/--scan-md)\n" +
      "  mizan test                 Run all isolated selftests\n"
  );
  process.exit(0);
}
