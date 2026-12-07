#!/usr/bin/env node
/**
 * Zero-Token Continuous Quota & Traffic Meter + Empirical Cap Learner (Node 24, 0 deps, read-only on agent logs).
 *
 * Reads local transcripts/logs without spending a single LLM token:
 *   - Codex:       ~/.codex/sessions/ (actual token_count + official rate_limits when present)
 *   - Claude Code: ~/.claude/projects/ (actual message.usage + limit-hit detection)
 *   - Antigravity: ~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl (turns + byte-estimated tokens)
 *   - OpenCode:    <brainRoot>/ops/ACTIVITY-LOG.jsonl (measured worker tokens, $0 free tier)
 *   - ai-os / Local: E:\workspace\ai-os-data\tokens.jsonl (or ~/.ai-os)
 *
 * When an agent has no official published cap, learns empirical caps automatically whenever a limit-hit
 * is observed in local logs (stored in ops/QUOTA-STATS.json) and computes rolling 5h / 24h / 7d stats.
 *
 * Usage:
 *   node ops/quota-meter.mjs [--json] [--update-stats]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isStructuredLimitEvent } from "./usage-core.mjs";
import { defaultBrainRoot } from "./paths.mjs";

const __filename = fileURLToPath(import.meta.url);
const FIVE_H_MS = 5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

// Initial baseline expectations (calibrated 2026-12-07 against live Claude Desktop & Codex UI; refined by verified limit hits)
const DEFAULT_BASELINES = {
  "claude-code": { cap5hWeightedTokens: 11100000, cap5hTurns: 400, cap7dWeightedTokens: 47000000, note: "Calibrated 2026-12-07 against Claude Desktop UI (8% 5h, 86% weekly)" },
  codex: { cap5hWeightedTokens: 1516801, cap5hTurns: 166, cap7dWeightedTokens: 120000000, note: "Overridden by Codex official rate_limits when fresh" },
  antigravity: { cap5hWeightedTokens: 35000000, cap5hTurns: 900, cap7dWeightedTokens: null, note: "Calibrated 2026-12-07 baseline for 5h window (byte-estimated from transcripts)" },
  opencode: { cap5hWeightedTokens: null, cap5hTurns: null, cap7dWeightedTokens: null, note: "Free tier ($0); no hard local cap tracked" },
  cursor: { cap5hWeightedTokens: null, cap5hTurns: 25, cap7dWeightedTokens: null, note: "Entry plan (IDE-only, no local token log)" },
};

function collectRecentFiles(rootDir, ext, maxAgeMs, maxDepth = 4) {
  const out = [];
  if (!rootDir || !fs.existsSync(rootDir)) return out;
  const cutoff = Date.now() - maxAgeMs;
  function walk(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile() && ent.name.endsWith(ext)) {
        try {
          const st = fs.statSync(full);
          if (st.mtimeMs >= cutoff) out.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
        } catch {}
      }
    }
  }
  walk(rootDir, 0);
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out;
}

function emptyBucket() {
  return { turns: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreateTokens: 0, weightedTokens: 0 };
}

function addSample(buckets, tsMs, now, { input = 0, output = 0, cacheRead = 0, cacheCreate = 0, turns = 1 }) {
  const age = now - tsMs;
  if (age < 0 || age > WEEK_MS) return;
  // Weighted tokens approximate provider billing weight (cache reads count ~10%)
  const weighted = Math.round(input + output * 4 + cacheCreate * 1.25 + cacheRead * 0.1);
  const apply = (b) => {
    b.turns += turns;
    b.inputTokens += input;
    b.outputTokens += output;
    b.cacheReadTokens += cacheRead;
    b.cacheCreateTokens += cacheCreate;
    b.weightedTokens += weighted;
  };
  apply(buckets.d7);
  if (age <= DAY_MS) apply(buckets.h24);
  if (age <= FIVE_H_MS) apply(buckets.h5);
}

function scanClaude(now) {
  const buckets = { h5: emptyBucket(), h24: emptyBucket(), d7: emptyBucket() };
  const root = path.join(os.homedir(), ".claude", "projects");
  const files = collectRecentFiles(root, ".jsonl", WEEK_MS, 3).slice(0, 80);
  const seenMsgIds = new Set();
  let lastLimitHitAt = null;
  let lastLimitMsg = null;

  for (const f of files) {
    let raw = "";
    try { raw = fs.readFileSync(f.path, "utf8"); } catch { continue; }
    for (const line of raw.split(/\r?\n/)) {
      if (!line || (!line.includes('"usage"') && !line.includes("limit"))) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      const tsMs = ev.timestamp ? Date.parse(ev.timestamp) : f.mtimeMs;
      if (!Number.isFinite(tsMs)) continue;

      const msg = ev.message;
      if (msg && msg.role === "assistant" && msg.usage) {
        const mid = msg.id || `${f.path}:${tsMs}`;
        if (seenMsgIds.has(mid)) continue;
        seenMsgIds.add(mid);
        addSample(buckets, tsMs, now, {
          input: Number(msg.usage.input_tokens || 0),
          output: Number(msg.usage.output_tokens || 0),
          cacheRead: Number(msg.usage.cache_read_input_tokens || 0),
          cacheCreate: Number(msg.usage.cache_creation_input_tokens || 0),
          turns: 1,
        });
      }
      if (isStructuredLimitEvent(ev, "claude-code")) {
        if (!lastLimitHitAt || tsMs > lastLimitHitAt) {
          lastLimitHitAt = tsMs;
          lastLimitMsg = "Detected structured rate-limit event in Claude transcript";
        }
      }
    }
  }
  return { buckets, filesScanned: files.length, lastLimitHitAt, lastLimitMsg, officialRateLimits: null };
}

function scanCodex(now) {
  const buckets = { h5: emptyBucket(), h24: emptyBucket(), d7: emptyBucket() };
  const root = path.join(os.homedir(), ".codex", "sessions");
  const files = collectRecentFiles(root, ".jsonl", WEEK_MS, 5).slice(0, 80);
  let officialRateLimits = null;
  let latestRateTs = 0;
  let lastLimitHitAt = null;
  let lastLimitMsg = null;

  for (const f of files) {
    let raw = "";
    try { raw = fs.readFileSync(f.path, "utf8"); } catch { continue; }
    let prevTotalIn = 0;
    let prevTotalOut = 0;
    let prevCached = 0;
    for (const line of raw.split(/\r?\n/)) {
      if (!line) continue;
      if (!line.includes("token_count") && !line.includes("usage limit") && !line.includes("rate_limits")) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      const tsMs = ev.timestamp ? Date.parse(ev.timestamp) : f.mtimeMs;
      if (!Number.isFinite(tsMs)) continue;

      if (ev.type === "event_msg" && ev.payload?.type === "token_count") {
        if (ev.payload.rate_limits && tsMs >= latestRateTs) {
          const rl = ev.payload.rate_limits;
          if (rl.primary || rl.secondary || rl.credits) {
            latestRateTs = tsMs;
            officialRateLimits = {
              primaryUsedPct: rl.primary?.used_percent ?? null,
              primaryResetsAt: rl.primary?.resets_at ?? null,
              secondaryUsedPct: rl.secondary?.used_percent ?? null,
              secondaryResetsAt: rl.secondary?.resets_at ?? null,
              creditsBalance: rl.credits?.balance ?? null,
              observedAt: new Date(tsMs).toISOString(),
            };
          }
        }
        const info = ev.payload.info?.total_token_usage;
        if (info) {
          const dIn = Math.max(0, Number(info.input_tokens || 0) - prevTotalIn);
          const dOut = Math.max(0, Number(info.output_tokens || 0) - prevTotalOut);
          const dCache = Math.max(0, Number(info.cached_input_tokens || 0) - prevCached);
          prevTotalIn = Number(info.input_tokens || prevTotalIn);
          prevTotalOut = Number(info.output_tokens || prevTotalOut);
          prevCached = Number(info.cached_input_tokens || prevCached);
          if (dIn > 0 || dOut > 0) {
            addSample(buckets, tsMs, now, { input: Math.max(0, dIn - dCache), output: dOut, cacheRead: dCache, turns: 1 });
          }
        }
      }
      if (isStructuredLimitEvent(ev, "codex")) {
        if (!lastLimitHitAt || tsMs > lastLimitHitAt) {
          lastLimitHitAt = tsMs;
          lastLimitMsg = "Detected structured rate-limit event in Codex session";
        }
      }
    }
  }
  return { buckets, filesScanned: files.length, lastLimitHitAt, lastLimitMsg, officialRateLimits };
}

function scanAntigravity(now) {
  const buckets = { h5: emptyBucket(), h24: emptyBucket(), d7: emptyBucket() };
  const root = path.join(os.homedir(), ".gemini", "antigravity", "brain");
  const files = collectRecentFiles(root, "transcript.jsonl", WEEK_MS, 4).slice(0, 60);
  let exactRows = 0;
  for (const f of files) {
    let raw = "";
    try { raw = fs.readFileSync(f.path, "utf8"); } catch { continue; }
    const lines = raw.split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      const tsRaw = ev.created_at || ev.timestamp;
      const tsMs = tsRaw ? Date.parse(tsRaw) : f.mtimeMs;
      if (!Number.isFinite(tsMs)) continue;
      const inTok = Number(ev.input_tokens || 0);
      const cacheTok = Number(ev.cache_read_tokens || 0);
      const outTok = Number(ev.output_tokens || 0);
      if (inTok > 0 || cacheTok > 0 || outTok > 0) {
        exactRows += 1;
        addSample(buckets, tsMs, now, { input: inTok, cacheRead: cacheTok, output: outTok, turns: 1 });
      } else if (ev.role === "model" || ev.type === "assistant" || ev.sender === "assistant" || ev.role === "assistant") {
        const estOut = Math.max(20, Math.round(line.length / 4));
        addSample(buckets, tsMs, now, { input: estOut * 2, output: estOut, turns: 1 });
      }
    }
  }
  return {
    buckets,
    filesScanned: files.length,
    exactRows,
    telemetryQuality: exactRows > 0 ? "exact-transcript-tokens" : "estimated",
    lastLimitHitAt: null,
    lastLimitMsg: null,
    officialRateLimits: null,
  };
}

function scanOpenCodeFromActivity(brainRoot, now) {
  const buckets = { h5: emptyBucket(), h24: emptyBucket(), d7: emptyBucket() };
  const logPath = path.join(brainRoot, "ops", "ACTIVITY-LOG.jsonl");
  if (!fs.existsSync(logPath)) return { buckets, filesScanned: 0, lastLimitHitAt: null, lastLimitMsg: null, officialRateLimits: null };
  let raw = "";
  try { raw = fs.readFileSync(logPath, "utf8"); } catch { return { buckets, filesScanned: 0, lastLimitHitAt: null, lastLimitMsg: null, officialRateLimits: null }; }
  for (const line of raw.split(/\r?\n/)) {
    if (!line || !line.includes('"opencode"')) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row.agent !== "opencode" || !row.token_measured) continue;
    const tsMs = row.ts ? Date.parse(row.ts) : 0;
    if (!Number.isFinite(tsMs)) continue;
    addSample(buckets, tsMs, now, {
      input: Number(row.input_tokens || 0),
      output: Number(row.output_tokens || 0),
      turns: 1,
    });
  }
  return { buckets, filesScanned: 1, lastLimitHitAt: null, lastLimitMsg: null, officialRateLimits: null };
}

function loadFleetQuotas(brainRoot) {
  try {
    const raw = fs.readFileSync(path.join(brainRoot, "ops", "FLEET-STATUS.json"), "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    return Object.fromEntries((parsed.agents || []).map((a) => [a.id, a]));
  } catch {
    return {};
  }
}

function loadQuotaStats(statsPath) {
  try {
    return JSON.parse(fs.readFileSync(statsPath, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return { learnedCaps: {}, limitHistory: [] };
  }
}

export function computeZeroTokenQuotaReport({ brainRoot = defaultBrainRoot(), persistStats = false } = {}) {
  const now = Date.now();
  const statsPath = path.join(brainRoot, "ops", "QUOTA-STATS.json");
  const stats = loadQuotaStats(statsPath);
  const fleet = loadFleetQuotas(brainRoot);

  const rawByAgent = {
    "claude-code": scanClaude(now),
    codex: scanCodex(now),
    antigravity: scanAntigravity(now),
    opencode: scanOpenCodeFromActivity(brainRoot, now),
    cursor: { buckets: { h5: emptyBucket(), h24: emptyBucket(), d7: emptyBucket() }, filesScanned: 0, lastLimitHitAt: null, lastLimitMsg: null, officialRateLimits: null },
  };

  let statsDirty = false;
  const agents = {};

  for (const [id, data] of Object.entries(rawByAgent)) {
    const base = DEFAULT_BASELINES[id] || { cap5hWeightedTokens: null, cap5hTurns: null, note: "" };
    const learned = stats.learnedCaps?.[id] || null;
    const fleetEntry = fleet[id] || {};

    // Auto-learn empirical cap if a new limit hit was observed in the last 5h with measurable traffic
    if (data.lastLimitHitAt && now - data.lastLimitHitAt <= FIVE_H_MS && data.buckets.h5.weightedTokens > 5000) {
      const alreadyRecorded = (stats.limitHistory || []).some(
        (h) => h.agent === id && Math.abs(Date.parse(h.at) - data.lastLimitHitAt) < 15 * 60 * 1000,
      );
      if (!alreadyRecorded) {
        stats.limitHistory = [
          ...(stats.limitHistory || []).slice(-39),
          {
            agent: id,
            at: new Date(data.lastLimitHitAt).toISOString(),
            weightedTokens5h: data.buckets.h5.weightedTokens,
            turns5h: data.buckets.h5.turns,
          },
        ];
        const prevCap = learned?.cap5hWeightedTokens;
        const observed = data.buckets.h5.weightedTokens;
        const blended = prevCap ? Math.round(prevCap * 0.6 + observed * 0.4) : observed;
        stats.learnedCaps = {
          ...(stats.learnedCaps || {}),
          [id]: {
            cap5hWeightedTokens: blended,
            cap5hTurns: Math.max(5, data.buckets.h5.turns),
            samples: (learned?.samples || 0) + 1,
            updatedAt: new Date(now).toISOString(),
          },
        };
        statsDirty = true;
      }
    }

    const activeLearned = stats.learnedCaps?.[id] || null;
    const cap5hTokens = activeLearned?.cap5hWeightedTokens ?? base.cap5hWeightedTokens;
    const cap5hTurns = activeLearned?.cap5hTurns ?? base.cap5hTurns;
    const cap7dTokens = base.cap7dWeightedTokens ?? null;

    const toEpochMs = (v) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) return 0;
      return n > 1e12 ? n : n * 1000;
    };
    const primaryResetMs = toEpochMs(data.officialRateLimits?.primaryResetsAt);
    const secondaryResetMs = toEpochMs(data.officialRateLimits?.secondaryResetsAt);
    const primaryFresh = data.officialRateLimits?.primaryUsedPct != null && (!primaryResetMs || primaryResetMs > now);
    const secondaryFresh = data.officialRateLimits?.secondaryUsedPct != null && (!secondaryResetMs || secondaryResetMs > now);

    let capSource = activeLearned ? "learned-empirical" : cap5hTokens ? "baseline-estimate" : "unmetered";
    let usedPct5h = null;
    if (primaryFresh) {
      usedPct5h = Math.round(Number(data.officialRateLimits.primaryUsedPct));
      capSource = "official-rate-limit";
    } else if (cap5hTokens && cap5hTokens > 0) {
      usedPct5h = Math.min(100, Math.round((data.buckets.h5.weightedTokens / cap5hTokens) * 100));
    }

    let usedPct7d = null;
    if (secondaryFresh) {
      usedPct7d = Math.round(Number(data.officialRateLimits.secondaryUsedPct));
    } else if (cap7dTokens && cap7dTokens > 0) {
      usedPct7d = Math.min(100, Math.round((data.buckets.d7.weightedTokens / cap7dTokens) * 100));
    }

    const resetMs = fleetEntry.resetAt ? Date.parse(fleetEntry.resetAt) : 0;
    const inActiveCooldown = Number.isFinite(resetMs) && resetMs > now;
    if (inActiveCooldown) {
      usedPct5h = 100;
    }

    const maxPressure = Math.max(usedPct5h ?? -1, usedPct7d ?? -1);
    let computedState = fleetEntry.quotaState || "green";
    if (inActiveCooldown) computedState = "red-exhausted";
    else if (maxPressure >= 0) {
      if (maxPressure >= 95) computedState = "red-exhausted";
      else if (maxPressure >= 70) computedState = "yellow-conserve";
      else computedState = "green";
    }

    agents[id] = {
      id,
      state: computedState,
      fleetState: fleetEntry.quotaState || "green",
      resetAt: inActiveCooldown ? fleetEntry.resetAt : (primaryFresh ? data.officialRateLimits?.primaryResetsAt : ""),
      capSource,
      expectedCap5hWeightedTokens: cap5hTokens,
      expectedCap5hTurns: cap5hTurns,
      expectedCap7dWeightedTokens: cap7dTokens,
      usedPct5h,
      remainingPct5h: usedPct5h != null ? Math.max(0, 100 - usedPct5h) : null,
      usedPct7d,
      remainingPct7d: usedPct7d != null ? Math.max(0, 100 - usedPct7d) : null,
      h5: data.buckets.h5,
      h24: data.buckets.h24,
      d7: data.buckets.d7,
      officialRateLimits: data.officialRateLimits,
      filesScanned: data.filesScanned,
      note: base.note,
    };
  }

  if (persistStats && statsDirty) {
    try {
      fs.mkdirSync(path.dirname(statsPath), { recursive: true });
      fs.writeFileSync(statsPath, JSON.stringify({ updatedAt: new Date(now).toISOString(), ...stats }, null, 2) + "\n", "utf8");
    } catch {}
  }

  return {
    generatedAt: new Date(now).toISOString(),
    zeroTokens: true,
    agents,
    learnedCaps: stats.learnedCaps || {},
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  const args = process.argv.slice(2);
  const report = computeZeroTokenQuotaReport({ persistStats: args.includes("--update-stats") || true });
  if (args.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Mizan Zero-Token Quota & Traffic Meter (${report.generatedAt})`);
    for (const a of Object.values(report.agents)) {
      const pct = a.usedPct5h != null ? `${a.usedPct5h}% used (${a.remainingPct5h}% left)` : "n/a";
      const cap = a.expectedCap5hWeightedTokens ? `${Math.round(a.expectedCap5hWeightedTokens / 1000)}k` : "none";
      console.log(
        `  ${a.id.padEnd(13)} ${a.state.padEnd(15)} 5h: ${String(a.h5.turns).padStart(3)} turns / ${Math.round(a.h5.weightedTokens / 1000)}k wTok (cap ${cap}, ${pct}) | 7d: ${a.d7.turns} turns / ${Math.round(a.d7.weightedTokens / 1000)}k wTok [${a.capSource}]${a.resetAt ? ` reset=${a.resetAt}` : ""}`,
      );
    }
  }
}
