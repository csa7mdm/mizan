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
const rawArgs = process.argv.slice(2);
let cliRootOverride = null;
const cleanArgs = [];
for (let i = 0; i < rawArgs.length; i++) {
  if (rawArgs[i] === "--root" && rawArgs[i + 1]) {
    cliRootOverride = path.resolve(rawArgs[++i]);
  } else {
    cleanArgs.push(rawArgs[i]);
  }
}
const [cmd = "help", ...rest] = cleanArgs;

// Resolve BRAIN_ROOT deterministically: --root > MIZAN_BRAIN_ROOT > BRAIN_ROOT > ~/.claude/brain > CWD(if ops/) > ~/.mizan
function resolveBrainEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  if (cliRootOverride) {
    env.BRAIN_ROOT = cliRootOverride;
    return env;
  }
  if (env.MIZAN_BRAIN_ROOT && !env.BRAIN_ROOT) {
    env.BRAIN_ROOT = path.resolve(env.MIZAN_BRAIN_ROOT);
    return env;
  }
  if (!env.BRAIN_ROOT && ROOT.replace(/\\/g, "/").includes("/node_modules/")) {
    const claudeBrain = path.join(os.homedir(), ".claude", "brain");
    const cwdOps = path.join(process.cwd(), "ops");
    if (fs.existsSync(path.join(claudeBrain, "ops"))) {
      env.BRAIN_ROOT = claudeBrain;
    } else if (fs.existsSync(cwdOps)) {
      env.BRAIN_ROOT = process.cwd();
    } else {
      const homeState = path.join(os.homedir(), ".mizan");
      fs.mkdirSync(path.join(homeState, "ops"), { recursive: true });
      env.BRAIN_ROOT = homeState;
      if (cmd === "start") {
        console.log(`[mizan] No ops/ found in CWD or ~/.claude/brain; using ${homeState} (override with --root <path> or MIZAN_BRAIN_ROOT)`);
      }
    }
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
} else if (cmd === "optimize") {
  process.exit(runNode("ops/system-optimizer.mjs", rest));
} else if (cmd === "prepare") {
  process.exit(runNode("ops/prepare-workspace.mjs", rest));
} else if (cmd === "switchboard") {
  process.exit(runNode("ops/switchboard.mjs", rest));
} else if (cmd === "test") {
  for (const s of ["hub-mcp/selftest.mjs", "ops/distill-selftest.mjs", "ops/ui-state-guard.mjs", "action-center/mcp-selftest.mjs"]) {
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
      "  mizan optimize [flags]     Audit agent token prefixes, grade CLAUDE.md (A-F), show impact\n" +
      "  mizan prepare <path>       Sniff workspace deps & emit lean MCP/skill toolbox\n" +
      "  mizan switchboard [flags]  Reversibly toggle MCP servers & sync skills\n" +
      "  mizan sync-feed [--source] Sync Ed25519-signed community lessons into knowledge/community/\n" +
      "  mizan distill [flags]      Run Fail-Closed Privacy Distiller (--preview/--sign/--verify/--scan-md)\n" +
      "  mizan test                 Run all isolated selftests + static UI state guard\n"
  );
  process.exit(0);
}
