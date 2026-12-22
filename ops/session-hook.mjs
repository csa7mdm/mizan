#!/usr/bin/env node
/**
 * Brain v2 Claude Code Session & Blocker Hook (`ops/session-hook.mjs`)
 *
 * Reads Claude Code hook JSON on stdin and atomically updates `ops/LIVE-SESSIONS.json`
 * so Action Center immediately surfaces `waiting_input` / `blocked` / `running` / `idle`
 * states (plus optional push-only alert via `ops/.notify-webhook`).
 *
 * Always exits 0 so it can never block or break a Claude Code turn.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveGitRoot } from "./usage-core.mjs";
import { prepareWorkspace } from "./prepare-workspace.mjs";
import { recordWork } from "./work-log.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BRAIN_ROOT = process.env.BRAIN_ROOT ? path.resolve(process.env.BRAIN_ROOT) : path.resolve(__dirname, "..");
const OPS_DIR = path.join(BRAIN_ROOT, "ops");
// ponytail: test mode redirects both writable logs into _scratch/test-logs (env read at module load).
const LOG_DIR = process.env.MIZAN_TEST_MODE === "1" ? path.join(BRAIN_ROOT, "_scratch", "test-logs") : OPS_DIR;
const LIVE_SESSIONS_PATH = path.join(LOG_DIR, "LIVE-SESSIONS.json");
const ACTIVITY_LOG_PATH = path.join(LOG_DIR, "ACTIVITY-LOG.jsonl");

const clampSub = (n) => Math.max(0, Math.min(64, n));
const subSuffix = (n) => (n > 0 ? ` · ${n} subagent${n === 1 ? "" : "s"}` : "");
const SESSION_STALE_MS = 30 * 60 * 1000;
const SESSION_DROP_MS = 6 * 60 * 60 * 1000;
const MAX_LIVE_SESSIONS = 60;

// Pure: reap ghost "running" sessions (>30m -> stale) and drop expired (>6h).
export function reapStaleSessions(sessions, nowMs = Date.now()) {
  const out = [];
  for (const s of sessions || []) {
    const ts = Date.parse(s.updatedAt || "");
    const age = Number.isFinite(ts) ? nowMs - ts : 0;
    if (age > SESSION_DROP_MS && (s.status === "done" || s.status === "stale" || s.status === "idle" || s.status === "running")) {
      continue;
    }
    if (s.status === "running" && age > SESSION_STALE_MS) {
      out.push({ ...s, status: "stale", currentTask: `${s.currentTask || "Running"} (stale >30m)` });
      continue;
    }
    out.push(s);
  }
  return out.slice(0, MAX_LIVE_SESSIONS);
}

// Pure: SubagentStart/Stop bookkeeping on the sessions array. Returns a new array.
export function applySubagentEvent(sessions, sessionId, event, nowIso, project) {
  const prev = sessions.find((s) => s.id === sessionId);
  const n = clampSub((prev?.activeSubagents || 0) + (event === "SubagentStart" ? 1 : -1));
  const preservedStatus =
    event === "SubagentStop" && n === 0 && (prev?.status === "idle" || prev?.status === "done" || prev?.status === "stale")
      ? prev.status
      : "running";
  const row = {
    id: sessionId,
    project: prev?.project || project,
    agentId: prev?.agentId || "claude-code",
    role: prev?.role || "Claude Code (Interactive)",
    blockerReason: null,
    lastTool: prev?.lastTool || null,
    cwd: prev?.cwd || "",
    gitRoot: prev?.gitRoot || (prev?.cwd ? resolveGitRoot(prev.cwd) : ""),
    branch: prev?.branch || "local",
    contextPct: prev?.contextPct || 0,
    contextWarned: Boolean(prev?.contextWarned),
    ...prev,
    status: preservedStatus,
    currentTask:
      n > 0
        ? `Running${subSuffix(n)}`
        : preservedStatus === "idle" || preservedStatus === "done"
          ? prev?.currentTask || "Turn finished (idle)"
          : prev?.currentTask || "Session active",
    activeSubagents: n,
    lastEvent: event,
    updatedAt: nowIso,
  };
  return reapStaleSessions([row, ...sessions.filter((s) => s.id !== sessionId)], Date.parse(nowIso) || Date.now());
}

function safeRead(p) {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return "";
  }
}

function writeJsonAtomic(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", "utf8");
    // Windows: target may be briefly locked by another reader (EPERM/EBUSY), retry a few times.
    for (let i = 0; ; i++) {
      try {
        fs.renameSync(tmp, filePath);
        return;
      } catch (e) {
        if (i >= 3 || (e.code !== "EPERM" && e.code !== "EBUSY")) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
      }
    }
  } catch (e) {
    fs.rmSync(tmp, { force: true }); // never leave LIVE-SESSIONS.json.tmp-* behind
    throw e;
  }
}

function normalizePathKey(p) {
  const s = String(p || "").trim();
  if (!s) return "";
  const isWinAbs = /^[A-Za-z]:[\\/]/.test(s);
  const raw = isWinAbs ? s : path.resolve(s);
  const key = raw.replace(/\\/g, "/");
  let end = key.length; // a loop, because /\/+$/ is quadratic on long runs of "/"
  while (end > 0 && key[end - 1] === "/") end--;
  return key.slice(0, end).toLowerCase();
}

export function resolveProjectName(cwd) {
  if (!cwd) return "Brain v2";
  const normCwd = normalizePathKey(cwd);
  const md = safeRead(path.join(BRAIN_ROOT, "active-projects.md"));
  let best = null;
  let bestLen = -1;
  for (const line of md.split(/\r?\n/)) {
    const t = line.trim();
    if (!t.startsWith("|")) continue;
    const cols = t.split("|").map((s) => s.trim()).filter(Boolean);
    if (cols.length < 2 || cols[0].toLowerCase() === "project" || cols[0].startsWith("---")) continue;
    const projPath = cols[1].replace(/^`|`$/g, "").trim();
    if (!projPath) continue;
    const normProj = normalizePathKey(projPath);
    if (normCwd === normProj || normCwd.startsWith(normProj + "/")) {
      if (normProj.length > bestLen) {
        best = cols[0];
        bestLen = normProj.length;
      }
    }
  }
  return best || path.basename(cwd.replace(/\\/g, "/")) || "Workspace";
}

function classifyEvent(payload) {
  const event = String(payload.hook_event_name || process.argv[2] || "").trim();
  const tool = String(payload.tool_name || "").trim();
  const msg = String(payload.message || payload.error || payload.reason || "").trim();
  const notifType = String(payload.notification_type || "").trim().toLowerCase();

  if (event === "PermissionRequest") {
    return {
      status: "waiting_input",
      blockerReason: `Permission needed: ${tool || msg || "tool approval"}`.slice(0, 160),
      currentTask: `Waiting for approval (${tool || "tool"})`,
    };
  }
  if (event === "Notification") {
    const needsInput =
      notifType.includes("permission") ||
      notifType.includes("elicitation") ||
      notifType.includes("idle") ||
      /wait|approv|input|confirm|blocked|question/i.test(msg);
    if (!needsInput) return null;
    return {
      status: "waiting_input",
      blockerReason: (msg || `Notification: ${notifType || "needs input"}`).slice(0, 160),
      currentTask: `Waiting for founder input`,
    };
  }
  if (event === "StopFailure") {
    return {
      status: "blocked",
      blockerReason: `Turn stopped with error: ${msg || "unknown failure"}`.slice(0, 160),
      currentTask: "Blocked (StopFailure)",
    };
  }
  if (event === "PostToolUseFailure") {
    return {
      status: "blocked",
      blockerReason: `Tool failed (${tool || "tool"}): ${msg || "execution error"}`.slice(0, 160),
      currentTask: `Tool failure: ${tool || "unknown"}`,
    };
  }
  if (event === "TeammateIdle") {
    return {
      status: "waiting_input",
      blockerReason: (msg || "Teammate idle, waiting for next task").slice(0, 160),
      currentTask: "Teammate idle",
    };
  }
  if (event === "SessionStart" || event === "UserPromptSubmit" || event === "PostToolUse") {
    return {
      status: "running",
      blockerReason: null,
      currentTask: tool ? `Using ${tool}` : event === "UserPromptSubmit" ? "Processing prompt" : "Session active",
    };
  }
  if (event === "PreCompact") {
    return {
      status: "running",
      blockerReason: null,
      currentTask: "Context compacting (>=50% hygiene — consider /checkpoint)",
    };
  }
  if (event === "Stop") {
    return {
      status: "idle",
      blockerReason: null,
      currentTask: "Turn finished (idle)",
    };
  }
  if (event === "SessionEnd") {
    return {
      status: "done",
      blockerReason: null,
      currentTask: "Session ended",
    };
  }
  return null;
}

async function maybePushAlert(session) {
  if (session.status !== "waiting_input" && session.status !== "blocked") return;
  const url = safeRead(path.join(OPS_DIR, ".notify-webhook")).trim();
  if (!url || !/^https:\/\//i.test(url)) return;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2000);
    await fetch(url, {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        Title: `Brain v2 Agent ${session.status.toUpperCase()}: ${session.project}`,
      },
      body: `[${session.agentId}] ${session.project}: ${session.blockerReason || session.status}`,
    }).catch(() => {});
    clearTimeout(timer);
  } catch {}
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8").trim();
}

// Real context = the last turn's usage, read from the transcript tail. Knows two formats:
//   Claude Code: message.usage (input + cache read + cache write), message.model.
//   Codex rollout: payload.info.last_token_usage + payload.info.model_context_window (self-reported).
// File size / 4 overcounted ~3x and fired false 50% warnings.
export function readTranscriptTail(file) {
  const fd = fs.openSync(file, "r");
  const out = { agent: "", model: "", tokens: 0, window: 0 };
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 512 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString("utf8").split("\n");
    for (let i = lines.length - 1; i >= 0 && !(out.tokens && out.model); i--) {
      const l = lines[i];
      if (!out.model) out.model = (l.match(/"model":"([^"]+)"/) || [])[1] || "";
      if (out.tokens || !(l.includes('"usage"') || l.includes('"last_token_usage"'))) continue;
      try {
        const o = JSON.parse(l);
        const cu = o.message?.usage;
        const xi = o.payload?.info;
        if (cu) {
          out.agent = "claude-code";
          out.tokens = (cu.input_tokens || 0) + (cu.cache_read_input_tokens || 0) + (cu.cache_creation_input_tokens || 0);
          out.model = String(o.message.model || out.model);
        } else if (xi?.last_token_usage) {
          out.agent = "codex"; // OpenAI input_tokens already includes cached tokens
          out.tokens = (xi.last_token_usage.input_tokens || 0) + (xi.last_token_usage.output_tokens || 0);
          out.window = Number(xi.model_context_window || 0);
        }
      } catch {}
    }
  } finally { fs.closeSync(fd); }
  return out;
}

// Limits live in MODEL-REGISTRY.json (`contextWindows`, `contextWarnRatio`), one file for every agent.
function readRegistry() {
  try { return JSON.parse(fs.readFileSync(path.join(BRAIN_DIR_FOR_LIMITS, "MODEL-REGISTRY.json"), "utf8")); } catch { return {}; }
}
const BRAIN_DIR_FOR_LIMITS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Order: hook payload > env > the agent's own report (Codex) > registry by longest matching model key > registry default.
export function resolveLimits(t, payload = {}, reg = readRegistry()) {
  const wins = reg.contextWindows || {};
  const hits = Object.keys(wins).filter((k) => k !== "default" && t.model.includes(k)).sort((a, b) => b.length - a.length);
  const key = hits.find((k) => k.startsWith("[")) || hits[0]; // a suffix like [1m] overrides the base model
  const window = Number(payload.context_window || process.env.MIZAN_CONTEXT_WINDOW || t.window || wins[key] || wins.default || 200000);
  const ratios = reg.contextWarnRatio || {};
  const ratio = Number(process.env.MIZAN_CONTEXT_WARN_RATIO || ratios[t.agent] || ratios.default || 0.5);
  return { window, ratio };
}

function estimateContextHygiene(payload) {
  let t = { agent: process.env.MIZAN_AGENT || "", model: "", tokens: Number(payload.context_tokens || 0), window: 0 };
  if (!t.tokens && payload.transcript_path) {
    try { t = { ...readTranscriptTail(String(payload.transcript_path)), ...(process.env.MIZAN_AGENT ? { agent: process.env.MIZAN_AGENT } : {}) }; } catch {}
  }
  const { window, ratio } = resolveLimits(t, payload);
  const base = { agent: t.agent || "claude-code", model: t.model, windowTokens: window };
  if (!t.tokens || !window) return { ...base, estTokens: 0, contextPct: 0, overThreshold: false };
  const pct = Math.min(100, Math.round((t.tokens / window) * 100));
  return { ...base, estTokens: t.tokens, contextPct: pct, overThreshold: t.tokens / window >= ratio };
}

function buildSessionReferenceCard(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return null;
  try {
    const { toolbox } = prepareWorkspace(cwd, { brainRoot: BRAIN_ROOT, writeToolbox: true });
    const fleet = JSON.parse(safeRead(path.join(OPS_DIR, "FLEET-STATUS.json")) || '{"agents":[]}');
    const nonGreen = (fleet.agents || [])
      .filter((a) => a.quotaState && a.quotaState !== "green")
      .map((a) => `${a.id}:${a.quotaState}`);
    const fleetStr = nonGreen.length ? nonGreen.join(", ") : "all green";
    const verifyInstalled = fs.existsSync(path.join(cwd, "ops", "verify.mjs"));
    const packs = (toolbox.recommendedPacks || []).map((p) => p.id);
    const mcps = toolbox.projectOnDemandMcps || [];

    const lines = [
      `[MIZAN] Project: ${toolbox.project} | Domains: ${(toolbox.domains || []).join(",") || "general"}`,
      `[MIZAN] Packs: ${packs.length ? packs.join(",") : "none"} (ops/verify: ${verifyInstalled ? "installed" : "not-installed"}) | On-Demand MCPs: ${mcps.length ? mcps.join(",") : "none"}`,
      `[MIZAN] Fleet: ${fleetStr} | Handoff: lead<=150w(pointers) worker<=250w(scope-lock) mechanical=explicit-recipe | Toolbox: .mizan/toolbox.json`,
    ];

    try {
      const row = {
        ts: new Date().toISOString(),
        category: "control-plane",
        action: "session_prepared",
        project: toolbox.project,
        agent: "claude-code",
        status: "ok",
        summary: `Prepared .mizan/toolbox.json (domains=${(toolbox.domains || []).length}, packs=${packs.length}, verify=${verifyInstalled})`,
      };
      fs.mkdirSync(LOG_DIR, { recursive: true });
      fs.appendFileSync(ACTIVITY_LOG_PATH, JSON.stringify(row) + "\n", "utf8");
    } catch {}

    return lines.join("\n");
  } catch {
    return null;
  }
}

async function main() {
  try {
    const raw = await readStdin();
    if (!raw) return;
    const payload = JSON.parse(raw);
    // ponytail: strict key, no CC-default ghost rows.
    const rawId = String(payload.session_id || "").replace(/[^A-Za-z0-9_-]/g, "");
    if (!rawId) return;
    const sessionId = `CC-${rawId.slice(0, 12)}`;
    // Session, task, files, checks, owner and approvals. Must never break the turn or the steps below.
    try { recordWork(path.join(LOG_DIR, "WORK-LOG.jsonl"), payload, { project: resolveProjectName(payload.cwd) }); } catch {}
    // Seal new log lines (and share them if a folder is set) without making the session wait.
    if (process.env.MIZAN_TEST_MODE !== "1" && ["SessionStart", "Stop", "SessionEnd"].includes(payload.hook_event_name)) {
      spawn(process.execPath, [path.join(__dirname, "agent-log.mjs"), "sync"], { detached: true, stdio: "ignore", windowsHide: true, env: { ...process.env, BRAIN_ROOT } })
        .on("error", () => {}).unref();
    }
    const hookEv0 = String(payload.hook_event_name || process.argv[2] || "").trim();

    // Fast path: one read-modify-write, no transcript/card/alert work, no stdout.
    if (hookEv0 === "SubagentStart" || hookEv0 === "SubagentStop") {
      const nowIso = new Date().toISOString();
      let d = { updatedAt: nowIso, sessions: [] };
      try {
        const parsed = JSON.parse(safeRead(LIVE_SESSIONS_PATH));
        if (parsed && Array.isArray(parsed.sessions)) d = parsed;
      } catch {}
      const project = d.sessions.some((s) => s.id === sessionId) ? "" : resolveProjectName(payload.cwd);
      d.sessions = applySubagentEvent(d.sessions, sessionId, hookEv0, nowIso, project);
      if (payload.cwd && !d.sessions[0].cwd) d.sessions[0].cwd = payload.cwd;
      d.updatedAt = nowIso;
      writeJsonAtomic(LIVE_SESSIONS_PATH, d);
      return;
    }

    const classified = classifyEvent(payload);
    if (!classified) return;

    const project = resolveProjectName(payload.cwd);
    const now = new Date().toISOString();
    const hygiene = estimateContextHygiene(payload);

    let data = { updatedAt: now, sessions: [] };
    try {
      const parsed = JSON.parse(safeRead(LIVE_SESSIONS_PATH));
      if (parsed && Array.isArray(parsed.sessions)) data = parsed;
    } catch {}

    const prev = data.sessions.find((s) => s.id === sessionId);
    const contextWarned = Boolean(hygiene.overThreshold || prev?.contextWarned);
    // ponytail: subagent count resets on lifecycle boundaries, else carries forward.
    const resetSubs = ["SessionStart", "Stop", "SessionEnd"].includes(hookEv0);
    const activeSubagents = resetSubs ? 0 : clampSub(prev?.activeSubagents || 0);
    if (activeSubagents > 0 && (hookEv0 === "PostToolUse" || hookEv0 === "UserPromptSubmit")) {
      classified.currentTask += subSuffix(activeSubagents);
    }
    const updated = {
      id: sessionId,
      project,
      agentId: hygiene.agent,
      role: prev?.role || "Claude Code (Interactive)",
      status: classified.status,
      currentTask: hygiene.overThreshold ? `${classified.currentTask} [ctx ${hygiene.contextPct}%]` : classified.currentTask,
      blockerReason: classified.blockerReason,
      lastTool: payload.tool_name || prev?.lastTool || null,
      lastEvent: payload.hook_event_name || process.argv[2] || "",
      cwd: payload.cwd || prev?.cwd || "",
      gitRoot: resolveGitRoot(payload.cwd || prev?.cwd || ""),
      branch: prev?.branch || "local",
      contextPct: hygiene.contextPct || prev?.contextPct || 0,
      contextWarned,
      activeSubagents,
      updatedAt: now,
    };

    data.sessions = reapStaleSessions([updated, ...data.sessions.filter((s) => s.id !== sessionId)], Date.parse(now) || Date.now());
    data.updatedAt = now;
    writeJsonAtomic(LIVE_SESSIONS_PATH, data);

    const hookEv = payload.hook_event_name || process.argv[2] || "";
    const extraContexts = [];
    if (hygiene.overThreshold && !prev?.contextWarned) {
      const warnText = `[MIZAN CONTEXT HYGIENE] ${hygiene.agent} on ${hygiene.model || "unknown model"}: ~${hygiene.contextPct}% of its ${Math.round(hygiene.windowTokens / 1000)}k window used. Finish the current atomic step, run the checkpoint skill, then roll over yourself (checkpoint step 5): start the successor session, do not ask the owner to copy a prompt.`;
      process.stderr.write(warnText + "\n");
      extraContexts.push(warnText);
    }

    if (hookEv === "SessionStart" && payload.cwd) {
      const card = buildSessionReferenceCard(payload.cwd);
      if (card) extraContexts.push(card);
    }

    if (extraContexts.length > 0 && (hookEv === "SessionStart" || hookEv === "UserPromptSubmit" || hookEv === "PostToolUse")) {
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: hookEv,
            additionalContext: extraContexts.join("\n"),
          },
        }) + "\n"
      );
    }

    const statusChanged = !prev || prev.status !== updated.status || prev.blockerReason !== updated.blockerReason;
    if (statusChanged) {
      await maybePushAlert(updated);
    }
  } catch {
    // Non-fatal: hooks must never break Claude Code execution
  }
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) await main();
