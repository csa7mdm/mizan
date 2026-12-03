#!/usr/bin/env node
/**
 * Mizan Continuous Learning & Dynamic Router Updater (ops/update-router-intel.mjs)
 * Zero LLM tokens. Runs inside the periodic weekly-health / Kaizen job.
 *
 * 1. Aggregates real local usage stats from ops/ACTIVITY-LOG.jsonl per (capability, agent).
 * 2. Probes reliable external signals (live `opencode models` + optional OpenRouter public catalog, 4s timeout, offline-safe).
 * 3. Updates telemetry/stats in ops/CAPABILITY-ROUTER.json.
 * 4. If a primary agent degrades (<60% pass rate over >=5 runs), queues a 1-click swap decision in ops/DECISION-QUEUE.json
 *    (bounded self-healing: never silently hijacks primary routing without founder approval).
 * 5. Writes a crisp human-readable ops/ROUTER-BRIEF.md summarizing what changed and why.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BRAIN_ROOT = process.env.BRAIN_ROOT ? path.resolve(process.env.BRAIN_ROOT) : path.resolve(__dirname, "..");

function readJson(p, fb) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return fb;
  }
}

function writeJson(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2) + "\n", "utf8");
}

function probeOpenCodeModels() {
  try {
    const out = execFileSync("opencode", ["models"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 5000,
    });
    const lines = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
    return { reachable: true, count: lines.length, sample: lines.slice(0, 5) };
  } catch {
    return { reachable: false, count: 0, sample: [] };
  }
}

async function probeOpenRouterPublicCatalog() {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    const res = await fetch("https://openrouter.ai/api/v1/models", { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return { reachable: false, freeModelsCount: 0, totalModels: 0 };
    const data = await res.json();
    const list = Array.isArray(data?.data) ? data.data : [];
    const freeCoding = list.filter(
      (m) =>
        m?.pricing &&
        String(m.pricing.prompt) === "0" &&
        String(m.pricing.completion) === "0" &&
        /(?:coder|code|qwen|deepseek|llama|gemini|gemma)/i.test(String(m.id || ""))
    );
    return {
      reachable: true,
      totalModels: list.length,
      freeModelsCount: freeCoding.length,
      topFreeSample: freeCoding.slice(0, 4).map((m) => m.id),
    };
  } catch {
    return { reachable: false, freeModelsCount: 0, totalModels: 0, topFreeSample: [] };
  }
}

export async function updateRouterIntel({ brainRoot = DEFAULT_BRAIN_ROOT, offline = false } = {}) {
  const opsDir = path.join(brainRoot, "ops");
  const routerPath = path.join(opsDir, "CAPABILITY-ROUTER.json");
  const actPath = path.join(opsDir, "ACTIVITY-LOG.jsonl");
  const decPath = path.join(opsDir, "DECISION-QUEUE.json");
  const briefPath = path.join(opsDir, "ROUTER-BRIEF.md");

  const router = readJson(routerPath, null);
  if (!router || !router.capabilities) {
    throw new Error(`Missing or invalid ${routerPath}`);
  }

  // 1. Aggregate local empirical usage from ACTIVITY-LOG.jsonl
  const stats = {}; // `${cap}::${agent}` -> { runs, passes, totalMs }
  if (fs.existsSync(actPath)) {
    const lines = fs.readFileSync(actPath, "utf8").split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      try {
        const row = JSON.parse(line);
        let cap = null;
        let agent = row.agent || "unknown";
        let passed = row.status === "ok" || row.status === "done";
        if (row.action === "capability_routed" && row.capability) {
          cap = row.capability;
        } else if (row.action === "fresh_diff_verify") {
          cap = "verify-diff";
        }
        if (!cap) continue;
        const key = `${cap}::${agent}`;
        if (!stats[key]) stats[key] = { runs: 0, passes: 0, totalMs: 0 };
        stats[key].runs++;
        if (passed) stats[key].passes++;
        stats[key].totalMs += Number(row.durationMs || 0);
      } catch {}
    }
  }

  // 2. External reliable signals (graceful offline fallback)
  const opencodeProbe = offline ? { reachable: false, count: 0, sample: [] } : probeOpenCodeModels();
  const openrouterProbe = offline
    ? { reachable: false, freeModelsCount: 0, totalModels: 0, topFreeSample: [] }
    : await probeOpenRouterPublicCatalog();

  const nowIso = new Date().toISOString();
  const today = nowIso.slice(0, 10);
  const minRuns = Number(router.policy?.minRunsForAutoRecommendation || 5);
  const threshold = Number(router.policy?.degradedPassRateThreshold || 0.6);

  const changes = [];
  const recommendations = [];

  for (const [capKey, cfg] of Object.entries(router.capabilities)) {
    const primStats = stats[`${capKey}::${cfg.primary}`] || { runs: 0, passes: 0, totalMs: 0 };
    const passRate = primStats.runs ? Number((primStats.passes / primStats.runs).toFixed(2)) : null;
    const avgMs = primStats.runs ? Math.round(primStats.totalMs / primStats.runs) : null;

    cfg.localStats = {
      runs: primStats.runs,
      passes: primStats.passes,
      passRate,
      avgDurationMs: avgMs,
    };

    if (capKey === "boilerplate-docs" && opencodeProbe.reachable) {
      cfg.externalSignal = {
        source: "opencode-models-live",
        topModel: opencodeProbe.sample[0] || "opencode-free-tier",
        availableCount: opencodeProbe.count,
        lastChecked: today,
      };
      changes.push(`Updated boilerplate-docs external signal (${opencodeProbe.count} live OpenCode models detected).`);
    } else if (openrouterProbe.reachable) {
      cfg.externalSignal = {
        ...(cfg.externalSignal || {}),
        openRouterCatalogModels: openrouterProbe.totalModels,
        openRouterFreeCodingCount: openrouterProbe.freeModelsCount,
        lastChecked: today,
      };
    }

    // Check if primary degraded below threshold with sufficient empirical runs
    if (primStats.runs >= minRuns && passRate !== null && passRate < threshold) {
      const nextFallback = (cfg.fallbackChain || [])[0] || "antigravity";
      recommendations.push({
        capability: capKey,
        currentPrimary: cfg.primary,
        recommendedPrimary: nextFallback,
        runs: primStats.runs,
        passRate,
      });
    }
  }

  router.updatedAt = nowIso;
  writeJson(routerPath, router);

  // 3. Queue bounded self-healing decisions for any recommended primary swap (never silently rewrite primary)
  let queuedDecisions = 0;
  if (recommendations.length) {
    const queue = readJson(decPath, { updatedAt: nowIso, items: [] });
    if (!Array.isArray(queue.items)) queue.items = [];
    for (const rec of recommendations) {
      const decId = `DEC-ROUTE-${rec.capability.toUpperCase()}`;
      const alreadyPending = queue.items.some((i) => i.id === decId && i.status === "pending");
      if (!alreadyPending) {
        queue.items.unshift({
          id: decId,
          project: "brain-v2",
          title: `Swap primary agent for '${rec.capability}': ${rec.currentPrimary} -> ${rec.recommendedPrimary}`,
          context: `Local usage stats show ${rec.currentPrimary} pass rate dropped to ${Math.round(rec.passRate * 100)}% over ${rec.runs} runs (threshold: ${Math.round(threshold * 100)}%).`,
          options: [
            `Swap primary to ${rec.recommendedPrimary} (Recommended)`,
            `Keep ${rec.currentPrimary} and inspect failure logs`,
          ],
          recommendation: `Swap primary to ${rec.recommendedPrimary} (Recommended)`,
          status: "pending",
          createdAt: nowIso,
        });
        queuedDecisions++;
      }
    }
    queue.updatedAt = nowIso;
    writeJson(decPath, queue);
  }

  // 4. Write human-readable ops/ROUTER-BRIEF.md
  const rows = Object.entries(router.capabilities).map(([k, v]) => {
    const st = v.localStats || {};
    const rate = st.passRate === null || st.passRate === undefined ? "n/a" : `${Math.round(st.passRate * 100)}% (${st.passes}/${st.runs})`;
    return `| \`${k}\` | \`${v.primary}\` | ${v.costTier} | ${rate} | \`${v.externalSignal?.topModel || "-"}\` |`;
  });

  const brief = [
    `# Dynamic Capability Router Brief (Updated ${today})`,
    "",
    `- **External Probes:** OpenCode Live = \`${opencodeProbe.reachable ? `${opencodeProbe.count} models` : "offline/skipped"}\` | OpenRouter Public Catalog = \`${openrouterProbe.reachable ? `${openrouterProbe.totalModels} models (${openrouterProbe.freeModelsCount} free coding)` : "offline/skipped"}\``,
    `- **Queued Swap Decisions:** \`${queuedDecisions}\` (review in Action Center -> Decisions)`,
    "",
    "## Current Routing Table vs. Local Empirical Stats",
    "",
    "| Capability | Primary Agent | Cost Tier | Local Pass Rate | External Signal |",
    "| :--- | :--- | :---: | :---: | :--- |",
    ...rows,
    "",
    "## What Changed & Recommendations",
    ...(changes.length ? changes.map((c) => `- ${c}`) : ["- No external catalog changes detected."]),
    ...(recommendations.length
      ? recommendations.map(
          (r) =>
            `- **ACTION RECOMMENDED:** \`${r.capability}\` primary \`${r.currentPrimary}\` fell to **${Math.round(r.passRate * 100)}%** (${r.runs} runs) -> queued swap to \`${r.recommendedPrimary}\` in \`ops/DECISION-QUEUE.json\`.`
        )
      : ["- All primary agents are healthy (or collecting baseline < 5 runs)."]),
    "",
  ].join("\n");

  fs.writeFileSync(briefPath, brief, "utf8");

  return {
    ok: true,
    updatedAt: nowIso,
    opencodeProbe,
    openrouterProbe,
    changes,
    recommendations,
    queuedDecisions,
    briefPath,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const offline = process.argv.includes("--offline");
  const res = await updateRouterIntel({ offline });
  console.log(JSON.stringify(res, null, 2));
}
