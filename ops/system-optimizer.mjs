#!/usr/bin/env node
/**
 * Mizan System Optimizer — Zero-Token Agent, MCP & Project Performance Inspector.
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Usage:
 *   node ops/system-optimizer.mjs inspect [--project <path>] [--log] [--emit-lessons]
 *
 * Privacy boundary:
 *   - Raw telemetry snapshots append to private Founder-only shared storage
 *     (`ops/optimizer-telemetry.jsonl`, gitignored; never leaks env/secret values).
 *   - Generalizable lessons are emitted as privacy-scrubbed candidates ready for
 *     `ops/distill-lesson.mjs` -> Ed25519-signed `feed/lessons/*.json` -> `ops/feed-sync.mjs`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRAIN_ROOT = path.resolve(__dirname, "..");
const DEFAULT_TELEMETRY_LOG = path.join(BRAIN_ROOT, "ops", "optimizer-telemetry.jsonl");

function safeStat(p) {
  try { return fs.statSync(p); } catch { return null; }
}

function dirSizeBytes(dir, maxDepth = 4, depth = 0) {
  if (depth > maxDepth) return 0;
  let total = 0;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const full = path.join(dir, e.name);
    if (e.isFile()) total += safeStat(full)?.size ?? 0;
    else if (e.isDirectory()) total += dirSizeBytes(full, maxDepth, depth + 1);
  }
  return total;
}

function readJsonSafe(p) {
  try { return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "")); } catch { return null; }
}

export function readOpenCodeMcp(homeDir) {
  const configPath = path.join(homeDir, ".config", "opencode", "opencode.json");
  const config = readJsonSafe(configPath);
  const mcp = config?.mcp;
  const nested = mcp?.servers && typeof mcp.servers === "object" &&
    !Array.isArray(mcp.servers) && typeof mcp.servers.type !== "string";
  if (!nested) return { configPath, config, servers: mcp };

  const { servers: nestedServers, timeout, ...flatServers } = mcp;
  return { configPath, config, servers: { ...flatServers, ...nestedServers }, nestedServers, flatServers };
}

function extractTomlMcpNames(p) {
  try {
    const raw = fs.readFileSync(p, "utf8");
    const names = new Set();
    for (const m of raw.matchAll(/^\[mcp_servers\.([^.\]]+)\]/gm)) names.add(m[1]);
    return [...names];
  } catch { return []; }
}

function inspectEntryFile(filePath) {
  const st = safeStat(filePath);
  if (!st) return { exists: false, lines: 0, bytes: 0, estTokens: 0 };
  const raw = fs.readFileSync(filePath, "utf8");
  return {
    exists: true,
    lines: raw.split(/\r?\n/).length,
    bytes: st.size,
    estTokens: Math.round(st.size / 4),
  };
}

function inspectDirSummary(dirPath) {
  let entries;
  try { entries = fs.readdirSync(dirPath); } catch { return { exists: false, count: 0, bytes: 0, names: [], strayBackups: [] }; }
  const strayBackups = entries.filter((n) => /\.bak-/i.test(n) || n.endsWith(".bak"));
  return {
    exists: true,
    count: entries.length,
    bytes: dirSizeBytes(dirPath),
    names: entries.slice(0, 25),
    strayBackups,
  };
}

export function inspectAgents(homeDir = os.homedir(), brainRoot = BRAIN_ROOT) {
  const claudeSettings = readJsonSafe(path.join(homeDir, ".claude", "settings.json")) || {};
  const claudeJson = readJsonSafe(path.join(homeDir, ".claude.json")) || {};
  const agyMcp = readJsonSafe(path.join(homeDir, ".gemini", "antigravity", "mcp_config.json")) || {};
  const openCode = readOpenCodeMcp(homeDir);
  const cursorMcp = readJsonSafe(path.join(homeDir, ".cursor", "mcp.json")) || {};

  const enabledClaudePlugins = Object.entries(claudeSettings.enabledPlugins || {})
    .filter(([, v]) => v === true)
    .map(([k]) => k);

  const agents = {
    "claude-code": {
      entry: inspectEntryFile(path.join(homeDir, ".claude", "CLAUDE.md")),
      skills: inspectDirSummary(path.join(homeDir, ".claude", "skills")),
      rules: inspectDirSummary(path.join(homeDir, ".claude", "rules")),
      mcps: Object.keys(claudeJson.mcpServers || {}),
      plugins: enabledClaudePlugins,
      hookEvents: Object.keys(claudeSettings.hooks || {}),
    },
    antigravity: {
      entry: inspectEntryFile(path.join(homeDir, ".gemini", "GEMINI.md")),
      skills: inspectDirSummary(path.join(homeDir, ".agents", "skills")),
      mcps: Object.keys(agyMcp.mcpServers || {}),
    },
    codex: {
      entry: inspectEntryFile(path.join(homeDir, ".codex", "AGENTS.md")),
      skills: inspectDirSummary(path.join(homeDir, ".codex", "skills")),
      mcps: extractTomlMcpNames(path.join(homeDir, ".codex", "config.toml")),
    },
    opencode: {
      entry: inspectEntryFile(path.join(homeDir, ".config", "opencode", "AGENTS.md")),
      skills: inspectDirSummary(path.join(homeDir, ".config", "opencode", "skills")),
      mcps: Object.keys(openCode.servers || openCode.config?.mcpServers || {}),
    },
    cursor: {
      entry: inspectEntryFile(path.join(homeDir, ".cursor", "rules", "brain-core.mdc")),
      rules: inspectDirSummary(path.join(homeDir, ".cursor", "rules")),
      mcps: Object.keys(cursorMcp.mcpServers || {}),
    },
  };

  // Lessons cap & duplicate check
  const lessonsPath = path.join(brainRoot, "LESSONS.md");
  let lessonsCount = 0;
  let duplicateLessons = 0;
  if (safeStat(lessonsPath)) {
    const lines = fs.readFileSync(lessonsPath, "utf8").split(/\r?\n/).filter((l) => /^- \[/.test(l));
    lessonsCount = lines.length;
    const seen = new Set();
    for (const l of lines) {
      const key = l.replace(/\(\d{4}-\d{2}-\d{2}\)/g, "").trim().slice(0, 48).toLowerCase();
      if (seen.has(key)) duplicateLessons++;
      else seen.add(key);
    }
  }

  return { agents, lessons: { count: lessonsCount, cap: 30, duplicates: duplicateLessons } };
}

export function inspectProject(projectPath) {
  const root = path.resolve(projectPath);
  if (!safeStat(root)?.isDirectory()) {
    return { exists: false, name: path.basename(root), stacks: [], docs: {}, mcps: [], bottlenecks: [] };
  }
  const stacks = [];
  if (safeStat(path.join(root, "package.json"))) stacks.push("node");
  if (safeStat(path.join(root, "pyproject.toml")) || safeStat(path.join(root, "requirements.txt"))) stacks.push("python");
  try {
    if (fs.readdirSync(root).some((f) => f.endsWith(".sln") || f.endsWith(".csproj"))) stacks.push("dotnet");
  } catch { /* ignore */ }

  const docs = {
    "AGENTS.md": inspectEntryFile(path.join(root, "AGENTS.md")),
    "CLAUDE.md": inspectEntryFile(path.join(root, "CLAUDE.md")),
    ".claude.local.md": inspectEntryFile(path.join(root, ".claude.local.md")),
    "HANDOFF.md": inspectEntryFile(path.join(root, "HANDOFF.md")),
  };
  const instructionGrades = [];
  for (const rel of ["AGENTS.md", "CLAUDE.md", ".claude.local.md"]) {
    const full = path.join(root, rel);
    if (safeStat(full)) instructionGrades.push(gradeInstructionFile(full, rel));
  }
  // Discover monorepo nested CLAUDE.md / AGENTS.md (packages/*, apps/*)
  for (const sub of ["packages", "apps"]) {
    const subDir = path.join(root, sub);
    if (!safeStat(subDir)?.isDirectory()) continue;
    for (const child of fs.readdirSync(subDir, { withFileTypes: true })) {
      if (!child.isDirectory()) continue;
      for (const fname of ["CLAUDE.md", "AGENTS.md"]) {
        const full = path.join(subDir, child.name, fname);
        if (safeStat(full)) instructionGrades.push(gradeInstructionFile(full, `${sub}/${child.name}/${fname}`));
      }
    }
  }
  const projectMcp = readJsonSafe(path.join(root, ".mcp.json")) || {};
  const mcps = Object.keys(projectMcp.mcpServers || {});
  const bottlenecks = [];
  for (const g of instructionGrades) {
    if (g.score < 70) {
      bottlenecks.push({
        severity: g.score < 50 ? "high" : "medium",
        scope: `project:${path.basename(root)}:${g.file}`,
        category: "instruction-quality",
        message: `${g.file} scored ${g.score}/100 (Grade ${g.grade}): ${g.issues.join("; ")}.`,
        recommendation: g.recommendedAdditions.join(" "),
      });
    }
  }
  for (const [docName, info] of Object.entries(docs)) {
    if (info.exists && info.estTokens > 2500) {
      bottlenecks.push({
        severity: "medium",
        scope: `project:${path.basename(root)}`,
        category: "prefix-bloat",
        message: `${docName} is ~${info.estTokens} tokens (${info.lines} lines); keep project instruction files concise (<2500 tok).`,
      });
    }
  }
  if (mcps.length > 4) {
    bottlenecks.push({
      severity: "medium",
      scope: `project:${path.basename(root)}`,
      category: "mcp-bloat",
      message: `${mcps.length} eager project MCP servers mounted (${mcps.join(", ")}); move rarely used servers on-demand.`,
    });
  }
  return { exists: true, name: path.basename(root), stacks, docs, instructionGrades, mcps, bottlenecks };
}

/**
 * Deterministic 0-token A-F quality grader for repo CLAUDE.md / AGENTS.md files
 * (replaces LLM-only claude-md-improver audits across all 5 agents).
 */
export function gradeInstructionFile(filePath, displayName = path.basename(filePath)) {
  const raw = fs.readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/);
  const estTokens = Math.round(Buffer.byteLength(raw, "utf8") / 4);
  const issues = [];
  const recommendedAdditions = [];

  // 1. Commands / workflows (20 pts)
  const hasCommands = /\b(npm|pnpm|yarn|node|dotnet|pytest|python|cargo|go test|build|test|lint|verify)\b/i.test(raw) && /`[^`]+`/.test(raw);
  const commandsScore = hasCommands ? 20 : 5;
  if (!hasCommands) { issues.push("missing concrete build/test commands"); recommendedAdditions.push("Add exact build/test/verify commands in backticks."); }

  // 2. Architecture / structure clarity (20 pts)
  const headingCount = lines.filter((l) => /^#{1,3}\s+/.test(l)).length;
  const hasPaths = /(?:src|app|packages|ops|tests|scripts|docs)[\\/]/i.test(raw);
  const archScore = (headingCount >= 2 ? 10 : 4) + (hasPaths ? 10 : 2);
  if (archScore < 15) { issues.push("weak structure/path map"); recommendedAdditions.push("List key directories and entry points."); }

  // 3. Non-obvious patterns / guardrails (15 pts)
  const hasGuardrails = /\b(never|must|do not|avoid|gotcha|warning|guardrail|rule|constraint|invariant)\b/i.test(raw);
  const guardrailScore = hasGuardrails ? 15 : 5;
  if (!hasGuardrails) { issues.push("no explicit gotchas or guardrails"); recommendedAdditions.push("Document non-obvious pitfalls and non-negotiable constraints."); }

  // 4. Conciseness (15 pts)
  const conciseScore = estTokens <= 2500 && lines.length <= 220 ? 15 : estTokens <= 4000 ? 9 : 3;
  if (conciseScore < 15) { issues.push(`verbose (~${estTokens} tok, ${lines.length} lines)`); recommendedAdditions.push("Trim verbose prose to stay under 2,500 tokens."); }

  // 5. Actionability (15 pts)
  const bulletCount = lines.filter((l) => /^\s*[-*]\s+/.test(l)).length;
  const actionScore = bulletCount >= 4 ? 15 : bulletCount >= 2 ? 10 : 5;
  if (actionScore < 12) { issues.push("low bullet density / less scannable"); recommendedAdditions.push("Use crisp one-line imperative bullets."); }

  // 6. Hygiene / baseline completeness (15 pts)
  const hygieneScore = raw.trim().length >= 120 ? 15 : 5;
  if (hygieneScore < 15) { issues.push("file is too sparse (<120 chars)"); recommendedAdditions.push("Add project purpose, stack, and verify command."); }

  const score = commandsScore + archScore + guardrailScore + conciseScore + actionScore + hygieneScore;
  const grade = score >= 90 ? "A" : score >= 75 ? "B" : score >= 60 ? "C" : score >= 45 ? "D" : "F";
  return { file: displayName, score, grade, estTokens, lines: lines.length, issues, recommendedAdditions };
}

/**
 * Compute 100% grounded, verifiable before/after performance statistics from
 * `ops/optimizer-telemetry.jsonl` for Founder reporting & Social Media storytelling.
 */
export function computeImpactReport(logPath = DEFAULT_TELEMETRY_LOG) {
  if (!safeStat(logPath)) {
    return { ok: false, reason: "No telemetry snapshots recorded yet. Run `node ops/system-optimizer.mjs inspect --log` first." };
  }
  const rows = fs.readFileSync(logPath, "utf8").trim().split(/\r?\n/).filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
  if (!rows.length) return { ok: false, reason: "Telemetry log is empty." };

  const baseline = rows[0];
  const latest = rows[rows.length - 1];
  const sumTokens = (r) => Object.values(r.agentSummary || {}).reduce((s, a) => s + (a.entryTokens || 0), 0);
  const sumMcps = (r) => Object.values(r.agentSummary || {}).reduce((s, a) => s + (a.mcpCount || 0), 0);

  const tokensBefore = sumTokens(baseline);
  const tokensAfter = sumTokens(latest);
  const tokensSaved = tokensBefore - tokensAfter;
  const pctSaved = tokensBefore > 0 ? Number(((tokensSaved / tokensBefore) * 100).toFixed(1)) : 0;

  const mcpsBefore = sumMcps(baseline);
  const mcpsAfter = sumMcps(latest);

  const perAgentDelta = {};
  for (const ag of Object.keys(latest.agentSummary || {})) {
    const b = baseline.agentSummary?.[ag] || { entryTokens: 0, mcpCount: 0, skillCount: 0 };
    const l = latest.agentSummary[ag];
    perAgentDelta[ag] = {
      tokensBefore: b.entryTokens,
      tokensAfter: l.entryTokens,
      tokensDelta: l.entryTokens - b.entryTokens,
      mcpsBefore: b.mcpCount,
      mcpsAfter: l.mcpCount,
    };
  }

  const factSummary = [
    `Verified Mizan Optimization Impact (${rows.length} snapshots, ${baseline.ts.slice(0, 10)} -> ${latest.ts.slice(0, 10)}):`,
    `- Combined 5-agent prefix: ${tokensBefore} -> ${tokensAfter} tokens (${tokensSaved >= 0 ? "-" : "+"}${Math.abs(tokensSaved)} tok, ${pctSaved}% reduction per turn).`,
    `- Active global MCPs across 5 agents: ${mcpsBefore} -> ${mcpsAfter}.`,
    `- Active LESSONS.md entries: ${baseline.lessonsCount} -> ${latest.lessonsCount} (domain lessons moved to FTS5-indexed knowledge/*.md at 0 prefix tokens).`,
    `- System bottlenecks detected: ${baseline.findingsCount} -> ${latest.findingsCount}.`,
  ].join("\n");

  return {
    ok: true,
    verifiedFromLog: path.basename(logPath),
    snapshotsCount: rows.length,
    baselineTs: baseline.ts,
    latestTs: latest.ts,
    totals: {
      tokensBefore,
      tokensAfter,
      tokensSavedPerTurn: tokensSaved,
      pctReduction: pctSaved,
      mcpsBefore,
      mcpsAfter,
      lessonsBefore: baseline.lessonsCount,
      lessonsAfter: latest.lessonsCount,
      findingsBefore: baseline.findingsCount,
      findingsAfter: latest.findingsCount,
    },
    perAgentDelta,
    socialFactBlock: factSummary,
  };
}

export function analyzeBottlenecks(envReport, projectReport = null) {
  const findings = [];
  for (const [agentId, info] of Object.entries(envReport.agents)) {
    if (info.entry.estTokens > 3000) {
      findings.push({
        severity: "medium",
        scope: `agent:${agentId}`,
        category: "prefix-bloat",
        message: `${agentId} entry prefix is ~${info.entry.estTokens} tokens (>3000 target).`,
        recommendation: "Trim LESSONS.md to <=30 active lessons and keep AGENTS-CORE.md lean.",
      });
    }
    if ((info.mcps?.length ?? 0) >= 5) {
      findings.push({
        severity: "high",
        scope: `agent:${agentId}`,
        category: "mcp-bloat",
        message: `${agentId} mounts ${info.mcps.length} global MCP servers (${info.mcps.join(", ")}).`,
        recommendation: "Disable superseded or rarely used global MCPs to protect quota and latency.",
      });
    }
    if ((info.plugins?.length ?? 0) >= 10) {
      findings.push({
        severity: "high",
        scope: `agent:${agentId}`,
        category: "plugin-bloat",
        message: `${agentId} has ${info.plugins.length} globally enabled plugins.`,
        recommendation: "Disable non-daily plugins so their tool/skill schemas stop inflating every turn.",
      });
    }
    if ((info.skills?.count ?? 0) >= 15) {
      findings.push({
        severity: "medium",
        scope: `agent:${agentId}`,
        category: "skill-bloat",
        message: `${agentId} loads ${info.skills.count} global skills.`,
        recommendation: "Archive zero-use skills to _archive/ instead of leaving them active in the skills dir.",
      });
    }
    if (info.rules?.strayBackups?.length) {
      findings.push({
        severity: "low",
        scope: `agent:${agentId}`,
        category: "stray-backup",
        message: `${agentId} rules dir contains ${info.rules.strayBackups.length} backup file(s): ${info.rules.strayBackups.join(", ")}.`,
        recommendation: "Move .bak files outside the rules directory so the IDE never scans stale backups.",
      });
    }
  }

  if (envReport.lessons.count > envReport.lessons.cap) {
    findings.push({
      severity: "medium",
      scope: "brain:LESSONS.md",
      category: "memory-rot",
      message: `LESSONS.md has ${envReport.lessons.count}/${envReport.lessons.cap} active lessons (${envReport.lessons.duplicates} duplicate).`,
      recommendation: "Deduplicate and archive oldest lessons to _archive/ to keep prefix under 3000 tokens.",
    });
  }

  if (projectReport?.bottlenecks?.length) findings.push(...projectReport.bottlenecks);
  return findings;
}

export function buildDistillableLessons(findings) {
  const seen = new Set();
  const lessons = [];
  for (const f of findings) {
    if (seen.has(f.category)) continue;
    seen.add(f.category);
    lessons.push({
      tag: "optimizer",
      category: f.category,
      severity: f.severity,
      lesson: f.recommendation || f.message,
      distillHint: "Review and pass through `node ops/distill-lesson.mjs` before publishing to `feed/lessons/`.",
    });
  }
  return lessons;
}

export function appendTelemetry(snapshot, logPath = DEFAULT_TELEMETRY_LOG) {
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const record = {
    ts: new Date().toISOString(),
    schema: "mizan.system-optimizer.v1",
    hostOS: process.platform,
    agentSummary: Object.fromEntries(
      Object.entries(snapshot.environment.agents).map(([k, v]) => [
        k,
        {
          entryTokens: v.entry.estTokens,
          mcpCount: v.mcps?.length ?? 0,
          pluginCount: v.plugins?.length ?? 0,
          skillCount: v.skills?.count ?? 0,
        },
      ]),
    ),
    lessonsCount: snapshot.environment.lessons.count,
    project: snapshot.project ? { name: snapshot.project.name, stacks: snapshot.project.stacks, mcpCount: snapshot.project.mcps.length } : null,
    findingsCount: snapshot.findings.length,
    categories: [...new Set(snapshot.findings.map((f) => f.category))],
  };
  fs.appendFileSync(logPath, JSON.stringify(record) + "\n", "utf8");
  return { logPath, record };
}

export function runInspection({ homeDir = os.homedir(), brainRoot = BRAIN_ROOT, projectPath = null, log = false, telemetryPath = DEFAULT_TELEMETRY_LOG, emitLessons = false } = {}) {
  const environment = inspectAgents(homeDir, brainRoot);
  const project = projectPath ? inspectProject(projectPath) : null;
  const findings = analyzeBottlenecks(environment, project);
  const result = {
    ts: new Date().toISOString(),
    persona: "system-optimizer",
    zeroTokens: true,
    environment,
    project,
    findings,
  };
  if (emitLessons) result.lessonCandidates = buildDistillableLessons(findings);
  if (log) result.telemetry = appendTelemetry(result, telemetryPath);
  return result;
}

export function formatShareCard(report) {
  const agents = report?.environment?.agents || {};
  const active = Object.entries(agents).filter(([, v]) => v?.entry?.exists);
  const totalEntryTok = active.reduce((acc, [, v]) => acc + (v.entry?.estTokens || 0), 0);
  const totalMcps = active.reduce((acc, [, v]) => acc + (v.mcps?.length || 0), 0);
  const findings = Array.isArray(report?.findings) ? report.findings.length : 0;
  return [
    "Mizan Prefix & Agent Hygiene Audit (0 LLM tokens)",
    `- Active Agents: ${active.length} | Entry Prefix: ~${totalEntryTok.toLocaleString("en-US")} tok | Wired MCPs: ${totalMcps}`,
    `- Actionable Findings: ${findings} | Host: ${process.platform}`,
    "- Measure yours in 2s: npx mizan-os optimize --share (MIT OSS: github.com/csa7mdm/mizan)",
  ].join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const share = args.includes("--share");
  const cmd = args[0] && !args[0].startsWith("-") ? args[0] : "inspect";
  if (cmd === "impact") {
    console.log(JSON.stringify(computeImpactReport(), null, 2));
    process.exit(0);
  }
  if (cmd !== "inspect") {
    console.error("Usage: node ops/system-optimizer.mjs inspect [--project <path>] [--log] [--emit-lessons] [--share] | impact");
    process.exit(64);
  }
  const projIdx = args.indexOf("--project");
  const projectPath = projIdx >= 0 ? args[projIdx + 1] : null;
  const log = args.includes("--log");
  const emitLessons = args.includes("--emit-lessons");
  const report = runInspection({ projectPath, log, emitLessons });
  console.log(share ? formatShareCard(report) : JSON.stringify(report, null, 2));
}
