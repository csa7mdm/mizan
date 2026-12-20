import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFile, execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { distillLesson, scanInboundMarkdown } from "../ops/distill-lesson.mjs";
import { syncCommunityFeed } from "../ops/feed-sync.mjs";
import { selectRoute, recordRouteOutcome } from "../ops/route-task.mjs";
import { updateRouterIntel } from "../ops/update-router-intel.mjs";
import {
  createKernelSupervisor,
  loadAiOsPluginConfig,
  syncAgentsFromLessons,
} from "../ops/kernel-plugin.mjs";
import { resolveComponent, resolvePlugin } from "../ops/paths.mjs";
import { RUN_ID_RE, TRANSITIONS, agentForCli, annotateRun, appendGuidance, cliFor, cliForAgent, pickPersona, computeKpis, createRuns, humanizeTail, loadRuns, planRun, redact, runDir, stageEtaStats, transition, workerPrompt } from "../ops/mission-runner.mjs";
import { decide, logHealEvent, nextHealthyAgent, singleFlight, summarizeFailure, writeRolloverHandoff } from "../ops/watchdog.mjs";
import { Worker } from "node:worker_threads";
import { getSwitchboardState, toggleMcp, toggleSkill } from "../ops/switchboard.mjs";
import {
  buildOtpAuthUri,
  createPairingStore,
  generateTotpSecret,
  loadSecurityFlags,
  loadTotpSecret,
  renderQrSvg,
  saveSecurityFlags,
  saveTotpSecret,
  verifyTotp,
} from "../ops/qr-totp.mjs";
import {
  analyzePromptSensitivity,
  buildFleetTree,
  buildMizanTakeoverPayload,
  detectLanIpv4,
  pickRecommendedFleetFallback,
  resolveQrBaseOrigin,
  routeCommandWithGuard,
} from "../ops/super-view-core.mjs";
import {
  createSurfaceCard,
  formatForSurface,
  validateSurfaceAction,
} from "../ops/surface-protocol.mjs";

const SURFACE_CARD_QUEUE = [];
const SURFACE_CARD_MAX = 64;

function readHeadUtf8(filePath, maxBytes = 8192) {
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function expandHome(p) {
  if (!p) return p;
  if (p === "~") return os.homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(os.homedir(), p.slice(2));
  return p;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BRAIN_ROOT = process.env.BRAIN_ROOT ? path.resolve(process.env.BRAIN_ROOT) : path.resolve(__dirname, "..");
const OPS_DIR = path.join(BRAIN_ROOT, "ops");
const TAILSCALE_MODE = process.env.BRAIN_AC_TAILSCALE === "1";
const HOST = process.env.BRAIN_AC_HOST || "127.0.0.1";
const PORT = process.env.BRAIN_AC_PORT !== undefined ? Number(process.env.BRAIN_AC_PORT) : 4321;
const EXTRA_ALLOWED_HOSTS = String(process.env.BRAIN_AC_ALLOWED_HOSTS || "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const RAW_PUBLIC_URL = String(process.env.BRAIN_AC_PUBLIC_URL || "").trim().replace(/\/+$/, "");
const PUBLIC_URL = /^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(RAW_PUBLIC_URL) ? RAW_PUBLIC_URL : "";
const UI_FEATURES_PATH = path.join(OPS_DIR, "UI-FEATURES.json");
const HAS_SUPER_VIEW = fs.existsSync(path.join(__dirname, "super.html"));
let DETECTED_BRANCH = "main";
try {
  const headText = fs.readFileSync(path.join(BRAIN_ROOT, ".git", "HEAD"), "utf8").trim();
  const m = headText.match(/^ref:\s+refs\/heads\/(.+)$/);
  if (m) DETECTED_BRANCH = m[1].trim();
} catch {}

const DEFAULT_UI_FEATURES = {
  schema: "mizan.ui-features.v1",
  defaultChannel: "founder-lab",
  features: [
    { id: "zen-ma-operate", title: "Zen Ma Calm Layout & Operate Queue", titleAr: "واجهة Zen Ma الهادئة وصف المهام", channel: "public", ownerFile: "action-center/plugins/zen-ma.js" },
    { id: "arena-models", title: "Multi-Model Arena (SSE Comparison)", titleAr: "مقارنة النماذج المباشرة (Arena)", channel: "public", ownerFile: "action-center/index.html" },
    { id: "qr-totp-offline", title: "60s QR Pairing + Offline RFC 6238 TOTP 2FA", titleAr: "ربط QR + توثيق ثنائي بدون إنترنت", channel: "public", ownerFile: "ops/qr-totp.mjs" },
    { id: "super-view", title: "Mizan Super-View Spatial Tree (/super)", titleAr: "شجرة Mizan Super-View التفاعلية (/super)", channel: "rnd", href: "/super", ownerFile: "action-center/super.html", manifestRef: "ops/RND-PUBLIC-MANIFEST.json" },
    { id: "ui-inspector", title: "Live UI Origin Inspector & Graduation Panel", titleAr: "فاحص العناصر وترقية المزايا (PUBLIC vs R&D)", channel: "rnd", ownerFile: "ops/UI-FEATURES.json" },
    { id: "founder-telemetry", title: "Founder Telemetry, Meta-Cognition & Fleet Switchboard", titleAr: "مؤشرات المؤسس والتحكم في الـ MCPs", channel: "rnd", ownerFile: "action-center/server.mjs" },
  ],
};

function loadUiFeatures() {
  try {
    const raw = fs.readFileSync(UI_FEATURES_PATH, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.features)) return parsed;
  } catch {}
  return DEFAULT_UI_FEATURES;
}

function saveUiFeatures(cfg) {
  fs.mkdirSync(OPS_DIR, { recursive: true });
  const tmp = `${UI_FEATURES_PATH}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, UI_FEATURES_PATH);
  return cfg;
}

function loadOrCreateToken() {
  const tokenPath = path.join(OPS_DIR, ".ac-token");
  try {
    const existing = fs.readFileSync(tokenPath, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch {}
  const fresh = crypto.randomBytes(24).toString("hex");
  fs.mkdirSync(OPS_DIR, { recursive: true });
  fs.writeFileSync(tokenPath, fresh + "\n", { encoding: "utf8", mode: 0o600 });
  return fresh;
}

const AC_TOKEN = loadOrCreateToken();

function isTailscaleIpv4(ip) {
  const m = String(ip || "").match(/^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const b = Number(m[1]);
  return b >= 64 && b <= 127;
}

let _tsIpCache = { ts: 0, ip: null };
function detectTailscaleIp() {
  const now = Date.now();
  if (_tsIpCache.ts && now - _tsIpCache.ts < 30_000) return _tsIpCache.ip;
  let found = null;
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const iface of list || []) {
      if (iface.family === "IPv4" && !iface.internal && isTailscaleIpv4(iface.address)) {
        found = iface.address;
        break;
      }
    }
    if (found) break;
  }
  _tsIpCache = { ts: now, ip: found };
  return found;
}

function matchesExtraHost(h) {
  return EXTRA_ALLOWED_HOSTS.some((pattern) =>
    pattern.startsWith(".") ? h.endsWith(pattern) || h === pattern.slice(1) : h === pattern
  );
}

function isAllowedHostname(hostname, { allowTunnel = false } = {}) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "127.0.0.1" || h === "localhost" || h === "::1") return true;
  if (isTailscaleIpv4(h)) return true;
  if (h.endsWith(".ts.net")) return true;
  if (matchesExtraHost(h)) return true;
  // Wildcard *.trycloudflare.com removed (P2 security hardening); use explicit BRAIN_AC_ALLOWED_HOSTS.
  return false;
}

function isAllowedMcpOrigin(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (isAllowedHostname(h, { allowTunnel: true })) return true;
  return (
    h === "chatgpt.com" ||
    h === "chat.openai.com" ||
    h.endsWith(".openai.com") ||
    h === "claude.ai" ||
    h.endsWith(".claude.ai") ||
    h.endsWith(".anthropic.com")
  );
}

function checkHostAndOrigin(req, pathname = "/") {
  const isMcp = pathname === "/mcp";
  const rawHost = req.headers.host;
  if (!rawHost) return { ok: false, reason: "Missing Host header" };
  let hostName = "";
  try {
    hostName = new URL(`http://${rawHost}`).hostname;
  } catch {
    return { ok: false, reason: "Malformed Host header" };
  }
  if (!isAllowedHostname(hostName, { allowTunnel: isMcp })) {
    return { ok: false, reason: `Blocked Host '${hostName}' (DNS rebinding protection)` };
  }
  const rawOrigin = req.headers.origin;
  if (rawOrigin) {
    if (pathname.startsWith("/api/web-bridge/") && /^chrome-extension:\/\/[a-z]{32}$/i.test(rawOrigin)) {
      return { ok: true };
    }
    try {
      const originHost = new URL(rawOrigin).hostname;
      const okOrigin = isMcp ? isAllowedMcpOrigin(originHost) : isAllowedHostname(originHost);
      if (!okOrigin) {
        return { ok: false, reason: `Blocked Origin '${originHost}' (CSRF protection)` };
      }
    } catch {
      return { ok: false, reason: "Malformed Origin header" };
    }
  }
  return { ok: true };
}

function isAuthorized(req) {
  const auth = req.headers.authorization || "";
  let provided = "";
  if (auth.startsWith("Bearer ")) provided = auth.slice(7).trim();
  else if (typeof req.headers["x-brain-token"] === "string") provided = req.headers["x-brain-token"].trim();
  if (!provided || provided.length !== AC_TOKEN.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(AC_TOKEN));
}

const VALID_QUOTA = new Set(["green", "yellow-conserve", "red-exhausted"]);
const VALID_TASK_STATUS = new Set(["pending", "in_progress", "done", "blocked", "skipped"]);
const VALID_ACTION_TYPE = new Set(["NOTE", "PAUSE", "REDIRECT", "SHIFT_MODEL", "BROADCAST"]);
const TELEMETRY_PATH = path.join(OPS_DIR, ".founder-telemetry.jsonl");
const ACTIVITY_LOG_PATH = path.join(OPS_DIR, "ACTIVITY-LOG.jsonl");
const AUDIT_TRAIL_PATH = path.join(OPS_DIR, "AUDIT-TRAIL.jsonl");
const VALID_ACTIVITY_CATEGORY = new Set(["control-plane", "browser", "mobile-android", "mobile-ios", "arena", "mcp", "decision", "worker", "system"]);
const MISSION_LOGS_DIR = path.join(OPS_DIR, ".mission-logs");
const BOARDS_DIR = path.join(OPS_DIR, "boards");
const ARENA_HISTORY_PATH = path.join(OPS_DIR, "ARENA-HISTORY.json");
const VERIFICATION_RECEIPTS_PATH = path.join(OPS_DIR, "VERIFICATION-RECEIPTS.json");
const STALL_THRESHOLD_MS = Math.max(200, Number(process.env.BRAIN_AC_STALL_MS || 4 * 60 * 1000));
const MAX_WORKER_RUNTIME_MS = Math.max(500, Number(process.env.BRAIN_AC_MAX_RUNTIME_MS || 15 * 60 * 1000));
const LOOP_ERROR_THRESHOLD = Math.max(2, Number(process.env.BRAIN_AC_LOOP_THRESHOLD || 3));
const NGRAM_REPEAT_THRESHOLD = Math.max(2, Number(process.env.BRAIN_AC_NGRAM_REPEATS || 2));
const PORT_BLOCK_BASE = 4400;
const PORT_BLOCK_STEP = 10;
const ALLOCATED_PORT_BLOCKS = new Map(); // workerId -> basePort
const FS_TYPE_CACHE = new Map(); // driveRoot -> fsType string
const ACTIVE_WORKERS = new Map(); // workerId -> { id, pid, personaId, personaName, cliRunner, project, worktreePath, branch, portBase, fsWarning, status, startedAt, startedMs, lastOutputAt, lastSnippet, recentLines, errorCounts, blockerReason, stallNotified, exitCode, logFile, proc }
const WEB_BRIDGE_QUEUE = [];
const WEB_BRIDGE_TABS = new Set();
const ARENA_RUNS = new Map(); // runId -> { id, prompt, project, createdAt, models: { [id]: { status, text, latencyMs, startedAt, error } }, clients: Set<res> }
const NOTIFIED_STALLS = new Set();
const DISMISSED_DISCOVERED = new Map(); // id -> mtimeMs
const PAIRING_STORE = createPairingStore({ ttlMs: 60_000, maxCodes: 10 });
let discoveryCache = { ts: 0, sessions: [] };

function readHeadAndTail(filePath, headBytes = 4096, tailBytes = 24576) {
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
    const size = fs.fstatSync(fd).size;
    const hLen = Math.min(size, headBytes);
    const hBuf = Buffer.alloc(hLen);
    fs.readSync(fd, hBuf, 0, hLen, 0);
    const tLen = Math.min(size, tailBytes);
    const tBuf = Buffer.alloc(tLen);
    fs.readSync(fd, tBuf, 0, tLen, Math.max(0, size - tLen));
    return { head: hBuf.toString("utf8"), tail: tBuf.toString("utf8") };
  } catch {
    return { head: "", tail: "" };
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function matchProjectFromText(text, projects) {
  const hay = String(text || "").toLowerCase().replace(/\\/g, "/");
  let best = null;
  let bestScore = 0;
  for (const pr of projects || []) {
    const normPath = String(pr.path || "").toLowerCase().replace(/\\/g, "/");
    const base = normPath.split("/").filter(Boolean).pop() || "";
    const slug = normPath.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    if (normPath && hay.includes(normPath) && normPath.length > bestScore) {
      best = pr.project;
      bestScore = normPath.length;
    } else if (base && base.length >= 4 && hay.includes(base) && base.length > bestScore) {
      best = pr.project;
      bestScore = base.length;
    } else if (slug && slug.length >= 6 && hay.includes(slug) && slug.length > bestScore) {
      best = pr.project;
      bestScore = slug.length;
    }
  }
  return best;
}

function discoverAntigravitySessions(projects, cutoffMs) {
  const agyRoot = process.env.BRAIN_AC_AGY_BRAIN_DIR
    ? path.resolve(process.env.BRAIN_AC_AGY_BRAIN_DIR)
    : process.env.BRAIN_ROOT
    ? null // isolated test mode unless explicitly set
    : path.join(os.homedir(), ".gemini", "antigravity", "brain");
  if (!agyRoot || !fs.existsSync(agyRoot)) return [];

  const candidates = [];
  try {
    for (const d of fs.readdirSync(agyRoot, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const tPath = path.join(agyRoot, d.name, ".system_generated", "logs", "transcript.jsonl");
      try {
        const st = fs.statSync(tPath);
        if (st.mtimeMs >= cutoffMs) candidates.push({ id: d.name, path: tPath, mtimeMs: st.mtimeMs });
      } catch {}
    }
  } catch {
    return [];
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const out = [];
  for (const c of candidates.slice(0, 12)) {
    const { head, tail } = readHeadAndTail(c.path);
    const project = matchProjectFromText(head + "\n" + tail, projects);
    if (!project) continue;

    const lines = tail.split(/\r?\n/).filter((l) => l.trim().startsWith("{"));
    let lastModelText = "";
    let lastTool = null;
    let lastEvent = "";
    let isRunning = Date.now() - c.mtimeMs < 20_000;
    let isWaiting = false;
    let isError = false;

    for (const line of lines.slice(-20)) {
      try {
        const step = JSON.parse(line);
        lastEvent = step.type || lastEvent;
        if (step.status === "RUNNING" || step.status === "PENDING") isRunning = true;
        if (step.status === "ERROR") isError = true;
        if (step.type === "ASK_QUESTION" || step.type === "NOTIFY_USER") {
          isWaiting = true;
          isRunning = false;
        }
        if (step.source === "USER" || step.type === "USER_INPUT") {
          isWaiting = false;
          isError = false;
        }
        if (step.source === "MODEL" && typeof step.content === "string") {
          const clean = step.content.replace(/\s+/g, " ").trim();
          if (clean && !clean.startsWith("Created At:")) lastModelText = clean;
          const toolMatch = clean.match(/\b(run_command|edit_file|write_file|read_file|ask_question|invoke_subagent)\b/);
          if (toolMatch) lastTool = toolMatch[1];
        }
      } catch {}
    }

    if (!isRunning && /[?؟]\s*$/.test(lastModelText)) {
      isWaiting = true;
    }

    const sessId = `AGY-${c.id.slice(0, 8)}`;
    const dismissedAt = DISMISSED_DISCOVERED.get(sessId);
    const suppressed = dismissedAt && dismissedAt >= c.mtimeMs;
    const status = suppressed
      ? "idle"
      : isError
      ? "blocked"
      : isWaiting
      ? "waiting_input"
      : isRunning
      ? "running"
      : "idle";

    out.push({
      id: sessId,
      project,
      agentId: "antigravity",
      role: `Antigravity (${c.id.slice(0, 6)})`,
      status,
      currentTask: (lastModelText || `Active conversation ${c.id.slice(0, 8)}`).slice(0, 140),
      blockerReason: status === "waiting_input" || status === "blocked" ? (lastModelText || "Waiting for founder input").slice(0, 160) : null,
      lastTool,
      lastEvent,
      branch: "live-agy",
      updatedAt: new Date(c.mtimeMs).toISOString(),
      _discoveredMtime: c.mtimeMs,
    });
  }
  return out;
}

function discoverClaudeCodeSessions(projects, cutoffMs) {
  const ccRoot = process.env.BRAIN_AC_CC_PROJECTS_DIR
    ? path.resolve(process.env.BRAIN_AC_CC_PROJECTS_DIR)
    : process.env.BRAIN_ROOT
    ? null
    : path.join(os.homedir(), ".claude", "projects");
  if (!ccRoot || !fs.existsSync(ccRoot)) return [];

  const candidates = [];
  try {
    for (const d of fs.readdirSync(ccRoot, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const dirPath = path.join(ccRoot, d.name);
      for (const f of fs.readdirSync(dirPath)) {
        if (!f.endsWith(".jsonl")) continue;
        const fp = path.join(dirPath, f);
        try {
          const st = fs.statSync(fp);
          if (st.mtimeMs >= cutoffMs) candidates.push({ slug: d.name, file: f, path: fp, mtimeMs: st.mtimeMs });
        } catch {}
      }
    }
  } catch {
    return [];
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const out = [];
  for (const c of candidates.slice(0, 12)) {
    const { head, tail } = readHeadAndTail(c.path);
    const lines = tail.split(/\r?\n/).filter((l) => l.trim().startsWith("{"));
    let cwd = "";
    let lastTool = null;
    let lastText = "";
    let pendingToolUse = false;
    let lastEvent = "";

    for (const line of lines.slice(-25)) {
      try {
        const row = JSON.parse(line);
        if (row.cwd) cwd = row.cwd;
        if (row.type) lastEvent = row.type;
        if (row.type === "assistant" && Array.isArray(row.message?.content)) {
          for (const blk of row.message.content) {
            if (blk.type === "tool_use") {
              lastTool = blk.name || lastTool;
              pendingToolUse = true;
            } else if (blk.type === "text" && blk.text) {
              lastText = blk.text.replace(/\s+/g, " ").trim();
            }
          }
        } else if (row.type === "user" && Array.isArray(row.message?.content)) {
          if (row.message.content.some((b) => b.type === "tool_result")) pendingToolUse = false;
        }
      } catch {}
    }

    const project = matchProjectFromText(cwd + "\n" + c.slug + "\n" + head, projects);
    if (!project) continue;

    const ageMs = Date.now() - c.mtimeMs;
    const isRunning = ageMs < 20_000;
    const isWaiting = !isRunning && (pendingToolUse || /[?؟]\s*$/.test(lastText));
    const sessId = `CC-${c.file.replace(/\.jsonl$/, "").slice(0, 12)}`; // matches session-hook.mjs id (CC-<12>)
    const dismissedAt = DISMISSED_DISCOVERED.get(sessId);
    const suppressed = dismissedAt && dismissedAt >= c.mtimeMs;
    const status = suppressed ? "idle" : isWaiting ? "waiting_input" : isRunning ? "running" : "idle";

    out.push({
      id: sessId,
      project,
      agentId: "claude-code",
      role: `Claude Code (${c.file.slice(0, 6)})`,
      status,
      currentTask: (lastText || (lastTool ? `Tool: ${lastTool}` : `Session ${sessId}`)).slice(0, 140),
      blockerReason: status === "waiting_input"
        ? (pendingToolUse ? `Waiting on tool (${lastTool || "permission"}): ${lastText}` : lastText || "Waiting for user input").slice(0, 160)
        : null,
      lastTool,
      lastEvent,
      branch: "live-cc",
      updatedAt: new Date(c.mtimeMs).toISOString(),
      _discoveredMtime: c.mtimeMs,
    });
  }
  return out;
}

function discoverCodexSessions(projects, cutoffMs) {
  const baseDir = process.env.BRAIN_AC_CODEX_SESSIONS_DIR
    ? path.resolve(process.env.BRAIN_AC_CODEX_SESSIONS_DIR)
    : path.join(os.homedir(), ".codex", "sessions");
  if (!fs.existsSync(baseDir)) return [];
  const candidates = [];
  const walk = (dir, depth = 0) => {
    if (depth > 4) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full, depth + 1);
      else if (ent.isFile() && ent.name.endsWith(".jsonl")) {
        try {
          const st = fs.statSync(full);
          if (st.mtimeMs >= cutoffMs) candidates.push({ full, file: ent.name, mtimeMs: st.mtimeMs });
        } catch {}
      }
    }
  };
  walk(baseDir, 0);
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const out = [];
  for (const c of candidates.slice(0, 6)) {
    const head = readHeadUtf8(c.full, 8192);
    let cwd = "";
    const mCwd = head.match(/"cwd"\s*:\s*"([^"]+)"/);
    if (mCwd) cwd = mCwd[1].replace(/\\\\/g, "\\");
    const project = matchProjectFromText(cwd + "\n" + head, projects) || "Personal Venture OS";
    const ageMs = Date.now() - c.mtimeMs;
    const isRunning = ageMs < 30_000;
    const sessId = `CDX-${c.file.replace(/\.jsonl$/, "").slice(-10)}`;
    out.push({
      id: sessId,
      project,
      agentId: "codex",
      role: `Codex (${sessId.slice(-6)})`,
      status: isRunning ? "running" : "idle",
      currentTask: cwd ? `Workspace: ${path.basename(cwd)}` : `Codex session ${sessId}`,
      blockerReason: null,
      lastTool: "codex",
      lastEvent: "session",
      branch: "live-codex",
      updatedAt: new Date(c.mtimeMs).toISOString(),
      _discoveredMtime: c.mtimeMs,
    });
  }
  return out;
}

const SESSION_WINDOW_MS = Number(process.env.MIZAN_SESSION_WINDOW_MS || 15 * 60 * 1000);

function discoverLiveSessions(projects) {
  const now = Date.now();
  if (discoveryCache.ts && now - discoveryCache.ts < 4000) return discoveryCache.sessions;
  const cutoffMs = now - SESSION_WINDOW_MS; // default: last 15 minutes (keeps screen calm, zero history loss)
  const sessions = [
    ...discoverAntigravitySessions(projects, cutoffMs),
    ...discoverClaudeCodeSessions(projects, cutoffMs),
    ...discoverCodexSessions(projects, cutoffMs),
  ];
  discoveryCache = { ts: now, sessions };
  return sessions;
}

// ponytail: synthetic/test rows never reach the UI.
const TEST_SESSION_RE = /^(CC-TEST|ALT-BUDGET|mizan-pve-r2-)/i;

function mergeSessions(stored, discovered) {
  const now = Date.now();
  const byId = new Map();
  for (const s of stored || []) {
    const id = String(s.id || "");
    if (TEST_SESSION_RE.test(id) || s.testMode === true) continue;
    // Auto-prune dead managed worker ghosts from previous server runs
    if (id.startsWith("W-") && !ACTIVE_WORKERS.has(id)) continue;
    // Expire stale auto-discovered CC-*/AG-* ghosts older than SESSION_WINDOW_MS (unless missing updatedAt)
    if ((id.startsWith("CC-") || id.startsWith("AG-")) && s.updatedAt) {
      const age = now - Date.parse(s.updatedAt);
      if (Number.isFinite(age) && age > SESSION_WINDOW_MS) continue;
    }
    byId.set(id, s);
  }
  for (const d of discovered || []) {
    const existing = byId.get(d.id);
    if (TEST_SESSION_RE.test(String(d.id || ""))) continue;
    if (!existing || Date.parse(d.updatedAt) >= Date.parse(existing.updatedAt || 0)) {
      byId.set(d.id, existing?.activeSubagents ? { ...d, activeSubagents: existing.activeSubagents } : d);
    }
  }
  return Array.from(byId.values()).sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));
}

function slugifyProject(name) {
  return String(name || "default")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "default";
}

function getProjectBoardPath(projectName, projectPath = "") {
  if (projectPath) {
    const localBoard = path.join(projectPath, "EXECUTION-BOARD.json");
    if (fs.existsSync(localBoard)) return localBoard;
  }
  return path.join(BOARDS_DIR, `${slugifyProject(projectName)}.json`);
}

function loadProjectBoard(projectName, projectPath = "") {
  const boardPath = getProjectBoardPath(projectName, projectPath);
  const existing = readJson(boardPath, null);
  if (existing && Array.isArray(existing.phases)) {
    return { boardPath, board: existing };
  }
  // Default clean active-only board for any project without one yet
  const fresh = {
    project: projectName,
    updatedAt: new Date().toISOString(),
    phases: [
      {
        id: "active-sprint",
        name: "Active Sprint",
        status: "in_progress",
        tasks: [],
      },
    ],
  };
  return { boardPath, board: fresh };
}

function loadAllProjectBoards(projects) {
  const result = {};
  for (const pr of projects || []) {
    const { board } = loadProjectBoard(pr.project, pr.path);
    result[pr.project] = board;
  }
  return result;
}

function killProcessTree(proc) {
  if (!proc) return;
  try {
    if (process.platform === "win32" && proc.pid) {
      spawn("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } else {
      proc.kill("SIGTERM");
    }
  } catch {}
}

function sendOptionalPushAlert(title, body) {
  const url = readText(path.join(OPS_DIR, ".notify-webhook")).trim();
  if (!url || !/^https:\/\//i.test(url)) return;
  try {
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "text/plain; charset=utf-8", Title: title },
      body,
    }).catch(() => {});
  } catch {}
}

function tripCircuitBreaker(worker, reason) {
  if (!worker || worker.status === "blocked" || worker.status === "stopped") return;
  killProcessTree(worker.proc);
  releasePortBlock(worker.id);
  worker.status = "blocked";
  worker.blockerReason = `Circuit Breaker tripped: ${reason}`;
  try {
    fs.appendFileSync(worker.logFile, `\n=== CIRCUIT BREAKER TRIPPED: ${reason} ===\n`, "utf8");
  } catch {}
  updateLiveSession({
    id: worker.id,
    project: worker.project,
    agentId: worker.cliRunner,
    role: `${worker.personaName} (PID ${worker.pid})`,
    status: "blocked",
    currentTask: worker.blockerReason.slice(0, 120),
    blockerReason: worker.blockerReason,
    branch: worker.branch || "mission",
    updatedAt: new Date().toISOString(),
  });
  logActivity({
    category: "worker",
    action: "circuit_breaker_tripped",
    project: worker.project,
    agent: worker.cliRunner,
    status: "blocked",
    summary: worker.blockerReason,
  });
  sendOptionalPushAlert(`Brain v2 Circuit Breaker: ${worker.project}`, `[${worker.personaName}] ${reason}`);
  runIntervene(worker, "circuit_breaker");
}

function ensureWorktreeGitExclude(projectPath) {
  try {
    const excludePath = path.join(projectPath, ".git", "info", "exclude");
    if (!fs.existsSync(path.dirname(excludePath))) return;
    const cur = readText(excludePath);
    if (!cur.split(/\r?\n/).some((l) => l.trim() === ".mizan-worktrees/" || l.trim() === ".mizan-worktrees")) {
      const prefix = cur && !cur.endsWith("\n") ? "\n" : "";
      fs.appendFileSync(excludePath, `${prefix}.mizan-worktrees/\n`, "utf8");
    }
  } catch {}
}

function createIsolatedWorktree(projectPath, workerId) {
  try {
    if (!fs.existsSync(path.join(projectPath, ".git"))) return null;
    ensureWorktreeGitExclude(projectPath);
    const wtRoot = path.join(projectPath, ".mizan-worktrees");
    fs.mkdirSync(wtRoot, { recursive: true });
    const wtPath = path.join(wtRoot, workerId);
    const branch = `mizan/${workerId.toLowerCase()}`;
    const res = execFileSync("git", ["worktree", "add", "-b", branch, wtPath, "HEAD"], {
      cwd: projectPath,
      encoding: "utf8",
      windowsHide: true,
      timeout: 15000,
    });
    // Per-path safe.directory on Windows exFAT drives
    if (process.platform === "win32") {
      try {
        execFileSync("git", ["config", "--global", "--add", "safe.directory", wtPath.replace(/\\/g, "/")], {
          windowsHide: true,
          timeout: 5000,
        });
      } catch {}
    }
    void res;
    return { worktreePath: wtPath, branch };
  } catch {
    return null;
  }
}

function listProjectWorktrees(projectPath) {
  const dir = expandHome(String(projectPath || "").trim());
  if (!dir) return [];
  const wtRoot = path.join(dir, ".mizan-worktrees");
  if (!fs.existsSync(wtRoot)) return [];
  ensureWorktreeGitExclude(dir);
  const out = [];
  try {
    for (const entry of fs.readdirSync(wtRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const wtPath = path.join(wtRoot, entry.name);
      // Guard: skip orphaned folders without a worktree .git pointer so git does not walk up to parent master/main
      if (!fs.existsSync(path.join(wtPath, ".git"))) continue;
      let branch = `mizan/${entry.name.toLowerCase()}`;
      let statusLines = [];
      let commitsAhead = 0;
      try {
        branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: wtPath, encoding: "utf8", windowsHide: true, timeout: 4000 }).trim() || branch;
        if (branch === "main" || branch === "master") continue;
        const st = execFileSync("git", ["status", "--short"], { cwd: wtPath, encoding: "utf8", windowsHide: true, timeout: 4000 }).trim();
        statusLines = st ? st.split(/\r?\n/) : [];
        const ahead = execFileSync("git", ["rev-list", "--count", `HEAD..${branch}`], { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 4000 }).trim();
        commitsAhead = Number(ahead) || 0;
      } catch {
        continue;
      }
      out.push({
        id: entry.name,
        path: wtPath,
        branch,
        dirtyCount: statusLines.length,
        commitsAhead,
      });
    }
  } catch {}
  return out;
}

function getWorktreeDiff(projectPath, id) {
  const safeId = String(id || "").trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(safeId)) throw new Error("Invalid worktree id");
  const wtPath = path.join(projectPath, ".mizan-worktrees", safeId);
  if (!fs.existsSync(wtPath)) throw new Error(`Worktree not found: ${safeId}`);
  const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: wtPath, encoding: "utf8", windowsHide: true, timeout: 5000 }).trim();
  const statusOut = execFileSync("git", ["status", "--short"], { cwd: wtPath, encoding: "utf8", windowsHide: true, timeout: 5000 }).trim();
  const uncommitted = execFileSync("git", ["diff"], { cwd: wtPath, encoding: "utf8", windowsHide: true, timeout: 8000 }).trim();
  let committed = "";
  try {
    committed = execFileSync("git", ["diff", `HEAD...${branch}`], { cwd: projectPath, encoding: "utf8", windowsHide: true, timeout: 8000 }).trim();
  } catch {}
  const combined = [
    statusOut ? `=== Uncommitted Status ===\n${statusOut}` : "",
    uncommitted ? `=== Uncommitted Diff ===\n${uncommitted}` : "",
    committed ? `=== Committed Branch Diff (HEAD...${branch}) ===\n${committed}` : "",
  ].filter(Boolean).join("\n\n");
  return {
    id: safeId,
    branch,
    statusOut,
    diff: (combined || "(No changes in this worktree yet)").slice(0, 12000),
  };
}

function removeWorktree(projectPath, id) {
  const safeId = String(id || "").trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(safeId)) throw new Error("Invalid worktree id");
  const wtPath = path.join(projectPath, ".mizan-worktrees", safeId);
  if (!fs.existsSync(wtPath)) throw new Error(`Worktree not found: ${safeId}`);
  let branch = `mizan/${safeId.toLowerCase()}`;
  try {
    branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: wtPath, encoding: "utf8", windowsHide: true, timeout: 5000 }).trim() || branch;
  } catch {}
  execFileSync("git", ["worktree", "remove", "--force", wtPath], { cwd: projectPath, encoding: "utf8", windowsHide: true, timeout: 15000 });
  try {
    execFileSync("git", ["branch", "-D", branch], { cwd: projectPath, encoding: "utf8", windowsHide: true, timeout: 5000 });
  } catch {}
  return { ok: true, id: safeId, branch, removed: true };
}

function mergeWorktree(projectPath, id, { autoCommit = false } = {}) {
  const safeId = String(id || "").trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(safeId)) throw new Error("Invalid worktree id");
  const wtPath = path.join(projectPath, ".mizan-worktrees", safeId);
  if (!fs.existsSync(wtPath)) throw new Error(`Worktree not found: ${safeId}`);
  const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: wtPath, encoding: "utf8", windowsHide: true, timeout: 5000 }).trim();
  const wtStatus = execFileSync("git", ["status", "--short"], { cwd: wtPath, encoding: "utf8", windowsHide: true, timeout: 5000 }).trim();
  if (wtStatus) {
    if (!autoCommit) {
      throw new Error("Worktree has uncommitted changes. Pass autoCommit: true or commit inside the worktree first.");
    }
    execFileSync("git", ["add", "-A"], { cwd: wtPath, encoding: "utf8", windowsHide: true, timeout: 8000 });
    execFileSync("git", ["commit", "-m", `mizan: snapshot worktree ${safeId} before merge`], { cwd: wtPath, encoding: "utf8", windowsHide: true, timeout: 8000 });
  }
  try {
    execFileSync("git", ["merge", "--no-ff", branch, "-m", `Merge mizan worktree ${safeId}`], { cwd: projectPath, encoding: "utf8", windowsHide: true, timeout: 15000 });
  } catch (err) {
    try {
      execFileSync("git", ["merge", "--abort"], { cwd: projectPath, encoding: "utf8", windowsHide: true, timeout: 5000 });
    } catch {}
    throw new Error(`Merge conflict or error (aborted cleanly): ${err.stderr || err.message}`);
  }
  removeWorktree(projectPath, safeId);
  return { ok: true, id: safeId, branch, merged: true, cleaned: true };
}

function allocatePortBlock(workerId) {
  const used = new Set(ALLOCATED_PORT_BLOCKS.values());
  let base = PORT_BLOCK_BASE;
  while (used.has(base) && base < PORT_BLOCK_BASE + PORT_BLOCK_STEP * 50) {
    base += PORT_BLOCK_STEP;
  }
  ALLOCATED_PORT_BLOCKS.set(workerId, base);
  return { base, end: base + PORT_BLOCK_STEP - 1, range: `${base}-${base + PORT_BLOCK_STEP - 1}` };
}

function releasePortBlock(workerId) {
  ALLOCATED_PORT_BLOCKS.delete(workerId);
}

function detectFsHazard(targetPath) {
  const p = String(targetPath || "");
  if (!p) return null;
  const norm = p.replace(/\\/g, "/");
  if (/^\/mnt\/[a-z]\//i.test(norm)) {
    return "WSL2 /mnt/<drive> 9P bridge detected (10-20x I/O slowdown). Move repo to native Linux FS or native Windows path.";
  }
  if (process.platform === "win32") {
    const m = p.match(/^([A-Za-z]:)[\\/]/);
    if (m) {
      const drive = m[1].toUpperCase();
      let fsType = FS_TYPE_CACHE.get(drive);
      if (fsType === undefined) {
        fsType = "";
        try {
          const out = execFileSync("fsutil", ["fsinfo", "volumeinfo", `${drive}\\`], {
            encoding: "utf8",
            windowsHide: true,
            timeout: 2500,
          });
          const fm = out.match(/File System Name\s*:\s*(\S+)/i);
          if (fm) fsType = fm[1].toUpperCase();
        } catch {}
        FS_TYPE_CACHE.set(drive, fsType);
      }
      if (fsType === "EXFAT" || fsType === "FAT32") {
        return `${drive}\\ is ${fsType} (symlinks/junctions unsupported; git worktrees require safe.directory & slower metadata I/O).`;
      }
    }
  }
  return null;
}

function detect3GramLoop(recentLines, repeatThreshold = NGRAM_REPEAT_THRESHOLD) {
  if (!Array.isArray(recentLines) || recentLines.length < 6) return null;
  const n = recentLines.length;
  const g0 = recentLines[n - 3];
  const g1 = recentLines[n - 2];
  const g2 = recentLines[n - 1];
  if (!g0 || !g1 || !g2) return null;
  const sig = `${g0} || ${g1} || ${g2}`;
  let hits = 0;
  for (let i = 0; i <= n - 3; i++) {
    if (recentLines[i] === g0 && recentLines[i + 1] === g1 && recentLines[i + 2] === g2) {
      hits++;
      i += 2; // count non-overlapping occurrences
    }
  }
  return hits >= repeatThreshold ? { count: hits, signature: sig.slice(0, 140) } : null;
}

function computeGitTreeHash(dir) {
  if (!dir || !fs.existsSync(dir)) return null;
  try {
    const gitHead = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: dir,
      encoding: "utf8",
      windowsHide: true,
      timeout: 5000,
    }).trim();
    const statusOut = execFileSync("git", ["status", "--short"], {
      cwd: dir,
      encoding: "utf8",
      windowsHide: true,
      timeout: 6000,
    }).trim();
    const diffOut = execFileSync("git", ["diff"], {
      cwd: dir,
      encoding: "utf8",
      windowsHide: true,
      timeout: 8000,
    }).trim();
    const diffHash = crypto
      .createHash("sha256")
      .update(`${gitHead}\n---\n${statusOut}\n---\n${diffOut}`, "utf8")
      .digest("hex");
    return { gitHead, statusOut, diffOut, diffHash };
  } catch {
    return null;
  }
}

function saveVerificationReceipt(project, targetDir, data) {
  const store = readJson(VERIFICATION_RECEIPTS_PATH, { receipts: {} });
  if (!store.receipts || typeof store.receipts !== "object") store.receipts = {};
  const key = project || path.basename(targetDir || "workspace");
  const entry = {
    project: key,
    path: targetDir,
    verdict: data.verdict,
    reviewer: data.reviewer,
    gitHead: data.gitHead || "",
    diffHash: data.diffHash || "",
    diffLines: Number(data.diffLines || 0),
    statusFiles: Number(data.statusFiles || 0),
    verifiedAt: new Date().toISOString(),
  };
  store.receipts[key] = entry;
  store.updatedAt = entry.verifiedAt;
  writeJson(VERIFICATION_RECEIPTS_PATH, store);
  return { ...entry, stale: false, effectiveVerdict: entry.verdict, staleReason: null };
}

function evaluateVerificationReceipt(project, targetDir) {
  const store = readJson(VERIFICATION_RECEIPTS_PATH, { receipts: {} });
  const key = project || path.basename(targetDir || "");
  const receipt = store.receipts?.[key];
  if (!receipt) return null;
  const dir = targetDir || receipt.path;
  if (!dir || !fs.existsSync(dir)) {
    return { ...receipt, stale: false, effectiveVerdict: receipt.verdict, staleReason: null };
  }
  const live = computeGitTreeHash(dir);
  if (!live) {
    return { ...receipt, stale: false, effectiveVerdict: receipt.verdict, staleReason: null };
  }
  const changed = live.diffHash !== receipt.diffHash || live.gitHead !== receipt.gitHead;
  return {
    ...receipt,
    stale: changed,
    effectiveVerdict: changed ? "STALE" : receipt.verdict,
    staleReason: changed ? "Working tree or HEAD modified after verification" : null,
    currentGitHead: live.gitHead,
    currentDiffHash: live.diffHash,
  };
}

function lintAgentsFile(projectPath) {
  const dir = expandHome(String(projectPath || "").trim());
  if (!dir || !fs.existsSync(dir)) {
    return { exists: false, status: "missing", files: [], maxLines: 0, estimatedTokens: 0, hasDirTree: false, warnings: [] };
  }
  const candidates = ["AGENTS.md", "CLAUDE.md"];
  const files = [];
  let maxLines = 0;
  let totalTokens = 0;
  let hasDirTree = false;
  const warnings = [];

  for (const name of candidates) {
    const fp = path.join(dir, name);
    if (!fs.existsSync(fp)) continue;
    const text = readText(fp);
    const lines = text ? text.split(/\r?\n/).length : 0;
    const bytes = Buffer.byteLength(text, "utf8");
    const tokens = Math.round(bytes / 4);
    const asciiTree = /[├└│]──/.test(text) || (text.match(/^\s{2,}[-*]\s+[\w.-]+\/\s*$/gm) || []).length > 15;
    if (lines > maxLines) maxLines = lines;
    totalTokens += tokens;
    if (asciiTree) hasDirTree = true;
    files.push({ name, lines, estimatedTokens: tokens, hasDirTree: asciiTree });
    if (lines > 150) {
      warnings.push(`${name} has ${lines} lines (>150 limit; ETH Zurich arXiv:2602.11988 shows bloat cuts success & adds >20% token cost).`);
    }
    if (asciiTree) {
      warnings.push(`${name} contains an auto-generated directory tree; remove it and let agents discover structure on demand.`);
    }
  }

  if (!files.length) {
    return { exists: false, status: "missing", files: [], maxLines: 0, estimatedTokens: 0, hasDirTree: false, warnings: [] };
  }
  const status = maxLines > 150 || hasDirTree ? "bloated" : "lean";
  return { exists: true, status, files, maxLines, estimatedTokens: totalTokens, hasDirTree, warnings };
}

function searchKnowledgeLocal(query, limit = 8) {
  const terms = String(query || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const cap = Math.max(1, Math.min(25, Number(limit) || 8));
  const sources = [];
  const kbDir = path.join(BRAIN_ROOT, "knowledge");
  if (fs.existsSync(kbDir)) {
    for (const f of fs.readdirSync(kbDir).filter((x) => x.toLowerCase().endsWith(".md")).sort()) {
      sources.push({ src: `kb:${f.replace(/\.md$/i, "").toLowerCase()}`, file: path.join(kbDir, f) });
    }
    const commDir = path.join(kbDir, "community");
    if (fs.existsSync(commDir)) {
      for (const f of fs.readdirSync(commDir).filter((x) => x.toLowerCase().endsWith(".md")).sort()) {
        sources.push({ src: `community:${f.replace(/\.md$/i, "").toLowerCase()}`, file: path.join(commDir, f) });
      }
    }
  }
  sources.push({ src: "lessons", file: path.join(BRAIN_ROOT, "LESSONS.md") });

  const hits = [];
  for (const s of sources) {
    let section = "General";
    for (const line of readText(s.file).split(/\r?\n/)) {
      const t = line.trim();
      if (t.startsWith("#")) {
        section = t.replace(/^#+\s*/, "");
        continue;
      }
      if (!t.startsWith("- ")) continue;
      const body = t.slice(2).trim();
      const hay = `${s.src} ${section} ${body}`.toLowerCase();
      let score = 0;
      if (!terms.length) score = 1;
      else {
        for (const term of terms) {
          if (hay.includes(term)) score += 1;
        }
      }
      if (score > 0) hits.push({ source: s.src, section, body, score });
    }
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, cap);
}

// A session whose last event ended the turn is idle, not stuck.
function isIdleSession(s) {
  return s?.lastEvent === "Stop" || s?.lastEvent === "SessionEnd" || s?.status === "idle" || s?.status === "done" || String(s?.currentTask || "").startsWith("Turn finished");
}

function runStallWatchdog() {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const sessPath = path.join(OPS_DIR, "LIVE-SESSIONS.json");
  const sessData = readJson(sessPath, { sessions: [] });
  let dirty = false;

  for (const w of ACTIVE_WORKERS.values()) {
    if (w.status === "running" && w.startedMs && now - w.startedMs >= MAX_WORKER_RUNTIME_MS) {
      tripCircuitBreaker(w, `Max runtime cap exceeded (${Math.round((now - w.startedMs) / 1000)}s)`);
      continue;
    }
    if (w.status === "running" && now - (w.lastOutputAt || now) >= STALL_THRESHOLD_MS) {
      const silentSec = Math.round((now - (w.lastOutputAt || now)) / 1000);
      w.status = "stalled";
      w.blockerReason = `No log output for ${silentSec}s${w.lastSnippet ? ` | Last: ${w.lastSnippet}` : ""}`;
      runIntervene(w, "stall");
      const match = (sessData.sessions || []).find((s) => s.id === w.id);
      if (match) {
        match.status = "stalled";
        match.blockerReason = w.blockerReason;
        match.updatedAt = nowIso;
        dirty = true;
      }
      if (!w.stallNotified) {
        w.stallNotified = true;
        sendOptionalPushAlert(
          `Brain v2 Worker STALLED: ${w.project}`,
          `[${w.personaName}] ${w.blockerReason}`
        );
      }
    }
  }

  for (const s of sessData.sessions || []) {
    if (s.status !== "running") continue;
    if (isIdleSession(s)) continue;
    const worker = ACTIVE_WORKERS.get(s.id);
    if (worker && worker.status === "running") continue;
    const updatedMs = Date.parse(s.updatedAt || "");
    if (!Number.isFinite(updatedMs)) continue;
    if (now - updatedMs >= STALL_THRESHOLD_MS) {
      const silentSec = Math.round((now - updatedMs) / 1000);
      s.status = "stalled";
      s.blockerReason = `No heartbeat for ${silentSec}s (last task: ${s.currentTask || "unknown"})`;
      s.updatedAt = nowIso;
      dirty = true;
      const key = `${s.id}:${updatedMs}`;
      if (!NOTIFIED_STALLS.has(key)) {
        NOTIFIED_STALLS.add(key);
        sendOptionalPushAlert(
          `Brain v2 Session STALLED: ${s.project}`,
          `[${s.agentId}] ${s.blockerReason}`
        );
      }
    }
  }

  if (dirty) {
    sessData.updatedAt = nowIso;
    writeJson(sessPath, sessData);
  }
}

function extractQuickActions(text, status) {
  if (status !== "waiting_input" && status !== "blocked" && status !== "stalled") return [];
  const raw = String(text || "");
  const extracted = [];
  // Extract inline or multiline numbered/lettered choices (e.g. "1. Option A", "2) Option B")
  const choiceMatches = raw.matchAll(/(?:^|\n|\s)(?:[1-4][.)]|[A-D][.)])\s+([^\n.;!?]{3,64})/g);
  for (const m of choiceMatches) {
    const label = m[1].trim().replace(/\*\*|`/g, "");
    if (label && !extracted.includes(label)) extracted.push(label);
    if (extracted.length >= 4) break;
  }
  if (extracted.length >= 2) return extracted;
  if (/permission|tool_use|approv|bash|command/i.test(raw)) {
    return ["Approve & Proceed", "Skip this step", "Pause"];
  }
  return ["Proceed", "Submit", "Yes, continue", "Pause"];
}

function computeNeedsAttention(liveSessions, decisions, workers) {
  const alerts = [];
  const seen = new Set();
  const ALERT_STATUSES = new Set(["waiting_input", "blocked", "stalled"]);

  const activeClaudeProjects = new Set(
    (workers || [])
      .filter((w) => w.cliRunner === "claude")
      .map((w) => String(w.project || "").toLowerCase())
  );

  for (const s of liveSessions?.sessions || []) {
    if (!ALERT_STATUSES.has(s.status)) continue;
    if (s.status === "stalled" && isIdleSession(s)) continue;
    // Normal completed Antigravity chat replies should not trigger the red NEEDS ATTENTION banner.
    if (s.status === "waiting_input" && String(s.agentId || "").toLowerCase() === "antigravity") continue;
    if (String(s.id || "").startsWith("CC-") && activeClaudeProjects.has(String(s.project || "").toLowerCase())) continue;
    seen.add(s.id);
    const reason = s.blockerReason || s.currentTask || s.status;
    alerts.push({
      id: s.id,
      kind: "session",
      severity: s.status === "blocked" ? "high" : "medium",
      status: s.status,
      project: s.project || "Workspace",
      agentId: s.agentId || "agent",
      title: s.role || s.agentId || s.id,
      reason,
      quickActions: Array.isArray(s.quickActions) && s.quickActions.length ? s.quickActions : extractQuickActions(reason, s.status),
      updatedAt: s.updatedAt || "",
      hasWorkerLog: ACTIVE_WORKERS.has(s.id),
    });
  }

  for (const w of workers || []) {
    if ((w.status === "stalled" || w.status === "failed") && !seen.has(w.id)) {
      seen.add(w.id);
      alerts.push({
        id: w.id,
        kind: "worker",
        severity: w.status === "failed" ? "high" : "medium",
        status: w.status,
        project: w.project || "Workspace",
        agentId: w.cliRunner || "worker",
        title: w.personaName || w.id,
        reason: w.blockerReason || (w.status === "failed" ? `Exited with code ${w.exitCode}` : "Worker stalled"),
        updatedAt: w.startedAt || "",
        hasWorkerLog: true,
      });
    }
  }

  for (const d of decisions?.items || []) {
    if (d.status !== "pending") continue;
    alerts.push({
      id: d.id,
      kind: "decision",
      severity: "medium",
      status: "pending_decision",
      project: d.project || "brain-v2",
      agentId: "decision-gate",
      title: `${d.id}: ${d.title}`,
      reason: d.recommendation ? `Recommended: ${d.recommendation}` : "Awaiting founder approval",
      updatedAt: decisions.updatedAt || "",
      hasWorkerLog: false,
    });
  }

  return alerts;
}

const watchdogTimer = setInterval(runStallWatchdog, Math.min(15000, Math.max(150, Math.floor(STALL_THRESHOLD_MS / 2))));
watchdogTimer.unref();

const kernelSupervisor = createKernelSupervisor({
  brainRoot: BRAIN_ROOT,
  logActivity: (entry) => logActivity(entry),
  intervalMs: Math.max(500, Number(process.env.BRAIN_KERNEL_POLL_MS || 60000)),
});

let telemetryCache = { ts: 0, data: null };

function logActivity(entry = {}) {
  const row = {
    ts: new Date().toISOString(),
    category: VALID_ACTIVITY_CATEGORY.has(entry.category) ? entry.category : "control-plane",
    action: String(entry.action || "event").slice(0, 80),
    project: String(entry.project || "Brain v2").slice(0, 80),
    agent: String(entry.agent || "system").slice(0, 60),
    status: String(entry.status || "ok").slice(0, 30),
    summary: String(entry.summary || "").slice(0, 260),
    lesson: entry.lesson ? String(entry.lesson).slice(0, 220) : null,
  };
  if (entry.input_tokens != null || entry.output_tokens != null || entry.cost_usd != null) {
    row.input_tokens = Math.max(0, Math.round(Number(entry.input_tokens) || 0));
    row.output_tokens = Math.max(0, Math.round(Number(entry.output_tokens) || 0));
    row.cost_usd = Number((Number(entry.cost_usd) || 0).toFixed(6));
    row.token_measured = Boolean(entry.token_measured);
  }
  try {
    fs.mkdirSync(OPS_DIR, { recursive: true });
    fs.appendFileSync(ACTIVITY_LOG_PATH, JSON.stringify(row) + "\n", "utf8");
    appendAuditTrail(row);
  } catch {}
  return row;
}

function getLastAuditHash() {
  const raw = readText(AUDIT_TRAIL_PATH).trim();
  if (!raw) return "GENESIS";
  const lines = raw.split(/\r?\n/).filter(Boolean);
  if (!lines.length) return "GENESIS";
  try {
    return JSON.parse(lines[lines.length - 1]).entryHash || "GENESIS";
  } catch {
    return "GENESIS";
  }
}

function appendAuditTrail(eventRow) {
  try {
    fs.mkdirSync(OPS_DIR, { recursive: true });
    const prevHash = getLastAuditHash();
    const record = {
      ts: eventRow.ts || new Date().toISOString(),
      category: eventRow.category || "control-plane",
      action: eventRow.action || "event",
      project: eventRow.project || "Brain v2",
      agent: eventRow.agent || "system",
      status: eventRow.status || "ok",
      summary: eventRow.summary || "",
      prevHash,
    };
    const entryHash = crypto.createHash("sha256").update(JSON.stringify(record), "utf8").digest("hex");
    fs.appendFileSync(AUDIT_TRAIL_PATH, JSON.stringify({ ...record, entryHash }) + "\n", "utf8");
  } catch {}
}

function verifyAuditTrail() {
  const raw = readText(AUDIT_TRAIL_PATH).trim();
  if (!raw) return { ok: true, count: 0, headHash: "GENESIS", tamperedAt: null };
  const lines = raw.split(/\r?\n/).filter(Boolean);
  let expectedPrev = "GENESIS";
  for (let i = 0; i < lines.length; i++) {
    let parsed;
    try {
      parsed = JSON.parse(lines[i]);
    } catch {
      return { ok: false, count: lines.length, headHash: expectedPrev, tamperedAt: i, reason: "Invalid JSON line" };
    }
    const { entryHash, ...record } = parsed;
    if (record.prevHash !== expectedPrev) {
      return { ok: false, count: lines.length, headHash: expectedPrev, tamperedAt: i, reason: "Broken prevHash chain" };
    }
    const recomputed = crypto.createHash("sha256").update(JSON.stringify(record), "utf8").digest("hex");
    if (recomputed !== entryHash) {
      return { ok: false, count: lines.length, headHash: expectedPrev, tamperedAt: i, reason: "entryHash mismatch (tampered record)" };
    }
    expectedPrev = entryHash;
  }
  return { ok: true, count: lines.length, headHash: expectedPrev, tamperedAt: null };
}

function readRecentActivity({ category = "", limit = 30 } = {}) {
  const cap = Math.max(1, Math.min(200, Number(limit) || 30));
  const raw = readText(ACTIVITY_LOG_PATH);
  if (!raw) return [];
  const lines = raw.split(/\r?\n/).filter(Boolean);
  const out = [];
  for (let i = lines.length - 1; i >= 0 && out.length < cap; i--) {
    try {
      const row = JSON.parse(lines[i]);
      if (category && row.category !== category) continue;
      out.push(row);
    } catch {}
  }
  return out;
}

// Zero-token, non-blocking (<1ms) Founder interaction telemetry (strictly local & gitignored)
function logTelemetry(event, meta = {}) {
  const now = new Date();
  const row = {
    ts: now.toISOString(),
    hour: now.getHours(),
    event,
    ...meta,
  };
  fs.appendFile(TELEMETRY_PATH, JSON.stringify(row) + "\n", "utf8", () => {});
  const cat = event.startsWith("arena_")
    ? "arena"
    : event.startsWith("mission_")
    ? "worker"
    : event.startsWith("decision_")
    ? "decision"
    : "control-plane";
  logActivity({
    category: cat,
    action: event,
    project: meta.project || "Brain v2",
    agent: meta.agentId || meta.targetId || meta.winnerModel || meta.source || "founder",
    status: "ok",
    summary: JSON.stringify(meta).slice(0, 200),
  });
}

function computeFounderProfile() {
  const raw = readText(TELEMETRY_PATH);
  const lines = raw.split(/\r?\n/).filter(Boolean);
  const hourCounts = new Array(24).fill(0);
  const eventCounts = {};
  let recApproved = 0;
  let totalDecisions = 0;
  let broadcasts = 0;
  let targeted = 0;
  let conserveClicks = 0;

  for (const line of lines) {
    try {
      const e = JSON.parse(line);
      if (typeof e.hour === "number" && e.hour >= 0 && e.hour < 24) hourCounts[e.hour]++;
      eventCounts[e.event] = (eventCounts[e.event] || 0) + 1;
      if (e.event === "decision_resolved") {
        totalDecisions++;
        if (e.pickedRecommended) recApproved++;
      }
      if (e.event === "broadcast_sent") broadcasts++;
      if (e.event === "directive_sent") targeted++;
      if (e.event === "quota_change" && e.quotaState !== "green") conserveClicks++;
    } catch {}
  }

  let peakHour = null;
  let peakVal = 0;
  hourCounts.forEach((v, h) => {
    if (v > peakVal) {
      peakVal = v;
      peakHour = h;
    }
  });

  const peakHourLabel =
    peakHour === null
      ? "Collecting signals..."
      : `${String(peakHour).padStart(2, "0")}:00–${String((peakHour + 1) % 24).padStart(2, "0")}:00 (${peakVal} actions)`;

  const decisionStyle =
    totalDecisions === 0
      ? "Calibrating (0 decisions logged)"
      : recApproved / totalDecisions >= 0.7
      ? `High-Trust Delegator (${Math.round((recApproved / totalDecisions) * 100)}% accepted recommendations)`
      : `Independent Reviewer (${Math.round((recApproved / totalDecisions) * 100)}% accepted recommendations)`;

  const controlStyle =
    broadcasts + targeted === 0
      ? "Autonomous Flow (0 interventions yet)"
      : broadcasts >= targeted
      ? `Strategic Broadcaster (${broadcasts} broadcasts vs ${targeted} targeted)`
      : `Surgical Director (${targeted} targeted vs ${broadcasts} broadcasts)`;

  const archetype =
    peakHour !== null && (peakHour >= 22 || peakHour <= 4)
      ? "Night-Owl Systems Architect (Deep-Focus Flow)"
      : lines.length >= 5
      ? "Disciplined Control-Plane Operator"
      : "Baseline Building (Interact with Action Center to calibrate)";

  return {
    totalEvents: lines.length,
    peakHourLabel,
    decisionStyle,
    controlStyle,
    quotaDiscipline: `${conserveClicks} proactive conserve/red shift(s)`,
    archetype,
    eventCounts,
  };
}

function getMissionWorkersSnapshot() {
  return Array.from(ACTIVE_WORKERS.values())
    .map((w) => ({
      id: w.id,
      pid: w.pid,
      personaId: w.personaId,
      personaName: w.personaName,
      cliRunner: w.cliRunner,
      readonly: Boolean(w.readonly),
      project: w.project,
      branch: w.branch || null,
      worktreePath: w.worktreePath || null,
      goal: w.goal || "",
      lastSnippet: w.lastSnippet || "",
      finalAnswer: w.finalAnswer || "",
      usage: w.usage || null,
      portBase: w.portBase || null,
      portRange: w.portRange || null,
      fsWarning: w.fsWarning || null,
      blockerReason: w.blockerReason || null,
      status: w.status,
      startedAt: w.startedAt,
      exitCode: w.exitCode,
    }))
    .slice(-12)
    .reverse();
}

function getAllowedReadDirs() {
  const policy = loadEnterprisePolicy();
  const candidates = [
    OPS_DIR,
    resolveComponent("shared-components", { envVar: "BRAIN_SHARED_COMPONENTS_DIR", brainRoot: BRAIN_ROOT }),
    ...(Array.isArray(policy?.allowedReadDirs) ? policy.allowedReadDirs.map((d) => expandHome(String(d))) : []),
  ];
  const seen = new Set();
  const out = [];
  for (const dir of candidates) {
    if (!dir) continue;
    const resolved = path.resolve(dir);
    const key = resolved.toLowerCase();
    if (seen.has(key)) continue;
    if (fs.existsSync(resolved)) {
      seen.add(key);
      out.push(resolved);
    }
  }
  return out;
}

let cachedCodexBin = undefined;
function resolveCodexExecutable() {
  if (cachedCodexBin !== undefined) return cachedCodexBin;
  if (process.platform === "win32") {
    try {
      const out = execFileSync(
        "powershell",
        ["-NoProfile", "-Command", "$p=(Get-AppxPackage OpenAI.Codex -ErrorAction SilentlyContinue | Select-Object -First 1).InstallLocation; if($p){$r=Join-Path $p 'app\\resources\\codex.exe'; if(Test-Path $r){$r} else {Get-ChildItem -Path $p -Filter codex.exe -Recurse -ErrorAction SilentlyContinue | Sort-Object Length -Descending | Select-Object -First 1 -ExpandProperty FullName}}"],
        { encoding: "utf8", timeout: 3000, windowsHide: true }
      ).trim();
      if (out && fs.existsSync(out)) {
        cachedCodexBin = { cmd: out, shell: false };
        return cachedCodexBin;
      }
    } catch {}
    try {
      const found = execFileSync("where.exe", ["codex.exe"], { encoding: "utf8", timeout: 2000, windowsHide: true })
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((p) => p && fs.existsSync(p));
      if (found) {
        cachedCodexBin = { cmd: found, shell: false };
        return cachedCodexBin;
      }
    } catch {}
    // Fail closed: never invoke codex.cmd with shell:true (prevents cmd.exe metachar injection).
    cachedCodexBin = { cmd: null, shell: false };
    return cachedCodexBin;
  }
  cachedCodexBin = { cmd: "codex", shell: false };
  return cachedCodexBin;
}

const RUNNER_TOKEN_RATES_PER_M = {
  opencode: { input: 0, output: 0, cacheRead: 0 },
  ollama: { input: 0, output: 0, cacheRead: 0 },
  "mock-echo": { input: 0, output: 0, cacheRead: 0 },
  codex: { input: 2.5, output: 10.0, cacheRead: 0.625 },
  claude: { input: 3.0, output: 15.0, cacheRead: 0.3 },
};

function stripAnsiCodes(text) {
  return String(text || "").replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

function extractReadableSnippetFromLine(line) {
  const trimmed = String(line || "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const ev = JSON.parse(trimmed);
      if (ev.type === "text" && ev.part?.text) return String(ev.part.text).trim().split(/\r?\n/).pop() || "";
      if (ev.type === "tool_use" && ev.part?.tool) return `Tool: ${ev.part.tool}`;
      if (ev.type === "step_finish" && ev.part?.tokens) {
        const t = ev.part.tokens;
        return `Step done (${t.input || 0} in / ${t.output || 0} out)`;
      }
      if (ev.type === "item.started" && ev.item?.type === "command_execution" && ev.item?.command) {
        return `Run: ${String(ev.item.command).slice(0, 120)}`;
      }
      if (ev.type === "item.completed" && ev.item?.type === "agent_message" && ev.item?.text) {
        return String(ev.item.text).trim().split(/\r?\n/).pop() || "";
      }
      if (ev.type === "turn.completed" && ev.usage) {
        return `Turn done (${ev.usage.input_tokens || 0} in / ${ev.usage.output_tokens || 0} out)`;
      }
      if (ev.type === "result" && typeof ev.result === "string") {
        return ev.result.trim().split(/\r?\n/).pop() || "";
      }
      if (ev.type === "message" && ev.role === "assistant" && typeof ev.content === "string") {
        return ev.content.trim().split(/\r?\n/).pop() || "";
      }
      return "";
    } catch {}
  }
  return stripAnsiCodes(trimmed);
}

function extractWorkerTelemetryAndAnswer(rawLog, cliRunner = "") {
  const cleanRaw = stripAnsiCodes(rawLog || "");
  const lines = cleanRaw.split(/\r?\n/);
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let costUsd = 0;
  let hasExplicitCost = false;
  let measured = false;
  const jsonTexts = [];
  let geminiText = "";

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) continue;
    let ev;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!ev || typeof ev !== "object") continue;

    // OpenCode --format json
    if (ev.type === "text" && typeof ev.part?.text === "string" && ev.part.text.trim()) {
      jsonTexts.push(ev.part.text.trim());
    }
    if (ev.type === "step_finish" && ev.part?.tokens) {
      inputTokens += Number(ev.part.tokens.input || 0);
      outputTokens += Number(ev.part.tokens.output || 0) + Number(ev.part.tokens.reasoning || 0);
      cacheReadTokens += Number(ev.part.tokens.cache?.read || 0);
      if (ev.part.cost != null && Number.isFinite(Number(ev.part.cost))) {
        costUsd += Number(ev.part.cost);
        hasExplicitCost = true;
      }
      measured = true;
    }

    // Codex exec --json
    if (ev.type === "item.completed" && ev.item?.type === "agent_message" && typeof ev.item?.text === "string" && ev.item.text.trim()) {
      jsonTexts.push(ev.item.text.trim());
    }
    if (ev.type === "turn.completed" && ev.usage) {
      inputTokens += Number(ev.usage.input_tokens || 0);
      outputTokens += Number(ev.usage.output_tokens || 0);
      cacheReadTokens += Number(ev.usage.cached_input_tokens || 0);
      measured = true;
    }

    // Gemini -o stream-json: assistant deltas, then one result event with stats
    if (ev.type === "message" && ev.role === "assistant" && typeof ev.content === "string") {
      geminiText += ev.content;
    }
    if (ev.type === "result" && ev.stats && !ev.usage) {
      inputTokens += Number(ev.stats.input_tokens || 0);
      outputTokens += Number(ev.stats.output_tokens || 0);
      cacheReadTokens += Number(ev.stats.cached || 0);
      measured = true;
      if (geminiText.trim()) jsonTexts.push(geminiText.trim());
      geminiText = "";
    }

    // Claude --output-format json
    if ((ev.type === "result" || ev.result != null) && ev.usage) {
      inputTokens += Number(ev.usage.input_tokens || 0);
      outputTokens += Number(ev.usage.output_tokens || 0);
      cacheReadTokens += Number(ev.usage.cache_read_input_tokens || 0);
      if (ev.total_cost_usd != null || ev.cost_usd != null) {
        costUsd += Number(ev.total_cost_usd ?? ev.cost_usd ?? 0);
        hasExplicitCost = true;
      }
      measured = true;
      if (typeof ev.result === "string" && ev.result.trim()) {
        jsonTexts.push(ev.result.trim());
      }
    }
  }

  // Fallback for plain Codex "tokens used\n12,345"
  if (!measured) {
    const m = cleanRaw.match(/tokens used\s*\r?\n\s*([0-9,]+)/i);
    if (m) {
      const total = Number(m[1].replace(/,/g, "")) || 0;
      if (total > 0) {
        inputTokens = total;
        measured = true;
      }
    }
  }

  if (measured && !hasExplicitCost) {
    const rate = RUNNER_TOKEN_RATES_PER_M[cliRunner] || { input: 0, output: 0, cacheRead: 0 };
    const billableInput = Math.max(0, inputTokens - cacheReadTokens);
    costUsd =
      (billableInput / 1_000_000) * rate.input +
      (cacheReadTokens / 1_000_000) * rate.cacheRead +
      (outputTokens / 1_000_000) * rate.output;
  }

  let finalAnswer = "";
  if (jsonTexts.length) {
    finalAnswer = jsonTexts[jsonTexts.length - 1];
  } else {
    // Plain-text extraction: strip Mizan header/footer and tool noise
    let body = cleanRaw;
    const headerEnd = body.indexOf("\n\n");
    if (body.startsWith("=== W-") && headerEnd !== -1) {
      body = body.slice(headerEnd + 2);
    }
    body = body.replace(/\r?\n=== (?:EXITED|SPAWN ERROR|CIRCUIT BREAKER)[\s\S]*$/m, "").trim();

    if (cliRunner === "opencode") {
      const turnMatches = [...body.matchAll(/^>\s+(?:build|plan|ask)\b[^\r\n]*$/gim)];
      if (turnMatches.length) {
        const last = turnMatches[turnMatches.length - 1];
        body = body.slice(last.index + last[0].length).trim();
      }
      body = body
        .split(/\r?\n/)
        .filter((l) => !/^(?:→\s*Read\b|\$\s+|✱\s*(?:Grep|Glob)\b)/.test(l.trim()))
        .join("\n")
        .trim();
    } else if (cliRunner === "codex") {
      const codexIdx = body.lastIndexOf("\ncodex\n");
      if (codexIdx !== -1) {
        body = body.slice(codexIdx + 7);
      }
      body = body.replace(/\r?\ntokens used\r?\n[0-9,]+\s*$/i, "").trim();
    }
    finalAnswer = body;
  }

  finalAnswer = String(finalAnswer || "").trim().slice(0, 4000);
  return {
    finalAnswer,
    usage: {
      input_tokens: Math.max(0, Math.round(inputTokens)),
      output_tokens: Math.max(0, Math.round(outputTokens)),
      cache_read_tokens: Math.max(0, Math.round(cacheReadTokens)),
      total_tokens: Math.max(0, Math.round(inputTokens + outputTokens)),
      cost_usd: Number(Math.max(0, costUsd).toFixed(6)),
      measured,
    },
  };
}

function buildCliCommand(cliRunner, promptText, cwd, opts = {}) {
  const isWin = process.platform === "win32";
  const allowEdits = Boolean(opts.isWorktree) && !Boolean(opts.readonly);
  const structured = Boolean(opts.structuredOutput);
  if (cliRunner === "opencode") {
    const args = structured ? ["run", "--format", "json"] : ["run"];
    return { cmd: isWin ? "opencode.cmd" : "opencode", args, cwd, shell: isWin, stdinPrompt: promptText, closeStdin: true, outputFormat: structured ? "json" : "text" };
  }
  if (cliRunner === "codex") {
    const cx = resolveCodexExecutable();
    if (!cx.cmd) return null;
    // Isolate headless Codex workers from broken external rmcp transports (prevents rmcp::transport fatal exit 1).
    const mcpIsolate = opts.enableMcp ? [] : ["-c", "mcp_servers={}"];
    const extra = allowEdits
      ? [...mcpIsolate, "-C", cwd, "-s", "workspace-write", "--skip-git-repo-check", ...(opts.extraDirs || []).flatMap((d) => ["--add-dir", d])] // run dir: RESULT.md
      : [...mcpIsolate, "-C", cwd, "-s", "read-only", "--skip-git-repo-check"];
    const args = structured ? ["exec", "--json", ...extra, promptText] : ["exec", ...extra, promptText];
    return { cmd: cx.cmd, args, cwd, shell: cx.shell, closeStdin: true, outputFormat: structured ? "json" : "text" };
  }
  if (cliRunner === "gemini") {
    // Prompt goes over stdin only (never argv): gemini.ps1 is a script launcher.
    // ponytail: auto_edit approves file edits but not shell; switch to yolo only behind a sandbox.
    const exe = opts.exe || (isWin ? "" : "gemini");
    if (!exe) return null;
    const args = [
      "-o", structured ? "stream-json" : "text",
      "--approval-mode", allowEdits ? "auto_edit" : "plan",
      ...(opts.extraDirs || []).flatMap((d) => ["--include-directories", d]),
    ];
    const ps1 = /\.ps1$/i.test(exe);
    return {
      cmd: ps1 ? "powershell" : exe,
      args: ps1 ? ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", exe, ...args] : args,
      cwd, shell: false, stdinPrompt: promptText, closeStdin: true, outputFormat: structured ? "json" : "text",
    };
  }
  if (cliRunner === "claude") {
    const addDirArgs = [];
    const dirs = new Set(getAllowedReadDirs());
    if (cwd && fs.existsSync(cwd)) dirs.add(path.resolve(cwd));
    for (const d of opts.extraDirs || []) dirs.add(path.resolve(d)); // mission run dir: BRIEF.md in, RESULT.md out
    for (const d of dirs) {
      addDirArgs.push("--add-dir", d);
    }
    const permArgs = allowEdits
      ? ["--permission-mode", "acceptEdits", "--allowedTools", "Read,Edit,Write,Glob,Grep,Bash"]
      : ["--allowedTools", "Read,Glob,Grep"];
    const fmtArgs = structured ? ["--output-format", "json"] : [];
    const modelArgs = opts.model && /^(haiku|sonnet|opus|claude-[a-z0-9._-]+)$/i.test(String(opts.model))
      ? ["--model", String(opts.model)]
      : [];
    const resumeArgs = opts.resumeSessionId && /^[a-zA-Z0-9_-]{6,80}$/.test(String(opts.resumeSessionId))
      ? ["--resume", String(opts.resumeSessionId)]
      : [];
    return { cmd: "claude", args: [...addDirArgs, ...permArgs, ...fmtArgs, ...modelArgs, ...resumeArgs, "-p", promptText], cwd, shell: false, closeStdin: true, outputFormat: structured ? "json" : "text" };
  }
  if (cliRunner === "ollama") {
    return { cmd: "ollama", args: ["run", "qwen2.5-coder:7b", promptText], cwd, shell: false, closeStdin: true, outputFormat: "text" };
  }
  if (cliRunner === "mock-echo" && process.env.BRAIN_AC_TEST_MOCK_ARENA === "1") {
    return {
      cmd: process.execPath,
      args: ["-e", `process.stdout.write("MOCK_REPLY: " + process.argv[1]);`, promptText],
      cwd,
      outputFormat: "text",
    };
  }
  return null;
}

function getArenaModels(fleetAgents = []) {
  const qMap = Object.fromEntries((fleetAgents || []).map((a) => [a.id, a.quotaState || "green"]));
  const models = [
    { id: "claude", label: "Claude Code", fleetId: "claude-code", tier: "Pro", quotaState: qMap["claude-code"] || "green" },
    { id: "codex", label: "Codex CLI", fleetId: "codex", tier: "Plus", quotaState: qMap["codex"] || "green" },
    { id: "opencode", label: "OpenCode ($0)", fleetId: "opencode", tier: "Free $0", quotaState: qMap["opencode"] || "green" },
    { id: "ollama", label: "Ollama Local ($0)", fleetId: "local", tier: "Local $0", quotaState: "green" },
  ];
  if (process.env.BRAIN_AC_TEST_MOCK_ARENA === "1") {
    models.push({ id: "mock-echo", label: "Mock Echo", fleetId: "local", tier: "Test", quotaState: "green" });
  }
  return models;
}

function emitArenaEvent(run, eventName, payload) {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of run.clients) {
    try {
      client.write(frame);
    } catch {
      run.clients.delete(client);
    }
  }
}

function persistArenaRun(run) {
  const hist = readJson(ARENA_HISTORY_PATH, { runs: [] });
  const summary = {
    id: run.id,
    prompt: run.prompt,
    project: run.project,
    createdAt: run.createdAt,
    models: Object.fromEntries(
      Object.entries(run.models).map(([k, v]) => [
        k,
        { status: v.status, latencyMs: v.latencyMs, text: (v.text || "").slice(0, 8000), error: v.error || null },
      ])
    ),
  };
  hist.runs = [summary, ...(hist.runs || []).filter((r) => r.id !== run.id)].slice(0, 20);
  hist.updatedAt = new Date().toISOString();
  writeJson(ARENA_HISTORY_PATH, hist);
}

function updateLiveSession(sessionObj) {
  const sessPath = path.join(OPS_DIR, "LIVE-SESSIONS.json");
  const data = readJson(sessPath, { sessions: [] });
  const list = (data.sessions || []).filter((s) => s.id !== sessionObj.id);
  list.unshift(sessionObj);
  data.sessions = list.slice(0, 20);
  data.updatedAt = new Date().toISOString();
  writeJson(sessPath, data);
}

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(obj, null, 2) + "\n", "utf8");
}

// Portfolio: curated cards from ops/PORTFOLIO.json plus live git/HANDOFF facts per path.
// ponytail: computed per request (~1 s for ~12 repos); add a 30 s cache if the page gets polled harder.
async function repoFacts(dir) {
  const out = { exists: fs.existsSync(dir) };
  if (!out.exists) return out;
  try { out.handoffAt = fs.statSync(path.join(dir, "HANDOFF.md")).mtime.toISOString(); } catch {}
  const git = (...args) => new Promise((resolve) =>
    execFile("git", ["-C", dir, ...args], { timeout: 8000, windowsHide: true }, (err, stdout) => resolve(err ? null : stdout.trim())));
  const [branch, status, log] = await Promise.all([
    git("branch", "--show-current"),
    git("status", "--porcelain"),
    git("log", "-1", "--format=%cI%x09%s"),
  ]);
  if (log !== null) {
    out.branch = branch || "";
    out.dirty = status ? status.split("\n").filter(Boolean).length : 0;
    const [at, ...subject] = log.split("\t");
    out.lastCommitAt = at;
    out.lastCommit = subject.join("\t").slice(0, 120);
  }
  return out;
}

async function getPortfolio() {
  const pf = readJson(path.join(OPS_DIR, "PORTFOLIO.json"), { projects: [] });
  const paths = [...new Set(pf.projects.map((p) => p.path))];
  const facts = Object.fromEntries(await Promise.all(paths.map(async (p) => [p, await repoFacts(p)])));
  for (const p of pf.projects) p.live = facts[p.path];
  pf.generatedAt = new Date().toISOString();
  return pf;
}

function readText(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

function countSkillFolders(dirPath) {
  try {
    if (!dirPath || !fs.existsSync(dirPath)) return { exists: false, count: 0 };
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    let count = 0;
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith(".")) count++;
    }
    return { exists: true, count };
  } catch {
    return { exists: false, count: 0 };
  }
}

function getFileSize(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return { exists: false, bytes: 0 };
    return { exists: true, bytes: fs.statSync(filePath).size };
  } catch {
    return { exists: false, bytes: 0 };
  }
}

function getHandoffInfo(projectPath) {
  try {
    if (!projectPath) return { exists: false, ageHours: null };
    const p = path.join(projectPath, "HANDOFF.md");
    if (!fs.existsSync(p)) return { exists: false, ageHours: null };
    const stat = fs.statSync(p);
    const ageHours = Math.max(0, Math.round((Date.now() - stat.mtimeMs) / 3600000));
    return { exists: true, ageHours };
  } catch {
    return { exists: false, ageHours: null };
  }
}

function parseActiveProjects(md) {
  const rows = [];
  for (const line of md.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    const cols = trimmed.split("|").map((s) => s.trim()).filter(Boolean);
    if (cols.length < 3) continue;
    if (cols[0].toLowerCase() === "project" || cols[0].startsWith("---")) continue;
    const projPath = (cols[1] || "").replace(/^`|`$/g, "");
    rows.push({
      project: cols[0],
      path: projPath,
      stack: cols[2] || "",
      notes: cols[3] || "",
      handoff: getHandoffInfo(projPath),
      agentsLint: lintAgentsFile(projPath),
      fsWarning: detectFsHazard(projPath),
    });
  }
  return rows;
}

function computeLiveTelemetry(fleet) {
  const now = Date.now();
  if (telemetryCache.data && now - telemetryCache.ts < 5000) {
    return telemetryCache.data;
  }

  const agentsMetrics = {};
  for (const agent of fleet.agents || []) {
    const entry = getFileSize(expandHome(agent.entryFile));
    const skills = countSkillFolders(expandHome(agent.skillsDir));
    const estimatedPrefixTokens = Math.round(entry.bytes / 4) + skills.count * 40;
    agentsMetrics[agent.id] = {
      entryExists: entry.exists,
      entryBytes: entry.bytes,
      skillsDirExists: skills.exists,
      skillCount: skills.count,
      estimatedPrefixTokens,
      overBudget: estimatedPrefixTokens > (fleet.prefixTargetTokens || 15000),
    };
  }

  const lessonsMd = readText(path.join(BRAIN_ROOT, "LESSONS.md"));
  const activeLessons = lessonsMd
    .split(/\r?\n/)
    .filter((l) => l.trim().startsWith("- [")).length;

  const pendingRaw = readText(path.join(BRAIN_ROOT, "LESSONS-PENDING.jsonl"));
  const pendingLessons = pendingRaw
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0).length;

  const projects = parseActiveProjects(readText(path.join(BRAIN_ROOT, "active-projects.md")));

  const data = {
    agentsMetrics,
    brain: {
      root: BRAIN_ROOT,
      activeLessons,
      maxLessons: 40,
      pendingLessons,
      projectCount: projects.length,
    },
    projects,
  };
  telemetryCache = { ts: now, data };
  return data;
}

function buildHierarchy(projects, sessions, directives, fleetAgents) {
  const agentMap = Object.fromEntries((fleetAgents || []).map((a) => [a.id, a]));
  const unreadByProject = {};
  for (const d of directives.items || []) {
    if (d.status !== "unread") continue;
    const key = d.project || "ALL";
    unreadByProject[key] = (unreadByProject[key] || 0) + 1;
  }

  const matchedProjectKeys = new Set();
  const nodes = (projects || []).map((pr) => {
    const prKey = pr.project.toLowerCase();
    const prPathNorm = pr.path ? path.resolve(pr.path).toLowerCase() : "";
    const projSessions = (sessions.sessions || [])
      .filter((s) => {
        const sProj = String(s.project || "").toLowerCase();
        const sRoot = s.gitRoot ? path.resolve(s.gitRoot).toLowerCase() : s.cwd ? path.resolve(s.cwd).toLowerCase() : "";
        const hit = sProj === prKey || (prPathNorm && sRoot && (sRoot === prPathNorm || sRoot.startsWith(prPathNorm + path.sep)));
        if (hit) matchedProjectKeys.add(s.id);
        return hit;
      })
      .map((s) => ({
        ...s,
        agentName: agentMap[s.agentId]?.name || s.agentId,
        quotaState: agentMap[s.agentId]?.quotaState || "green",
      }));
    return {
      project: pr.project,
      path: pr.path,
      stack: pr.stack,
      handoff: pr.handoff,
      activeCount: projSessions.filter((s) => s.status === "running").length,
      unreadDirectives: unreadByProject[pr.project] || 0,
      sessions: projSessions,
    };
  });

  // Auto-group any live sessions whose gitRoot/cwd is not manually listed in active-projects.md
  const adHocGroups = new Map();
  for (const s of sessions.sessions || []) {
    if (matchedProjectKeys.has(s.id)) continue;
    const groupPath = s.gitRoot || s.cwd || "";
    const groupName = s.project || (groupPath ? path.basename(groupPath) : "Unassigned");
    const key = (groupPath || groupName).toLowerCase();
    if (!adHocGroups.has(key)) {
      adHocGroups.set(key, {
        project: groupName,
        path: groupPath,
        stack: "Auto-discovered",
        handoff: null,
        autoDiscovered: true,
        activeCount: 0,
        unreadDirectives: unreadByProject[groupName] || 0,
        sessions: [],
      });
    }
    const g = adHocGroups.get(key);
    const enriched = {
      ...s,
      agentName: agentMap[s.agentId]?.name || s.agentId,
      quotaState: agentMap[s.agentId]?.quotaState || "green",
    };
    g.sessions.push(enriched);
    if (enriched.status === "running") g.activeCount += 1;
  }
  nodes.push(...adHocGroups.values());

  // Sort active projects first
  nodes.sort((a, b) => b.activeCount - a.activeCount || b.sessions.length - a.sessions.length);
  return nodes;
}

function writeBroadcastMarkdown(broadcast) {
  const filePath = path.join(OPS_DIR, "BROADCAST.md");
  if (!broadcast) {
    fs.writeFileSync(filePath, "# Active Fleet Broadcast\n\n_No active broadcast._\n", "utf8");
    return;
  }
  const md = [
    "# Active Fleet Broadcast",
    "",
    `- **Priority:** \`${(broadcast.priority || "normal").toUpperCase()}\``,
    `- **Sent At:** \`${broadcast.createdAt}\``,
    `- **Directive:** ${broadcast.message}`,
    "",
    "> All 5 agents (Antigravity, Claude Code, Codex, OpenCode, Cursor) MUST honor this broadcast until cleared in Action Center.",
    "",
  ].join("\n");
  fs.writeFileSync(filePath, md, "utf8");
}

function listLayoutPlugins() {
  const dir = path.join(__dirname, "plugins");
  if (!fs.existsSync(dir)) return [];
  const out = [];
  try {
    for (const f of fs.readdirSync(dir).filter((x) => /^[a-z0-9_-]+\.js$/i.test(x)).sort()) {
      const head = readText(path.join(dir, f)).slice(0, 600);
      const idMatch = head.match(/@id\s+([a-z0-9_-]+)/i);
      const nameMatch = head.match(/@name\s+([^\r\n]+)/i);
      const id = idMatch ? idMatch[1].trim() : f.replace(/\.js$/i, "");
      const name = nameMatch ? nameMatch[1].trim() : id;
      out.push({ id, name, file: f, url: `/plugins/${f}` });
    }
  } catch {}
  return out;
}

function getFeedsConfig() {
  const feedsPath = path.join(OPS_DIR, "FEEDS.json");
  const cfg = readJson(feedsPath, null);
  const localStarter = path.join(BRAIN_ROOT, "feed", "lessons");
  const defaultFeeds = fs.existsSync(localStarter)
    ? [{ id: "mizan-starter", name: "Mizan Official Signed Feed (Local)", source: localStarter, enabled: true }]
    : [];
  const feeds = Array.isArray(cfg?.feeds) && cfg.feeds.length ? cfg.feeds : defaultFeeds;
  const commDir = path.join(BRAIN_ROOT, "knowledge", "community");
  let communityFiles = [];
  try {
    if (fs.existsSync(commDir)) {
      communityFiles = fs.readdirSync(commDir).filter((f) => f.toLowerCase().endsWith(".md")).sort();
    }
  } catch {}
  return { feeds, communityFiles };
}

function getKaizenCandidates(limit = 10) {
  const out = [];
  const pendingRaw = readText(path.join(BRAIN_ROOT, "LESSONS-PENDING.jsonl"));
  for (const line of pendingRaw.split(/\r?\n/).filter(Boolean)) {
    try {
      const row = JSON.parse(line);
      const ruleText = typeof row.rule === "string" ? row.rule.trim() : "";
      const tagMatch = ruleText.match(/^\[([a-z0-9-]+)\]\s+(.+)$/i);
      const parsedTag = tagMatch ? tagMatch[1].toLowerCase() : null;
      const cleanRule = tagMatch ? tagMatch[2] : ruleText;
      const scopeTag = typeof row.scope === "string" && row.scope.startsWith("stack:") ? row.scope.slice(6) : null;
      out.push({
        source: row.source || "lessons-pending",
        scope: row.scope || "global",
        evidence: row.evidence || "",
        rule: ruleText || row.summary || row.root_cause_summary || row.lesson || String(row.text || ""),
        domain_tag: row.tag || row.domain_tag || parsedTag || scopeTag || "general",
        root_cause_summary: cleanRule || row.summary || row.root_cause_summary || row.lesson || String(row.text || ""),
        mitigation_steps: Array.isArray(row.mitigation_steps)
          ? row.mitigation_steps
          : [row.fix || cleanRule || row.lesson || "Apply verified fix"],
        ts: row.ts || "",
      });
    } catch {}
  }
  const act = readRecentActivity({ limit: 50 });
  for (const a of act) {
    if (!a.lesson) continue;
    out.push({
      source: "activity-log",
      domain_tag: a.category || "general",
      root_cause_summary: a.summary || a.action || "Observed incident",
      mitigation_steps: [a.lesson],
      ts: a.ts || "",
    });
  }
  return out.slice(0, limit);
}

function computeLocalRoi(live) {
  const BASELINE_PREFIX = 50644;
  const metrics = Object.values(live?.agentsMetrics || {});
  const avgPrefix = metrics.length
    ? Math.round(metrics.reduce((s, m) => s + (m.estimatedPrefixTokens || 0), 0) / metrics.length)
    : 0;
  const prefixSavedPerTurn = metrics.length ? Math.max(0, BASELINE_PREFIX - avgPrefix) : 0;
  const recent = readRecentActivity({ limit: 200 });
  let breakerTrips = 0;
  let diffVerifications = 0;
  let worktreeMerges = 0;
  let measuredRuns = 0;
  let measuredInputTokens = 0;
  let measuredOutputTokens = 0;
  let measuredCostUsd = 0;
  const measuredByAgent = {};
  for (const r of recent) {
    if (r.action === "circuit_breaker_tripped") breakerTrips++;
    if (r.action === "fresh_diff_verify") diffVerifications++;
    if (r.action === "worktree_merged") worktreeMerges++;
    if (r.token_measured === true || (typeof r.input_tokens === "number" && (r.input_tokens > 0 || r.output_tokens > 0))) {
      const inTok = Math.max(0, Number(r.input_tokens) || 0);
      const outTok = Math.max(0, Number(r.output_tokens) || 0);
      const cost = Math.max(0, Number(r.cost_usd) || 0);
      measuredRuns++;
      measuredInputTokens += inTok;
      measuredOutputTokens += outTok;
      measuredCostUsd += cost;
      const ag = String(r.agent || "unknown");
      if (!measuredByAgent[ag]) measuredByAgent[ag] = { runs: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0 };
      measuredByAgent[ag].runs++;
      measuredByAgent[ag].input_tokens += inTok;
      measuredByAgent[ag].output_tokens += outTok;
      measuredByAgent[ag].cost_usd = Number((measuredByAgent[ag].cost_usd + cost).toFixed(6));
    }
  }
  const receipts = Object.values(readJson(VERIFICATION_RECEIPTS_PATH, { receipts: {} }).receipts || {});
  return {
    avgPrefixTokens: avgPrefix,
    baselinePrefixTokens: BASELINE_PREFIX,
    prefixSavedPerTurn,
    prefixReductionPct: metrics.length ? Math.round((prefixSavedPerTurn / BASELINE_PREFIX) * 100) : 0,
    breakerTrips,
    diffVerifications,
    worktreeMerges,
    stampedReceipts: receipts.length,
    measuredRuns,
    measuredInputTokens,
    measuredOutputTokens,
    measuredCostUsd: Number(measuredCostUsd.toFixed(6)),
    measuredByAgent,
    zeroTelemetry: true,
  };
}

function loadEnterprisePolicy() {
  const p = readJson(path.join(OPS_DIR, "POLICY.json"), null);
  if (!p || typeof p !== "object") return null;
  return {
    loaded: true,
    disableRemoteMcp: Boolean(p.disableRemoteMcp),
    requireTrustedKeysForFeeds: Boolean(p.requireTrustedKeysForFeeds),
    trustedKeyIds: Array.isArray(p.trustedKeyIds) ? p.trustedKeyIds.map(String).filter(Boolean) : [],
    maxConcurrentWorkers: Number.isFinite(Number(p.maxConcurrentWorkers))
      ? Math.max(1, Math.min(10, Number(p.maxConcurrentWorkers)))
      : 3,
  };
}

let cachedQuotaMeter = null;
let cachedQuotaMeterAt = 0;
let quotaMeterBusy = false;
function refreshQuotaMeter() {
  if (quotaMeterBusy) return;
  quotaMeterBusy = true;
  try {
    const w = new Worker(new URL("../ops/quota-meter-worker.mjs", import.meta.url), { workerData: { brainRoot: BRAIN_ROOT } });
    w.once("message", (m) => { if (m?.ok) { cachedQuotaMeter = m.report; cachedQuotaMeterAt = Date.now(); } });
    w.once("error", () => {});
    w.once("exit", () => { quotaMeterBusy = false; });
  } catch { quotaMeterBusy = false; }
}
// Stale-while-revalidate: never block a request on the transcript scan; first call returns an empty meter.
function getCachedQuotaMeter() {
  if (!cachedQuotaMeter || Date.now() - cachedQuotaMeterAt > 60_000) refreshQuotaMeter();
  return cachedQuotaMeter || { zeroTokens: true, agents: {}, warming: true };
}

let fullStateCache = { ts: 0, sig: "", data: null };
const FULL_STATE_CACHE_TTL_MS = 1500;
function invalidateStateCache() {
  fullStateCache = { ts: 0, sig: "", data: null };
}
function computeOpsMtimeSig() {
  const probe = (p) => {
    try { const s = fs.statSync(p); return `${s.mtimeMs}:${s.size}`; } catch { return "0"; }
  };
  return [
    probe(OPS_DIR),
    probe(ACTIVITY_LOG_PATH),
    probe(path.join(BRAIN_ROOT, "LESSONS-PENDING.jsonl")),
    probe(path.join(BRAIN_ROOT, "LESSONS.md")),
    probe(path.join(BRAIN_ROOT, "active-projects.md")),
    probe(path.join(OPS_DIR, "DECISION-QUEUE.json")),
    probe(path.join(OPS_DIR, "DIRECTIVES.json")),
    probe(path.join(OPS_DIR, "LIVE-SESSIONS.json")),
    probe(path.join(OPS_DIR, "EXECUTION-BOARD.json")),
    probe(path.join(OPS_DIR, "FLEET-STATUS.json")),
    probe(UI_FEATURES_PATH),
    String(ACTIVE_WORKERS.size),
  ].join("|");
}

function buildDemoSafeState(raw) {
  const nowIso = new Date().toISOString();
  const demoProjects = [
    {
      project: "Acme SaaS Starter",
      path: "~/workspace/acme-saas",
      stack: "Next.js 16 · Node 24 · Postgres",
      notes: "Clean OSS Demo Workspace",
      board: {
        project: "Acme SaaS Starter",
        phases: [{
          id: "demo-p1",
          title: "Phase 1: Core API & Auth",
          tasks: [
            { id: "t1", title: "Ship OAuth + RBAC smoke tests", status: "done" },
            { id: "t2", title: "Add rate-limited billing webhook", status: "in_progress" },
          ],
        }],
      },
    },
    {
      project: "Open-Source API Kit",
      path: "~/workspace/oss-api-kit",
      stack: "TypeScript · SQLite · Playwright",
      notes: "Public Demo Repository",
      board: {
        project: "Open-Source API Kit",
        phases: [{
          id: "demo-p2",
          title: "Release v1.0 Checklist",
          tasks: [
            { id: "t3", title: "Verify zero-dep CLI installer", status: "done" },
          ],
        }],
      },
    },
  ];
  return {
    serverTime: nowIso,
    demoSafeMode: true,
    needsAttention: [],
    arenaModels: raw.arenaModels || [],
    arenaHistory: [],
    recentActivity: [
      { ts: nowIso, category: "system", project: "Acme SaaS Starter", summary: "Demo workspace verified (64/64 QA checks PASS)" },
    ],
    brain: { projectCount: demoProjects.length, lessonCount: 14, healthy: true },
    projects: demoProjects,
    healthSnapshot: { ok: true, mode: "public-demo" },
    modelRegistry: raw.modelRegistry || null,
    personas: { maxConcurrentWorkers: 3, personas: [] },
    founderProfile: null,
    missionWorkers: [],
    liveSessions: {
      sessions: [
        {
          id: "DEMO-AGY",
          project: "Acme SaaS Starter",
          agentId: "antigravity",
          role: "Lead Coordinator (Demo)",
          status: "running",
          currentTask: "Verifying Phase 1 integration tests (64/64 PASS)",
          branch: "demo",
          updatedAt: nowIso,
        },
      ],
    },
    directives: { items: [], broadcast: null },
    decisions: { items: [] },
    fleet: {
      agents: [
        { id: "antigravity", name: "Antigravity", quotaState: "green", role: "Lead Coordinator" },
        { id: "claude-code", name: "Claude Code", quotaState: "green", role: "Multi-File Builder" },
        { id: "codex", name: "Codex", quotaState: "green", role: "Independent Reviewer" },
      ],
    },
    layoutPlugins: raw.layoutPlugins || [],
    uiChannel: {
      branch: "public",
      hasSuperView: raw.uiChannel?.hasSuperView || false,
      defaultChannel: "public-demo",
      features: (raw.uiChannel?.features || []).filter((f) => f.channel === "public"),
    },
    security: {
      hardened: true,
      dnsRebindingGuard: true,
      csrfOriginGuard: true,
      policyLoaded: true,
      tailscaleMode: false,
      tailscaleIp: null,
      publicUrl: null,
      pushWebhookConfigured: false,
      remoteMcp: raw.security?.remoteMcp || { endpoint: "/mcp", toolsCount: 5, shellExecAllowed: false },
    },
  };
}

function getFullState() {
  const now = Date.now();
  const sig = computeOpsMtimeSig();
  if (fullStateCache.data && fullStateCache.sig === sig && now - fullStateCache.ts < FULL_STATE_CACHE_TTL_MS) {
    return fullStateCache.data;
  }
  runStallWatchdog();
  const board = readJson(path.join(OPS_DIR, "EXECUTION-BOARD.json"), { phases: [] });
  const fleet = readJson(path.join(OPS_DIR, "FLEET-STATUS.json"), { agents: [] });
  const decisions = readJson(path.join(OPS_DIR, "DECISION-QUEUE.json"), { items: [] });
  const decisionsLog = readText(path.join(OPS_DIR, "DECISIONS.md"));
  const liveSessions = readJson(path.join(OPS_DIR, "LIVE-SESSIONS.json"), { sessions: [] });
  const directives = readJson(path.join(OPS_DIR, "DIRECTIVES.json"), { activeBroadcast: null, items: [] });
  const healthSnapshot = readJson(path.join(OPS_DIR, "health-snapshot.json"), null);
  const modelRegistry = readJson(path.join(BRAIN_ROOT, "MODEL-REGISTRY.json"), null);
  const live = computeLiveTelemetry(fleet);
  const discovered = discoverLiveSessions(live.projects);
  const mergedLiveSessions = { ...liveSessions, sessions: mergeSessions(liveSessions.sessions, discovered) };

  const enrichedAgents = (fleet.agents || []).map((a) => ({
    ...a,
    metrics: live.agentsMetrics[a.id] || {},
  }));

  const hierarchy = buildHierarchy(live.projects, mergedLiveSessions, directives, enrichedAgents);
  const projectBoards = loadAllProjectBoards(live.projects);
  const projectReceipts = {};
  const projectWorktrees = {};
  for (const pr of live.projects || []) {
    const r = evaluateVerificationReceipt(pr.project, pr.path);
    if (r) projectReceipts[pr.project] = r;
    const wts = listProjectWorktrees(pr.path);
    if (wts.length) projectWorktrees[pr.project] = wts;
  }
  const missionWorkers = getMissionWorkersSnapshot();
  const needsAttention = computeNeedsAttention(mergedLiveSessions, decisions, missionWorkers);
  const arenaHistory = readJson(ARENA_HISTORY_PATH, { runs: [] });
  const liveQuotaMeter = getCachedQuotaMeter();
  const liveEnrichedAgents = enrichedAgents.map((a) => {
    const qm = liveQuotaMeter?.agents?.[a.id];
    if (!qm) return a;
    const pctUsed = typeof qm.usedPct === "number" ? qm.usedPct : null;
    const pctLeft = pctUsed !== null ? Math.max(0, 100 - pctUsed) : null;
    const liveNote = pctUsed !== null ? `Live 5h: ${pctUsed}% used (${pctLeft}% left) · ${qm.source || "meter"}` : a.quotaNote;
    const expiredRed = a.quotaState === "red-exhausted" && a.resetAt && Date.parse(a.resetAt) <= Date.now();
    return {
      ...a,
      quotaState: qm.status || (expiredRed ? "green" : a.quotaState),
      quotaNote: liveNote,
      liveQuota: qm,
    };
  });

  const snapshot = {
    serverTime: new Date().toISOString(),
    board,
    projectBoards,
    projectReceipts,
    projectWorktrees,
    layoutPlugins: listLayoutPlugins(),
    feedsSummary: getFeedsConfig(),
    aiOsPlugin: kernelSupervisor.getStatus(),
    capabilityRouter: readJson(path.join(OPS_DIR, "CAPABILITY-ROUTER.json"), null),
    kaizenCandidates: getKaizenCandidates(6),
    localRoi: computeLocalRoi(live),
    quotaMeter: liveQuotaMeter,
    fleet: { ...fleet, agents: liveEnrichedAgents },
    decisions,
    decisionsLog,
    liveSessions: mergedLiveSessions,
    directives,
    hierarchy,
    needsAttention,
    arenaModels: getArenaModels(liveEnrichedAgents),
    arenaHistory: (arenaHistory.runs || []).slice(0, 12),
    recentActivity: readRecentActivity({ limit: 15 }),
    brain: live.brain,
    projects: live.projects,
    healthSnapshot,
    modelRegistry,
    personas: readJson(path.join(OPS_DIR, "PERSONAS.json"), { maxConcurrentWorkers: 3, personas: [] }),
    founderProfile: computeFounderProfile(),
    missionWorkers,
    uiChannel: {
      branch: DETECTED_BRANCH,
      hasSuperView: HAS_SUPER_VIEW,
      defaultChannel: loadUiFeatures().defaultChannel || "founder-lab",
      features: loadUiFeatures().features || [],
    },
    security: {
      hardened: true,
      dnsRebindingGuard: true,
      csrfOriginGuard: true,
      policyLoaded: Boolean(loadEnterprisePolicy()),
      tailscaleMode: TAILSCALE_MODE,
      tailscaleIp: detectTailscaleIp(),
      publicUrl: PUBLIC_URL || null,
      pushWebhookConfigured: Boolean(readText(path.join(OPS_DIR, ".notify-webhook")).trim()),
      remoteMcp: {
        endpoint: "/mcp",
        transport: "streamable-http",
        auth: "Bearer",
        toolsCount: REMOTE_MCP_TOOLS.length,
        shellExecAllowed: false,
      },
    },
  };
  fullStateCache = { ts: Date.now(), sig, data: snapshot };
  return snapshot;
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    let tooLarge = false;
    req.on("data", (chunk) => {
      if (tooLarge) return;
      raw += chunk;
      if (raw.length > 1_000_000) {
        tooLarge = true;
        raw = "";
      }
    });
    req.on("end", () => {
      if (tooLarge) {
        reject(Object.assign(new Error("Payload too large (max 1 MB)"), { statusCode: 413 }));
        return;
      }
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error("Invalid JSON body"), { statusCode: 400 }));
      }
    });
    req.on("error", reject);
  });
}

// ---- Mission Runs orchestration (ops/mission-runner.mjs + ops/watchdog.mjs) -------------------
async function launchMission(body, internal = {}) {
  const project = String(body.project || "").trim();
  const registeredProjects = parseActiveProjects(readText(path.join(BRAIN_ROOT, "active-projects.md")));
  const byName = registeredProjects.find((p) => p.project.toLowerCase() === project.toLowerCase());
  const requestedRaw = expandHome(String(body.projectPath || "").trim());
  const candidatePath = requestedRaw || byName?.path || "";
  const allowedRoots = new Set(
    registeredProjects
      .map((p) => p.path)
      .filter(Boolean)
      .map((p) => path.resolve(p).toLowerCase())
  );
  if (internal?.allowBrainRoot || /^(brain|brain v2|personal venture os|mizan)$/i.test(project)) {
    allowedRoots.add(path.resolve(BRAIN_ROOT).toLowerCase());
  }
  if (!candidatePath) {
    return { status: 400, body: { error: `Project '${project || "unknown"}' has no registered projectPath in active-projects.md (fail-closed UX-015 guard)` } };
  }
  const projectPath = path.resolve(candidatePath);
  if (!allowedRoots.has(projectPath.toLowerCase())) {
    return { status: 400, body: { error: `Unregistered projectPath rejected (fail-closed containment guard): ${projectPath}` } };
  }
  const goal = String(body.goal || "").trim();
  const personaIds = Array.isArray(body.personaIds) ? body.personaIds.slice(0, 3) : [];
  if (!goal || !personaIds.length) {
    return { status: 400, body: { error: "goal and 1-3 personaIds are required" } };
  }
  if (!fs.existsSync(projectPath)) {
    return { status: 400, body: { error: `Project path does not exist: ${projectPath}` } };
  }

  const policy = loadEnterprisePolicy();
  const maxWorkers = policy?.maxConcurrentWorkers || 3;
  const runningCount = Array.from(ACTIVE_WORKERS.values()).filter((w) => w.status === "running").length;
  if (runningCount + personaIds.length > maxWorkers) {
    return { status: 409, body: { error: `Concurrency cap reached (max ${maxWorkers} active workers; currently ${runningCount} running)` } };
  }

  const personasCfg = readJson(path.join(OPS_DIR, "PERSONAS.json"), { personas: [] });
  const pMap = Object.fromEntries((personasCfg.personas || []).map((p) => [p.id, p]));
  fs.mkdirSync(MISSION_LOGS_DIR, { recursive: true });

  const launched = [];
  const workers = [];
  const errors = [];
  const useWorktree = Boolean(body.useWorktree);
  const fsWarning = detectFsHazard(projectPath);
  const cliOverride = ["claude", "opencode", "codex", "gemini"].includes(String(body.cliOverride || "").toLowerCase())
    ? String(body.cliOverride).toLowerCase()
    : null;
  const modelOverride = typeof body.modelOverride === "string" && body.modelOverride.trim() ? body.modelOverride.trim() : null;
  const resumeSessionId = typeof body.resumeSessionId === "string" && body.resumeSessionId.trim() ? body.resumeSessionId.trim() : null;
  const handoffPath = path.join(projectPath, "HANDOFF.md");
  const handoffSnippet = body.sourceSessionId && fs.existsSync(handoffPath)
    ? `\n\n--- Context Bridge (HANDOFF.md) ---\n${readText(handoffPath).slice(0, 1400)}`
    : "";
  for (const pid of personaIds) {
    const persona = pMap[pid];
    if (!persona) {
      errors.push({ personaId: pid, error: `Unknown persona: ${pid}` });
      continue;
    }
    let effectiveRunner = cliOverride || persona.cliRunner;
    // gemini is a removable plugin: disabled, unregistered or exe missing -> its fallback runner, no error.
    const geminiPlugin = effectiveRunner === "gemini" ? resolvePlugin("gemini-cli", { brainRoot: BRAIN_ROOT }) : null;
    if (geminiPlugin && !geminiPlugin.available) effectiveRunner = cliForAgent(geminiPlugin.fallback) || "codex";
    const agentLabel = effectiveRunner === persona.cliRunner ? persona.preferredAgent || persona.cliRunner : agentForCli(effectiveRunner) || effectiveRunner;
    const workerId = `W-${Date.now().toString(36).toUpperCase()}-${pid.slice(0, 4).toUpperCase()}`;
    const portBlock = allocatePortBlock(workerId);
    let wtInfo = null;
    const logFile = path.join(MISSION_LOGS_DIR, `${workerId}.log`);
    try {
      wtInfo = useWorktree ? createIsolatedWorktree(projectPath, workerId) : null;
      const runCwd = wtInfo ? wtInfo.worktreePath : projectPath;
      const fullPrompt = internal.promptText || `${persona.promptPrefix}\n\nProject: ${project}\nMission Goal: ${goal}\nAllocated Port Block: ${portBlock.range} (use MIZAN_PORT=${portBlock.base})\nRules: Stay strictly within scope. Format your answer cleanly in Markdown (use tables/mermaid diagrams when helpful).${handoffSnippet}`;
      const spec = buildCliCommand(effectiveRunner, fullPrompt, runCwd, {
        isWorktree: Boolean(wtInfo),
        readonly: Boolean(persona.readonly),
        structuredOutput: true,
        model: effectiveRunner === "claude" ? modelOverride : null,
        resumeSessionId: effectiveRunner === "claude" ? resumeSessionId : null,
        exe: geminiPlugin?.exe || null,
        extraDirs: internal.runId ? [runDir(BRAIN_ROOT, internal.runId)] : [],
      });
      if (!spec) {
        throw new Error(`Unsupported CLI runner: ${effectiveRunner}`);
      }

      fs.writeFileSync(
        logFile,
        `=== ${workerId} | ${persona.name} (${effectiveRunner}) ===\nProject: ${project} (${runCwd})\nPort Block: ${portBlock.range} (MIZAN_PORT=${portBlock.base})\n${wtInfo ? `Worktree Branch: ${wtInfo.branch}\n` : ""}${fsWarning ? `FS Warning: ${fsWarning}\n` : ""}Goal: ${goal}\n\n`,
        "utf8"
      );
      const outStream = fs.createWriteStream(logFile, { flags: "a" });

      const proc = spawn(spec.cmd, spec.args, {
        cwd: spec.cwd,
        shell: Boolean(spec.shell),
        env: {
          ...process.env,
          MIZAN_PORT: String(portBlock.base),
          PORT: String(portBlock.base),
          MIZAN_PORT_RANGE: portBlock.range,
        },
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
      if (proc.stdin) {
        if (spec.stdinPrompt) {
          try { proc.stdin.write(spec.stdinPrompt + "\n"); } catch {}
        }
        if (spec.closeStdin) {
          try { proc.stdin.end(); } catch {}
        }
      }
      proc.stdout.pipe(outStream, { end: false });
      proc.stderr.pipe(outStream, { end: false });

      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const worker = {
        id: workerId,
        pid: proc.pid || 0,
        personaId: persona.id,
        personaName: persona.name,
        cliRunner: effectiveRunner,
        readonly: Boolean(persona.readonly),
        project,
        goal: goal.slice(0, 140),
        worktreePath: wtInfo ? wtInfo.worktreePath : null,
        branch: wtInfo ? wtInfo.branch : "mission",
        portBase: portBlock.base,
        portRange: portBlock.range,
        fsWarning,
        status: "running",
        startedAt: nowIso,
        startedMs: nowMs,
        lastOutputAt: nowMs,
        lastSnippet: "",
        finalAnswer: "",
        usage: null,
        recentLines: [],
        errorCounts: new Map(),
        blockerReason: null,
        stallNotified: false,
        exitCode: null,
        logFile,
        proc,
        runId: internal.runId || null,
        attempt: internal.attempt ?? null,
        runClosed: false,
      };
      let capturedOutput = "";
      const MAX_CAPTURE_CHARS = 512 * 1024;
      const recordActivity = (chunk) => {
        worker.lastOutputAt = Date.now();
        if (worker.status === "stalled") {
          worker.status = "running";
          worker.blockerReason = null;
        }
        const textChunk = chunk.toString("utf8");
        if (capturedOutput.length < MAX_CAPTURE_CHARS) {
          capturedOutput += textChunk.slice(0, MAX_CAPTURE_CHARS - capturedOutput.length);
        }
        const lines = textChunk.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        for (let i = lines.length - 1; i >= 0; i--) {
          const readable = extractReadableSnippetFromLine(lines[i]);
          if (readable) {
            worker.lastSnippet = readable.slice(0, 120);
            break;
          }
        }
        for (const line of lines) {
          const isJsonEvent = line.startsWith("{");
          const isTelemetryLine = /^(?:step done \(|tool:\s*[a-z0-9_-]+$)/i.test(line.trim());
          if (!isJsonEvent && !isTelemetryLine) {
            const norm = line.toLowerCase().replace(/\d+/g, "#").slice(0, 100);
            if (norm.length >= 3) {
              worker.recentLines.push(norm);
              if (worker.recentLines.length > 24) worker.recentLines.shift();
              const trigram = detect3GramLoop(worker.recentLines);
              if (trigram) {
                tripCircuitBreaker(worker, `3-gram action loop (${trigram.count}x): ${trigram.signature}`);
                break;
              }
            }
            if (
              /(?:error|exception|failed|typeerror|syntaxerror|eaddrinuse|err_)/i.test(line) &&
              !/(?:failed to load skill|codex_core::session|rmcp::transport|experimentalwarning|deprecationwarning)/i.test(line)
            ) {
              const count = (worker.errorCounts.get(norm) || 0) + 1;
              worker.errorCounts.set(norm, count);
              if (count >= LOOP_ERROR_THRESHOLD) {
                tripCircuitBreaker(worker, `Repeated error loop (${count}x): ${line.slice(0, 100)}`);
                break;
              }
            }
          }
        }
      };
      proc.stdout.on("data", recordActivity);
      proc.stderr.on("data", recordActivity);
      ACTIVE_WORKERS.set(workerId, worker);
      updateLiveSession({
        id: workerId,
        project,
        agentId: agentLabel,
        role: `${persona.name} (PID ${worker.pid})`,
        status: "running",
        currentTask: goal.slice(0, 120),
        branch: worker.branch,
        updatedAt: nowIso,
      });
      logActivity({
        category: "control-plane",
        action: "worker_spawned",
        project,
        agent: agentLabel,
        status: "ok",
        summary: `Spawned ${persona.name} (${effectiveRunner}) on ${worker.branch} (PID ${worker.pid})`,
      });

      proc.on("close", (code) => {
        releasePortBlock(workerId);
        if (worker.status !== "blocked" && worker.status !== "stopped") {
          worker.status = code === 0 ? "done" : "failed";
        }
        worker.exitCode = code;
        const extracted = extractWorkerTelemetryAndAnswer(capturedOutput, effectiveRunner);
        worker.usage = extracted.usage;
        if (code === 0 && extracted.finalAnswer) {
          worker.finalAnswer = extracted.finalAnswer;
        }
        try {
          const startedMs = worker.startedAt ? Date.parse(worker.startedAt) : Date.now();
          const capMap = {
            "claude-code": "deep-refactor",
            codex: "verify-diff",
            opencode: "boilerplate-docs",
            antigravity: "browser-media",
            cursor: "surgical-edit",
          };
          recordRouteOutcome({
            capability: body.capability || capMap[agentLabel] || "deep-refactor",
            agent: agentLabel,
            passed: code === 0 && worker.status === "done",
            durationMs: Math.max(0, Date.now() - startedMs),
            project,
            brainRoot: BRAIN_ROOT,
          });
        } catch {}
        if (code === 0 && worker.status === "done") {
          const u = extracted.usage;
          const usageSuffix = u.measured
            ? ` (${u.input_tokens} in / ${u.output_tokens} out, $${u.cost_usd.toFixed(4)})`
            : "";
          logActivity({
            category: "control-plane",
            action: "worker_completed",
            project,
            agent: agentLabel,
            status: "ok",
            summary: `${persona.name} completed${usageSuffix}`,
            input_tokens: u.input_tokens,
            output_tokens: u.output_tokens,
            cost_usd: u.cost_usd,
            token_measured: u.measured,
          });
        } else if (code !== 0 && worker.status !== "stopped") {
          const u = extracted.usage;
          logActivity({
            category: "control-plane",
            action: "worker_failed",
            project,
            agent: agentLabel,
            status: "failed",
            summary: `${persona.name} exited with code ${code}${worker.lastSnippet ? `: ${worker.lastSnippet}` : ""}`,
            input_tokens: u.input_tokens,
            output_tokens: u.output_tokens,
            cost_usd: u.cost_usd,
            token_measured: u.measured,
          });
        }
        if (!outStream.writableEnded) {
          outStream.end(`\n=== EXITED code=${code} at ${new Date().toISOString()} ===\n`);
        }
        if (worker.status !== "blocked" && worker.status !== "stopped") {
          updateLiveSession({
            id: workerId,
            project,
            agentId: agentLabel,
            role: `${persona.name} (PID ${worker.pid})`,
            status: code === 0 ? "idle" : "paused",
            currentTask: `[exit=${code}] ${goal.slice(0, 100)}`,
            branch: worker.branch,
            updatedAt: new Date().toISOString(),
          });
        }
        if (worker.runId) onRunWorkerClose(worker, code).catch(() => {});
      });

      proc.on("error", (err) => {
        releasePortBlock(workerId);
        worker.status = "failed";
        worker.exitCode = -1;
        worker.blockerReason = `Spawn error: ${err.message}`;
        worker.lastSnippet = err.message;
        if (worker.runId) onRunWorkerClose(worker, -1).catch(() => {});
        if (!outStream.writableEnded) {
          outStream.end(`\n=== SPAWN ERROR: ${err.message} ===\n`);
        }
        updateLiveSession({
          id: workerId,
          project,
          agentId: persona.preferredAgent,
          role: `${persona.name} (ERROR)`,
          status: "paused",
          currentTask: `[SPAWN ERROR] ${err.message}`,
          branch: worker.branch,
          updatedAt: new Date().toISOString(),
        });
        logActivity({
          category: "control-plane",
          action: "worker_failed",
          project,
          agent: persona.preferredAgent || persona.cliRunner,
          status: "failed",
          summary: `${persona.name} (${persona.cliRunner}) spawn error: ${err.message}`,
        });
      });

      workers.push(worker);
      launched.push({
        id: workerId,
        pid: worker.pid,
        personaName: persona.name,
        cliRunner: persona.cliRunner,
        portBase: portBlock.base,
        portRange: portBlock.range,
        worktreePath: worker.worktreePath,
        branch: worker.branch,
        fsWarning,
      });
    } catch (err) {
      releasePortBlock(workerId);
      const errMsg = err?.message || String(err);
      fs.writeFileSync(
        logFile,
        `=== ${workerId} | ${persona.name} (${persona.cliRunner}): SPAWN FAILED ===\nProject: ${project}\nError: ${errMsg}\n`,
        "utf8"
      );
      ACTIVE_WORKERS.set(workerId, {
        id: workerId,
        pid: 0,
        personaId: persona.id,
        personaName: persona.name,
        cliRunner: persona.cliRunner,
        project,
        goal: goal.slice(0, 140),
        worktreePath: wtInfo ? wtInfo.worktreePath : null,
        branch: wtInfo ? wtInfo.branch : "failed",
        portBase: portBlock.base,
        portRange: portBlock.range,
        fsWarning,
        status: "failed",
        startedAt: new Date().toISOString(),
        startedMs: Date.now(),
        lastOutputAt: Date.now(),
        lastSnippet: errMsg.slice(0, 120),
        recentLines: [],
        errorCounts: new Map(),
        blockerReason: errMsg,
        stallNotified: false,
        exitCode: -1,
        logFile,
        proc: null,
      });
      logActivity({
        category: "control-plane",
        action: "worker_failed",
        project,
        agent: persona.preferredAgent || persona.cliRunner,
        status: "failed",
        summary: `Failed to spawn ${persona.name} (${persona.cliRunner}): ${errMsg}`,
      });
      errors.push({ personaId: persona.id, personaName: persona.name, cliRunner: persona.cliRunner, error: errMsg });
    }
  }

  logTelemetry("mission_launched", { project, personas: personaIds, count: launched.length, errorsCount: errors.length });
  return {
    status: launched.length > 0 ? 200 : 500,
    body: {
      ok: launched.length > 0,
      launched,
      errors,
      error: launched.length === 0 ? (errors.map((e) => `${e.personaName || e.personaId}: ${e.error}`).join("; ") || "Failed to launch any worker") : undefined,
    },
    launched: workers,
  };
}


const RUN_TIMERS = new Map(); // run_id -> relaunch timeout handle
const SSE_CLIENTS = new Set();
let sseTimer = null;
let sseLast = "";
let sseLastBeat = 0;

const getRun = (runId) => loadRuns({ limit: Infinity }).find((r) => r.run_id === runId) || null;

const readPersonas = () => readJson(path.join(OPS_DIR, "PERSONAS.json"), { personas: [] }).personas || [];
// ponytail: heal/fallback relaunches always get a writable persona; an explicitly read-only goal loses that on rollover.
function personaForAgent(agentId) {
  return pickPersona(agentId, { personas: readPersonas() }).personaId;
}

function safeTransition(runId, to, meta, opts) {
  try { return transition(runId, to, meta, opts); } catch { return null; }
}

function failRun(runId, reason, err, opts = {}) {
  return safeTransition(runId, "NEEDS_INTERVENTION", { reason, detail: redact(String(err?.message || err || reason)).slice(0, 160) }, opts);
}

function assertCan(run, to) {
  if (!(TRANSITIONS[run.stage] || []).includes(to)) throw new Error(`illegal transition ${run.stage}→${to}`);
}

function killRunWorkers(runId) {
  for (const w of ACTIVE_WORKERS.values()) {
    if (w.runId !== runId) continue;
    w.runClosed = true;
    if (w.status === "running" || w.status === "stalled") {
      killProcessTree(w.proc);
      releasePortBlock(w.id);
      w.status = "stopped";
      w.blockerReason = null;
    }
  }
}

function runsSnapshot() {
  const latest = new Map(); // ponytail: newest worker per run, exposed as workerId for the "View log" link
  for (const w of ACTIVE_WORKERS.values()) {
    if (w.runId && (!latest.has(w.runId) || w.startedMs >= latest.get(w.runId).startedMs)) latest.set(w.runId, w);
  }
  // hasDetail tells the UI this server serves /api/runs/:id/detail (older servers lack it, so the UI never probes them).
  const stats = stageEtaStats(loadRuns({ limit: Infinity })); // once per snapshot
  return loadRuns({ limit: 30 }).map((r) => {
    const o = { ...r, workerId: latest.get(r.run_id)?.id || r.workerId || null, hasDetail: true };
    if (!TERMINAL_STAGES.has(r.stage) && r.stage !== "QUEUED") o.eta = stats[`${r.agent}|${r.stage}`] || { n: 0 };
    return o;
  });
}

const TERMINAL_STAGES = new Set(["DONE", "ABORTED"]);
function runDetail(runId) {
  const run = getRun(runId);
  if (!run) return null;
  const stageDurationsMs = {};
  const h = run.history || [];
  for (let i = 0; i < h.length; i++) {
    const end = h[i + 1] ? Date.parse(h[i + 1].ts) : TERMINAL_STAGES.has(h[i].stage) ? Date.parse(h[i].ts) : Date.now();
    stageDurationsMs[h[i].stage] = (stageDurationsMs[h[i].stage] || 0) + Math.max(0, end - Date.parse(h[i].ts));
  }
  const live = [...ACTIVE_WORKERS.values()].filter((w) => w.runId === runId).sort((a, b) => b.startedMs - a.startedMs)[0];
  const wid = String(live?.id || run.workerId || "").replace(/[^A-Za-z0-9_-]/g, "");
  let text = wid ? fileTail(path.join(MISSION_LOGS_DIR, `${wid}.log`), 16 * 1024) : "";
  let source = text ? "worker_log" : "";
  if (!text) {
    text = fileTail(path.join(runDir(BRAIN_ROOT, runId), "RESULT.md"), 16 * 1024);
    source = text ? "result_md" : "none";
  }
  let tailLines = humanizeTail(text, 8);
  if (!tailLines.length && source === "worker_log") {
    const rm = fileTail(path.join(runDir(BRAIN_ROOT, runId), "RESULT.md"), 16 * 1024);
    tailLines = rm.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 8).map((l) => redact(l).slice(0, 200));
    if (tailLines.length) source = "result_md";
  } else if (!tailLines.length && source === "result_md") {
    tailLines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 8).map((l) => redact(l).slice(0, 200));
  }
  return { ok: true, runId, stage: run.stage, stageDurationsMs, routeReason: run.routeReason || null, worktreePath: run.worktreePath || live?.worktreePath || null, tailSource: source, tailLines };
}

function fileTail(file, n) {
  try {
    const fd = fs.openSync(file, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, n);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      return buf.toString("utf8");
    } finally { fs.closeSync(fd); }
  } catch { return ""; }
}

async function launchRunWorker(run, personaId, { file = "BRIEF.md" } = {}) {
  let r;
  try {
    const promptText = workerPrompt(path.join(runDir(BRAIN_ROOT, run.run_id), file));
    r = await launchMission(
      // ponytail: runs always use an isolated worktree so EXECUTE can edit; non-git projects fail cleanly to NEEDS_INTERVENTION.
      { project: run.project, projectPath: run.projectPath, goal: String(run.goal || "").slice(0, 160), personaIds: [personaId], useWorktree: true, cliOverride: cliFor(run.agent, personaId, readPersonas()) },
      { runId: run.run_id, attempt: run.attempt, promptText }
    );
  } catch (e) {
    failRun(run.run_id, "launch_failed", e, { expectFrom: "EXECUTE", attempt: run.attempt });
    return false;
  }
  if (r.status < 200 || r.status >= 300) {
    failRun(run.run_id, "launch_failed", r.body?.error || `launch status ${r.status}`, { expectFrom: "EXECUTE", attempt: run.attempt });
    return false;
  }
  const w = r.body?.launched?.[0];
  if (w) try { annotateRun(run.run_id, { worktreePath: w.worktreePath, workerId: w.id }); } catch {}
  return true;
}

async function startRun(runId) {
  try {
    const plan = planRun(runId);
    if (!plan.ready) return;
    const fleet = readJson(path.join(OPS_DIR, "FLEET-STATUS.json"), { agents: [] });
    let agent = plan.route.selectedAgent;
    let personaId = plan.personaId;
    const quotaState = (fleet.agents || []).find((a) => a.id === agent)?.quotaState || "green";
    const q = decide(plan.run, { kind: "quota", quotaState });
    if (q.tier === 2) { safeTransition(runId, "NEEDS_INTERVENTION", { reason: q.reason, detail: q.sentence }, { expectFrom: "REVIEW" }); return; }
    if (q.tier === 1 && q.action === "rollover") {
      logHealEvent({ run: plan.run, action: "rollover", status: "ok", detail: `${agent}->${q.toAgent} at start` });
      agent = q.toAgent;
      personaId = personaForAgent(agent);
    }
    const t = transition(runId, "EXECUTE", { agent, personaId, attempt: 1 }, { expectFrom: "REVIEW" });
    if (t) await launchRunWorker(t, personaId);
  } catch (e) {
    failRun(runId, "launch_failed", e);
  }
}

function relaunchLater(runId, delayMs, { personaId, agent, file } = {}) {
  clearTimeout(RUN_TIMERS.get(runId));
  const h = setTimeout(async () => {
    RUN_TIMERS.delete(runId);
    try {
      const cur = getRun(runId);
      if (!cur) return;
      const t = transition(runId, "EXECUTE", { attempt: cur.attempt + 1, agent: agent || cur.agent, personaId: personaId || cur.personaId }, { expectFrom: "HEALING" });
      if (t) await launchRunWorker(t, t.personaId, { file });
    } catch (e) {
      failRun(runId, "launch_failed", e);
    }
  }, Math.max(0, delayMs));
  h.unref?.();
  RUN_TIMERS.set(runId, h);
}

// Runs the project's ops/verify.mjs under a per-project single-flight lock. No gate file = pass.
async function runVerifyGate(run) {
  // Verify the code under test: the run's worktree when it exists, else the project tree.
  const cwd = run.worktreePath && fs.existsSync(run.worktreePath) ? run.worktreePath : run.projectPath;
  const script = cwd ? path.join(cwd, "ops", "verify.mjs") : "";
  if (!script || !fs.existsSync(script)) return { pass: true, detail: "no_verify_gate" };
  const env = { ...process.env };
  if (!fs.existsSync(path.join(cwd, "node_modules"))) {
    const projModules = run.projectPath ? path.join(run.projectPath, "node_modules") : "";
    if (!projModules || !fs.existsSync(projModules)) return { pass: false, envFail: true, detail: "verify_env: node_modules missing in worktree and project" };
    env.NODE_PATH = projModules;
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") || "PATH";
    env[pathKey] = `${path.join(projModules, ".bin")}${path.delimiter}${env[pathKey] || ""}`;
  }
  const lock = path.join(BRAIN_ROOT, "_scratch", "runs", ".locks", `${crypto.createHash("sha1").update(cwd).digest("hex").slice(0, 12)}.lock`);
  try {
    return await singleFlight(lock, () => new Promise((resolve) => {
      execFile(process.execPath, ["ops/verify.mjs"], { cwd, env, timeout: 10 * 60 * 1000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, so, se) => {
        resolve({ pass: !err, detail: redact(`${so || ""}\n${se || ""}`).slice(-4000) });
      });
    }), { ttlMs: 11 * 60 * 1000, waitMs: 2 * 60 * 1000 });
  } catch (e) {
    return { pass: false, detail: `verify_gate_error: ${e?.message || e}`.slice(0, 200) };
  }
}

function onRunDone(runId) {
  const run = getRun(runId);
  if (!run) return;
  if (run.heal_count > 0) logHealEvent({ run, action: "heal_saved", status: "ok" });
  if (!run.autoRunAll) return;
  const root = run.parent_id || run.run_id;
  const next = loadRuns({ limit: Infinity })
    .filter((r) => r.stage === "QUEUED" && (r.parent_id === root || r.run_id === root) && r.run_id !== run.run_id)
    .sort((a, b) => a.task_index - b.task_index)[0];
  if (next && safeTransition(next.run_id, "INTAKE", {}, { expectFrom: "QUEUED" })) startRun(next.run_id).catch(() => {});
}

async function healOrEscalate(run, d, { fromStage, tail }) {
  // d is a decide() result for a failed exit/verify. fromStage is the run's current stage (EXECUTE or VERIFY).
  const guard = fromStage === "EXECUTE" ? { expectFrom: "EXECUTE", attempt: run.attempt } : { expectFrom: "VERIFY", attempt: run.attempt };
  if (d.tier === 1 && d.action === "retry") {
    const h = transition(run.run_id, "HEALING", { heal_count: run.heal_count + 1, heal_action: "retry" }, guard);
    if (!h) return;
    logHealEvent({ run: h, action: "retry", status: "scheduled", detail: `delay ${d.delayMs}ms` });
    relaunchLater(run.run_id, d.delayMs ?? 2000);
    return;
  }
  if (d.tier === 1 && d.action === "rollover") {
    writeRolloverHandoff(run, { reason: tail || "rollover" });
    const personaId = personaForAgent(d.toAgent);
    const h = transition(run.run_id, "HEALING", { heal_count: run.heal_count + 1, heal_action: "rollover", agent: d.toAgent, personaId }, guard);
    if (!h) return;
    logHealEvent({ run: h, action: "rollover", status: "scheduled", detail: `to ${d.toAgent}` });
    relaunchLater(run.run_id, 0, { personaId, agent: d.toAgent, file: "HANDOFF.md" });
    return;
  }
  transition(run.run_id, "NEEDS_INTERVENTION", { reason: d.reason || "failed", detail: d.sentence || "The worker failed." }, guard);
}

async function onRunWorkerClose(worker, code) {
  if (worker.runClosed) return;
  worker.runClosed = true;
  const run = getRun(worker.runId);
  if (!run || run.stage !== "EXECUTE" || run.attempt !== worker.attempt) return;
  // ponytail: recentLines are lowercased/digit-normalised, so use the on-disk log tail for the decide() signal.
  const logTail = fileTail(worker.logFile, 4000);
  const d = decide(run, { kind: "exit", code, logTail });
  try {
    if (!(d.tier === 0 && d.action === "verify")) { await healOrEscalate(run, d, { fromStage: "EXECUTE", tail: logTail.slice(-200) }); return; }
    const v = transition(run.run_id, "VERIFY", {}, { expectFrom: "EXECUTE", attempt: run.attempt });
    if (!v) return;
    const gate = await runVerifyGate(v);
    if (gate.pass) {
      if (gate.detail === "no_verify_gate") {
        const resPath = path.join(runDir(BRAIN_ROOT, run.run_id), "RESULT.md");
        const hasResult = fs.existsSync(resPath) && fs.statSync(resPath).size > 0;
        if (!hasResult) {
          transition(run.run_id, "NEEDS_INTERVENTION", { reason: "empty_result", detail: "Worker exited 0 without writing RESULT.md (check quota or logs)." }, { expectFrom: "VERIFY", attempt: v.attempt });
          return;
        }
      }
      if (safeTransition(run.run_id, "DONE", { detail: gate.detail === "no_verify_gate" ? "no_verify_gate" : "verified" }, { expectFrom: "VERIFY", attempt: v.attempt })) onRunDone(run.run_id);
      return;
    }
    if (gate.envFail) {
      // Environment problem, not the worker's fault: no heal, straight to the owner.
      transition(run.run_id, "NEEDS_INTERVENTION", { reason: "verify_env", detail: gate.detail }, { expectFrom: "VERIFY", attempt: v.attempt });
      return;
    }
    const d2 = decide(v, { kind: "exit", code: 1, logTail: gate.detail });
    // VERIFY->HEALING bumps rework_count; the heal path then relaunches or escalates from HEALING.
    const h = transition(run.run_id, "HEALING", { heal_count: v.heal_count + (d2.tier === 1 ? 1 : 0), heal_action: d2.tier === 1 ? d2.action : null }, { expectFrom: "VERIFY", attempt: v.attempt });
    if (!h) return;
    if (d2.tier === 1 && d2.action === "retry") {
      logHealEvent({ run: h, action: "retry", status: "scheduled", detail: "verify failed" });
      relaunchLater(run.run_id, d2.delayMs ?? 2000);
    } else if (d2.tier === 1 && d2.action === "rollover") {
      writeRolloverHandoff(h, { reason: "verify failed" });
      const personaId = personaForAgent(d2.toAgent);
      relaunchLater(run.run_id, 0, { personaId, agent: d2.toAgent, file: "HANDOFF.md" });
    } else {
      transition(run.run_id, "NEEDS_INTERVENTION", { reason: d2.reason || "failed", detail: `verify_failed @VERIFY: ${summarizeFailure(gate.detail)}` }, { expectFrom: "HEALING" });
    }
  } catch (e) {
    failRun(run.run_id, "failed", e);
  }
}

// Called from tripCircuitBreaker / stall watchdog for mission-run workers.
function runIntervene(worker, reason) {
  if (!worker?.runId) return;
  worker.runClosed = true; // the kill/stall means the close handler must not also act
  const run = getRun(worker.runId);
  if (!run) return;
  const d = decide(run, { kind: reason === "stall" ? "stall" : "breaker", reason });
  safeTransition(worker.runId, "NEEDS_INTERVENTION", { reason, detail: d.sentence }, { expectFrom: "EXECUTE", attempt: worker.attempt });
}

function allowedProjectPaths() {
  const norm = (p) => path.resolve(String(p)).toLowerCase();
  const fleet = readJson(path.join(OPS_DIR, "FLEET-STATUS.json"), { agents: [] });
  const live = computeLiveTelemetry(fleet);
  const map = new Map([[norm(BRAIN_ROOT), "Personal Venture OS"]]);
  for (const pr of live.projects || []) if (pr.path) map.set(norm(pr.path), pr.project);
  return { norm, map };
}

async function handleRunAction(body) {
  const runId = String(body.runId || "");
  const action = String(body.action || "");
  if (!RUN_ID_RE.test(runId)) return { status: 400, body: { error: "invalid runId" } };
  const run = getRun(runId);
  if (!run) return { status: 404, body: { error: "unknown run" } };
  const fleet = readJson(path.join(OPS_DIR, "FLEET-STATUS.json"), { agents: [] });
  const resume = async ({ agent, personaId, file }) => {
    assertCan(run, "EXECUTE");
    if (!personaId || !fs.existsSync(path.join(runDir(BRAIN_ROOT, runId), "BRIEF.md"))) {
      return { status: 409, body: { error: "run has no plan yet; abort it and submit again" } };
    }
    clearTimeout(RUN_TIMERS.get(runId)); RUN_TIMERS.delete(runId);
    killRunWorkers(runId);
    const t = transition(runId, "EXECUTE", { agent, personaId, attempt: run.attempt + 1 }, { expectFrom: run.stage });
    if (!t) return { status: 409, body: { error: "run changed state; retry" } };
    await launchRunWorker(t, personaId, { file });
    return null;
  };
  let out = null;
  switch (action) {
    case "approve":
      out = await resume({ agent: run.agent, personaId: run.personaId });
      break;
    case "inject": {
      const text = String(body.guidance || "").trim().slice(0, 2000);
      if (!text) return { status: 400, body: { error: "guidance required" } };
      assertCan(run, "EXECUTE");
      appendGuidance(runId, text);
      out = await resume({ agent: run.agent, personaId: run.personaId });
      break;
    }
    case "retry_fallback": {
      assertCan(run, "EXECUTE");
      const agent = nextHealthyAgent(run.agent, fleet);
      if (!agent) return { status: 409, body: { error: "no healthy fallback agent available" } };
      writeRolloverHandoff(run, { reason: "retry_fallback by owner" });
      out = await resume({ agent, personaId: personaForAgent(agent), file: "HANDOFF.md" });
      break;
    }
    case "pause":
      assertCan(run, "NEEDS_INTERVENTION");
      killRunWorkers(runId);
      clearTimeout(RUN_TIMERS.get(runId)); RUN_TIMERS.delete(runId);
      transition(runId, "NEEDS_INTERVENTION", { reason: "paused_by_owner", detail: "Paused by the owner." }, { expectFrom: run.stage });
      break;
    case "abort":
      assertCan(run, "ABORTED");
      clearTimeout(RUN_TIMERS.get(runId)); RUN_TIMERS.delete(runId);
      killRunWorkers(runId);
      transition(runId, "ABORTED", { detail: "Aborted by the owner." }, { expectFrom: run.stage });
      break;
    case "start":
      assertCan(run, "INTAKE");
      if (!transition(runId, "INTAKE", {}, { expectFrom: "QUEUED" })) return { status: 409, body: { error: "run changed state; retry" } };
      await startRun(runId);
      break;
    default:
      return { status: 400, body: { error: "unknown action" } };
  }
  if (out) return out;
  return { status: 200, body: { ok: true, run: runsSnapshot().find((r) => r.run_id === runId) || null } };
}

function sseBroadcast() {
  const json = JSON.stringify({ runs: runsSnapshot() });
  const now = Date.now();
  const beat = now - sseLastBeat >= 25_000;
  if (beat) sseLastBeat = now;
  for (const c of SSE_CLIENTS) {
    try {
      if (json !== sseLast) c.write(`event: runs\ndata: ${json}\n\n`);
      else if (beat) c.write(": hb\n\n");
    } catch {}
  }
  sseLast = json;
}

function sseAdd(res) {
  SSE_CLIENTS.add(res);
  const drop = () => {
    SSE_CLIENTS.delete(res);
    if (!SSE_CLIENTS.size) stopSse();
  };
  res.on("close", drop);
  res.on("error", drop);
  sseLast = JSON.stringify({ runs: runsSnapshot() });
  res.write(`event: runs\ndata: ${sseLast}\n\n`);
  if (!sseTimer) {
    sseLastBeat = Date.now();
    sseTimer = setInterval(sseBroadcast, 2000);
    sseTimer.unref?.();
  }
}

function stopSse() {
  if (sseTimer) clearInterval(sseTimer);
  sseTimer = null;
}

function sendJson(res, status, obj, req = null) {
  const body = JSON.stringify(obj);
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Vary": "Accept-Encoding",
  };
  if (req?.headers?.origin && /^chrome-extension:\/\/[a-z]{32}$/i.test(req.headers.origin)) {
    headers["Access-Control-Allow-Origin"] = req.headers.origin;
    headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
  }
  const acceptEnc = String(req?.headers?.["accept-encoding"] || "");
  if (body.length >= 1024 && /\bgzip\b/i.test(acceptEnc)) {
    const gz = zlib.gzipSync(body);
    headers["Content-Encoding"] = "gzip";
    headers["Content-Length"] = String(gz.length);
    res.writeHead(status, headers);
    res.end(gz);
    return;
  }
  res.writeHead(status, headers);
  res.end(body);
}

const AUTH_FAILS = new Map(); // ip -> { count, lockedUntil }
const AUTH_MAX_FAILS = 5;
const AUTH_LOCKOUT_MS = 15 * 60 * 1000;

function getClientIp(req) {
  const remote = String(req.socket?.remoteAddress || "unknown").replace(/^::ffff:/, "");
  const cfIp = String(req.headers?.["cf-connecting-ip"] || "").trim();
  if (cfIp && (remote === "127.0.0.1" || remote === "::1")) {
    return `cf:${cfIp}`;
  }
  return remote;
}

function isDirectLoopback(req) {
  if (req.headers?.["cf-connecting-ip"]) return false;
  const remote = String(req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
  return remote === "127.0.0.1" || remote === "::1";
}

function checkAuthLockout(req) {
  const ip = getClientIp(req);
  const rec = AUTH_FAILS.get(ip);
  if (rec && rec.lockedUntil > Date.now()) {
    return { locked: true, retryAfterSec: Math.ceil((rec.lockedUntil - Date.now()) / 1000) };
  }
  return { locked: false, retryAfterSec: 0 };
}

function recordAuthFailure(req) {
  const ip = getClientIp(req);
  const now = Date.now();
  const rec = AUTH_FAILS.get(ip) || { count: 0, lockedUntil: 0 };
  if (rec.lockedUntil && rec.lockedUntil <= now) rec.count = 0;
  rec.count += 1;
  if (rec.count >= AUTH_MAX_FAILS) {
    rec.lockedUntil = now + AUTH_LOCKOUT_MS;
    appendAudit("auth_lockout", { ip, failures: rec.count, lockoutMinutes: 15 });
  }
  AUTH_FAILS.set(ip, rec);
}

function clearAuthFailure(req) {
  const ip = getClientIp(req);
  AUTH_FAILS.delete(ip);
}

function resolveGitBash() {
  const candidates = [
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
    "bash",
  ];
  for (const c of candidates) {
    if (c === "bash" || fs.existsSync(c)) return c;
  }
  return "bash";
}

function runAllowlistedAction(action) {
  const bash = resolveGitBash();
  const map = {
    verify: { cmd: bash, args: [path.join(BRAIN_ROOT, "07-VERIFY.sh")] },
    "sync-dry-run": { cmd: bash, args: [path.join(BRAIN_ROOT, "05-APPLY-BRAIN.sh"), "--agents"] },
    audit: { cmd: "python", args: [path.join(BRAIN_ROOT, "scripts", "weekly-health.py")] },
    doctor: { cmd: "python", args: [path.join(BRAIN_ROOT, "06-VENTURE-OS", "brain-doctor.py")] },
  };
  const spec = map[action];
  if (!spec) {
    return Promise.resolve({ ok: false, exitCode: 400, durationMs: 0, output: `Unknown action: ${action}` });
  }

  const start = Date.now();
  return new Promise((resolve) => {
    execFile(
      spec.cmd,
      spec.args,
      { cwd: BRAIN_ROOT, timeout: 60000, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        telemetryCache.ts = 0;
        const combined = [stdout, stderr].filter(Boolean).join("\n").trim();
        const tail = combined.length > 6000 ? "...(truncated)...\n" + combined.slice(-6000) : combined;
        resolve({
          ok: !err,
          exitCode: err ? (typeof err.code === "number" ? err.code : 1) : 0,
          durationMs: Date.now() - start,
          output: tail || "(no output)",
        });
      }
    );
  });
}

function recalcPhaseStatus(phase) {
  const tasks = phase.tasks || [];
  if (!tasks.length) return;
  if (tasks.every((t) => t.status === "done" || t.status === "skipped")) {
    phase.status = "done";
  } else if (tasks.some((t) => t.status === "blocked")) {
    phase.status = "blocked";
  } else if (tasks.some((t) => t.status === "in_progress" || t.status === "done")) {
    phase.status = "in_progress";
  } else {
    phase.status = "pending";
  }
}

// === Remote Streamable HTTP MCP (/mcp): Strictly 5 Safe Control-Plane Tools (ZERO shell exec) ===
const MCP_SERVER_INFO = { name: "brain-v2-remote-mcp", version: "1.0.0" };
const MCP_SUPPORTED_VERSIONS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);

function cpGetFleetStatus() {
  runStallWatchdog();
  const fleet = readJson(path.join(OPS_DIR, "FLEET-STATUS.json"), { agents: [] });
  const decisions = readJson(path.join(OPS_DIR, "DECISION-QUEUE.json"), { items: [] });
  const directives = readJson(path.join(OPS_DIR, "DIRECTIVES.json"), { activeBroadcast: null, items: [] });
  const sessions = readJson(path.join(OPS_DIR, "LIVE-SESSIONS.json"), { sessions: [] });
  const projects = parseActiveProjects(readText(path.join(BRAIN_ROOT, "active-projects.md")));
  const mergedSessions = { ...sessions, sessions: mergeSessions(sessions.sessions, discoverLiveSessions(projects)) };
  const board = readJson(path.join(OPS_DIR, "EXECUTION-BOARD.json"), { phases: [] });
  const pendingDecisions = (decisions.items || []).filter((i) => i.status === "pending");
  const unreadDirectives = (directives.items || []).filter((i) => i.status === "unread").slice(0, 10);
  const needsAttention = computeNeedsAttention(mergedSessions, decisions, getMissionWorkersSnapshot());
  return {
    serverTime: new Date().toISOString(),
    needsAttentionCount: needsAttention.length,
    needsAttention,
    agents: (fleet.agents || []).map((a) => ({
      id: a.id,
      name: a.name,
      quotaState: a.quotaState,
      quotaNote: a.quotaNote || "",
      resetAt: a.resetAt || "",
      planTier: a.planTier || "",
      fallbackChain: a.fallbackChain || [],
    })),
    activeBroadcast: directives.activeBroadcast || null,
    pendingDecisionsCount: pendingDecisions.length,
    pendingDecisions: pendingDecisions.slice(0, 10),
    unreadDirectives,
    activeSessions: (mergedSessions.sessions || []).filter((s) => s.status === "running").slice(0, 10),
    boardPhases: (board.phases || []).map((p) => ({
      id: p.id,
      title: p.title,
      status: p.status,
      done: (p.tasks || []).filter((t) => t.status === "done").length,
      total: (p.tasks || []).length,
    })),
  };
}

function cpListDecisions(args = {}) {
  const status = String(args.status || "pending").toLowerCase();
  const limit = Math.max(1, Math.min(30, Number(args.limit) || 10));
  const queue = readJson(path.join(OPS_DIR, "DECISION-QUEUE.json"), { items: [] });
  const items = (queue.items || []).filter((i) => status === "all" || i.status === status).slice(0, limit);
  const recentLog = readText(path.join(OPS_DIR, "DECISIONS.md"))
    .split(/\r?\n/)
    .filter((l) => l.trim().startsWith("- "))
    .slice(-10);
  return { filter: status, count: items.length, items, recentDecisionsLog: recentLog };
}

function cpResolveDecision(args = {}) {
  const id = String(args.id || "").trim();
  const selectedOption = String(args.selectedOption || "").trim();
  if (!id || !selectedOption) throw new Error("id and selectedOption are required");
  const decPath = path.join(OPS_DIR, "DECISION-QUEUE.json");
  const queue = readJson(decPath, { items: [] });
  const item = (queue.items || []).find((i) => i.id === id);
  if (!item) throw new Error(`Decision not found: ${id}`);
  item.status = "resolved";
  item.selectedOption = selectedOption;
  item.resolvedAt = new Date().toISOString();
  queue.updatedAt = item.resolvedAt;
  writeJson(decPath, queue);
  const dateStr = item.resolvedAt.slice(0, 10);
  const logLine = `- **${dateStr} | ${item.id} (${item.project}):** ${item.title} -> **${selectedOption}**\n`;
  fs.appendFileSync(path.join(OPS_DIR, "DECISIONS.md"), logLine, "utf8");
  logTelemetry("decision_resolved", {
    id,
    project: item.project,
    source: "remote-mcp",
    pickedRecommended: selectedOption.toLowerCase().includes("recommended"),
  });
  return { ok: true, item };
}

function cpSendDirective(args = {}) {
  const actionType = String(args.actionType || "NOTE").toUpperCase();
  const message = String(args.message || "").trim();
  const targetId = String(args.targetId || (actionType === "BROADCAST" ? "ALL" : "")).trim();
  const project = String(args.project || "ALL").trim();
  const priority = args.priority === "urgent" ? "urgent" : "normal";
  if (!message) throw new Error("message is required");
  if (!VALID_ACTION_TYPE.has(actionType)) throw new Error(`Invalid actionType: ${actionType}`);
  if (actionType !== "BROADCAST" && !targetId) throw new Error("targetId is required for non-broadcast directives");

  const dirPath = path.join(OPS_DIR, "DIRECTIVES.json");
  const data = readJson(dirPath, { activeBroadcast: null, items: [] });
  const now = new Date().toISOString();

  if (actionType === "BROADCAST") {
    const broadcast = {
      id: "BCAST-" + Date.now().toString(36).toUpperCase(),
      targetId: "ALL",
      project: "ALL",
      actionType: "BROADCAST",
      priority,
      message,
      status: "unread",
      createdAt: now,
    };
    data.activeBroadcast = broadcast;
    data.items = [broadcast, ...(data.items || [])].slice(0, 50);
    data.updatedAt = now;
    writeJson(dirPath, data);
    writeBroadcastMarkdown(broadcast);
    logTelemetry("broadcast_sent", { priority, source: "remote-mcp" });
    return { ok: true, broadcast };
  }

  const entry = {
    id: "DIR-" + Date.now().toString(36).toUpperCase(),
    targetId,
    project,
    actionType,
    message,
    status: "unread",
    createdAt: now,
  };
  data.items = [entry, ...(data.items || [])].slice(0, 50);
  data.updatedAt = now;
  writeJson(dirPath, data);
  logTelemetry("directive_sent", { targetId, project, actionType, source: "remote-mcp" });

  if (actionType === "PAUSE") {
    const sessPath = path.join(OPS_DIR, "LIVE-SESSIONS.json");
    const sessData = readJson(sessPath, { sessions: [] });
    for (const s of sessData.sessions || []) {
      if (s.id === targetId || (s.agentId === targetId && (project === "ALL" || s.project === project))) {
        s.status = "paused";
        s.updatedAt = now;
      }
    }
    sessData.updatedAt = now;
    writeJson(sessPath, sessData);
  }
  return { ok: true, entry };
}

function cpSetAgentQuota(args = {}) {
  const agentId = String(args.agentId || "").trim();
  const quotaState = String(args.quotaState || "").trim();
  if (!agentId || !VALID_QUOTA.has(quotaState)) {
    throw new Error("Invalid agentId or quotaState (must be green, yellow-conserve, or red-exhausted)");
  }
  const fleetPath = path.join(OPS_DIR, "FLEET-STATUS.json");
  const fleet = readJson(fleetPath, { agents: [] });
  const agent = (fleet.agents || []).find((a) => a.id === agentId);
  if (!agent) throw new Error(`Agent not found: ${agentId}`);
  agent.quotaState = quotaState;
  if (typeof args.quotaNote === "string") agent.quotaNote = args.quotaNote;
  if (typeof args.resetAt === "string") agent.resetAt = args.resetAt;
  fleet.updatedAt = new Date().toISOString();
  writeJson(fleetPath, fleet);
  telemetryCache.ts = 0;
  logTelemetry("quota_change", { agentId, quotaState, source: "remote-mcp" });
  return { ok: true, agent };
}

let _lanIpCache = { ts: 0, ip: null };
function detectLanIpv4Cached() {
  const now = Date.now();
  if (_lanIpCache.ts && now - _lanIpCache.ts < 30_000) return _lanIpCache.ip;
  const found = detectLanIpv4();
  _lanIpCache = { ts: now, ip: found };
  return found;
}

function buildLiveSuperViewTree(depth = 3) {
  const fleet = readJson(path.join(OPS_DIR, "FLEET-STATUS.json"), { agents: [] });
  const portfolio = readJson(path.join(OPS_DIR, "PORTFOLIO.json"), { cards: [] });
  const liveSessions = readJson(path.join(OPS_DIR, "LIVE-SESSIONS.json"), { sessions: [] });
  const remoteCfg = readJson(path.join(OPS_DIR, "REMOTE-INSTANCES.json"), { instances: [] });
  const workers = [...ACTIVE_WORKERS.values()].map((w) => ({
    id: w.id,
    agentId: w.cliRunner || w.personaId,
    project: w.project,
    status: w.status,
  }));
  return buildFleetTree({
    fleet,
    portfolio,
    activeSessions: liveSessions.sessions || [],
    activeWorkers: workers,
    remoteInstances: remoteCfg.instances || [],
    hostMeta: {
      tailscaleIp: detectTailscaleIp(),
      lanIp: detectLanIpv4Cached(),
      tunnelUrl: PUBLIC_URL || process.env.MIZAN_TUNNEL_URL || "",
      branch: process.env.MIZAN_GIT_BRANCH || DETECTED_BRANCH,
    },
    depth,
  });
}

function getCfWorkersAiConfig() {
  return {
    enabled: process.env.MIZAN_CF_AI_ENABLED === "1",
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID || "",
    apiToken: process.env.CLOUDFLARE_AI_TOKEN || "",
    model: process.env.MIZAN_CF_AI_MODEL || "@cf/meta/llama-3.2-1b-instruct",
  };
}

function cpMizanTakeover(args = {}) {
  const tree = buildLiveSuperViewTree(2);
  const fleet = readJson(path.join(OPS_DIR, "FLEET-STATUS.json"), { agents: [] });
  const decisions = cpListDecisions({ status: "pending", limit: 10 });
  const dirData = readJson(path.join(OPS_DIR, "DIRECTIVES.json"), { activeBroadcast: null });
  return buildMizanTakeoverPayload({
    tree,
    fleet,
    decisions,
    activeBroadcast: dirData.activeBroadcast || null,
    mode: args.mode || "mobile_compact",
    lang: args.lang === "en" ? "en" : "ar",
  });
}

function cpMizanEscalateAi(args = {}) {
  const prompt = String(args.prompt || "").trim();
  if (!prompt) throw new Error("prompt is required for mizan_escalate_ai");
  const fleet = readJson(path.join(OPS_DIR, "FLEET-STATUS.json"), { agents: [] });
  const fallback = pickRecommendedFleetFallback(fleet);
  const targetId = String(args.agentId || fallback.recommended?.id || "codex").trim();
  const project = String(args.project || "ALL").trim();
  const res = cpSendDirective({
    actionType: "REDIRECT",
    targetId,
    project,
    message: `[ESCALATED FROM EDGE/MOBILE · 0-CF-BYTES] ${prompt}`,
  });
  return { ok: true, escalatedTo: targetId, cloudflareCalled: false, fallbackOptions: fallback.options, directive: res.entry };
}

const REMOTE_MCP_PROMPTS = [
  {
    name: "mizan_takeover",
    description: "Activate Mizan Persona Takeover mode on mobile or remote AI clients so you speak directly with Mizan without opening the dashboard.",
    arguments: [
      { name: "lang", description: "Language: ar (Egyptian Arabic default) or en", required: false },
    ],
  },
];

const REMOTE_MCP_TOOLS = [
  {
    name: "brain_fleet_status",
    description: "Read Brain v2 5-agent fleet quotas, active broadcast, pending decisions, unread directives, active sessions, and board phase progress (read-only).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "mizan_takeover",
    description: "Take over the current mobile/chat AI session with Mizan's concise persona contract + live fleet snapshot so the user talks directly to Mizan via MCP without opening a dashboard.",
    inputSchema: {
      type: "object",
      properties: {
        lang: { type: "string", enum: ["ar", "en"], description: "Persona language (default: ar)" },
        mode: { type: "string", enum: ["mobile_compact", "full"], description: "Snapshot density (default: mobile_compact)" },
      },
    },
  },
  {
    name: "mizan_fleet_tree",
    description: "Return the minimal Super-View hierarchical tree (Root -> Instances -> Projects -> Agents) with quota health and progressive depth.",
    inputSchema: {
      type: "object",
      properties: {
        depth: { type: "integer", description: "Tree depth: 1 (instances), 2 (projects), 3 (agents, default)" },
      },
    },
  },
  {
    name: "mizan_command_agent",
    description: "Route a command to a single agent or group of agents with automatic Zero-PII sensitivity check and quota-aware routing.",
    inputSchema: {
      type: "object",
      properties: {
        targetId: { type: "string", description: "Target agent ID (e.g. codex, opencode, antigravity)" },
        message: { type: "string", description: "Command or note to deliver" },
        project: { type: "string", description: "Optional project name (default: ALL)" },
      },
      required: ["targetId", "message"],
    },
  },
  {
    name: "mizan_broadcast",
    description: "Broadcast a fleet-wide instruction to all healthy active agents (respecting conserved quotas).",
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "Broadcast message" },
        priority: { type: "string", enum: ["normal", "urgent"], description: "Broadcast priority (default: normal)" },
      },
      required: ["message"],
    },
  },
  {
    name: "mizan_escalate_ai",
    description: "Escalate a sensitive, code-heavy, or deep prompt directly to a trusted Fleet AI (Codex/Antigravity/Ollama) with 0 bytes sent to Cloudflare Workers AI.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Full technical prompt for the trusted fleet AI" },
        agentId: { type: "string", description: "Optional explicit fleet AI (auto-picks healthiest green agent if omitted)" },
        project: { type: "string", description: "Optional project scope" },
      },
      required: ["prompt"],
    },
  },
  {
    name: "brain_list_decisions",
    description: "List decisions from ops/DECISION-QUEUE.json filtered by status (pending, resolved, or all) plus recent DECISIONS.md entries (read-only).",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["pending", "resolved", "all"], description: "Filter by status (default: pending)" },
        limit: { type: "integer", description: "Max items to return (default 10, max 30)" },
      },
    },
  },
  {
    name: "brain_resolve_decision",
    description: "Approve or resolve a pending decision in ops/DECISION-QUEUE.json and append the audit entry to ops/DECISIONS.md.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Decision ID (e.g. DEC-001)" },
        selectedOption: { type: "string", description: "Chosen option text" },
      },
      required: ["id", "selectedOption"],
    },
  },
  {
    name: "brain_send_directive",
    description: "Send a control-plane directive (NOTE, PAUSE, REDIRECT, SHIFT_MODEL) to an agent/session, or a fleet-wide BROADCAST (updates ops/DIRECTIVES.json and ops/BROADCAST.md).",
    inputSchema: {
      type: "object",
      properties: {
        actionType: { type: "string", enum: ["NOTE", "PAUSE", "REDIRECT", "SHIFT_MODEL", "BROADCAST"] },
        message: { type: "string", description: "Directive or broadcast message" },
        targetId: { type: "string", description: "Agent ID or session ID (omit or use 'ALL' for BROADCAST)" },
        project: { type: "string", description: "Optional project name (default: ALL)" },
        priority: { type: "string", enum: ["normal", "urgent"], description: "Broadcast priority (default: normal)" },
      },
      required: ["actionType", "message"],
    },
  },
  {
    name: "brain_set_agent_quota",
    description: "Update an agent's quota state (green, yellow-conserve, red-exhausted) in ops/FLEET-STATUS.json.",
    inputSchema: {
      type: "object",
      properties: {
        agentId: { type: "string", description: "Agent ID (antigravity, claude-code, codex, opencode, cursor)" },
        quotaState: { type: "string", enum: ["green", "yellow-conserve", "red-exhausted"] },
        quotaNote: { type: "string", description: "Optional note on remaining quota" },
        resetAt: { type: "string", description: "Optional quota reset timestamp/note" },
      },
      required: ["agentId", "quotaState"],
    },
  },
];

function handleMcpRpc(msg) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return { jsonrpc: "2.0", id: msg?.id ?? null, error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" } };
  }
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  if (method === "notifications/initialized" || method.startsWith("notifications/")) {
    return null;
  }
  if (method === "server/discover") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2026-07-28",
        stateless: true,
        serverInfo: MCP_SERVER_INFO,
        capabilities: {
          tools: { listChanged: false },
          prompts: { listChanged: false },
          resources: { listChanged: false },
          tasks: { list: true, get: true },
          apps: { ui: true },
        },
        extensions: ["tasks", "apps"],
        _meta: { ttlMs: 60000, cacheScope: "workspace" },
      },
    };
  }
  if (method === "initialize") {
    const requested = params?.protocolVersion;
    const protocolVersion = requested === "2026-07-28"
      ? "2026-07-28"
      : MCP_SUPPORTED_VERSIONS.has(requested) ? requested : "2025-03-26";
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion,
        capabilities: {
          tools: { listChanged: false },
          prompts: { listChanged: false },
          resources: { listChanged: false },
          tasks: { list: true, get: true },
          apps: { ui: true },
        },
        serverInfo: MCP_SERVER_INFO,
      },
    };
  }
  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }
  if (method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        tools: REMOTE_MCP_TOOLS,
        _meta: { ttlMs: 60000, cacheScope: "workspace" },
      },
    };
  }
  if (method === "resources/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        resources: [
          {
            uri: "ui://mizan/control-plane",
            name: "Mizan Control Plane & Agent Picker",
            description: "Interactive MCP 2.0 App showing live 5-agent quotas, pending decisions, and registered agent packs.",
            mimeType: "text/html+mcp",
          },
        ],
        _meta: { ttlMs: 60000, cacheScope: "workspace" },
      },
    };
  }
  if (method === "resources/read") {
    const uri = String(params?.uri || "");
    if (uri === "ui://mizan/control-plane") {
      const fleet = cpGetFleetStatus();
      const decisions = cpListDecisions({ status: "pending" });
      const html = [
        "<!doctype html><html><head><meta charset='utf-8'><style>",
        "body{font-family:system-ui,sans-serif;background:#0f1115;color:#e6edf3;padding:14px;margin:0;font-size:13px}",
        ".card{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:10px 12px;margin-bottom:10px}",
        ".badge{display:inline-block;padding:2px 8px;border-radius:12px;font-size:11px;margin:2px;background:#21262d}",
        "</style></head><body>",
        "<div class='card'><strong>Mizan Control Plane (MCP 2.0 App)</strong><div>",
        ...(fleet.agents || []).map((a) => `<span class='badge'>${a.id}: ${a.quotaState || "green"}</span>`),
        "</div></div>",
        `<div class='card'><strong>Pending Decisions (${(decisions.items || []).length})</strong><ul>`,
        ...(decisions.items || []).slice(0, 5).map((d) => `<li>${d.project || ""}: ${d.title || d.id}</li>`),
        "</ul></div></body></html>",
      ].join("");
      return {
        jsonrpc: "2.0",
        id,
        result: {
          contents: [{ uri, mimeType: "text/html+mcp", text: html }],
        },
      };
    }
    return { jsonrpc: "2.0", id, error: { code: -32002, message: `Resource not found: ${uri}` } };
  }
  if (method === "tasks/list") {
    const tasks = [...ACTIVE_WORKERS.values()].map((w) => ({
      taskId: w.id,
      status: w.status || "running",
      project: w.project,
      role: w.personaName,
      branch: w.branch || "local",
      blockerReason: w.blockerReason || null,
      updatedAt: w.lastOutputAt || w.startedAt,
    }));
    return { jsonrpc: "2.0", id, result: { tasks, _meta: { ttlMs: 5000, cacheScope: "session" } } };
  }
  if (method === "tasks/get") {
    const taskId = String(params?.taskId || "");
    const w = ACTIVE_WORKERS.get(taskId);
    if (!w) return { jsonrpc: "2.0", id, error: { code: -32002, message: `Task not found: ${taskId}` } };
    return {
      jsonrpc: "2.0",
      id,
      result: {
        taskId: w.id,
        status: w.status || "running",
        project: w.project,
        role: w.personaName,
        branch: w.branch || "local",
        lastSnippet: w.lastSnippet || "",
        blockerReason: w.blockerReason || null,
        updatedAt: w.lastOutputAt || w.startedAt,
      },
    };
  }
  if (method === "prompts/list") {
    return { jsonrpc: "2.0", id, result: { prompts: REMOTE_MCP_PROMPTS } };
  }
  if (method === "prompts/get") {
    const pName = String(params?.name || "");
    if (pName === "mizan_takeover") {
      const payload = cpMizanTakeover({ lang: params?.arguments?.lang || "ar" });
      return {
        jsonrpc: "2.0",
        id,
        result: {
          description: "Mizan Persona Takeover for direct mobile/chat fleet control",
          messages: [
            {
              role: "user",
              content: {
                type: "text",
                text: `${payload.personaContract}\n\nLIVE SNAPSHOT:\n${JSON.stringify(payload.liveSnapshot, null, 2)}`,
              },
            },
          ],
        },
      };
    }
    return { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown prompt: ${pName}` } };
  }
  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments || {};
    try {
      let data;
      if (name === "brain_fleet_status") data = cpGetFleetStatus();
      else if (name === "mizan_takeover") data = cpMizanTakeover(args);
      else if (name === "mizan_fleet_tree") data = buildLiveSuperViewTree(args.depth ?? 3);
      else if (name === "mizan_command_agent") {
        const sens = analyzePromptSensitivity(args.message);
        const sent = cpSendDirective({ actionType: "NOTE", targetId: args.targetId, project: args.project || "ALL", message: args.message });
        data = { ok: true, routedLocally: true, sensitivity: sens, directive: sent.entry };
      }
      else if (name === "mizan_broadcast") data = cpSendDirective({ actionType: "BROADCAST", targetId: "ALL", project: "ALL", priority: args.priority || "normal", message: args.message });
      else if (name === "mizan_escalate_ai") data = cpMizanEscalateAi(args);
      else if (name === "brain_list_decisions") data = cpListDecisions(args);
      else if (name === "brain_resolve_decision") data = cpResolveDecision(args);
      else if (name === "brain_send_directive") data = cpSendDirective(args);
      else if (name === "brain_set_agent_quota") data = cpSetAgentQuota(args);
      else throw new Error(`Tool not allowed or unknown: ${name}`);

      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        result: { isError: true, content: [{ type: "text", text: err?.message || "Tool execution failed" }] },
      };
    }
  }
  if (isNotification) return null;
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
}

function getMcpCorsHeaders(req) {
  const headers = {
    "Cache-Control": "no-store",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, Accept, Mcp-Session-Id, MCP-Protocol-Version, X-Brain-Token",
    "Access-Control-Expose-Headers": "Mcp-Session-Id",
  };
  if (req.headers.origin) {
    headers["Access-Control-Allow-Origin"] = req.headers.origin;
    headers["Vary"] = "Origin";
  }
  return headers;
}

async function handleMcpEndpoint(req, res) {
  const cors = getMcpCorsHeaders(req);

  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    res.end();
    return;
  }

  if (!isAuthorized(req)) {
    res.writeHead(401, {
      ...cors,
      "Content-Type": "application/json; charset=utf-8",
      "WWW-Authenticate": 'Bearer realm="brain-v2-mcp"',
    });
    res.end(JSON.stringify({ error: "Unauthorized: valid Bearer token required (see ops/.ac-token)" }));
    return;
  }

  if (req.method === "GET") {
    // Stateless Streamable HTTP MCP: return 405 to indicate no unsolicited SSE stream
    res.writeHead(405, {
      ...cors,
      Allow: "POST, DELETE, OPTIONS",
      "Content-Type": "application/json; charset=utf-8",
    });
    res.end(JSON.stringify({ error: "SSE stream not offered; use POST /mcp for Streamable HTTP JSON-RPC" }));
    return;
  }

  if (req.method === "DELETE") {
    res.writeHead(200, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method !== "POST") {
    res.writeHead(405, { ...cors, Allow: "POST, DELETE, OPTIONS", "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Method not allowed" }));
    return;
  }

  let payload;
  try {
    payload = await parseBody(req);
  } catch (err) {
    res.writeHead(400, { ...cors, "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: err?.message || "Parse error" } }));
    return;
  }

  const sessionId =
    (typeof req.headers["mcp-session-id"] === "string" && req.headers["mcp-session-id"].trim()) ||
    crypto.randomUUID();

  if (Array.isArray(payload)) {
    const responses = payload.map((item) => handleMcpRpc(item)).filter(Boolean);
    if (!responses.length) {
      res.writeHead(202, { ...cors, "Mcp-Session-Id": sessionId });
      res.end();
      return;
    }
    res.writeHead(200, { ...cors, "Content-Type": "application/json; charset=utf-8", "Mcp-Session-Id": sessionId });
    res.end(JSON.stringify(responses));
    return;
  }

  const response = handleMcpRpc(payload);
  if (response === null) {
    res.writeHead(202, { ...cors, "Mcp-Session-Id": sessionId });
    res.end();
    return;
  }
  res.writeHead(200, { ...cors, "Content-Type": "application/json; charset=utf-8", "Mcp-Session-Id": sessionId });
  res.end(JSON.stringify(response));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const guard = checkHostAndOrigin(req, url.pathname);
    if (!guard.ok) {
      sendJson(res, 403, { error: guard.reason });
      return;
    }

    if (url.pathname === "/mcp") {
      const policy = loadEnterprisePolicy();
      if (policy?.disableRemoteMcp) {
        sendJson(res, 403, { error: "Remote /mcp disabled by Enterprise Policy (ops/POLICY.json)" });
        return;
      }
      await handleMcpEndpoint(req, res);
      return;
    }

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html" || url.pathname === "/portfolio" || url.pathname === "/super" || url.pathname === "/companion")) {
      const targetFile = url.pathname === "/portfolio" ? "portfolio.html" : url.pathname === "/super" ? "super.html" : url.pathname === "/companion" ? "companion.html" : "index.html";
      const html = readText(path.join(__dirname, targetFile));
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
      });
      res.end(html);
      return;
    }

    if (req.method === "GET" && url.pathname.startsWith("/plugins/")) {
      const file = url.pathname.slice("/plugins/".length);
      if (!/^[a-z0-9_-]+\.js$/i.test(file)) {
        sendJson(res, 400, { error: "Invalid plugin filename" });
        return;
      }
      const pluginPath = path.join(__dirname, "plugins", file);
      if (!fs.existsSync(pluginPath)) {
        sendJson(res, 404, { error: "Plugin not found" });
        return;
      }
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(readText(pluginPath));
      return;
    }

    if (req.method === "OPTIONS" && url.pathname.startsWith("/api/web-bridge/") && req.headers.origin && /^chrome-extension:\/\/[a-z]{32}$/i.test(req.headers.origin)) {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": req.headers.origin,
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
      });
      res.end();
      return;
    }

    if (req.method === "GET" && url.pathname === "/manifest.json") {
      const manifestPath = path.join(__dirname, "manifest.json");
      if (!fs.existsSync(manifestPath)) {
        sendJson(res, 404, { error: "manifest.json not found" });
        return;
      }
      res.writeHead(200, {
        "Content-Type": "application/manifest+json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(readText(manifestPath));
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/health") {
      const boundPort = server.address()?.port || PORT;
      sendJson(res, 200, {
        ok: true,
        service: "mizan-action-center",
        pid: process.pid,
        port: boundPort,
        activeWorkers: ACTIVE_WORKERS.size,
        uptimeSec: Math.round(process.uptime()),
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/auth/pair") {
      const lock = checkAuthLockout(req);
      if (lock.locked) {
        res.writeHead(429, { "Content-Type": "application/json; charset=utf-8", "Retry-After": String(lock.retryAfterSec) });
        res.end(JSON.stringify({ error: `Too many failed auth attempts. Retry in ${lock.retryAfterSec}s.` }));
        return;
      }
      const flags = loadSecurityFlags(OPS_DIR);
      if (flags.corrupt) {
        sendJson(res, 503, { error: "Security flags file is corrupt; failing closed." });
        return;
      }
      if (!flags.enableQrPair) {
        sendJson(res, 403, { error: "QR pairing is disabled by security-flags.json" });
        return;
      }
      const body = await parseBody(req);
      const code = String(body.code || "").trim();
      const totpInput = String(body.totp || "").trim();
      const isLoopback = isDirectLoopback(req);
      const totpSecret = loadTotpSecret(OPS_DIR);
      const needTotp = isLoopback ? flags.requireTotpLocal : flags.requireTotpRemote;
      if (needTotp) {
        if (!totpSecret) {
          sendJson(res, 503, { error: "Offline TOTP is enforced by policy but .totp-secret is missing (fail closed)." });
          return;
        }
        if (!totpInput) {
          sendJson(res, 401, { error: "6-digit Offline TOTP code required", totpRequired: true });
          return;
        }
        if (!verifyTotp(totpSecret, totpInput)) {
          recordAuthFailure(req);
          sendJson(res, 401, { error: "Invalid 6-digit TOTP code", totpRequired: true });
          return;
        }
      }
      if (!PAIRING_STORE.consume(code)) {
        recordAuthFailure(req);
        sendJson(res, 401, { error: "Invalid or expired pairing code" });
        return;
      }
      clearAuthFailure(req);
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true, token: AC_TOKEN }));
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      const cleanRemote = String(req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
      const isLocalOrTailscale = isDirectLoopback(req) || (!req.headers?.["cf-connecting-ip"] && isTailscaleIpv4(cleanRemote));
      // Allow exact 192-bit timing-safe Bearer token from localhost/Tailscale to immediately clear stale poll lockouts (e.g. right after .ac-token rotation).
      if (isLocalOrTailscale && isAuthorized(req)) {
        clearAuthFailure(req);
      } else {
        const lock = checkAuthLockout(req);
        if (lock.locked) {
          res.writeHead(429, { "Content-Type": "application/json; charset=utf-8", "Retry-After": String(lock.retryAfterSec) });
          res.end(JSON.stringify({ error: `Too many failed auth attempts. Retry in ${lock.retryAfterSec}s.` }));
          return;
        }
        if (!isAuthorized(req)) {
          recordAuthFailure(req);
          sendJson(res, 401, { error: "Unauthorized: valid Bearer token required (see ops/.ac-token)" });
          return;
        }
        clearAuthFailure(req);
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        invalidateStateCache();
      }
    }

    if (req.method === "POST" && url.pathname === "/api/security/webhook") {
      const body = await parseBody(req);
      const webhookUrl = String(body.url || "").trim();
      const hookPath = path.join(OPS_DIR, ".notify-webhook");
      if (!webhookUrl) {
        if (fs.existsSync(hookPath)) fs.unlinkSync(hookPath);
        sendJson(res, 200, { ok: true, configured: false });
        return;
      }
      if (!/^https:\/\//i.test(webhookUrl)) {
        sendJson(res, 400, { error: "Webhook URL must use https://" });
        return;
      }
      fs.writeFileSync(hookPath, webhookUrl + "\n", { encoding: "utf8", mode: 0o600 });
      sendJson(res, 200, { ok: true, configured: true });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/security/flags") {
      const isDemo = url.searchParams.get("demo") === "1";
      sendJson(res, 200, {
        ok: true,
        flags: loadSecurityFlags(OPS_DIR),
        totpConfigured: Boolean(loadTotpSecret(OPS_DIR)),
        tailscaleIp: isDemo ? null : detectTailscaleIp(),
        publicUrl: isDemo ? null : (PUBLIC_URL || null),
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/ui/features") {
      const cfg = loadUiFeatures();
      sendJson(res, 200, { ok: true, branch: DETECTED_BRANCH, hasSuperView: HAS_SUPER_VIEW, ...cfg });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/ui/features") {
      const body = await parseBody(req);
      const id = String(body.id || "").trim();
      const ch = String(body.channel || "").trim();
      if (!id || (ch !== "rnd" && ch !== "public")) {
        sendJson(res, 400, { error: "Provide valid feature id and channel ('rnd' or 'public')." });
        return;
      }
      const cfg = loadUiFeatures();
      const item = (cfg.features || []).find((f) => f.id === id);
      if (!item) {
        sendJson(res, 404, { error: `Unknown UI feature id: ${id}` });
        return;
      }
      item.channel = ch;
      saveUiFeatures(cfg);
      invalidateStateCache();
      sendJson(res, 200, { ok: true, feature: item, features: cfg.features });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/security/flags") {
      const body = await parseBody(req);
      const cur = loadSecurityFlags(OPS_DIR);
      const next = {
        enableQrPair: body.enableQrPair !== undefined ? Boolean(body.enableQrPair) : cur.enableQrPair,
        requireTotpLocal: body.requireTotpLocal !== undefined ? Boolean(body.requireTotpLocal) : cur.requireTotpLocal,
        requireTotpRemote: body.requireTotpRemote !== undefined ? Boolean(body.requireTotpRemote) : cur.requireTotpRemote,
      };
      if ((next.requireTotpLocal || next.requireTotpRemote) && !loadTotpSecret(OPS_DIR)) {
        sendJson(res, 400, { error: "Configure Offline TOTP secret first before enforcing TOTP." });
        return;
      }
      const saved = saveSecurityFlags(next, OPS_DIR);
      sendJson(res, 200, { ok: true, flags: saved, totpConfigured: Boolean(loadTotpSecret(OPS_DIR)) });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/security/qr-pair") {
      const flags = loadSecurityFlags(OPS_DIR);
      if (!flags.enableQrPair) {
        sendJson(res, 403, { error: "QR pairing is disabled in Security Flags." });
        return;
      }
      const body = await parseBody(req);
      const boundPort = server.address()?.port || PORT;
      const tsIp = detectTailscaleIp();
      const tunnelUrl = String(body.tunnelUrl || PUBLIC_URL || process.env.MIZAN_TUNNEL_URL || "").trim();
      const wantCloud = (body.mode === "cloud" || Boolean(body.usePublic) || Boolean(body.useTunnel)) && Boolean(tunnelUrl);
      let baseOrigin = `http://127.0.0.1:${boundPort}`;
      let qrMode = "local";
      let localOnlyWarning = null;
      if (body.prefer || body.mode === "lan") {
        const resolved = resolveQrBaseOrigin({
          boundPort,
          tailscaleIp: tsIp,
          lanIp: detectLanIpv4Cached(),
          tunnelUrl,
          prefer: body.prefer || body.mode,
        });
        baseOrigin = resolved.baseOrigin;
        qrMode = resolved.mode;
        localOnlyWarning = resolved.localOnlyWarning;
      } else if (wantCloud) {
        baseOrigin = tunnelUrl.replace(/\/+$/, "");
        qrMode = "cloud";
      } else if ((body.mode === "tailscale" || Boolean(body.useTailscale)) && Boolean(tsIp)) {
        baseOrigin = `http://${tsIp}:${boundPort}`;
        qrMode = "tailscale";
      }
      const issued = PAIRING_STORE.issue();
      const pairUrl = `${baseOrigin}/#pair=${issued.code}`;
      const svg = renderQrSvg(pairUrl, { pixelSize: 184 });
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true, mode: qrMode, localOnlyWarning, code: issued.code, expiresAtMs: issued.expiresAtMs, ttlSec: issued.ttlSec, pairUrl, svg }));
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/security/totp/setup") {
      const body = await parseBody(req);
      let secret = loadTotpSecret(OPS_DIR);
      if (!secret || body.reset === true) {
        secret = generateTotpSecret();
        saveTotpSecret(secret, OPS_DIR);
      }
      const uri = buildOtpAuthUri({ secret, account: "Founder", issuer: "Mizan" });
      const svg = renderQrSvg(uri, { pixelSize: 184 });
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true, configured: true, uri, svg }));
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/security/totp/verify") {
      const body = await parseBody(req);
      const secret = loadTotpSecret(OPS_DIR);
      if (!secret) {
        sendJson(res, 400, { error: "Offline TOTP is not configured yet." });
        return;
      }
      const valid = verifyTotp(secret, String(body.code || ""));
      sendJson(res, 200, { ok: true, valid });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/surface/cards") {
      const target = url.searchParams.get("target");
      const active = SURFACE_CARD_QUEUE.filter((c) => !c.resolvedAction);
      const items = target
        ? active.map((c) => ({ ...c, formatted: formatForSurface(c, target) }))
        : active;
      sendJson(res, 200, { ok: true, schema: "mizan.surface.v1", count: items.length, cards: items }, req);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/surface/cards") {
      const body = await parseBody(req);
      try {
        const card = createSurfaceCard({
          id: body.id || `surf-${Date.now().toString(36)}`,
          kind: body.kind || "status",
          title: body.title || "Mizan",
          summary: body.summary || "",
          actions: Array.isArray(body.actions) && body.actions.length ? body.actions : ["ack"],
          ttlSec: body.ttlSec,
          source: body.source || "action-center",
        });
        SURFACE_CARD_QUEUE.unshift(card);
        if (SURFACE_CARD_QUEUE.length > SURFACE_CARD_MAX) SURFACE_CARD_QUEUE.length = SURFACE_CARD_MAX;
        sendJson(res, 201, { ok: true, card }, req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message || "Invalid surface card" }, req);
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/surface/action") {
      const body = await parseBody(req);
      const check = validateSurfaceAction(body);
      if (!check.ok) {
        sendJson(res, 400, { ok: false, error: check.error }, req);
        return;
      }
      const card = SURFACE_CARD_QUEUE.find((c) => c.id === body.cardId);
      if (!card) {
        sendJson(res, 404, { ok: false, error: `Unknown cardId '${body.cardId}'` }, req);
        return;
      }
      card.resolvedAction = body.action;
      card.resolvedAt = new Date().toISOString();
      sendJson(res, 200, { ok: true, cardId: card.id, action: card.resolvedAction, resolvedAt: card.resolvedAt }, req);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/state") {
      const full = getFullState();
      const isDemo = url.searchParams.get("demo") === "1";
      sendJson(res, 200, isDemo ? buildDemoSafeState(full) : full, req);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/portfolio") {
      sendJson(res, 200, await getPortfolio());
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/super-view") {
      const depth = Number(url.searchParams.get("depth") || 3);
      const tree = buildLiveSuperViewTree(depth);
      const cfEmail = typeof req.headers["cf-access-authenticated-user-email"] === "string"
        ? req.headers["cf-access-authenticated-user-email"].trim()
        : null;
      sendJson(res, 200, {
        ok: true,
        tree,
        meta: {
          tailscaleIp: detectTailscaleIp(),
          lanIp: detectLanIpv4Cached(),
          tunnelUrl: PUBLIC_URL || process.env.MIZAN_TUNNEL_URL || null,
          authenticatedUser: cfEmail,
          cfWorkersAiEnabled: process.env.MIZAN_CF_AI_ENABLED === "1",
        },
      }, req);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/super-view/command") {
      const body = await parseBody(req);
      const prompt = String(body.prompt || "").trim();
      if (!prompt) {
        sendJson(res, 400, { error: "prompt is required" }, req);
        return;
      }
      const tree = buildLiveSuperViewTree(3);
      const fleet = readJson(path.join(OPS_DIR, "FLEET-STATUS.json"), { agents: [] });
      const routed = await routeCommandWithGuard({
        prompt,
        tree,
        fleet,
        mode: body.mode || "single",
        selectedAgents: Array.isArray(body.selectedAgents) ? body.selectedAgents : [],
        cfAiConfig: getCfWorkersAiConfig(),
        allowExternalAi: body.allowExternalAi !== false,
      });
      if (routed.needsHandover) {
        sendJson(res, 200, routed, req);
        return;
      }
      const dispatched = [];
      if (routed.mode === "broadcast") {
        dispatched.push(cpSendDirective({ actionType: "BROADCAST", targetId: "ALL", project: body.project || "ALL", message: prompt }));
      } else {
        for (const targetId of routed.targets || []) {
          dispatched.push(cpSendDirective({ actionType: "NOTE", targetId, project: body.project || "ALL", message: prompt }));
        }
      }
      sendJson(res, 200, { ...routed, dispatchedCount: dispatched.length }, req);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/super-view/escalate") {
      const body = await parseBody(req);
      try {
        const resEsc = cpMizanEscalateAi({ agentId: body.agentId, prompt: body.prompt, project: body.project });
        sendJson(res, 200, resEsc, req);
      } catch (err) {
        sendJson(res, 400, { error: err?.message || "Escalation failed" }, req);
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/fleet/quota") {
      const body = await parseBody(req);
      const { agentId, quotaState, quotaNote, resetAt } = body;
      if (!agentId || !VALID_QUOTA.has(quotaState)) {
        sendJson(res, 400, { error: "Invalid agentId or quotaState" });
        return;
      }
      const fleetPath = path.join(OPS_DIR, "FLEET-STATUS.json");
      const fleet = readJson(fleetPath, { agents: [] });
      const agent = (fleet.agents || []).find((a) => a.id === agentId);
      if (!agent) {
        sendJson(res, 404, { error: "Agent not found" });
        return;
      }
      agent.quotaState = quotaState;
      if (typeof quotaNote === "string") agent.quotaNote = quotaNote;
      if (typeof resetAt === "string") agent.resetAt = resetAt;
      fleet.updatedAt = new Date().toISOString();
      writeJson(fleetPath, fleet);
      telemetryCache.ts = 0;
      logTelemetry("quota_change", { agentId, quotaState });
      sendJson(res, 200, { ok: true, agent });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/decisions/resolve") {
      const body = await parseBody(req);
      const { id, selectedOption } = body;
      if (!id || !selectedOption) {
        sendJson(res, 400, { error: "id and selectedOption are required" });
        return;
      }
      const decPath = path.join(OPS_DIR, "DECISION-QUEUE.json");
      const queue = readJson(decPath, { items: [] });
      const item = (queue.items || []).find((i) => i.id === id);
      if (!item) {
        sendJson(res, 404, { error: "Decision not found" });
        return;
      }
      item.status = "resolved";
      item.selectedOption = selectedOption;
      item.resolvedAt = new Date().toISOString();
      queue.updatedAt = item.resolvedAt;
      writeJson(decPath, queue);

      const dateStr = item.resolvedAt.slice(0, 10);
      const logLine = `- **${dateStr} | ${item.id} (${item.project}):** ${item.title} -> **${selectedOption}**\n`;
      fs.appendFileSync(path.join(OPS_DIR, "DECISIONS.md"), logLine, "utf8");
      logTelemetry("decision_resolved", {
        id,
        project: item.project,
        pickedRecommended: String(selectedOption).toLowerCase().includes("recommended"),
      });
      sendJson(res, 200, { ok: true, item });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/board/task") {
      const body = await parseBody(req);
      const { phaseId, taskId, status } = body;
      if (!phaseId || !taskId || !VALID_TASK_STATUS.has(status)) {
        sendJson(res, 400, { error: "Invalid phaseId, taskId, or status" });
        return;
      }
      const boardPath = path.join(OPS_DIR, "EXECUTION-BOARD.json");
      const board = readJson(boardPath, { phases: [] });
      const phase = (board.phases || []).find((p) => p.id === phaseId);
      const task = phase ? (phase.tasks || []).find((t) => t.id === taskId) : null;
      if (!task) {
        sendJson(res, 404, { error: "Task not found" });
        return;
      }
      task.status = status;
      recalcPhaseStatus(phase);
      board.updatedAt = new Date().toISOString();
      writeJson(boardPath, board);
      sendJson(res, 200, { ok: true, task, phaseStatus: phase.status });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/directives/send") {
      const body = await parseBody(req);
      const { targetId, project, actionType = "NOTE", message } = body;
      if (!targetId || !message || !VALID_ACTION_TYPE.has(actionType)) {
        sendJson(res, 400, { error: "targetId, valid actionType, and message are required" });
        return;
      }
      const dirPath = path.join(OPS_DIR, "DIRECTIVES.json");
      const data = readJson(dirPath, { activeBroadcast: null, items: [] });
      const now = new Date().toISOString();
      const entry = {
        id: "DIR-" + Date.now().toString(36).toUpperCase(),
        targetId,
        project: project || "ALL",
        actionType,
        message: String(message).trim(),
        status: "unread",
        createdAt: now,
      };
      data.items = [entry, ...(data.items || [])].slice(0, 50);
      data.updatedAt = now;
      writeJson(dirPath, data);
      logTelemetry("directive_sent", { targetId, project: entry.project, actionType });

      if (actionType === "PAUSE") {
        const sessPath = path.join(OPS_DIR, "LIVE-SESSIONS.json");
        const sessData = readJson(sessPath, { sessions: [] });
        for (const s of sessData.sessions || []) {
          if (s.id === targetId || (s.agentId === targetId && (!project || s.project === project))) {
            s.status = "paused";
            s.updatedAt = now;
          }
        }
        sessData.updatedAt = now;
        writeJson(sessPath, sessData);
      }

      sendJson(res, 200, { ok: true, entry });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/directives/broadcast") {
      const body = await parseBody(req);
      const { message, priority = "normal" } = body;
      if (!message || !String(message).trim()) {
        sendJson(res, 400, { error: "message is required" });
        return;
      }
      const dirPath = path.join(OPS_DIR, "DIRECTIVES.json");
      const data = readJson(dirPath, { activeBroadcast: null, items: [] });
      const now = new Date().toISOString();
      const broadcast = {
        id: "BCAST-" + Date.now().toString(36).toUpperCase(),
        targetId: "ALL",
        project: "ALL",
        actionType: "BROADCAST",
        priority: priority === "urgent" ? "urgent" : "normal",
        message: String(message).trim(),
        status: "unread",
        createdAt: now,
      };
      data.activeBroadcast = broadcast;
      data.items = [broadcast, ...(data.items || [])].slice(0, 50);
      data.updatedAt = now;
      writeJson(dirPath, data);
      logTelemetry("broadcast_sent", { priority: broadcast.priority });
      writeBroadcastMarkdown(broadcast);
      sendJson(res, 200, { ok: true, broadcast });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/directives/clear-broadcast") {
      const dirPath = path.join(OPS_DIR, "DIRECTIVES.json");
      const data = readJson(dirPath, { activeBroadcast: null, items: [] });
      data.activeBroadcast = null;
      data.updatedAt = new Date().toISOString();
      writeJson(dirPath, data);
      writeBroadcastMarkdown(null);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/directives/ack") {
      const body = await parseBody(req);
      const dirPath = path.join(OPS_DIR, "DIRECTIVES.json");
      const data = readJson(dirPath, { activeBroadcast: null, items: [] });
      const item = (data.items || []).find((i) => i.id === body.id);
      if (item) {
        item.status = "acked";
        data.updatedAt = new Date().toISOString();
        writeJson(dirPath, data);
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/missions/recommend") {
      const body = await parseBody(req);
      const goal = String(body.goal || "").toLowerCase();
      const personasCfg = readJson(path.join(OPS_DIR, "PERSONAS.json"), { maxConcurrentWorkers: 3, personas: [] });
      const fleet = readJson(path.join(OPS_DIR, "FLEET-STATUS.json"), { agents: [] });
      const quotaMap = Object.fromEntries((fleet.agents || []).map((a) => [a.id, a.quotaState]));

      const scored = (personasCfg.personas || []).map((p) => {
        const kwHits = (p.keywords || []).filter((k) => goal.includes(k)).length;
        const q = quotaMap[p.preferredAgent] || "green";
        const quotaPenalty = q === "red-exhausted" ? -10 : q === "yellow-conserve" ? -3 : 1;
        return { ...p, quotaState: q, score: kwHits * 3 + quotaPenalty };
      });
      scored.sort((a, b) => b.score - a.score);
      const recommended = scored.filter((p) => p.quotaState !== "red-exhausted").slice(0, 2);
      sendJson(res, 200, { ok: true, recommended, allPersonas: scored });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/missions/launch") {
      const body = await parseBody(req);
      const r = await launchMission(body);
      sendJson(res, r.status, r.body);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/runs") {
      sendJson(res, 200, { ok: true, runs: runsSnapshot() });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/runs/stream") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
        "X-Content-Type-Options": "nosniff",
      });
      sseAdd(res);
      return;
    }

    const runDetailMatch = url.pathname.match(/^\/api\/runs\/([^/]+)\/detail$/);
    if (req.method === "GET" && runDetailMatch) {
      const id = decodeURIComponent(runDetailMatch[1]);
      if (!RUN_ID_RE.test(id)) { sendJson(res, 400, { error: "invalid runId" }); return; }
      const d = runDetail(id);
      if (!d) { sendJson(res, 404, { error: "unknown run" }); return; }
      sendJson(res, 200, d, req);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/analytics") {
      sendJson(res, 200, { ok: true, kpis: computeKpis({ sinceMs: Date.now() - 7 * 24 * 3600 * 1000 }) });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/runs") {
      const body = await parseBody(req);
      const goal = String(body.goal || "").trim();
      if (!goal) { sendJson(res, 400, { error: "goal is required" }); return; }
      if (goal.length > 4000) { sendJson(res, 400, { error: "goal too long (max 4000 chars)" }); return; }
      const { norm, map } = allowedProjectPaths();
      const projectPath = path.resolve(expandHome(String(body.projectPath || "").trim()) || BRAIN_ROOT);
      if (!map.has(norm(projectPath))) {
        sendJson(res, 400, { error: "projectPath is not BRAIN_ROOT or a known project" });
        return;
      }
      const project = String(body.project || "").trim().slice(0, 80) || map.get(norm(projectPath));
      const created = createRuns({ project, projectPath, goal, autoRunAll: Boolean(body.autoRunAll) });
      await startRun(created[0].run_id);
      const ids = new Set(created.map((r) => r.run_id));
      sendJson(res, 200, { ok: true, runs: runsSnapshot().filter((r) => ids.has(r.run_id)) });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/runs/action") {
      const body = await parseBody(req);
      try {
        const r = await handleRunAction(body);
        sendJson(res, r.status, r.body);
      } catch (e) {
        if (/^illegal transition|^unknown run/.test(String(e?.message))) sendJson(res, 409, { error: e.message });
        else throw e;
      }
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/missions/logs") {
      const id = String(url.searchParams.get("id") || "").replace(/[^A-Za-z0-9_-]/g, "");
      const logFile = path.join(MISSION_LOGS_DIR, `${id}.log`);
      let text = readText(logFile);
      if (!text && ACTIVE_WORKERS.has(id)) {
        const w = ACTIVE_WORKERS.get(id);
        text = [
          `[${w.id}] ${w.personaName} (${w.cliRunner}) | status=${w.status}`,
          w.goal ? `Prompt: ${w.goal}` : "",
          w.blockerReason ? `\nError / Blocker:\n${w.blockerReason}` : "",
          w.finalAnswer ? `\nAnswer:\n${w.finalAnswer}` : (w.lastSnippet ? `\nStatus:\n${w.lastSnippet}` : ""),
        ].filter(Boolean).join("\n");
      }
      const tail = text.length > 5000 ? "...(truncated)...\n" + text.slice(-5000) : text;
      sendJson(res, 200, { ok: true, id, output: tail || "(waiting for output...)" });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/missions/kill") {
      const body = await parseBody(req);
      const w = ACTIVE_WORKERS.get(body.id);
      if (!w) {
        sendJson(res, 404, { error: "Worker not found" });
        return;
      }
      killProcessTree(w.proc);
      releasePortBlock(w.id);
      w.status = "stopped";
      w.blockerReason = null;
      updateLiveSession({
        id: w.id,
        project: w.project,
        agentId: w.cliRunner,
        role: `${w.personaName} (PID ${w.pid})`,
        status: "done",
        currentTask: "Terminated by founder",
        branch: "mission",
        updatedAt: new Date().toISOString(),
      });
      logTelemetry("mission_killed", { id: w.id, personaId: w.personaId });
      sendJson(res, 200, { ok: true, id: w.id });
      return;
    }

    if (req.method === "POST" && (url.pathname === "/api/missions/pause" || url.pathname === "/api/missions/resume")) {
      const body = await parseBody(req);
      const id = String(body.id || "").trim();
      const isPause = url.pathname.endsWith("/pause");
      if (!id) {
        sendJson(res, 400, { error: "id is required" });
        return;
      }
      const now = new Date().toISOString();
      const w = ACTIVE_WORKERS.get(id);
      if (w) {
        w.status = isPause ? "paused" : "running";
        w.lastOutputAt = Date.now();
        if (!isPause) w.blockerReason = null;
      }
      const sessPath = path.join(OPS_DIR, "LIVE-SESSIONS.json");
      const sessData = readJson(sessPath, { sessions: [] });
      const s = (sessData.sessions || []).find((x) => x.id === id);
      if (s) {
        s.status = isPause ? "paused" : "running";
        if (!isPause) s.blockerReason = null;
        s.updatedAt = now;
        sessData.updatedAt = now;
        writeJson(sessPath, sessData);
      }
      cpSendDirective({
        actionType: isPause ? "PAUSE" : "NOTE",
        targetId: id,
        project: body.project || s?.project || w?.project || "ALL",
        message: isPause ? "Paused from Project Cockpit" : "Resumed from Project Cockpit",
      });
      sendJson(res, 200, { ok: true, id, status: isPause ? "paused" : "running" });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/missions/input") {
      const body = await parseBody(req);
      const id = String(body.id || "").trim();
      const text = String(body.text || "").trim();
      const project = String(body.project || "ALL").trim();
      if (!id || !text) {
        sendJson(res, 400, { error: "id and text are required" });
        return;
      }
      const w = ACTIVE_WORKERS.get(id);
      if (w && w.proc && w.proc.stdin && !w.proc.stdin.destroyed && w.status !== "done" && w.status !== "stopped") {
        w.proc.stdin.write(text + "\n");
        w.lastOutputAt = Date.now();
        w.blockerReason = null;
        if (w.status === "stalled") w.status = "running";
        fs.appendFileSync(w.logFile, `\n>>> [FOUNDER INPUT] ${text}\n`, "utf8");
        sendJson(res, 200, { ok: true, id, delivery: "stdin" });
        return;
      }
      const dir = cpSendDirective({ actionType: "REDIRECT", targetId: id, project, message: text });
      // Persist queued reply for --resume delivery (fixes closeStdin dead-reply trap)
      const queuePath = path.join(OPS_DIR, "PENDING-REPLIES.json");
      const queue = readJson(queuePath, { items: [] });
      const replyEntry = {
        id: `RPL-${Date.now().toString(36).toUpperCase()}`,
        targetId: id,
        project,
        text,
        status: "queued",
        createdAt: new Date().toISOString(),
      };
      queue.items = [replyEntry, ...(queue.items || [])].slice(0, 100);
      writeJson(queuePath, queue);

      // Clear active waiting_input/stalled alert once founder responds
      DISMISSED_DISCOVERED.set(id, Date.now());
      discoveryCache.ts = 0;
      const sessPath = path.join(OPS_DIR, "LIVE-SESSIONS.json");
      const sessData = readJson(sessPath, { sessions: [] });
      const sItem = (sessData.sessions || []).find((x) => x.id === id);
      if (sItem) {
        sItem.status = "running";
        sItem.blockerReason = null;
        sItem.updatedAt = new Date().toISOString();
        sessData.updatedAt = sItem.updatedAt;
        writeJson(sessPath, sessData);
      }
      const tsIp = detectTailscaleIp();
      const lensPort = Number(process.env.MIZAN_LENS_PORT || 4750);
      const lensUrl = `http://${tsIp || "127.0.0.1"}:${lensPort}/`;
      sendJson(res, 200, { ok: true, id, delivery: "queued-resume", reply: replyEntry, entry: dir.entry, lensUrl });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/projects/board/task") {
      const body = await parseBody(req);
      const project = String(body.project || "").trim();
      if (!project) {
        sendJson(res, 400, { error: "project is required" });
        return;
      }
      const projects = parseActiveProjects(readText(path.join(BRAIN_ROOT, "active-projects.md")));
      const projMeta = projects.find((p) => p.project.toLowerCase() === project.toLowerCase());
      const { boardPath, board } = loadProjectBoard(project, projMeta?.path || "");
      const phaseId = String(body.phaseId || board.phases[0]?.id || "active-sprint").trim();
      let phase = (board.phases || []).find((p) => p.id === phaseId);
      if (!phase) {
        phase = { id: phaseId, name: String(body.phaseName || "Active Sprint"), status: "in_progress", tasks: [] };
        board.phases.push(phase);
      }

      if (body.action === "add") {
        const title = String(body.title || "").trim();
        if (!title) {
          sendJson(res, 400, { error: "title is required" });
          return;
        }
        const task = {
          id: "T-" + Date.now().toString(36).toUpperCase().slice(-5),
          title,
          owner: String(body.owner || "Founder").trim(),
          status: VALID_TASK_STATUS.has(body.status) ? body.status : "pending",
        };
        phase.tasks.push(task);
        recalcPhaseStatus(phase);
        board.updatedAt = new Date().toISOString();
        writeJson(boardPath, board);
        sendJson(res, 200, { ok: true, task, board });
        return;
      }

      const task = (phase.tasks || []).find((t) => t.id === body.taskId);
      if (!task || !VALID_TASK_STATUS.has(body.status)) {
        sendJson(res, 400, { error: "Valid taskId and status are required" });
        return;
      }
      task.status = body.status;
      recalcPhaseStatus(phase);
      board.updatedAt = new Date().toISOString();
      writeJson(boardPath, board);
      sendJson(res, 200, { ok: true, task, board });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/arena/models") {
      const fleet = readJson(path.join(OPS_DIR, "FLEET-STATUS.json"), { agents: [] });
      sendJson(res, 200, { ok: true, models: getArenaModels(fleet.agents || []) });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/arena/run") {
      const body = await parseBody(req);
      const prompt = String(body.prompt || "").trim();
      const project = String(body.project || "Global Arena").trim();
      const requested = Array.isArray(body.models) ? body.models.map((m) => String(m).trim()).filter(Boolean) : [];
      const allowRedOverride = Boolean(body.allowRedOverride);
      if (!prompt || !requested.length || requested.length > 4) {
        sendJson(res, 400, { error: "prompt and 1-4 models are required" });
        return;
      }

      const fleet = readJson(path.join(OPS_DIR, "FLEET-STATUS.json"), { agents: [] });
      const catalog = Object.fromEntries(getArenaModels(fleet.agents || []).map((m) => [m.id, m]));
      const selected = [];
      for (const id of requested) {
        const meta = catalog[id];
        if (!meta) {
          sendJson(res, 400, { error: `Unknown Arena model: ${id}` });
          return;
        }
        if (meta.quotaState === "red-exhausted" && !allowRedOverride) {
          sendJson(res, 409, { error: `Quota Guard blocked '${meta.label}' (red-exhausted). Pass allowRedOverride: true to override.` });
          return;
        }
        selected.push(meta);
      }

      const runId = "AR-" + Date.now().toString(36).toUpperCase();
      const run = {
        id: runId,
        prompt,
        project,
        createdAt: new Date().toISOString(),
        models: {},
        clients: new Set(),
      };
      ARENA_RUNS.set(runId, run);

      const projects = parseActiveProjects(readText(path.join(BRAIN_ROOT, "active-projects.md")));
      const projMeta = projects.find((p) => p.project.toLowerCase() === project.toLowerCase());
      const cwd = projMeta?.path && fs.existsSync(projMeta.path) ? projMeta.path : BRAIN_ROOT;

      for (const m of selected) {
        const startedAt = Date.now();
        run.models[m.id] = { id: m.id, label: m.label, status: "running", text: "", latencyMs: 0, error: null };
        const spec = buildCliCommand(m.id, prompt, cwd);
        if (!spec) {
          run.models[m.id].status = "error";
          run.models[m.id].error = "CLI runner unavailable";
          continue;
        }
        const proc = spawn(spec.cmd, spec.args, { cwd: spec.cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
        const timeout = setTimeout(() => {
          killProcessTree(proc);
          run.models[m.id].status = "error";
          run.models[m.id].error = "Timed out (120s)";
          emitArenaEvent(run, "model_done", { modelId: m.id, ...run.models[m.id] });
        }, 120_000);

        const onData = (chunk) => {
          const text = chunk.toString("utf8");
          run.models[m.id].text += text;
          run.models[m.id].latencyMs = Date.now() - startedAt;
          emitArenaEvent(run, "chunk", { modelId: m.id, chunk: text, latencyMs: run.models[m.id].latencyMs });
        };
        proc.stdout.on("data", onData);
        proc.stderr.on("data", onData);
        proc.on("error", (err) => {
          clearTimeout(timeout);
          run.models[m.id].status = "error";
          run.models[m.id].error = err.message;
          run.models[m.id].latencyMs = Date.now() - startedAt;
          emitArenaEvent(run, "model_done", { modelId: m.id, ...run.models[m.id] });
          persistArenaRun(run);
        });
        proc.on("close", (code) => {
          clearTimeout(timeout);
          if (run.models[m.id].status === "running") {
            run.models[m.id].status = code === 0 ? "done" : "error";
            if (code !== 0 && !run.models[m.id].error) run.models[m.id].error = `Exit code ${code}`;
          }
          run.models[m.id].latencyMs = Date.now() - startedAt;
          emitArenaEvent(run, "model_done", { modelId: m.id, ...run.models[m.id] });
          const allDone = Object.values(run.models).every((x) => x.status !== "running");
          if (allDone) {
            persistArenaRun(run);
            emitArenaEvent(run, "run_done", { runId: run.id });
            for (const client of run.clients) {
              try { client.end(); } catch {}
            }
            run.clients.clear();
          }
        });
      }

      logTelemetry("arena_run", { project, models: selected.map((m) => m.id) });
      sendJson(res, 200, { ok: true, runId, models: run.models });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/arena/run") {
      const runId = String(url.searchParams.get("runId") || "");
      const run = ARENA_RUNS.get(runId);
      if (!run) {
        sendJson(res, 404, { error: "Arena run not found" });
        return;
      }
      sendJson(res, 200, { ok: true, id: run.id, prompt: run.prompt, project: run.project, models: run.models });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/arena/stream") {
      const runId = String(url.searchParams.get("runId") || "");
      const run = ARENA_RUNS.get(runId);
      if (!run) {
        sendJson(res, 404, { error: "Arena run not found" });
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      res.write(`event: snapshot\ndata: ${JSON.stringify({ id: run.id, prompt: run.prompt, project: run.project, models: run.models })}\n\n`);
      const allDone = Object.values(run.models).every((x) => x.status !== "running");
      if (allDone) {
        res.write(`event: run_done\ndata: ${JSON.stringify({ runId: run.id })}\n\n`);
        res.end();
        return;
      }
      run.clients.add(res);
      req.on("close", () => run.clients.delete(res));
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/arena/promote") {
      const body = await parseBody(req);
      const project = String(body.project || "").trim();
      const title = String(body.title || "").trim();
      const winnerModel = String(body.winnerModel || "Arena").trim();
      if (!project || !title) {
        sendJson(res, 400, { error: "project and title are required" });
        return;
      }
      const projects = parseActiveProjects(readText(path.join(BRAIN_ROOT, "active-projects.md")));
      const projMeta = projects.find((p) => p.project.toLowerCase() === project.toLowerCase());
      const { boardPath, board } = loadProjectBoard(project, projMeta?.path || "");
      if (!board.phases.length) {
        board.phases.push({ id: "active-sprint", name: "Active Sprint", status: "in_progress", tasks: [] });
      }
      const task = {
        id: "AR-" + Date.now().toString(36).toUpperCase().slice(-5),
        title: title.slice(0, 160),
        owner: `Arena (${winnerModel})`,
        status: "pending",
      };
      board.phases[0].tasks.unshift(task);
      recalcPhaseStatus(board.phases[0]);
      board.updatedAt = new Date().toISOString();
      writeJson(boardPath, board);
      logTelemetry("arena_promoted", { project, winnerModel });
      sendJson(res, 200, { ok: true, task, board });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/sessions/clear-blocker") {
      const body = await parseBody(req);
      const id = String(body.id || "").trim();
      if (!id) {
        sendJson(res, 400, { error: "id is required" });
        return;
      }
      const sessPath = path.join(OPS_DIR, "LIVE-SESSIONS.json");
      const sessData = readJson(sessPath, { sessions: [] });
      const item = (sessData.sessions || []).find((s) => s.id === id);
      if (item) {
        item.status = "idle";
        item.blockerReason = null;
        item.updatedAt = new Date().toISOString();
        sessData.updatedAt = item.updatedAt;
        writeJson(sessPath, sessData);
      }
      const w = ACTIVE_WORKERS.get(id);
      if (w && (w.status === "stalled" || w.status === "failed")) {
        w.blockerReason = null;
        if (w.status === "stalled") w.status = "running";
        w.lastOutputAt = Date.now();
      }
      DISMISSED_DISCOVERED.set(id, Date.now());
      discoveryCache.ts = 0;
      sendJson(res, 200, { ok: true, id });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/knowledge/search") {
      const q = String(url.searchParams.get("q") || "").trim();
      const limit = Number(url.searchParams.get("limit") || 10);
      sendJson(res, 200, { ok: true, query: q, hits: searchKnowledgeLocal(q, limit) });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/lessons/candidates") {
      const cfg = loadAiOsPluginConfig(BRAIN_ROOT);
      if (!cfg.installed) {
        sendJson(res, 200, { ok: true, installed: false, status: "not_installed", items: [] });
        return;
      }
      try {
        const kRes = await fetch(`${cfg.url}/lessons?status=candidate&count=200`, {
          signal: AbortSignal.timeout(4000),
        });
        if (!kRes.ok) {
          sendJson(res, 200, { ok: false, installed: true, status: "error", error: `Kernel HTTP ${kRes.status}`, items: [] });
          return;
        }
        const items = await kRes.json();
        sendJson(res, 200, {
          ok: true,
          installed: true,
          status: "healthy",
          items: Array.isArray(items) ? items : [],
        });
      } catch (err) {
        sendJson(res, 200, {
          ok: false,
          installed: true,
          status: "down",
          error: err?.message || "Kernel unreachable",
          items: [],
        });
      }
      return;
    }

    const lessonStatusMatch = url.pathname.match(/^\/api\/lessons\/([^/]+)\/status$/);
    if (req.method === "POST" && lessonStatusMatch) {
      const lessonId = decodeURIComponent(lessonStatusMatch[1]);
      const body = await parseBody(req);
      const nextStatus = String(body.status || "").trim();
      if (nextStatus !== "Validated" && nextStatus !== "Retired") {
        sendJson(res, 400, { error: "status must be 'Validated' or 'Retired'" });
        return;
      }
      const cfg = loadAiOsPluginConfig(BRAIN_ROOT);
      if (!cfg.installed) {
        sendJson(res, 503, { ok: false, installed: false, status: "not_installed", error: "ai-os plugin not installed" });
        return;
      }
      try {
        const kRes = await fetch(`${cfg.url}/lessons/${encodeURIComponent(lessonId)}/status`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: nextStatus }),
          signal: AbortSignal.timeout(8000),
        });
        if (!kRes.ok) {
          const detail = await kRes.text().catch(() => "");
          sendJson(res, kRes.status >= 400 && kRes.status < 600 ? kRes.status : 502, {
            ok: false,
            error: detail || `Kernel HTTP ${kRes.status}`,
          });
          return;
        }
        let agentSync = null;
        if (nextStatus === "Validated") {
          agentSync = syncAgentsFromLessons(BRAIN_ROOT, {
            homeDir: process.env.BRAIN_SYNC_HOME || os.homedir(),
          });
        }
        logActivity({
          category: "decision",
          action: "lesson_review",
          project: "Brain v2",
          agent: "owner",
          status: "ok",
          summary: `Lesson ${lessonId} -> ${nextStatus}${agentSync?.ok ? ` (synced ${agentSync.synced.length} agents)` : ""}`,
        });
        sendJson(res, 200, { ok: true, id: lessonId, status: nextStatus, agentSync });
      } catch (err) {
        sendJson(res, 502, { ok: false, error: err?.message || "Kernel unreachable" });
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/knowledge/distill-preview") {
      const body = await parseBody(req);
      if (typeof body.markdown === "string") {
        sendJson(res, 200, { ok: true, mode: "scan_markdown", result: scanInboundMarkdown(body.markdown) });
        return;
      }
      const result = distillLesson(body);
      sendJson(res, result.ok ? 200 : 422, result);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/audit/verify") {
      sendJson(res, 200, verifyAuditTrail());
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/route") {
      const body = await parseBody(req);
      const decision = selectRoute({
        capability: body.capability,
        brainRoot: BRAIN_ROOT,
        cwd: body.cwd ? expandHome(String(body.cwd)) : null,
      });
      sendJson(res, decision.ok ? 200 : 400, decision);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/router/brief") {
      sendJson(res, 200, {
        ok: true,
        router: readJson(path.join(OPS_DIR, "CAPABILITY-ROUTER.json"), null),
        brief: readText(path.join(OPS_DIR, "ROUTER-BRIEF.md")),
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/router/refresh") {
      const body = await parseBody(req);
      const summary = await updateRouterIntel({
        brainRoot: BRAIN_ROOT,
        offline: Boolean(body.offline),
      });
      sendJson(res, 200, {
        ok: true,
        summary,
        router: readJson(path.join(OPS_DIR, "CAPABILITY-ROUTER.json"), null),
        brief: readText(path.join(OPS_DIR, "ROUTER-BRIEF.md")),
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/router/outcome") {
      const body = await parseBody(req);
      if (!body.capability || !body.agentId) {
        sendJson(res, 400, { error: "capability and agentId are required" });
        return;
      }
      const resOutcome = recordRouteOutcome({
        capability: String(body.capability),
        agentId: String(body.agentId),
        passed: Boolean(body.passed),
        durationMs: Number(body.durationMs || 0),
        project: String(body.project || "unknown"),
        notes: String(body.notes || ""),
        brainRoot: BRAIN_ROOT,
      });
      sendJson(res, 200, { ok: true, ...resOutcome });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/plugins") {
      sendJson(res, 200, { ok: true, plugins: listLayoutPlugins() });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/feeds") {
      sendJson(res, 200, { ok: true, ...getFeedsConfig() });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/feeds/sync") {
      const body = await parseBody(req);
      const cfg = getFeedsConfig();
      const target =
        String(body.source || "").trim() ||
        cfg.feeds.find((f) => f.id === body.feedId)?.source ||
        cfg.feeds[0]?.source ||
        "";
      if (!target) {
        sendJson(res, 400, { error: "No feed source configured or provided" });
        return;
      }
      try {
        const policy = loadEnterprisePolicy();
        let trustedKeyIds = Array.isArray(body.trustedKeyIds) ? body.trustedKeyIds : null;
        if (policy?.requireTrustedKeysForFeeds) {
          if (!policy.trustedKeyIds.length) {
            sendJson(res, 403, { error: "Enterprise Policy requires trustedKeyIds in ops/POLICY.json" });
            return;
          }
          trustedKeyIds = policy.trustedKeyIds;
        }
        const resSync = syncCommunityFeed({
          source: target,
          brainRoot: BRAIN_ROOT,
          trustedKeyIds,
        });
        logActivity({
          category: "control-plane",
          action: "community_feed_synced",
          project: "Brain v2",
          agent: "founder",
          status: "ok",
          summary: `Synced signed feed (${resSync.acceptedCount} accepted, ${resSync.rejectedCount} rejected)`,
        });
        sendJson(res, 200, resSync);
      } catch (err) {
        sendJson(res, 400, { error: err.message });
      }
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/kaizen/candidates") {
      sendJson(res, 200, { ok: true, candidates: getKaizenCandidates(12) });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/roi/summary") {
      const fleet = readJson(path.join(OPS_DIR, "FLEET-STATUS.json"), { agents: [] });
      sendJson(res, 200, { ok: true, roi: computeLocalRoi(computeLiveTelemetry(fleet)) });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/onboarding/status") {
      const projects = parseActiveProjects(readText(path.join(BRAIN_ROOT, "active-projects.md")));
      const connectScript = path.join(BRAIN_ROOT, "hub-mcp", "connect.mjs");
      let connectStatus = null;
      if (fs.existsSync(connectScript)) {
        try {
          const out = execFileSync(process.execPath, [connectScript, "--status", "--json"], {
            cwd: BRAIN_ROOT,
            encoding: "utf8",
            windowsHide: true,
            timeout: 5000,
          });
          connectStatus = JSON.parse(out);
        } catch {}
      }
      const commDir = path.join(BRAIN_ROOT, "knowledge", "community");
      let communityFiles = 0;
      try {
        if (fs.existsSync(commDir)) {
          communityFiles = fs.readdirSync(commDir).filter((f) => f.toLowerCase().endsWith(".md")).length;
        }
      } catch {}
      sendJson(res, 200, {
        ok: true,
        needsOnboarding: projects.length === 0,
        projectsCount: projects.length,
        communityFiles,
        connectStatus,
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/onboarding/add-project") {
      const body = await parseBody(req);
      const project = String(body.project || "").replace(/\|/g, "-").trim();
      const rawPath = String(body.path || "").trim();
      const stack = String(body.stack || "Workspace").replace(/\|/g, "-").trim();
      const notes = String(body.notes || "-").replace(/\|/g, "-").trim();
      if (!project || !rawPath) {
        sendJson(res, 400, { error: "project and path are required" });
        return;
      }
      const resolvedPath = expandHome(rawPath);
      if (!fs.existsSync(resolvedPath)) {
        sendJson(res, 400, { error: `Path does not exist on disk: ${resolvedPath}` });
        return;
      }
      const apPath = path.join(BRAIN_ROOT, "active-projects.md");
      let existing = readText(apPath);
      if (!existing.trim()) {
        existing = "# Active Projects\n\n| Project | Path | Stack | Notes |\n| :--- | :--- | :--- | :--- |\n";
        fs.writeFileSync(apPath, existing, "utf8");
      }
      const row = `| ${project} | \`${rawPath}\` | ${stack} | ${notes} |\n`;
      const prefix = existing.endsWith("\n") ? "" : "\n";
      fs.appendFileSync(apPath, prefix + row, "utf8");
      telemetryCache.ts = 0;
      logActivity({
        category: "control-plane",
        action: "project_added",
        project,
        agent: "founder",
        status: "ok",
        summary: `Added project '${project}' (${rawPath}) via Setup Wizard`,
      });
      sendJson(res, 200, { ok: true, project, path: rawPath, stack });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/onboarding/connect-agents") {
      const body = await parseBody(req);
      const dryRun = body.dryRun !== false;
      const connectScript = path.join(BRAIN_ROOT, "hub-mcp", "connect.mjs");
      if (!fs.existsSync(connectScript)) {
        sendJson(res, 404, { error: "hub-mcp/connect.mjs not found" });
        return;
      }
      const args = [connectScript, "--json"];
      if (dryRun) args.push("--dry-run");
      if (body.noCli) args.push("--no-cli");
      try {
        const out = execFileSync(process.execPath, args, {
          cwd: BRAIN_ROOT,
          encoding: "utf8",
          windowsHide: true,
          timeout: 15000,
        });
        const parsed = JSON.parse(out);
        if (!dryRun) {
          logActivity({
            category: "mcp",
            action: "agents_autoconnected",
            project: "Brain v2",
            agent: "founder",
            status: "ok",
            summary: "Connected hub-mcp across installed coding agents via Setup Wizard",
          });
        }
        sendJson(res, 200, { ok: true, dryRun, result: parsed });
      } catch (err) {
        sendJson(res, 500, { error: err.stderr || err.message || "connect.mjs failed" });
      }
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/worktrees") {
      const project = String(url.searchParams.get("project") || "").trim();
      const id = String(url.searchParams.get("id") || "").trim();
      const projects = parseActiveProjects(readText(path.join(BRAIN_ROOT, "active-projects.md")));
      const projMeta = projects.find((p) => p.project.toLowerCase() === project.toLowerCase());
      const targetDir = expandHome(String(url.searchParams.get("path") || projMeta?.path || "").trim());
      if (!targetDir || !fs.existsSync(targetDir)) {
        sendJson(res, 400, { error: "Valid project or path is required" });
        return;
      }
      if (id) {
        try {
          sendJson(res, 200, { ok: true, ...getWorktreeDiff(targetDir, id) });
        } catch (err) {
          sendJson(res, 400, { error: err.message });
        }
        return;
      }
      sendJson(res, 200, { ok: true, project: project || path.basename(targetDir), worktrees: listProjectWorktrees(targetDir) });
      return;
    }

    if (req.method === "POST" && (url.pathname === "/api/worktrees/merge" || url.pathname === "/api/worktrees/remove")) {
      const body = await parseBody(req);
      const project = String(body.project || "").trim();
      const id = String(body.id || "").trim();
      const projects = parseActiveProjects(readText(path.join(BRAIN_ROOT, "active-projects.md")));
      const projMeta = projects.find((p) => p.project.toLowerCase() === project.toLowerCase());
      const targetDir = expandHome(String(body.path || projMeta?.path || "").trim());
      if (!targetDir || !fs.existsSync(targetDir) || !id) {
        sendJson(res, 400, { error: "Valid project/path and worktree id are required" });
        return;
      }
      try {
        const isMerge = url.pathname.endsWith("/merge");
        const result = isMerge
          ? mergeWorktree(targetDir, id, { autoCommit: Boolean(body.autoCommit) })
          : removeWorktree(targetDir, id);
        logActivity({
          category: "control-plane",
          action: isMerge ? "worktree_merged" : "worktree_removed",
          project: project || path.basename(targetDir),
          agent: "founder",
          status: "ok",
          summary: `${isMerge ? "Merged & cleaned" : "Discarded"} worktree ${id} (${result.branch})`,
        });
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 409, { error: err.message });
      }
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/projects/lint-agents") {
      const project = String(url.searchParams.get("project") || "").trim();
      const projects = parseActiveProjects(readText(path.join(BRAIN_ROOT, "active-projects.md")));
      const projMeta = projects.find((p) => p.project.toLowerCase() === project.toLowerCase());
      const targetDir = expandHome(String(url.searchParams.get("path") || projMeta?.path || "").trim());
      if (!targetDir || !fs.existsSync(targetDir)) {
        sendJson(res, 400, { error: "Valid project or path is required" });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        project: project || path.basename(targetDir),
        path: targetDir,
        lint: lintAgentsFile(targetDir),
        fsWarning: detectFsHazard(targetDir),
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/projects/receipt") {
      const project = String(url.searchParams.get("project") || "").trim();
      const projects = parseActiveProjects(readText(path.join(BRAIN_ROOT, "active-projects.md")));
      const projMeta = projects.find((p) => p.project.toLowerCase() === project.toLowerCase());
      const targetDir = expandHome(String(url.searchParams.get("path") || projMeta?.path || "").trim());
      const receipt = evaluateVerificationReceipt(project || path.basename(targetDir), targetDir);
      sendJson(res, 200, { ok: true, project: project || path.basename(targetDir), receipt });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/projects/verify-diff") {
      const body = await parseBody(req);
      const project = String(body.project || "").trim();
      const reviewer = String(body.reviewer || (process.env.BRAIN_AC_TEST_MOCK_ARENA === "1" ? "mock-echo" : "opencode")).trim();
      const projects = parseActiveProjects(readText(path.join(BRAIN_ROOT, "active-projects.md")));
      const projMeta = projects.find((p) => p.project.toLowerCase() === project.toLowerCase());
      const targetDir = expandHome(String(body.path || projMeta?.path || "").trim());
      if (!targetDir || !fs.existsSync(targetDir)) {
        sendJson(res, 400, { error: "Valid project path is required" });
        return;
      }

      const tree = computeGitTreeHash(targetDir);
      if (!tree) {
        sendJson(res, 400, { error: "Git diff failed (not a git repo or HEAD missing)" });
        return;
      }
      const { gitHead, statusOut, diffOut, diffHash } = tree;
      const projKey = project || path.basename(targetDir);

      if (!statusOut && !diffOut) {
        const receipt = saveVerificationReceipt(projKey, targetDir, {
          verdict: "CLEAN",
          reviewer,
          gitHead,
          diffHash,
          diffLines: 0,
          statusFiles: 0,
        });
        sendJson(res, 200, {
          ok: true,
          verdict: "CLEAN",
          diffLines: 0,
          reviewer,
          receipt,
          output: "Working tree is clean (no uncommitted changes to verify).",
        });
        return;
      }

      const clippedDiff = diffOut.length > 14000 ? diffOut.slice(0, 14000) + "\n...(truncated)..." : diffOut;
      const reviewPrompt =
        `You are an independent read-only code verifier (Builder/Verifier split). Do NOT edit files.\n` +
        `Inspect ONLY this git status & diff for regressions, security bugs, or scope creep.\n` +
        `Start your response with either "VERDICT: PASS" or "VERDICT: FAIL", followed by max 5 concise bullets.\n\n` +
        `=== git status ===\n${statusOut}\n\n=== git diff ===\n${clippedDiff}`;
      const spec = buildCliCommand(reviewer, reviewPrompt, targetDir);
      if (!spec) {
        sendJson(res, 400, { error: `Unknown verifier runner: ${reviewer}` });
        return;
      }

      const output = await new Promise((resolve) => {
        execFile(spec.cmd, spec.args, { cwd: spec.cwd, timeout: 90000, maxBuffer: 2 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
          const combined = [stdout, stderr].filter(Boolean).join("\n").trim();
          resolve(combined || (err ? err.message : "(no verifier output)"));
        });
      });

      const verdict = /VERDICT:\s*FAIL/i.test(output) ? "FAIL" : /VERDICT:\s*PASS/i.test(output) ? "PASS" : "REVIEWED";
      const diffLines = diffOut ? diffOut.split(/\r?\n/).length : 0;
      const statusFiles = statusOut ? statusOut.split(/\r?\n/).length : 0;
      const receipt = saveVerificationReceipt(projKey, targetDir, {
        verdict,
        reviewer,
        gitHead,
        diffHash,
        diffLines,
        statusFiles,
      });
      logActivity({
        category: "control-plane",
        action: "fresh_diff_verify",
        project: projKey,
        agent: reviewer,
        status: verdict === "FAIL" ? "blocked" : "ok",
        summary: `Verdict=${verdict} (${diffLines} diff lines, hash=${diffHash.slice(0, 8)})`,
      });
      sendJson(res, 200, {
        ok: true,
        verdict,
        reviewer,
        diffLines,
        statusFiles,
        receipt,
        output: output.slice(0, 8000),
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/activity") {
      const category = String(url.searchParams.get("category") || "").trim();
      const limit = Number(url.searchParams.get("limit") || 30);
      sendJson(res, 200, { ok: true, items: readRecentActivity({ category, limit }) });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/activity/log") {
      const body = await parseBody(req);
      if (!body.action && !body.summary) {
        sendJson(res, 400, { error: "action or summary is required" });
        return;
      }
      const row = logActivity(body);
      sendJson(res, 200, { ok: true, entry: row });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/optimizer/state") {
      const state = getSwitchboardState({ brainRoot: BRAIN_ROOT });
      sendJson(res, 200, { ok: true, ...state }, req);
      return;
    }

    // Personal Chrome Extension Web Bridge (DISABLED by default per Founder directive 2026-12-05)
    if (url.pathname.startsWith("/api/web-bridge/") && process.env.MIZAN_ENABLE_WEB_BRIDGE !== "1") {
      sendJson(res, 410, { ok: false, disabled: true, error: "Web Bridge disabled by Founder (set MIZAN_ENABLE_WEB_BRIDGE=1 to re-enable)" }, req);
      return;
    }

    // Personal Chrome Extension Web Bridge (DeepSeek / GLM / ChatGPT / Gemini open tabs)
    if (req.method === "POST" && url.pathname === "/api/web-bridge/dispatch") {
      const body = await parseBody(req);
      const provider = String(body.provider || "").trim();
      const prompt = String(body.prompt || "").trim();
      const project = String(body.project || "Personal Venture OS").trim();
      if (!provider || !prompt) {
        sendJson(res, 400, { error: "provider and prompt are required" });
        return;
      }
      const jobId = `WEB-${Date.now().toString(36).toUpperCase()}`;
      const job = { id: jobId, provider, project, prompt, createdAt: new Date().toISOString(), timeoutMs: 120000 };
      WEB_BRIDGE_QUEUE.push(job);
      ACTIVE_WORKERS.set(jobId, {
        id: jobId,
        pid: 0,
        personaId: "web-bridge",
        personaName: `${provider} (Chrome Tab)`,
        cliRunner: provider,
        project,
        goal: prompt.slice(0, 140),
        readonly: true,
        status: "running",
        startedAt: job.createdAt,
        startedMs: Date.now(),
        lastOutputAt: Date.now(),
        lastSnippet: `Queued for Chrome Extension (${provider})...`,
        recentLines: [],
        errorCounts: new Map(),
        blockerReason: null,
        finalAnswer: "",
        exitCode: null,
        proc: null,
      });
      logActivity({ category: "control-plane", action: "web_bridge_dispatch", project, agent: provider, status: "ok", summary: `Queued web-bridge prompt for ${provider}` });
      sendJson(res, 200, { ok: true, jobId, connectedTabs: [...WEB_BRIDGE_TABS] });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/web-bridge/next") {
      const tabsParam = String(url.searchParams.get("tabs") || "").split(",").map((s) => s.trim()).filter(Boolean);
      WEB_BRIDGE_TABS.clear();
      for (const t of tabsParam) WEB_BRIDGE_TABS.add(t);
      const next = WEB_BRIDGE_QUEUE.shift() || null;
      if (next && ACTIVE_WORKERS.has(next.id)) {
        const w = ACTIVE_WORKERS.get(next.id);
        w.lastOutputAt = Date.now();
        w.lastSnippet = `Claimed by Chrome Extension — sending to ${next.provider} tab...`;
        logActivity({ category: "control-plane", action: "web_bridge_claimed", project: next.project, agent: next.provider, status: "ok", summary: `Extension claimed ${next.id} (tabs: ${tabsParam.join(",")})` });
      }
      sendJson(res, 200, next || {}, req);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/web-bridge/result") {
      const body = await parseBody(req);
      const jobId = String(body.id || "").trim();
      const w = ACTIVE_WORKERS.get(jobId);
      if (w) {
        w.lastOutputAt = Date.now();
        if (body.ok && body.answer) {
          w.status = "completed";
          w.exitCode = 0;
          w.finalAnswer = String(body.answer);
          w.lastSnippet = w.finalAnswer.slice(0, 120);
        } else {
          w.status = body.captchaRequired ? "blocked" : "failed";
          w.exitCode = 1;
          w.blockerReason = String(body.error || "Web bridge failed");
          w.lastSnippet = w.blockerReason.slice(0, 120);
        }
      }
      sendJson(res, 200, { ok: true }, req);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/mcps/toggle") {
      const body = await parseBody(req);
      const isOpenCode = String(body.agent || "").trim() === "opencode";
      const result = toggleMcp({
        agent: body.agent,
        mcp: body.mcp,
        enabled: isOpenCode ? body.enabled : Boolean(body.enabled),
        brainRoot: BRAIN_ROOT,
      });
      if (isOpenCode && !result.ok) {
        sendJson(res, 400, result);
        return;
      }
      logActivity({
        category: "control-plane",
        action: "mcp_toggle",
        agent: result.agent,
        status: "ok",
        summary: `MCP ${result.mcp} -> ${result.enabled ? "ON" : "OFF"} on ${result.agent}`,
      });
      sendJson(res, 200, { ...result, state: getSwitchboardState({ brainRoot: BRAIN_ROOT }) });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/skills/toggle") {
      const body = await parseBody(req);
      const result = toggleSkill({
        skill: body.skill,
        action: body.action,
        sync: Boolean(body.sync),
        brainRoot: BRAIN_ROOT,
      });
      logActivity({
        category: "control-plane",
        action: "skill_toggle",
        status: "ok",
        summary: `Skill ${body.skill || "all"} -> ${body.action}${body.sync ? " (+global sync)" : ""}`,
      });
      sendJson(res, 200, { ...result, state: getSwitchboardState({ brainRoot: BRAIN_ROOT }) });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/actions/run") {
      const body = await parseBody(req);
      const result = await runAllowlistedAction(body.action);
      sendJson(res, result.exitCode === 400 ? 400 : 200, result);
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    const status = Number(err?.statusCode) >= 400 && Number(err?.statusCode) < 600 ? Number(err.statusCode) : 500;
    sendJson(res, status, { error: err?.message || "Internal server error" });
  }
});

server.on("error", (err) => {
  if (err && err.code === "EADDRINUSE") {
    console.log(`\n[Mizan] Action Center is already running on http://${HOST}:${PORT}`);
    console.log(`        Open http://127.0.0.1:${PORT}/ (read Bearer token from ops/.ac-token or scan QR in Security & Mobile)`);
    console.log(`        Or run on another port: node bin/mizan.mjs start --port ${PORT + 1}\n`);
    process.exit(0);
  }
  if (err && err.code === "EACCES") {
    console.error(`\n[Mizan] Permission denied binding to port ${PORT}. Try a higher port: node bin/mizan.mjs start --port 4322\n`);
    process.exit(1);
  }
  console.error(`\n[Mizan] Server error: ${err?.message || err}\n`);
  process.exit(1);
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    for (const h of RUN_TIMERS.values()) clearTimeout(h);
    RUN_TIMERS.clear();
    stopSse();
    process.exit(0);
  });
}

server.listen(PORT, HOST, () => {
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : PORT;
  const tsIp = detectTailscaleIp();
  console.log(`Brain v2 Action Center (Hardened) running at http://${HOST}:${actualPort}`);
  console.log(`Remote Streamable HTTP MCP: http://${HOST}:${actualPort}/mcp (Bearer auth, 5 safe control-plane tools)`);
  console.log(`Token file: ${path.join(OPS_DIR, ".ac-token")} (gitignored; never printed to stdout)`);
  if (TAILSCALE_MODE && tsIp && HOST === "127.0.0.1") {
    const tsServer = http.createServer(server.listeners("request")[0]);
    tsServer.listen(actualPort, tsIp, () => {
      console.log(`Tailscale mobile listener active at http://${tsIp}:${actualPort}/ (bound strictly to Tailscale IP, never 0.0.0.0)`);
    });
  } else if (TAILSCALE_MODE && !tsIp) {
    console.log("Tailscale mode requested, but no 100.64.0.0/10 interface detected; staying bound to 127.0.0.1 (fail-closed).");
  }
  console.log(`Source of truth: ${BRAIN_ROOT}`);
  kernelSupervisor.start();
});
