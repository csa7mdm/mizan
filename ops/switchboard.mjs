#!/usr/bin/env node
/**
 * Mizan Zen Ma Switchboard & Zero-Overhead Efficiency Telemetry (`ops/switchboard.mjs`).
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Provides reversible ON/OFF toggles for per-agent MCPs and global Skills, plus
 * passive efficiency & token telemetry for Action Center (`GET /api/optimizer/state`).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readJsonForUpdate } from "./paths.mjs";
import { readOpenCodeMcp, runInspection } from "./system-optimizer.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRAIN_ROOT = path.resolve(__dirname, "..");
const MCP_NAME = /^[a-zA-Z0-9._-]+$/;

function readJsonSafe(p, fallback = null) {
  try { return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "")); } catch { return fallback; }
}

function writeJsonAtomic(filePath, obj, mode) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", { encoding: "utf8", mode });
  if (mode !== undefined) fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, filePath);
}

function vaultPath(brainRoot) {
  return path.join(brainRoot, "ops", "disabled-mcps.json");
}

function mcpConfigPathFor(agent, homeDir) {
  switch (agent) {
    case "claude-code": return { format: "json", path: path.join(homeDir, ".claude.json"), key: "mcpServers" };
    case "antigravity": return { format: "json", path: path.join(homeDir, ".gemini", "antigravity", "mcp_config.json"), key: "mcpServers" };
    case "cursor": return { format: "json", path: path.join(homeDir, ".cursor", "mcp.json"), key: "mcpServers" };
    case "codex": return { format: "toml", path: path.join(homeDir, ".codex", "config.toml") };
    default: return null;
  }
}

function openCodeRemoteMcps({ configPath, servers, nestedServers, flatServers }) {
  // Keep the toggle limited to the global JSON file Mizan already inspects.
  if (!servers || fs.existsSync(`${configPath}c`) || !fs.lstatSync(configPath, { throwIfNoEntry: false })?.isFile()) return [];

  const mcps = [];
  for (const [name, server] of Object.entries(servers)) {
    if (!MCP_NAME.test(name) || server?.type !== "remote" || typeof server.url !== "string") continue;
    const nested = nestedServers && Object.hasOwn(nestedServers, name);
    if (nested && Object.hasOwn(flatServers, name)) continue;
    const hasEnabled = Object.hasOwn(server, "enabled");
    const hasDisabled = Object.hasOwn(server, "disabled");
    if (hasEnabled && hasDisabled) continue;
    const flag = hasDisabled || (!hasEnabled && nested) ? "disabled" : "enabled";
    if (Object.hasOwn(server, flag) && typeof server[flag] !== "boolean") continue;
    const enabled = flag === "disabled" ? server.disabled !== true : server.enabled !== false;
    mcps.push({ name, enabled, flag, server });
  }
  return mcps;
}

function toggleOpenCodeMcp({ homeDir, mcp, enabled }) {
  if (typeof enabled !== "boolean") return { ok: false, error: "OpenCode MCP toggle requires a boolean enabled value" };
  const config = readOpenCodeMcp(homeDir);
  const entry = openCodeRemoteMcps(config).find(({ name }) => name === mcp);
  if (!entry) return { ok: false, error: `No editable OpenCode remote MCP named ${mcp}` };

  const changed = entry.enabled !== enabled;
  if (changed) {
    entry.server[entry.flag] = entry.flag === "disabled" ? !enabled : enabled;
    const mode = fs.statSync(config.configPath).mode & 0o777;
    writeJsonAtomic(config.configPath, config.config, mode);
  }
  return { ok: true, changed, agent: "opencode", mcp, enabled };
}

function readSkillUsage(brainRoot) {
  const usage = {};
  const healthMd = path.join(brainRoot, "07-WEEKLY-OS-HEALTH.md");
  try {
    const raw = fs.readFileSync(healthMd, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\|\s*`([^`]+)`\s*\|\s*([\d,]+)\s*\|\s*(\d+)\s*\|\s*`([^`]+)`\s*\|/);
      if (m) usage[m[1]] = { bytes: Number(m[2].replace(/,/g, "")), uses30d: Number(m[3]), status: m[4] };
    }
  } catch { /* ignore */ }
  return usage;
}

function readTelemetryHistory(brainRoot, limit = 10) {
  const p = path.join(brainRoot, "ops", "optimizer-telemetry.jsonl");
  try {
    const lines = fs.readFileSync(p, "utf8").trim().split(/\r?\n/).filter(Boolean);
    return lines.slice(-limit).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

export function getSwitchboardState({ homeDir = os.homedir(), brainRoot = BRAIN_ROOT } = {}) {
  const inspection = runInspection({ homeDir, brainRoot, log: false, emitLessons: true });
  const vault = readJsonSafe(vaultPath(brainRoot), { disabled: {} });
  const disabledMap = vault?.disabled || {};
  const skillUsage = readSkillUsage(brainRoot);

  // Build unified MCP matrix per agent (active + reversibly disabled)
  const mcpMatrix = {};
  for (const [agentId, info] of Object.entries(inspection.environment.agents)) {
    const active = (info.mcps || []).map((name) => ({ name, enabled: true }));
    const disabledNames = Object.keys(disabledMap[agentId] || {}).filter((n) => !(info.mcps || []).includes(n));
    const disabled = disabledNames.map((name) => ({ name, enabled: false }));
    mcpMatrix[agentId] = [...active, ...disabled].sort((a, b) => a.name.localeCompare(b.name));
  }
  mcpMatrix.opencode = openCodeRemoteMcps(readOpenCodeMcp(homeDir))
    .map(({ name, enabled }) => ({ name, enabled }))
    .sort((a, b) => a.name.localeCompare(b.name));

  // Build unified Skills catalog (active in 03-PERSONALIZED-SKILLS + archived in _archive/disabled-skills)
  const activeSkillsDir = path.join(brainRoot, "03-PERSONALIZED-SKILLS");
  const archivedSkillsDir = path.join(brainRoot, "_archive", "disabled-skills");
  const listDirs = (d) => {
    try {
      return fs.readdirSync(d, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith("_") && !e.name.startsWith("."))
        .map((e) => e.name);
    } catch { return []; }
  };
  const activeSkills = listDirs(activeSkillsDir).map((name) => ({
    name,
    enabled: true,
    uses30d: skillUsage[name]?.uses30d ?? 0,
    status: skillUsage[name]?.status ?? "active",
  }));
  const archivedSkills = listDirs(archivedSkillsDir)
    .filter((n) => !activeSkills.some((a) => a.name === n))
    .map((name) => ({
      name,
      enabled: false,
      uses30d: skillUsage[name]?.uses30d ?? 0,
      status: "archived",
    }));

  const history = readTelemetryHistory(brainRoot, 10);
  const totalPrefixTokens = Object.values(inspection.environment.agents)
    .reduce((sum, a) => sum + (a.entry?.estTokens || 0), 0);

  return {
    ts: inspection.ts,
    zeroTokens: true,
    summary: {
      totalPrefixTokens,
      findingsCount: inspection.findings.length,
      lessons: inspection.environment.lessons,
      historyPoints: history.length,
    },
    agents: inspection.environment.agents,
    mcpMatrix,
    skills: [...activeSkills, ...archivedSkills].sort((a, b) => b.uses30d - a.uses30d || a.name.localeCompare(b.name)),
    findings: inspection.findings,
    lessonCandidates: inspection.lessonCandidates || [],
    history,
  };
}

export function toggleMcp({ agent, mcp, enabled, homeDir = os.homedir(), brainRoot = BRAIN_ROOT }) {
  const safeAgent = String(agent || "").trim();
  const safeMcp = String(mcp || "").trim();
  if (["__proto__", "constructor", "prototype"].some((k) => k === safeMcp || k === safeAgent)) throw new Error("Invalid agent or MCP name");
  if (!safeAgent || !safeMcp || !MCP_NAME.test(safeMcp)) {
    throw new Error("Invalid agent or MCP name");
  }
  if (safeAgent === "opencode") {
    return toggleOpenCodeMcp({ homeDir, mcp: safeMcp, enabled });
  }
  const target = mcpConfigPathFor(safeAgent, homeDir);
  if (!target) throw new Error(`Unsupported agent for MCP toggle: ${safeAgent}`);

  const vp = vaultPath(brainRoot);
  const vault = readJsonForUpdate(vp);
  vault.disabled ||= {};
  vault.disabled[safeAgent] ||= {};

  if (target.format === "json") {
    const cfg = readJsonForUpdate(target.path);
    cfg[target.key] ||= {};
    if (enabled) {
      if (cfg[target.key][safeMcp]) return { ok: true, changed: false, agent: safeAgent, mcp: safeMcp, enabled: true };
      const saved = vault.disabled[safeAgent][safeMcp];
      if (!saved) throw new Error(`No saved vault definition for ${safeAgent}/${safeMcp}`);
      cfg[target.key][safeMcp] = saved;
      delete vault.disabled[safeAgent][safeMcp];
    } else {
      if (!cfg[target.key][safeMcp]) return { ok: true, changed: false, agent: safeAgent, mcp: safeMcp, enabled: false };
      vault.disabled[safeAgent][safeMcp] = cfg[target.key][safeMcp];
      delete cfg[target.key][safeMcp];
    }
    writeJsonAtomic(vp, vault);
    writeJsonAtomic(target.path, cfg);
    return { ok: true, changed: true, agent: safeAgent, mcp: safeMcp, enabled: Boolean(enabled) };
  }

  // TOML surgical toggle for Codex (`~/.codex/config.toml`)
  const raw = fs.existsSync(target.path) ? fs.readFileSync(target.path, "utf8") : "";
  const lines = raw.split(/\r?\n/);
  if (!enabled) {
    const kept = [];
    const removed = [];
    let skipping = false;
    for (const line of lines) {
      const m = line.match(/^\[mcp_servers\.([^.\]]+)/);
      if (m) skipping = m[1] === safeMcp;
      else if (/^\[/.test(line)) skipping = false;
      if (skipping) removed.push(line);
      else kept.push(line);
    }
    if (!removed.length) return { ok: true, changed: false, agent: safeAgent, mcp: safeMcp, enabled: false };
    vault.disabled[safeAgent][safeMcp] = { tomlBlock: removed.join("\n") };
    writeJsonAtomic(vp, vault);
    fs.writeFileSync(target.path, kept.join("\n"), "utf8");
    return { ok: true, changed: true, agent: safeAgent, mcp: safeMcp, enabled: false };
  } else {
    const saved = vault.disabled[safeAgent][safeMcp];
    if (!saved?.tomlBlock) throw new Error(`No saved TOML block in vault for ${safeAgent}/${safeMcp}`);
    const sep = raw.endsWith("\n") || !raw ? "\n" : "\n\n";
    fs.writeFileSync(target.path, raw + sep + saved.tomlBlock + "\n", "utf8");
    delete vault.disabled[safeAgent][safeMcp];
    writeJsonAtomic(vp, vault);
    return { ok: true, changed: true, agent: safeAgent, mcp: safeMcp, enabled: true };
  }
}

export function toggleSkill({ skill, action, brainRoot = BRAIN_ROOT, sync = false }) {
  const safeSkill = String(skill || "").trim();
  const act = String(action || "").trim().toLowerCase();
  if (act === "sync") {
    return runGlobalSync(brainRoot);
  }
  if (!safeSkill || !/^[a-zA-Z0-9._-]+$/.test(safeSkill)) {
    throw new Error("Invalid skill name");
  }
  const activeDir = path.join(brainRoot, "03-PERSONALIZED-SKILLS", safeSkill);
  const archiveRoot = path.join(brainRoot, "_archive", "disabled-skills");
  const archivedDir = path.join(archiveRoot, safeSkill);

  let changed = false;
  if (act === "archive" || act === "disable") {
    if (fs.existsSync(activeDir)) {
      fs.mkdirSync(archiveRoot, { recursive: true });
      if (fs.existsSync(archivedDir)) fs.rmSync(archivedDir, { recursive: true, force: true });
      fs.renameSync(activeDir, archivedDir);
      changed = true;
    }
  } else if (act === "enable" || act === "restore") {
    if (fs.existsSync(archivedDir)) {
      fs.mkdirSync(path.dirname(activeDir), { recursive: true });
      fs.renameSync(archivedDir, activeDir);
      changed = true;
    }
  } else {
    throw new Error(`Unsupported skill action: ${act}`);
  }

  const syncResult = sync ? runGlobalSync(brainRoot) : null;
  return { ok: true, changed, skill: safeSkill, action: act, syncResult };
}

function runGlobalSync(brainRoot) {
  const gitBash = "C:\\Program Files\\Git\\bin\\bash.exe";
  if (!fs.existsSync(gitBash)) return { ok: false, skipped: true, reason: "Git Bash not found" };
  const posixRoot = "/" + brainRoot.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d) => d.toLowerCase());
  const r = spawnSync(gitBash, ["-lc", `cd "${posixRoot}" && ./05-APPLY-BRAIN.sh --apply --agents --yes`], {
    encoding: "utf8",
    timeout: 30_000,
  });
  return { ok: r.status === 0, exitCode: r.status, tail: (r.stdout || r.stderr || "").slice(-400) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2] || "status";
  if (cmd === "status") {
    console.log(JSON.stringify(getSwitchboardState(), null, 2));
  } else {
    console.error("Usage: node ops/switchboard.mjs status");
    process.exit(64);
  }
}
