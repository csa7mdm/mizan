#!/usr/bin/env node
/**
 * Optional ai-os-core Kernel Plugin Supervisor, Proxy, Pending Drain & Agent Sync.
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Plugin contract: <BRAIN_ROOT>/ops/plugins.json
 *   { "ai-os": { "exe": ".../Core.Kernel.exe", "url": "http://127.0.0.1:7411" } }
 * If ops/plugins.json or the exe is missing, every feature reports "not installed" and nothing fails.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_URL = "http://127.0.0.1:7411";
const DEFAULT_BACKOFF_MS = [5000, 15000, 60000, 300000];

const FLEET_HEADERS = {
  antigravity: [
    "<!-- brain-v2:identity:antigravity -->",
    "> **Fleet Identity:** You are **Antigravity (`agy`)**: Lead Coordinator, Browser QA, MCP Ops, and Workflow Runner.",
    "> **Peer Agents (4):** Claude Code (deep multi-file/`--worktree`), Codex (independent review/tests), OpenCode Free Tier (`$0` boilerplate, verify-gated), Cursor Entry Plan (tight quota: surgical IDE edits only).",
    "> **Live Ops State:** `~/.claude/brain/ops/FLEET-STATUS.json` | `~/.claude/brain/MODEL-REGISTRY.json` | `~/.claude/brain/active-projects.md` | `~/.claude/brain/ops/DECISIONS.md`",
    "",
    "",
  ].join("\n"),
  codex: [
    "<!-- brain-v2:identity:codex -->",
    "> **Fleet Identity:** You are **Codex CLI / App**: Independent Second-Opinion Reviewer, Diff Auditor, and Edge-Case Unit Test Generator.",
    "> **Peer Agents (4):** Antigravity (Lead/Browser/MCP), Claude Code (deep multi-file/`--worktree`), OpenCode Free Tier (`$0` boilerplate, verify-gated), Cursor Entry Plan (tight quota: surgical IDE edits only).",
    "> **Live Ops State:** `~/.claude/brain/ops/FLEET-STATUS.json` | `~/.claude/brain/MODEL-REGISTRY.json` | `~/.claude/brain/active-projects.md` | `~/.claude/brain/ops/DECISIONS.md`",
    "",
    "",
  ].join("\n"),
  opencode: [
    "<!-- brain-v2:identity:opencode -->",
    "> **Fleet Identity:** You are **OpenCode (Free Tier)**: `$0` Offload Worker for boilerplate, templates, mocks, docs, and mechanical refactors. Every output MUST pass deterministic local checks (`typecheck`/`lint`/`tests`) before merge. Never own security/RLS architecture solo.",
    "> **Peer Agents (4):** Antigravity (Lead/Browser/MCP), Claude Code (deep multi-file/`--worktree`), Codex (independent review/tests), Cursor Entry Plan (tight quota: surgical IDE edits only).",
    "> **Live Ops State:** `~/.claude/brain/ops/FLEET-STATUS.json` | `~/.claude/brain/MODEL-REGISTRY.json` | `~/.claude/brain/active-projects.md` | `~/.claude/brain/ops/DECISIONS.md`",
    "",
    "",
  ].join("\n"),
};

function timestampStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    date.getFullYear() +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    "-" +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}

export function loadAiOsPluginConfig(brainRoot) {
  const pluginsPath = path.join(brainRoot, "ops", "plugins.json");
  if (!fs.existsSync(pluginsPath)) {
    return { installed: false, configured: false, exe: null, url: DEFAULT_URL, reason: "ops/plugins.json missing" };
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(pluginsPath, "utf8").replace(/^\uFEFF/, ""));
  } catch (err) {
    return { installed: false, configured: false, exe: null, url: DEFAULT_URL, reason: `invalid plugins.json: ${err.message}` };
  }
  const entry = parsed && typeof parsed === "object" ? parsed["ai-os"] : null;
  if (!entry || typeof entry !== "object") {
    return { installed: false, configured: false, exe: null, url: DEFAULT_URL, reason: "ai-os entry missing" };
  }
  const exe = typeof entry.exe === "string" && entry.exe.trim() ? entry.exe.trim() : null;
  const rawUrl = typeof entry.url === "string" && entry.url.trim() ? entry.url.trim() : DEFAULT_URL;
  const url = rawUrl.replace(/\/+$/, "");
  const exeExists = Boolean(exe && fs.existsSync(exe));
  return {
    installed: exeExists,
    configured: Boolean(exe),
    exe,
    url,
    reason: exeExists ? null : "exe not found",
  };
}

export function isTcpPortOpen(port, host = "127.0.0.1", timeoutMs = 800) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    let done = false;
    const finish = (open) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

export async function checkKernelHealth(url, timeoutMs = 2500) {
  try {
    const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    return { ok: true, status: res.status };
  } catch (err) {
    return { ok: false, error: err?.message || "unreachable" };
  }
}

export async function launchKernelIfNeeded(brainRoot, { spawnFn = spawn } = {}) {
  const cfg = loadAiOsPluginConfig(brainRoot);
  if (!cfg.installed) {
    return { ok: false, installed: false, status: "not_installed", reason: cfg.reason };
  }
  let port = 7411;
  let host = "127.0.0.1";
  try {
    const u = new URL(cfg.url);
    host = u.hostname || "127.0.0.1";
    port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  } catch {}

  const portBusy = await isTcpPortOpen(port, host);
  if (portBusy) {
    return { ok: true, installed: true, status: "already_running", url: cfg.url };
  }

  try {
    const child = spawnFn(cfg.exe, [], {
      cwd: path.dirname(cfg.exe),
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    if (child && typeof child.unref === "function") child.unref();
    return { ok: true, installed: true, status: "started", pid: child?.pid || null, url: cfg.url };
  } catch (err) {
    return { ok: false, installed: true, status: "spawn_failed", error: err?.message || String(err) };
  }
}

export async function drainPendingLessons(brainRoot, url, { timeoutMs = 5000 } = {}) {
  const pendingPath = path.join(brainRoot, "LESSONS-PENDING.jsonl");
  if (!fs.existsSync(pendingPath)) {
    return { ok: true, drained: 0, failed: 0, remaining: 0, deleted: false };
  }
  const raw = fs.readFileSync(pendingPath, "utf8");
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) {
    try { fs.unlinkSync(pendingPath); } catch {}
    return { ok: true, drained: 0, failed: 0, remaining: 0, deleted: true };
  }

  let drained = 0;
  const remainingLines = [];
  for (const line of lines) {
    let payload;
    try {
      payload = JSON.parse(line);
    } catch {
      remainingLines.push(line);
      continue;
    }
    try {
      const res = await fetch(`${url}/lessons`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) {
        drained += 1;
      } else {
        remainingLines.push(line);
      }
    } catch {
      remainingLines.push(line);
    }
  }

  if (remainingLines.length === 0) {
    fs.unlinkSync(pendingPath);
    return { ok: true, drained, failed: 0, remaining: 0, deleted: true };
  }

  if (drained > 0) {
    fs.writeFileSync(pendingPath, remainingLines.join("\n") + "\n", "utf8");
  }
  return {
    ok: false,
    drained,
    failed: remainingLines.length,
    remaining: remainingLines.length,
    deleted: false,
  };
}

export function syncAgentsFromLessons(brainRoot, { homeDir = os.homedir(), stamp = timestampStamp() } = {}) {
  const corePath = path.join(brainRoot, "AGENTS-CORE.md");
  const lessonsPath = path.join(brainRoot, "LESSONS.md");
  if (!fs.existsSync(corePath) || !fs.existsSync(lessonsPath)) {
    return { ok: false, error: "AGENTS-CORE.md or LESSONS.md missing", synced: [] };
  }
  const coreText = fs.readFileSync(corePath, "utf8");
  const lessonsText = fs.readFileSync(lessonsPath, "utf8");

  const targets = [
    { aid: "codex", dir: path.join(homeDir, ".codex"), file: "AGENTS.md" },
    { aid: "antigravity", dir: path.join(homeDir, ".gemini"), file: "GEMINI.md" },
    { aid: "opencode", dir: path.join(homeDir, ".config", "opencode"), file: "AGENTS.md" },
  ];

  const synced = [];
  for (const t of targets) {
    fs.mkdirSync(t.dir, { recursive: true });
    const dst = path.join(t.dir, t.file);
    let backup = null;
    if (fs.existsSync(dst) && fs.statSync(dst).size > 0) {
      backup = `${dst}.bak-${stamp}`;
      fs.copyFileSync(dst, backup);
    }
    const content = (FLEET_HEADERS[t.aid] || "") + coreText + lessonsText;
    fs.writeFileSync(dst, content, "utf8");
    synced.push({ agent: t.aid, path: dst, backup });
  }
  return { ok: true, stamp, synced };
}

export function createKernelSupervisor({
  brainRoot,
  logActivity = () => {},
  intervalMs = 60000,
  backoffScheduleMs = DEFAULT_BACKOFF_MS,
  spawnFn = spawn,
} = {}) {
  const state = {
    installed: false,
    status: "not_installed",
    url: DEFAULT_URL,
    exe: null,
    lastCheckAt: null,
    lastHealthyAt: null,
    restartAttempts: 0,
    nextRetryAt: null,
    lastError: null,
    lastDrain: null,
  };
  let timer = null;
  let running = false;

  async function tick() {
    if (running) return { ...state };
    running = true;
    try {
      const cfg = loadAiOsPluginConfig(brainRoot);
      state.installed = cfg.installed;
      state.url = cfg.url;
      state.exe = cfg.exe;
      state.lastCheckAt = new Date().toISOString();

      if (!cfg.installed) {
        state.status = "not_installed";
        state.lastError = cfg.reason;
        state.restartAttempts = 0;
        state.nextRetryAt = null;
        return { ...state };
      }

      const prevStatus = state.status;
      const health = await checkKernelHealth(cfg.url);
      if (health.ok) {
        state.status = "healthy";
        state.lastHealthyAt = state.lastCheckAt;
        state.lastError = null;
        state.restartAttempts = 0;
        state.nextRetryAt = null;

        const drain = await drainPendingLessons(brainRoot, cfg.url);
        if (drain.drained > 0 || drain.failed > 0) {
          state.lastDrain = { ...drain, at: state.lastCheckAt };
          logActivity({
            category: "system",
            action: "kernel_pending_drain",
            project: "Brain v2",
            agent: "ai-os-plugin",
            status: drain.ok ? "ok" : "warn",
            summary: `Drained ${drain.drained} pending lesson(s) to ai-os kernel (remaining=${drain.remaining})`,
          });
        } else if (prevStatus !== "healthy") {
          logActivity({
            category: "system",
            action: "kernel_healthy",
            project: "Brain v2",
            agent: "ai-os-plugin",
            status: "ok",
            summary: `ai-os kernel healthy at ${cfg.url}`,
          });
        }
        return { ...state };
      }

      // Unhealthy: apply backoff before attempting restart
      state.lastError = health.error || "health check failed";
      const now = Date.now();
      if (state.nextRetryAt && now < state.nextRetryAt) {
        state.status = "down";
        return { ...state };
      }

      state.status = "restarting";
      const attempt = state.restartAttempts + 1;
      const launch = await launchKernelIfNeeded(brainRoot, { spawnFn });
      state.restartAttempts = attempt;
      const delayMs = backoffScheduleMs[Math.min(attempt - 1, backoffScheduleMs.length - 1)];
      state.nextRetryAt = now + delayMs;
      state.status = launch.ok ? "restarting" : "down";
      logActivity({
        category: "system",
        action: "kernel_restart",
        project: "Brain v2",
        agent: "ai-os-plugin",
        status: launch.ok ? "warn" : "error",
        summary: `ai-os kernel unhealthy (${state.lastError}); restart attempt #${attempt} -> ${launch.status} (next backoff ${Math.round(delayMs / 1000)}s)`,
      });
      return { ...state };
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return;
    tick().catch(() => {});
    timer = setInterval(() => {
      tick().catch(() => {});
    }, intervalMs);
    if (typeof timer.unref === "function") timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function getStatus() {
    return {
      ...state,
      nextRetryAtIso: state.nextRetryAt ? new Date(state.nextRetryAt).toISOString() : null,
    };
  }

  return { start, stop, tick, getStatus };
}

function normalizeLessonRule(raw) {
  let s = String(raw || "").replace(/\r/g, " ").replace(/\n/g, " ").trim();
  s = s.replace(/^-\s+/, "");
  s = s.replace(/^\[[a-z0-9-]+\]\s+/i, "");
  s = s.replace(/\s+\(\d{4}-\d{2}-\d{2}\)\s*$/, "");
  return s.replace(/\s+/g, " ").trim();
}

export async function verifyLessonsAgainstKernel(brainRoot, { timeoutMs = 4000 } = {}) {
  const cfg = loadAiOsPluginConfig(brainRoot);
  if (!cfg.installed) {
    return { ok: true, skipped: true, reason: "ai-os plugin not installed" };
  }
  const lessonsPath = path.join(brainRoot, "LESSONS.md");
  if (!fs.existsSync(lessonsPath)) {
    return { ok: false, error: "LESSONS.md missing", extras: [] };
  }
  const raw = fs.readFileSync(lessonsPath, "utf8");
  const startTag = "<!-- ai-os:lessons:start -->";
  const endTag = "<!-- ai-os:lessons:end -->";
  const sIdx = raw.indexOf(startTag);
  const eIdx = sIdx >= 0 ? raw.indexOf(endTag, sIdx + startTag.length) : -1;
  if (sIdx < 0 || eIdx < 0) {
    return { ok: false, error: "ai-os:lessons markers missing in LESSONS.md", extras: [] };
  }
  const block = raw.slice(sIdx + startTag.length, eIdx);
  const fileBullets = block
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("- ["));

  let kernelLessons;
  try {
    const res = await fetch(`${cfg.url}/lessons?status=validated&count=200`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, error: `Kernel HTTP ${res.status}`, extras: [] };
    kernelLessons = await res.json();
    if (!Array.isArray(kernelLessons)) {
      return { ok: false, error: "Invalid kernel /lessons response", extras: [] };
    }
  } catch (err) {
    return { ok: false, error: `Kernel unreachable: ${err?.message || err}`, extras: [] };
  }

  const kernelSet = new Set(kernelLessons.map((l) => normalizeLessonRule(l?.rule)));
  const extras = fileBullets.filter((b) => !kernelSet.has(normalizeLessonRule(b)));
  return {
    ok: extras.length === 0,
    checked: fileBullets.length,
    kernelCount: kernelLessons.length,
    extras,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const argv = process.argv.slice(2);
  const brainRoot = process.env.BRAIN_ROOT
    ? path.resolve(process.env.BRAIN_ROOT)
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  if (argv.includes("--sync-agents")) {
    const res = syncAgentsFromLessons(brainRoot);
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  } else if (argv.includes("--verify-lessons")) {
    const res = await verifyLessonsAgainstKernel(brainRoot);
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  } else if (argv.includes("--launch")) {
    const res = await launchKernelIfNeeded(brainRoot);
    console.log(JSON.stringify(res, null, 2));
    process.exit(0);
  } else {
    const cfg = loadAiOsPluginConfig(brainRoot);
    const health = cfg.installed ? await checkKernelHealth(cfg.url) : { ok: false, error: "not installed" };
    console.log(JSON.stringify({ ...cfg, health }, null, 2));
  }
}
