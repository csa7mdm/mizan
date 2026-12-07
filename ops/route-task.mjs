#!/usr/bin/env node
/**
 * Mizan Governor: Deterministic Coarse-Grained Capability Router (ops/route-task.mjs)
 * Zero external dependencies, zero LLM tokens for routing.
 *
 * Selects the best available agent for a capability by combining:
 * 1. ops/CAPABILITY-ROUTER.json (dynamic capability-to-agent table + local pass-rate stats)
 * 2. ops/FLEET-STATUS.json (live quota states: skips red-exhausted, penalizes yellow-conserve)
 * 3. Static Pre-Flight Gate (e.g. skips verify-diff at 0 tokens if git working tree is clean)
 * Logs every routed outcome to ops/ACTIVITY-LOG.jsonl for the continuous improvement loop.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePlugin } from "./paths.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BRAIN_ROOT = process.env.BRAIN_ROOT ? path.resolve(process.env.BRAIN_ROOT) : path.resolve(__dirname, "..");

function readJson(p, fb) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return fb;
  }
}

function checkOllamaAvailable() {
  try {
    execFileSync("ollama", ["--version"], { encoding: "utf8", windowsHide: true, timeout: 1500, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function buildHandoffProfile(selectedAgent, effort, capability) {
  if (selectedAgent === "ollama-local" || effort === "low") {
    return {
      receiverTier: "mechanical",
      effort: "low",
      style: "explicit-recipe",
      maxWords: 350,
      rule: "Provide exact numbered steps, file:line excerpts, and expected I/O; zero ambiguity.",
    };
  }
  if (effort === "high" || selectedAgent === "antigravity" || capability === "security-audit") {
    return {
      receiverTier: "lead",
      effort,
      style: "pointers-only",
      maxWords: 150,
      rule: "Send STATUS/VERDICT first line, file:line pointers, and exact metrics only; zero narration.",
    };
  }
  return {
    receiverTier: "worker",
    effort: effort || "medium",
    style: "scope-lock",
    maxWords: 250,
    rule: "Send Scope Lock file list, acceptance criteria, and exact verify command.",
  };
}

export function selectRoute({ capability, brainRoot = DEFAULT_BRAIN_ROOT, cwd = null, ollamaAvailable = null } = {}) {
  const opsDir = path.join(brainRoot, "ops");
  const router = readJson(path.join(opsDir, "CAPABILITY-ROUTER.json"), { capabilities: {} });
  const fleet = readJson(path.join(opsDir, "FLEET-STATUS.json"), { agents: [] });

  const capKey = String(capability || "").trim().toLowerCase();
  const cap = router.capabilities?.[capKey];
  if (!cap) {
    return {
      ok: false,
      error: `Unknown capability '${capKey}'. Valid: ${Object.keys(router.capabilities || {}).join(", ")}`,
    };
  }

  // Static Pre-Flight Gate (0 tokens): for verify-diff, skip if working tree is clean
  if (capKey === "verify-diff" && cwd && fs.existsSync(cwd)) {
    try {
      const st = execFileSync("git", ["status", "--short"], { cwd, encoding: "utf8", windowsHide: true, timeout: 4000 }).trim();
      if (!st) {
        return {
          ok: true,
          capability: capKey,
          skipped: true,
          reason: "Static Pre-Flight Gate: working tree is clean (0 tokens spent).",
          selectedAgent: null,
        };
      }
    } catch {}
  }

  const quotaMap = Object.fromEntries((fleet.agents || []).map((a) => [a.id, a.quotaState || "green"]));
  // Plugin workers (ops/plugins.json) fail open to their fallback when disabled, removed or missing their exe.
  const candidates = [...new Set([cap.primary, ...(cap.fallbackChain || [])].filter(Boolean).map((id) => resolvePlugin(id, { brainRoot }).use))];

  // Pick first green agent; if none green, pick first yellow-conserve; never dispatch to red-exhausted
  let selected = null;
  let selectedQuota = null;
  let fellBack = false;
  const skippedAgents = [];

  let ollamaOk = null;
  for (const agentId of candidates) {
    if (agentId === "ollama-local") {
      if (ollamaOk === null) ollamaOk = typeof ollamaAvailable === "boolean" ? ollamaAvailable : checkOllamaAvailable();
      if (!ollamaOk) {
        skippedAgents.push({ agentId, quotaState: "offline" });
        continue;
      }
      selected = agentId;
      selectedQuota = "local-free";
      fellBack = agentId !== cap.primary;
      break;
    }
    const q = quotaMap[agentId] || "green";
    if (q === "green") {
      selected = agentId;
      selectedQuota = q;
      fellBack = agentId !== cap.primary;
      break;
    }
    skippedAgents.push({ agentId, quotaState: q });
  }

  if (!selected) {
    for (const agentId of candidates) {
      const q = quotaMap[agentId] || "green";
      if (q === "yellow-conserve") {
        selected = agentId;
        selectedQuota = q;
        fellBack = agentId !== cap.primary;
        break;
      }
    }
  }

  if (!selected) {
    return {
      ok: false,
      capability: capKey,
      error: `All candidate agents (${candidates.join(", ")}) are red-exhausted. Pause or shift model.`,
      skippedAgents,
    };
  }

  const recommendedEffort = cap.recommendedEffort || (capKey === "boilerplate-docs" || capKey === "surgical-edit" || capKey === "local-mechanical" ? "low" : "medium");
  return {
    ok: true,
    capability: capKey,
    selectedAgent: selected,
    selectedQuota,
    primaryAgent: cap.primary,
    fellBack,
    skippedAgents,
    cliRunner: cap.cliMap?.[selected] || null,
    localModel: selected === "ollama-local" ? cap.localModel || "qwen2.5-coder:7b" : null,
    recommendedEffort,
    handoffProfile: buildHandoffProfile(selected, recommendedEffort, capKey),
    costTier: selected === "ollama-local" ? "$0-local" : selected === "opencode" ? "$0" : cap.costTier,
    requiresVerifyGate: selected === "opencode" || selected === "ollama-local" || Boolean(cap.requiresVerifyGate),
    localStats: cap.localStats || {},
    externalSignal: cap.externalSignal || {},
  };
}

export function recordRouteOutcome({
  brainRoot = DEFAULT_BRAIN_ROOT,
  capability,
  agent,
  agentId,
  project = "Brain v2",
  passed = true,
  durationMs = 0,
  summary = "",
} = {}) {
  const resolvedAgent = String(agent || agentId || "unknown");
  const opsDir = path.join(brainRoot, "ops");
  fs.mkdirSync(opsDir, { recursive: true });
  const row = {
    ts: new Date().toISOString(),
    category: "control-plane",
    action: "capability_routed",
    project,
    agent: resolvedAgent,
    status: passed ? "ok" : "failed",
    capability: String(capability || "general"),
    durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
    summary: String(summary || `Routed ${capability} -> ${resolvedAgent} (${passed ? "ok" : "failed"})`).slice(0, 240),
  };
  fs.appendFileSync(path.join(opsDir, "ACTIVITY-LOG.jsonl"), JSON.stringify(row) + "\n", "utf8");
  return row;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const argv = process.argv.slice(2);
  const getArg = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
  };
  const capability = getArg("--capability") || argv[0];
  const cwd = getArg("--cwd") || null;
  if (!capability || capability === "--help" || capability === "-h") {
    console.log(
      "Mizan Capability Router (0-Token Governor)\n" +
        "Usage:\n" +
        "  node ops/route-task.mjs --capability <deep-refactor|verify-diff|boilerplate-docs|browser-media|surgical-edit|local-mechanical> [--cwd <repo>]"
    );
    process.exit(0);
  }
  const decision = selectRoute({ capability, cwd });
  console.log(JSON.stringify(decision, null, 2));
  process.exit(decision.ok ? 0 : 1);
}
