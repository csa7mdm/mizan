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
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BRAIN_ROOT = process.env.BRAIN_ROOT ? path.resolve(process.env.BRAIN_ROOT) : path.resolve(__dirname, "..");
const OPS_DIR = path.join(BRAIN_ROOT, "ops");
const LIVE_SESSIONS_PATH = path.join(OPS_DIR, "LIVE-SESSIONS.json");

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
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

function normalizePathKey(p) {
  const s = String(p || "").trim();
  if (!s) return "";
  const isWinAbs = /^[A-Za-z]:[\\/]/.test(s);
  const raw = isWinAbs ? s : path.resolve(s);
  return raw.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function resolveProjectName(cwd) {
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
      blockerReason: (msg || "Teammate idle — waiting for next task").slice(0, 160),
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

async function main() {
  try {
    const raw = await readStdin();
    if (!raw) return;
    const payload = JSON.parse(raw);
    const classified = classifyEvent(payload);
    if (!classified) return;

    const rawId = String(payload.session_id || "default").replace(/[^A-Za-z0-9_-]/g, "");
    const sessionId = `CC-${rawId.slice(0, 12)}`;
    const project = resolveProjectName(payload.cwd);
    const now = new Date().toISOString();

    let data = { updatedAt: now, sessions: [] };
    try {
      const parsed = JSON.parse(safeRead(LIVE_SESSIONS_PATH));
      if (parsed && Array.isArray(parsed.sessions)) data = parsed;
    } catch {}

    const prev = data.sessions.find((s) => s.id === sessionId);
    const updated = {
      id: sessionId,
      project,
      agentId: "claude-code",
      role: prev?.role || "Claude Code (Interactive)",
      status: classified.status,
      currentTask: classified.currentTask,
      blockerReason: classified.blockerReason,
      lastTool: payload.tool_name || prev?.lastTool || null,
      lastEvent: payload.hook_event_name || process.argv[2] || "",
      cwd: payload.cwd || prev?.cwd || "",
      branch: prev?.branch || "local",
      updatedAt: now,
    };

    data.sessions = [updated, ...data.sessions.filter((s) => s.id !== sessionId)].slice(0, 25);
    data.updatedAt = now;
    writeJsonAtomic(LIVE_SESSIONS_PATH, data);

    const statusChanged = !prev || prev.status !== updated.status || prev.blockerReason !== updated.blockerReason;
    if (statusChanged) {
      await maybePushAlert(updated);
    }
  } catch {
    // Non-fatal: hooks must never break Claude Code execution
  }
}

await main();
