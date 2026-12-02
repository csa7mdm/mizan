import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

function expandHome(p) {
  if (!p) return p;
  if (p === "~") return os.homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(os.homedir(), p.slice(2));
  return p;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BRAIN_ROOT = path.resolve(__dirname, "..");
const OPS_DIR = path.join(BRAIN_ROOT, "ops");
const TAILSCALE_MODE = process.env.BRAIN_AC_TAILSCALE === "1";
const HOST = TAILSCALE_MODE ? "0.0.0.0" : "127.0.0.1";
const PORT = Number(process.env.BRAIN_AC_PORT || 4321);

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

function detectTailscaleIp() {
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const iface of list || []) {
      if (iface.family === "IPv4" && !iface.internal && isTailscaleIpv4(iface.address)) {
        return iface.address;
      }
    }
  }
  return null;
}

function isAllowedHostname(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "127.0.0.1" || h === "localhost" || h === "::1") return true;
  if (isTailscaleIpv4(h)) return true;
  if (h.endsWith(".ts.net")) return true;
  return false;
}

function checkHostAndOrigin(req) {
  const rawHost = req.headers.host;
  if (!rawHost) return { ok: false, reason: "Missing Host header" };
  let hostName = "";
  try {
    hostName = new URL(`http://${rawHost}`).hostname;
  } catch {
    return { ok: false, reason: "Malformed Host header" };
  }
  if (!isAllowedHostname(hostName)) {
    return { ok: false, reason: `Blocked Host '${hostName}' (DNS rebinding protection)` };
  }
  const rawOrigin = req.headers.origin;
  if (rawOrigin) {
    try {
      const originHost = new URL(rawOrigin).hostname;
      if (!isAllowedHostname(originHost)) {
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

let telemetryCache = { ts: 0, data: null };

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
      maxLessons: 30,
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

  const nodes = (projects || []).map((pr) => {
    const projSessions = (sessions.sessions || [])
      .filter((s) => s.project.toLowerCase() === pr.project.toLowerCase())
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

function getFullState() {
  const board = readJson(path.join(OPS_DIR, "EXECUTION-BOARD.json"), { phases: [] });
  const fleet = readJson(path.join(OPS_DIR, "FLEET-STATUS.json"), { agents: [] });
  const decisions = readJson(path.join(OPS_DIR, "DECISION-QUEUE.json"), { items: [] });
  const decisionsLog = readText(path.join(OPS_DIR, "DECISIONS.md"));
  const liveSessions = readJson(path.join(OPS_DIR, "LIVE-SESSIONS.json"), { sessions: [] });
  const directives = readJson(path.join(OPS_DIR, "DIRECTIVES.json"), { activeBroadcast: null, items: [] });
  const healthSnapshot = readJson(path.join(OPS_DIR, "health-snapshot.json"), null);
  const modelRegistry = readJson(path.join(BRAIN_ROOT, "MODEL-REGISTRY.json"), null);
  const live = computeLiveTelemetry(fleet);

  const enrichedAgents = (fleet.agents || []).map((a) => ({
    ...a,
    metrics: live.agentsMetrics[a.id] || {},
  }));

  const hierarchy = buildHierarchy(live.projects, liveSessions, directives, enrichedAgents);

  return {
    serverTime: new Date().toISOString(),
    board,
    fleet: { ...fleet, agents: enrichedAgents },
    decisions,
    decisionsLog,
    liveSessions,
    directives,
    hierarchy,
    brain: live.brain,
    projects: live.projects,
    healthSnapshot,
    modelRegistry,
    security: {
      hardened: true,
      dnsRebindingGuard: true,
      csrfOriginGuard: true,
      tailscaleMode: TAILSCALE_MODE,
      tailscaleIp: detectTailscaleIp(),
      pushWebhookConfigured: Boolean(readText(path.join(OPS_DIR, ".notify-webhook")).trim()),
    },
  };
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error("Payload too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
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

const server = http.createServer(async (req, res) => {
  try {
    const guard = checkHostAndOrigin(req);
    if (!guard.ok) {
      sendJson(res, 403, { error: guard.reason });
      return;
    }

    const url = new URL(req.url || "/", `http://${req.headers.host || `${HOST}:${PORT}`}`);

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      const html = readText(path.join(__dirname, "index.html"));
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
      });
      res.end(html);
      return;
    }

    if (url.pathname.startsWith("/api/") && !isAuthorized(req)) {
      sendJson(res, 401, { error: "Unauthorized: valid Bearer token required (see ops/.ac-token)" });
      return;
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

    if (req.method === "GET" && url.pathname === "/api/state") {
      sendJson(res, 200, getFullState());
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

    if (req.method === "POST" && url.pathname === "/api/actions/run") {
      const body = await parseBody(req);
      const result = await runAllowlistedAction(body.action);
      sendJson(res, result.exitCode === 400 ? 400 : 200, result);
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    sendJson(res, 500, { error: err?.message || "Internal server error" });
  }
});

server.listen(PORT, HOST, () => {
  const tsIp = detectTailscaleIp();
  console.log(`Brain v2 Action Center (Hardened) running at http://127.0.0.1:${PORT}`);
  console.log(`Token file: ${path.join(OPS_DIR, ".ac-token")} (gitignored)`);
  console.log(`Local unlock URL: http://127.0.0.1:${PORT}/?token=${AC_TOKEN}`);
  if (TAILSCALE_MODE && tsIp) {
    console.log(`Tailscale mobile URL: http://${tsIp}:${PORT}/?token=${AC_TOKEN}`);
  }
  console.log(`Source of truth: ${BRAIN_ROOT}`);
});
