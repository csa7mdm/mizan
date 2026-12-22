#!/usr/bin/env node
/**
 * Mizan Core: Unified Usage Governor & Structured Telemetry (`ops/usage-core.mjs`)
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Implements the Codex-reviewed Usage Governor core:
 * 1. Structured JSON limit-hit detection (never matches free prose like "usage limit").
 * 2. Single decide() rule: continue | rollover | fallback | pause (gates security/RLS/arch).
 * 3. Cached git-root resolver for auto-grouping sessions by repository.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const SENSITIVE_TASK_RE = /\b(security|rls|auth|payment|billing|architecture|migration|secret|crypto)\b/i;
const gitRootCache = new Map();

/**
 * Structured limit-hit detection ONLY.
 * Rejects conversational prose (e.g. discussing "usage limit" in chat or CLAUDE.md).
 */
export function isStructuredLimitEvent(ev, agentId = "claude-code") {
  if (!ev || typeof ev !== "object") return false;

  if (agentId === "claude-code") {
    if (ev.type === "error") {
      const errType = String(ev.error?.type || ev.error?.code || "").toLowerCase();
      const errMsg = String(ev.error?.message || ev.message || "").toLowerCase();
      if (errType.includes("rate_limit") || errType.includes("overloaded")) return true;
      if (/^you['’]ve hit your.*limit|rate_limit_error|usage limit reached/i.test(errMsg)) return true;
    }
    if (ev.isApiErrorMessage === true) {
      const text = JSON.stringify(ev.message?.content || ev.error || "");
      if (/rate_limit_error|hit your.{0,200}limit|exceeded.{0,200}quota/i.test(text)) return true;
    }
    if (ev.type === "system" && ev.subtype === "api_error") {
      const err = JSON.stringify(ev.error || "");
      if (/rate_limit|429|usage limit/i.test(err)) return true;
    }
    return false;
  }

  if (agentId === "codex") {
    if (ev.type === "error" || (ev.type === "event_msg" && ev.payload?.type === "error")) {
      const msg = String(ev.payload?.message || ev.message || ev.error?.message || "");
      if (/usage limit|rate_limit|429|quota/i.test(msg)) return true;
    }
    if (ev.type === "event_msg" && ev.payload?.type === "token_count") {
      const p5 = Number(ev.payload?.rate_limits?.primary?.used_percent ?? -1);
      const pw = Number(ev.payload?.rate_limits?.secondary?.used_percent ?? -1);
      if (p5 >= 100 || pw >= 100) return true;
    }
    return false;
  }

  return false;
}

/**
 * Single usage-governor decision engine.
 * Keeps `unknown` (null) distinct from 0, and pauses sensitive tasks instead of ungated fallback.
 */
export function decide({
  agentId = "claude-code",
  taskKind = "general",
  contextRatio = null,
  contextWarnRatio = 0.75,
  pct5h = null,
  pctWeek = null,
  fallbackChain = [],
  hasDeterministicGate = false,
  resetsAt = null,
} = {}) {
  const sensitive = SENSITIVE_TASK_RE.test(String(taskKind || ""));
  const ctxKnown = typeof contextRatio === "number" && Number.isFinite(contextRatio);
  const p5Known = typeof pct5h === "number" && Number.isFinite(pct5h);
  const pwKnown = typeof pctWeek === "number" && Number.isFinite(pctWeek);

  const exhausted = (p5Known && pct5h >= 100) || (pwKnown && pctWeek >= 100);
  const nearPlanCap = (p5Known && pct5h >= 85) || (pwKnown && pctWeek >= 80);

  if (exhausted || nearPlanCap) {
    if (sensitive || !hasDeterministicGate || !Array.isArray(fallbackChain) || fallbackChain.length === 0) {
      return {
        action: "pause",
        agentId,
        targetAgent: null,
        needsReview: false,
        resetsAt,
        reason: sensitive
          ? `Sensitive task (${taskKind}) paused at quota ceiling; ungated fallback forbidden.`
          : "No gated fallback available at quota ceiling; pause until reset.",
      };
    }
    return {
      action: "fallback",
      agentId,
      targetAgent: fallbackChain[0],
      needsReview: true,
      reviewTag: `needs-review:${agentId}`,
      resetsAt,
      reason: `Quota near/at cap (5h=${pct5h ?? "null"}%, week=${pctWeek ?? "null"}%); deterministic gate present -> fallback to ${fallbackChain[0]}.`,
    };
  }

  if (ctxKnown && contextRatio >= contextWarnRatio) {
    return {
      action: "rollover",
      agentId,
      targetAgent: agentId,
      needsReview: false,
      resetsAt: null,
      reason: `Context at ${Math.round(contextRatio * 100)}% (>= ${Math.round(contextWarnRatio * 100)}%); write compact HANDOFF.md at next boundary.`,
    };
  }

  return {
    action: "continue",
    agentId,
    targetAgent: agentId,
    needsReview: false,
    resetsAt: null,
    telemetryQuality: p5Known || pwKnown || ctxKnown ? "measured" : "unknown",
    reason: "Within context and quota thresholds.",
  };
}

/**
 * Resolve canonical Git top-level directory for auto-grouping projects by repo.
 */
export function resolveGitRoot(cwd) {
  const clean = String(cwd || "").trim();
  if (!clean) return "";
  const abs = path.resolve(clean);
  if (gitRootCache.has(abs)) return gitRootCache.get(abs);
  let root = abs;
  if (fs.existsSync(abs)) {
    try {
      const out = execFileSync("git", ["-C", abs, "rev-parse", "--show-toplevel"], {
        encoding: "utf8",
        timeout: 1500,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (out) root = path.resolve(out);
    } catch {}
  }
  gitRootCache.set(abs, root);
  return root;
}

/**
 * Emit zero-PII telemetry row conforming to `mizan.event.v1` shared across
 * a2a-gateway, maqam-proof, mizan-verify, and optimize.
 */
export function buildMizanEvent({
  tool = "mizan",
  tenant = "local",
  event = "run",
  latencyMs = 0,
  ok = true,
  meta = {},
  tsMs = Date.now(),
} = {}) {
  const safeMeta = {};
  for (const [k, v] of Object.entries(meta || {})) {
    if (/token|secret|password|email|phone|authorization/i.test(k)) continue;
    safeMeta[k] = typeof v === "string" ? v.slice(0, 120) : v;
  }
  return {
    schema: "mizan.event.v1",
    ts_ms: Number(tsMs),
    tool: String(tool),
    tenant: String(tenant),
    event: String(event),
    latency_ms: Math.max(0, Math.round(Number(latencyMs) || 0)),
    ok: Boolean(ok),
    meta: safeMeta,
  };
}

export function emitMizanEvent(params, outPath) {
  const row = buildMizanEvent(params);
  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.appendFileSync(outPath, JSON.stringify(row) + "\n", "utf8");
  }
  return row;
}
