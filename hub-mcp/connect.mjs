#!/usr/bin/env node
/**
 * Brain v2 Hub MCP Auto-Connector (`hub-mcp/connect.mjs`)
 *
 * Automatically wires `brain-hub` (stdio MCP server) into:
 *  - Claude Code (`claude mcp add -s user` with safe `~/.claude.json` fallback)
 *  - OpenCode    (`~/.config/opencode/opencode.json`)
 *  - Codex       (`~/.codex/config.toml` surgical section update)
 *  - Cursor      (`~/.cursor/mcp.json`)
 *  - Antigravity (`~/.gemini/config/mcp_config.json`), only when named or chosen
 *
 * Zero external dependencies. Idempotent, atomic writes, supports `--dry-run`,
 * `--status`, `--remove`, `--agents claude,opencode,codex,cursor,antigravity`, and `--no-cli`.
 *
 * With no options it shows the tools on this machine and lets you choose. `--hooks` also records each chosen
 * tool's work in the Mizan log (Claude Code, Codex and Antigravity). The dashboard and scripts pass options and skip the list.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { RECIPES, hookState, setHooks, writeAtomic } from "../ops/connections.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_NAME = "brain-hub";
const INDEX_PATH = path.resolve(__dirname, "index.mjs");
const IS_NPX_CACHE =
  process.env.MIZAN_CONNECT_MODE === "npx" ||
  /[\\/]_npx[\\/]|[\\/]npm-cache[\\/]/i.test(INDEX_PATH);
const MCP_CMD = IS_NPX_CACHE ? "npx" : "node";
// An npm install goes through the CLI, which keeps the data outside the package folder that npm replaces.
const MCP_ARGS = IS_NPX_CACHE ? ["-y", "mizan-os", "mcp"]
  : /[\\/]node_modules[\\/]/.test(INDEX_PATH) ? [path.resolve(__dirname, "../bin/mizan.mjs"), "mcp"] : [INDEX_PATH];
const HOME_DIR = process.env.BRAIN_CONNECT_HOME || os.homedir();
const ALL_AGENTS = ["claude", "opencode", "codex", "cursor"]; // what a script gets when it names none
const KNOWN_AGENTS = [...ALL_AGENTS, "antigravity"];

function parseArgs(argv) {
  const opts = {
    dryRun: false,
    status: false,
    remove: false,
    noCli: false,
    json: false,
    hooks: false,
    agents: [...ALL_AGENTS],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--status") opts.status = true;
    else if (a === "--remove") opts.remove = true;
    else if (a === "--no-cli") opts.noCli = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--hooks") opts.hooks = true;
    else if (a === "--agents" || a === "--agent") {
      const val = argv[++i] || "";
      opts.agents = val
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => KNOWN_AGENTS.includes(s));
    } else if (a === "--help" || a === "-h") {
      console.log(`Usage: node hub-mcp/connect.mjs [options]
Options:
  --dry-run                Preview changes without writing files
  --status                 Check current connection state for all agents
  --remove                 Disconnect ${SERVER_NAME} from selected agents
  --agents <list>          Comma-separated subset of: ${KNOWN_AGENTS.join(",")}
  --hooks                  Also record their work in the Mizan log (${Object.keys(RECIPES).join(", ")})
  --no-cli                 Edit ~/.claude.json directly instead of calling claude CLI
  --json                   Output machine-readable JSON summary`);
      process.exit(0);
    }
  }
  if (!opts.agents.length) {
    throw new Error(`No valid agents specified. Valid: ${KNOWN_AGENTS.join(", ")}`);
  }
  return opts;
}

function readTextSafe(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function readJsonSafe(filePath) {
  const raw = readTextSafe(filePath);
  if (raw === null) return { exists: false, data: {} };
  const cleaned = raw.replace(/^\uFEFF/, "").trim();
  if (!cleaned) return { exists: true, data: {} };
  return { exists: true, data: JSON.parse(cleaned) };
}

function listTomlMcpNames(lines) {
  const names = new Set();
  for (const l of lines) {
    const m = l.trim().match(/^\[mcp_servers\.(?:"([^"]+)"|'([^']+)'|([^.\]]+))/);
    if (m) names.add(m[1] || m[2] || m[3]);
  }
  return [...names];
}

function buildDiff(existingNames, action) {
  const preserved = existingNames.filter((n) => n !== SERVER_NAME).sort();
  return {
    preserved,
    added: action === "add" ? [SERVER_NAME] : [],
    removed: action === "remove" ? [SERVER_NAME] : [],
  };
}

function sameStringArray(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

function tomlLiteral(str) {
  if (!str.includes("'") && !str.includes("\n") && !str.includes("\r")) {
    return `'${str}'`;
  }
  return JSON.stringify(str);
}

function connectClaude(opts) {
  const cfgPath = path.join(HOME_DIR, ".claude.json");
  const { exists, data } = readJsonSafe(cfgPath);
  const current = data?.mcpServers?.[SERVER_NAME];
  const expected = { type: "stdio", command: MCP_CMD, args: MCP_ARGS };
  const isConnected =
    Boolean(current) &&
    current.command === MCP_CMD &&
    sameStringArray(current.args, MCP_ARGS);

  const existingNames = Object.keys(data?.mcpServers || {});
  if (opts.status) {
    return { agent: "claude", configPath: cfgPath, connected: isConnected, status: isConnected ? "connected" : "missing", preserved: existingNames };
  }

  if (opts.remove) {
    if (!current) return { agent: "claude", configPath: cfgPath, status: "unchanged", detail: "not present", diff: buildDiff(existingNames, "none") };
    if (opts.dryRun) return { agent: "claude", configPath: cfgPath, status: "would-remove", diff: buildDiff(existingNames, "remove") };
    delete data.mcpServers[SERVER_NAME];
    writeAtomic(cfgPath, JSON.stringify(data, null, 2) + "\n");
    return { agent: "claude", configPath: cfgPath, status: "removed", diff: buildDiff(existingNames, "remove") };
  }

  if (isConnected) {
    return { agent: "claude", configPath: cfgPath, status: "unchanged", detail: "already connected", diff: buildDiff(existingNames, "none") };
  }

  if (opts.dryRun) {
    return { agent: "claude", configPath: cfgPath, status: "would-connect", method: opts.noCli ? "json" : "cli-or-json", diff: buildDiff(existingNames, "add") };
  }

  // Prefer official `claude mcp add -s user` when CLI is available and not disabled
  if (!opts.noCli) {
    const isWin = process.platform === "win32";
    const claudeCmd = isWin ? "claude.exe" : "claude";
    const probe = spawnSync(claudeCmd, ["--version"], { encoding: "utf8", windowsHide: true });
    if (!probe.error && probe.status === 0) {
      if (current) {
        spawnSync(claudeCmd, ["mcp", "remove", "-s", "user", SERVER_NAME], { encoding: "utf8", windowsHide: true });
      }
      const addRes = spawnSync(
        claudeCmd,
        ["mcp", "add", "-s", "user", SERVER_NAME, "--", MCP_CMD, ...MCP_ARGS],
        { encoding: "utf8", windowsHide: true }
      );
      if (!addRes.error && addRes.status === 0) {
        return { agent: "claude", configPath: cfgPath, status: "connected", method: "claude-cli" };
      }
    }
  }

  // Safe JSON fallback
  if (!data.mcpServers || typeof data.mcpServers !== "object") data.mcpServers = {};
  data.mcpServers[SERVER_NAME] = expected;
  writeAtomic(cfgPath, JSON.stringify(data, null, 2) + "\n");
  return { agent: "claude", configPath: cfgPath, status: exists ? "connected" : "created", method: "json" };
}

function connectOpenCode(opts) {
  const cfgPath = path.join(HOME_DIR, ".config", "opencode", "opencode.json");
  const { exists, data } = readJsonSafe(cfgPath);
  const usesServersMap = Boolean(data?.mcp?.servers && typeof data.mcp.servers === "object") || !data?.mcp?.[SERVER_NAME];
  const container = usesServersMap ? data?.mcp?.servers : data?.mcp;
  const current = container?.[SERVER_NAME];
  const expected = { type: "local", command: [MCP_CMD, ...MCP_ARGS] };
  const isConnected =
    Boolean(current) &&
    current.type === "local" &&
    sameStringArray(current.command, expected.command);

  const existingNames = Object.keys(container || {});
  if (opts.status) {
    return { agent: "opencode", configPath: cfgPath, connected: isConnected, status: isConnected ? "connected" : "missing", preserved: existingNames };
  }

  if (opts.remove) {
    if (!current) return { agent: "opencode", configPath: cfgPath, status: "unchanged", detail: "not present", diff: buildDiff(existingNames, "none") };
    if (opts.dryRun) return { agent: "opencode", configPath: cfgPath, status: "would-remove", diff: buildDiff(existingNames, "remove") };
    delete container[SERVER_NAME];
    writeAtomic(cfgPath, JSON.stringify(data, null, 2) + "\n");
    return { agent: "opencode", configPath: cfgPath, status: "removed", diff: buildDiff(existingNames, "remove") };
  }

  if (isConnected) {
    return { agent: "opencode", configPath: cfgPath, status: "unchanged", detail: "already connected", diff: buildDiff(existingNames, "none") };
  }

  if (opts.dryRun) {
    return { agent: "opencode", configPath: cfgPath, status: "would-connect", diff: buildDiff(existingNames, "add") };
  }

  if (!data.mcp || typeof data.mcp !== "object") data.mcp = {};
  if (usesServersMap) {
    if (!data.mcp.servers || typeof data.mcp.servers !== "object") data.mcp.servers = {};
    data.mcp.servers[SERVER_NAME] = expected;
  } else {
    data.mcp[SERVER_NAME] = expected;
  }
  writeAtomic(cfgPath, JSON.stringify(data, null, 2) + "\n");
  return { agent: "opencode", configPath: cfgPath, status: exists ? "connected" : "created" };
}

function findTomlSectionRange(lines, headerRegex) {
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (headerRegex.test(lines[i].trim())) {
      start = i;
      break;
    }
  }
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return { start, end };
}

function connectCodex(opts) {
  const cfgPath = path.join(HOME_DIR, ".codex", "config.toml");
  const raw = readTextSafe(cfgPath);
  const exists = raw !== null;
  const eol = raw && raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw !== null ? raw.split(/\r?\n/) : [];
  const headerRe = /^\[mcp_servers\.(?:"brain-hub"|'brain-hub'|brain-hub)\]\s*$/;
  const range = findTomlSectionRange(lines, headerRe);

  const desiredArgsToml = MCP_ARGS.map((a) => tomlLiteral(a)).join(", ");
  const desiredLines = [
    `[mcp_servers.${SERVER_NAME}]`,
    `command = ${JSON.stringify(MCP_CMD)}`,
    `args = [${desiredArgsToml}]`,
    `enabled = true`,
  ];

  const existingBlock = range ? lines.slice(range.start, range.end).map((l) => l.trim()).filter(Boolean) : [];
  const isConnected =
    range !== null &&
    existingBlock.some((l) => l === `command = ${JSON.stringify(MCP_CMD)}` || l === `command = '${MCP_CMD}'`) &&
    existingBlock.some((l) => l.startsWith("args") && MCP_ARGS.every((a) => l.includes(a))) &&
    !existingBlock.some((l) => /^enabled\s*=\s*false$/.test(l));

  const existingNames = listTomlMcpNames(lines);
  if (opts.status) {
    return { agent: "codex", configPath: cfgPath, connected: isConnected, status: isConnected ? "connected" : "missing", preserved: existingNames };
  }

  if (opts.remove) {
    if (!range) return { agent: "codex", configPath: cfgPath, status: "unchanged", detail: "not present", diff: buildDiff(existingNames, "none") };
    if (opts.dryRun) return { agent: "codex", configPath: cfgPath, status: "would-remove", diff: buildDiff(existingNames, "remove") };
    const updated = [...lines.slice(0, range.start), ...lines.slice(range.end)];
    writeAtomic(cfgPath, updated.join(eol).replace(/\n{3,}/g, "\n\n").trimEnd() + eol);
    return { agent: "codex", configPath: cfgPath, status: "removed", diff: buildDiff(existingNames, "remove") };
  }

  if (isConnected) {
    return { agent: "codex", configPath: cfgPath, status: "unchanged", detail: "already connected", diff: buildDiff(existingNames, "none") };
  }

  if (opts.dryRun) {
    return { agent: "codex", configPath: cfgPath, status: "would-connect", diff: buildDiff(existingNames, "add") };
  }

  let outLines;
  if (range) {
    outLines = [...lines.slice(0, range.start), ...desiredLines, "", ...lines.slice(range.end)];
  } else {
    const trimmed = [...lines];
    while (trimmed.length && trimmed[trimmed.length - 1].trim() === "") trimmed.pop();
    outLines = trimmed.length ? [...trimmed, "", ...desiredLines, ""] : [...desiredLines, ""];
  }
  writeAtomic(cfgPath, outLines.join(eol));
  return { agent: "codex", configPath: cfgPath, status: exists ? "connected" : "created" };
}

const connectCursor = (opts) => connectMcpJson(opts, "cursor", path.join(HOME_DIR, ".cursor", "mcp.json"));
const connectAntigravity = (opts) => connectMcpJson(opts, "antigravity", RECIPES.antigravity.mcpFile(HOME_DIR));

function connectMcpJson(opts, agent, cfgPath) {
  const { exists, data } = readJsonSafe(cfgPath);
  const current = data?.mcpServers?.[SERVER_NAME];
  const expected = { command: MCP_CMD, args: MCP_ARGS };
  const isConnected =
    Boolean(current) &&
    current.command === MCP_CMD &&
    sameStringArray(current.args, expected.args);

  const existingNames = Object.keys(data?.mcpServers || {});
  if (opts.status) {
    return { agent, configPath: cfgPath, connected: isConnected, status: isConnected ? "connected" : "missing", preserved: existingNames };
  }

  if (opts.remove) {
    if (!current) return { agent, configPath: cfgPath, status: "unchanged", detail: "not present", diff: buildDiff(existingNames, "none") };
    if (opts.dryRun) return { agent, configPath: cfgPath, status: "would-remove", diff: buildDiff(existingNames, "remove") };
    delete data.mcpServers[SERVER_NAME];
    writeAtomic(cfgPath, JSON.stringify(data, null, 2) + "\n");
    return { agent, configPath: cfgPath, status: "removed", diff: buildDiff(existingNames, "remove") };
  }

  if (isConnected) {
    return { agent, configPath: cfgPath, status: "unchanged", detail: "already connected", diff: buildDiff(existingNames, "none") };
  }

  if (opts.dryRun) {
    return { agent, configPath: cfgPath, status: "would-connect", diff: buildDiff(existingNames, "add") };
  }

  if (!data.mcpServers || typeof data.mcpServers !== "object") data.mcpServers = {};
  data.mcpServers[SERVER_NAME] = expected;
  writeAtomic(cfgPath, JSON.stringify(data, null, 2) + "\n");
  return { agent, configPath: cfgPath, status: exists ? "connected" : "created" };
}

const HANDLERS = {
  claude: connectClaude,
  opencode: connectOpenCode,
  codex: connectCodex,
  cursor: connectCursor,
  antigravity: connectAntigravity,
};

function connect(agent, opts) {
  const r = HANDLERS[agent](opts);
  // Removing a tool removes everything Mizan put in it.
  if (RECIPES[agent] && (opts.remove || opts.hooks) && !opts.status) {
    const h = setHooks(agent, !opts.remove, { dryRun: opts.dryRun });
    r.hooks = { file: h.file, status: h.changed ? (opts.dryRun ? "would-change" : opts.remove ? "removed" : "added") : "unchanged" };
    if (!opts.remove) r.next = RECIPES[agent].afterInstall;
  } else if (RECIPES[agent] && opts.status) r.hooks = { status: hookState(agent) };
  return r;
}

async function choose() {
  const { discover } = await import("../ops/agent-discovery.mjs");
  const { createInterface } = await import("node:readline/promises");
  const seen = discover().agents, here = (x) => x.pathCandidate || x.desktopHost || x.embeddedCandidates > 0;
  const tools = [["claude", "Claude Code", here(seen.claude)], ["codex", "Codex", here(seen.codex)], ["antigravity", "Antigravity", here(seen.antigravity)],
    ["cursor", "Cursor", here(seen.cursor)], ["opencode", "OpenCode", here(seen.opencode)]].filter((t) => t[2]);
  console.log("Tools on this machine:\n");
  tools.forEach(([id, name], i) => {
    const s = connect(id, { status: true });
    const work = RECIPES[id] ? s.hooks.status : "not supported yet";
    console.log(`  ${i + 1}. ${name.padEnd(12)} Mizan tools: ${(s.connected ? "connected" : "not connected").padEnd(14)} work log: ${work}`);
  });
  if (here(seen.muse)) console.log("  -  Muse app     no local way to connect yet");
  if (!process.stdin.isTTY) return console.log("\nTo connect: mizan connect --agents claude,codex,antigravity --hooks   (add --dry-run to preview)");
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const picked = [...new Set((await ask.question("\nNumbers to connect, e.g. 2,3 (Enter to cancel): ")).match(/\d+/g) || [])].map((n) => tools[n - 1]?.[0]).filter(Boolean);
    if (!picked.length) return console.log("Nothing changed.");
    const plan = picked.map((id) => connect(id, { dryRun: true, hooks: true }));
    if (plan.every((r) => r.status === "unchanged" && (r.hooks?.status ?? "unchanged") === "unchanged")) return console.log("Already connected. Nothing changed.");
    console.log("\nThis will change:");
    for (const r of plan) {
      if (r.status !== "unchanged") console.log(`  ${r.agent}: add Mizan's tools to ${r.configPath}`);
      if (r.hooks?.status === "would-change") console.log(`  ${r.agent}: add Mizan's lines to ${r.hooks.file}\n     It will record: ${RECIPES[r.agent].reads}.\n     If the hook stops, Mizan reads the same things from ${RECIPES[r.agent].label}'s log on this machine.`);
    }
    if (!/^y(es)?$/i.test((await ask.question("\nEach file is backed up first. Go ahead? (y/N) ")).trim())) return console.log("Nothing changed.");
    for (const id of picked) { const r = connect(id, { hooks: true }); console.log(`  ${id}: ${r.status}${r.hooks ? `, work log ${r.hooks.status}` : ""}${r.next ? `\n     Next: ${r.next}` : ""}`); }
  } finally { ask.close(); }
}

async function main() {
  if (!fs.existsSync(INDEX_PATH)) {
    console.error(`Error: hub-mcp entrypoint not found at ${INDEX_PATH}`);
    process.exit(1);
  }
  if (process.argv.length === 2) return choose();
  const opts = parseArgs(process.argv.slice(2));
  const results = [];
  let hasError = false;

  for (const agent of opts.agents) {
    try {
      results.push(connect(agent, opts));
    } catch (err) {
      hasError = true;
      results.push({ agent, status: "error", error: err?.message || String(err) });
    }
  }

  if (opts.json) {
    console.log(JSON.stringify({ server: SERVER_NAME, command: MCP_CMD, args: MCP_ARGS, indexPath: INDEX_PATH, dryRun: opts.dryRun, results }, null, 2));
  } else {
    const mode = opts.status ? "STATUS" : opts.remove ? "REMOVE" : opts.dryRun ? "DRY-RUN" : "CONNECT";
    console.log(`Brain v2 Hub MCP [${mode}] -> ${MCP_CMD} ${MCP_ARGS.join(" ")}`);
    for (const r of results) {
      const extra = r.detail ? ` (${r.detail})` : r.method ? ` (${r.method})` : r.error ? `: ${r.error}` : "";
      console.log(`  - ${r.agent.padEnd(9)} ${String(r.status).padEnd(14)} ${r.configPath || ""}${extra}${r.hooks ? `\n      work log: ${r.hooks.status}` : ""}${r.next ? `\n      next: ${r.next}` : ""}`);
      if (opts.dryRun && r.diff) {
        const pres = r.diff.preserved.length ? r.diff.preserved.join(", ") : "(none)";
        console.log(`      preserved: ${pres}`);
        if (r.diff.added.length) console.log(`      + added:   ${r.diff.added.join(", ")} (a dated backup is kept)`);
        if (r.diff.removed.length) console.log(`      - removed: ${r.diff.removed.join(", ")}`);
      }
    }
  }

  if (hasError) process.exit(1);
}

await main();
