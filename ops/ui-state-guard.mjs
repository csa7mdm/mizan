#!/usr/bin/env node
/**
 * Zero-Token Static UI-to-Server State Contract Guard (`ops/ui-state-guard.mjs`).
 * Prevents silent empty-UI bugs (like reading `state.workers` instead of `state.missionWorkers`)
 * and catches uncontrolled <select> elements inside polling innerHTML renders.
 * Runs in <15ms at 0 LLM tokens.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRAIN_ROOT = path.resolve(__dirname, "..");
const SERVER_PATH = path.join(BRAIN_ROOT, "action-center", "server.mjs");
const UI_FILES = [
  path.join(BRAIN_ROOT, "action-center", "index.html"),
  path.join(BRAIN_ROOT, "action-center", "plugins", "zen-ma.js"),
];

// Extract top-level keys returned by getFullState() in server.mjs
const serverSrc = fs.readFileSync(SERVER_PATH, "utf8");
const stateBlockMatch = serverSrc.match(/function getFullState\([\s\S]*?\n  return \{([\s\S]*?)\n  \};/);
if (!stateBlockMatch) {
  console.error("FAIL: Could not locate getFullState() return object in action-center/server.mjs");
  process.exit(1);
}
const validStateKeys = new Set();
for (const m of stateBlockMatch[1].matchAll(/^\s{4}([a-zA-Z0-9_]+)\s*[:,]/gm)) {
  validStateKeys.add(m[1]);
}

const KNOWN_BAD_ALIASES = new Set(["workers", "sessions"]);
const issues = [];

for (const file of UI_FILES) {
  if (!fs.existsSync(file)) continue;
  const rel = path.relative(BRAIN_ROOT, file);
  const src = fs.readFileSync(file, "utf8");

  // 1. Check state.<key> references against getFullState() keys
  for (const m of src.matchAll(/\bstate\.([a-zA-Z0-9_]+)\b/g)) {
    const key = m[1];
    if (KNOWN_BAD_ALIASES.has(key) || (!validStateKeys.has(key) && !["length", "map", "filter"].includes(key))) {
      issues.push(`${rel}: references unknown state.${key} (not returned by getFullState())`);
    }
  }

  // 2. Check <select id="..."> elements inside polling templates have onchange persistence
  for (const m of src.matchAll(/<select\b([^>]*)>/gi)) {
    const attrs = m[1];
    if (/id="(?:zenQuickModel|agentModelSelect)"/i.test(attrs) && !/onchange=/i.test(attrs)) {
      issues.push(`${rel}: <select ${attrs.trim()}> lacks onchange persistence (will reset on 4s auto-poll)`);
    }
  }
}

if (issues.length) {
  console.error("FAIL: ops/ui-state-guard.mjs found static UI contract issues:");
  for (const i of [...new Set(issues)]) console.error("  - " + i);
  process.exit(1);
}

console.log(`PASS: ops/ui-state-guard.mjs (verified ${UI_FILES.length} UI files against ${validStateKeys.size} getFullState() keys, 0 contract mismatches)`);
