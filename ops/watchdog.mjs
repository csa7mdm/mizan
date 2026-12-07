#!/usr/bin/env node
/**
 * Mizan Mission Watchdog (ops/watchdog.mjs)
 * Zero external dependencies (Node 24 built-ins only).
 *
 * decide(run, signal): Tier 0 verify, Tier 1 self-heal (retry / rollover), Tier 2 escalate to owner.
 * Also: rollover HANDOFF writer (run dir only), nextHealthyAgent, singleFlight lockfile, heal_event log.
 *
 * ponytail: context/quota signals that do not warrant action (pct < 75, quota green) return
 * {tier:0, action:"none"}; hitting MAX_HEALS on context/quota escalates as tier 2 "heal_limit".
 * Unreadable/stale singleFlight lock files fall back to mtime for the TTL check.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { recordFailure } from "./circuit-breaker.mjs";
import { activityPath, redact, runDir } from "./mission-runner.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BRAIN_ROOT = process.env.BRAIN_ROOT ? path.resolve(process.env.BRAIN_ROOT) : path.resolve(__dirname, "..");

export const MAX_HEALS = 2;
const TRANSIENT_RE = /timeout|ETIMEDOUT|ECONNRESET|EAI_AGAIN|429|503|rate limit|overloaded/i;
const ACTIONS = ["approve", "retry_fallback", "inject", "abort"];
const SENTENCES = {
  write_locked: "The worker hit a write-locked file and cannot continue without your approval.",
  stall: "The worker has stopped producing output and looks stalled.",
  circuit_breaker: "The same failure repeated three times, so automatic retries were halted.",
  failed: "The worker failed and automatic healing is exhausted or not applicable.",
  breaker: "The circuit breaker tripped for this run.",
  write_lock: "The worker is blocked by a write lock.",
  review: "The pre-flight review flagged an action that needs your approval.",
  no_healthy_agent: "No healthy agent is available to take over this run.",
  heal_limit: "The run already used its automatic heals; it needs your decision.",
};

function readJson(p, fb) {
  try { return JSON.parse(fs.readFileSync(p, "utf8").replace(/^﻿/, "")); } catch { return fb; }
}

// One redacted line (<=160 chars) explaining a failed verify run.
export function summarizeFailure(text) {
  const lines = String(text ?? "").replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const hit = lines.find((l) => /FAIL|Error|✖|failed|AssertionError|Cannot find/i.test(l)) || lines[lines.length - 1] || "";
  return redact(hit).slice(0, 160);
}

export function nextHealthyAgent(agentId, fleet) {
  const agents = fleet?.agents || [];
  const me = agents.find((a) => a.id === agentId);
  for (const id of me?.fallbackChain || []) {
    if (agents.find((a) => a.id === id)?.quotaState === "green") return id;
  }
  return null;
}

const tier2 = (reason, extra = {}) => ({ tier: 2, reason, sentence: SENTENCES[reason] || SENTENCES.failed, actions: [...ACTIONS], ...extra });

export function decide(run, signal, { brainRoot = DEFAULT_BRAIN_ROOT } = {}) {
  const s = signal || {};
  const heals = run.heal_count || 0;
  switch (s.kind) {
    case "exit": {
      if (s.code === 0) return { tier: 0, action: "verify" };
      const tail = String(s.logTail || "");
      if (tail.includes("[MIZAN VERIFY-LOCK]")) return tier2("write_locked");
      const br = recordFailure({
        sessionId: run.run_id, errorText: tail.slice(-400), stateDir: path.join(runDir(brainRoot, run.run_id), ".breaker"),
        project: run.project || "mission", brainRoot, logToBrain: false,
      });
      if (br.tripped) return tier2("circuit_breaker");
      if (heals < MAX_HEALS && TRANSIENT_RE.test(tail)) return { tier: 1, action: "retry", delayMs: 2000 * (heals + 1) };
      return tier2("failed");
    }
    case "stall": return tier2("stall");
    case "breaker": return tier2("breaker", { detail: s.reason });
    case "write_lock": return tier2("write_lock");
    case "review": return tier2("review", { detail: s.reason });
    case "context":
    case "quota": {
      const hot = s.kind === "context" ? s.contextPct >= 75 : s.quotaState === "yellow-conserve" || s.quotaState === "red-exhausted";
      if (!hot) return { tier: 0, action: "none" };
      if (heals >= MAX_HEALS) return tier2("heal_limit");
      const fleet = readJson(path.join(brainRoot, "ops", "FLEET-STATUS.json"), { agents: [] });
      const toAgent = nextHealthyAgent(run.agent, fleet);
      return toAgent ? { tier: 1, action: "rollover", toAgent } : tier2("no_healthy_agent");
    }
    default: return tier2("failed");
  }
}

export function writeRolloverHandoff(run, { brainRoot = DEFAULT_BRAIN_ROOT, reason = "" } = {}) {
  const dir = runDir(brainRoot, run.run_id);
  const fleet = readJson(path.join(brainRoot, "ops", "FLEET-STATUS.json"), { agents: [] });
  const hist = (run.history || []).slice(-12).map((h) => `  - ${h.stage} @ ${h.ts}`);
  const lines = [
    `# Rollover handoff ${run.run_id}`,
    ``,
    `- Goal: ${redact(String(run.goal || "").slice(0, 160)).replace(/\s+/g, " ")}`,
    `- Project: ${run.project} (${run.projectPath})`,
    `- Stage: ${run.stage}; heals used: ${run.heal_count || 0}/${MAX_HEALS}`,
    `- Reason: ${redact(reason)}`,
    `- Previous agent: ${run.agent || "unknown"}`,
    `- Next agent: ${nextHealthyAgent(run.agent, fleet) || "none healthy"}`,
    `- Brief: ${path.join(dir, "BRIEF.md")}`,
    `- Stage history:`,
    ...hist,
    ``,
    `Continue from the brief. Check the project working tree for partial work before redoing anything. Write the result to RESULT.md in this folder.`,
  ].slice(0, 40);
  const file = path.join(dir, "HANDOFF.md");
  fs.writeFileSync(file, lines.join("\n") + "\n", "utf8");
  return file;
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

function lockStale(lockPath, ttlMs) {
  let info = null;
  try { info = JSON.parse(fs.readFileSync(lockPath, "utf8")); } catch {}
  let ts = Number(info?.ts);
  if (!ts) { try { ts = fs.statSync(lockPath).mtimeMs; } catch { return true; } }
  return (info?.pid ? !pidAlive(info.pid) : false) || Date.now() - ts > ttlMs;
}

function tryLock(lockPath, ttlMs) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  for (let i = 0; i < 2; i++) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }));
      fs.closeSync(fd);
      return true;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      if (i === 0 && lockStale(lockPath, ttlMs)) { try { fs.unlinkSync(lockPath); } catch {} continue; }
      return false;
    }
  }
  return false;
}

export async function singleFlight(lockPath, fn, { ttlMs = 10 * 60 * 1000, waitMs = 0 } = {}) {
  const deadline = Date.now() + waitMs;
  while (!tryLock(lockPath, ttlMs)) {
    if (Date.now() >= deadline) throw new Error("busy");
    await new Promise((r) => setTimeout(r, 100));
  }
  try { return await fn(); } finally { try { fs.unlinkSync(lockPath); } catch {} }
}

export function logHealEvent({ brainRoot = DEFAULT_BRAIN_ROOT, run, action, status, detail = "" } = {}) {
  const file = activityPath(brainRoot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const row = {
    ts: new Date().toISOString(), category: "control-plane", action: "heal_event", run_id: run?.run_id, agent: run?.agent ?? null,
    status, heal_action: action, summary: `${run?.run_id} ${action} ${status}${detail ? `: ${detail}` : ""}`,
  };
  fs.appendFileSync(file, JSON.stringify(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === "string" ? redact(v) : v]))) + "\n", "utf8");
}
