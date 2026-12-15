#!/usr/bin/env node
/**
 * Mizan APRS v1.0 — Zero-Idle Professional Persona Factory & Deterministic Collision Guard
 * (`ops/persona-factory.mjs` — Zero-Dep Node 24, Zero-PII Public Core)
 *
 * Standards Alignment: AGNTCY OASF + A2A v1.0 AgentCard + MCP + NIST NCCoE NHI
 * 2-Layer Separation:
 *   - Layer 1 (Core): Generic Zero-PII Persona templates, Account-Isolated Channel Normalizer,
 *     Fail-Closed Slot Collision Guard (0 tokens), SHA-256 Contract Pinning, A2A AgentCard Exporter.
 *   - Layer 2 (Instance): User's private personas (`ops/personas/*.json`) & calendar, never baked into core.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRAIN_ROOT = path.resolve(process.env.BRAIN_ROOT || path.join(__dirname, ".."));
const DEFAULT_PERSONAS_DIR = path.join(BRAIN_ROOT, "ops", "personas");
const DEFAULT_REGISTRY_PATH = path.join(BRAIN_ROOT, "ops", "PERSONA-REGISTRY.json");
const DEFAULT_CALENDAR = path.join(BRAIN_ROOT, "ops", "social-hub", "GLOBAL-PUBLISH-CALENDAR.json");

// Account-isolated generic canonical channel map:
// - Format variants on the same account normalize together (e.g. instagram_reels -> instagram, x_thread -> x).
// - Distinct pages/accounts NEVER merge (e.g. facebook_personal != facebook_page, linkedin_personal != linkedin_page).
const PLATFORM_ALIASES = {
  fb: "facebook_personal",
  facebook: "facebook_personal",
  facebook_personal: "facebook_personal",
  facebook_page: "facebook_page",
  ig: "instagram",
  instagram: "instagram",
  instagram_reels: "instagram",
  instagram_carousel: "instagram",
  tt: "tiktok",
  tiktok: "tiktok",
  li: "linkedin_personal",
  linkedin: "linkedin_personal",
  linkedin_personal: "linkedin_personal",
  linkedin_page: "linkedin_page",
  x: "x",
  x_thread: "x",
  twitter: "x",
  yt_shorts: "youtube_shorts",
  youtube_shorts: "youtube_shorts",
  yt_long: "youtube_long",
  youtube_long: "youtube_long",
  devto: "medium_devto",
  medium: "medium_devto",
  medium_devto: "medium_devto",
  hn: "hacker_news",
  hacker_news: "hacker_news",
  threads: "threads",
  pinterest: "pinterest",
};

// Public Zero-PII Starter Personas (safe to ship in `npx mizan-os`)
export const BUILTIN_PERSONAS = [
  {
    id: "practical-educator",
    layer: "core-template",
    domain: "growth-social",
    tags: ["content", "education", "plg", "social"],
    name: "Practical Educator",
    pillar: "practical_utility",
    idleCostTokens: 0,
    mode: "stateless-on-demand",
    voice: "Warm, peer-to-peer, zero jargon, concrete examples",
    guards: ["canonical-collision-guard", "no-em-dash", "mom-test-copy", "visual-required"],
    allowedTools: ["mizan-publisher", "video-studio", "card-render"],
    scaleTriggerPostsPerDay: 15,
  },
  {
    id: "engineering-builder",
    layer: "core-template",
    domain: "growth-social",
    tags: ["engineering", "oss", "benchmarks", "social"],
    name: "Engineering Builder",
    pillar: "technical_proof",
    idleCostTokens: 0,
    mode: "stateless-on-demand",
    voice: "Crisp, evidence-first, real benchmarks, honest limits",
    guards: ["canonical-collision-guard", "evidence-required", "first-comment-links"],
    allowedTools: ["mizan-publisher", "social-radar", "github-cli"],
    scaleTriggerPostsPerDay: 15,
  },
  {
    id: "creative-artisan",
    layer: "core-template",
    domain: "growth-social",
    tags: ["art", "visual", "audio", "social"],
    name: "Creative Artisan",
    pillar: "aesthetic_craft",
    idleCostTokens: 0,
    mode: "stateless-on-demand",
    voice: "Calm, minimal, understated, visual-first storytelling",
    guards: ["canonical-collision-guard", "pure-craft-lane", "peak-window-only"],
    allowedTools: ["video-studio", "audio-qc", "browser-stateless"],
    scaleTriggerPostsPerDay: 15,
  },
  {
    id: "video-audio-producer",
    layer: "core-template",
    domain: "media-studio",
    tags: ["video", "audio", "remotion", "mastering", "qa"],
    name: "Video & Audio Producer",
    pillar: "media_production",
    idleCostTokens: 0,
    mode: "stateless-on-demand",
    voice: "Zero-cash Layer 1/2 first, harmonious visuals, broadcast mastering, mandatory 3x2 preview",
    guards: ["voice-qa-gate-fail-closed", "perceptual-audio-1f-autocorr", "3x2-contact-sheet-before-render", "zero-cash-router-first"],
    allowedTools: ["shot-router", "remotion", "ffmpeg", "voice-qa-gate", "perceptual-audio-auditor"],
    scaleTriggerPostsPerDay: 15,
  },
  {
    id: "oss-distribution-launcher",
    layer: "core-template",
    domain: "growth-social",
    tags: ["launch", "oss", "mcp", "distribution", "directories"],
    name: "OSS Distribution & Launch Engineer",
    pillar: "organic_distribution",
    idleCostTokens: 0,
    mode: "stateless-on-demand",
    voice: "Reproducible 1-line proof, <=15s demo clip, strict human-only gate for HN/Reddit/Awesome lists",
    guards: ["eligibility-gate", "human-only-never-delegate", "hawkes-90m-aftershock", "first-comment-links"],
    allowedTools: ["distribution-channels", "mizan-publisher", "gh-cli"],
    scaleTriggerPostsPerDay: 15,
  },
  {
    id: "social-radar-analyst",
    layer: "core-template",
    domain: "strategy-analytics",
    tags: ["analytics", "delta", "radar", "replies", "social"],
    name: "Delta Analytics & Safe Reply Analyst",
    pillar: "telemetry_and_engagement",
    idleCostTokens: 0,
    mode: "stateless-on-demand",
    voice: "Zero-token CLI delta first since nextDeltaSinceUtc, SHA-256 reply ledger, zero double-replies",
    guards: ["delta-cursor-only", "reply-guard-sha256", "live-thread-verify-before-reply"],
    allowedTools: ["mizan-publisher-analytics", "social-radar", "reply-guard"],
    scaleTriggerPostsPerDay: 15,
  },
  {
    id: "security-qa-auditor",
    layer: "core-template",
    domain: "engineering-ops",
    tags: ["security", "rls", "qa", "openssf", "release"],
    name: "Security, RLS & Release QA Auditor",
    pillar: "trust_and_reliability",
    idleCostTokens: 0,
    mode: "stateless-on-demand",
    voice: "Fail-closed verification, evidence-only PASS, RLS/OpenSSF/SLSA/secret-scan enforcement",
    guards: ["rls-security-definer-guard", "secret-scan-zero-hits", "mizan-verify-manifest", "private-context-browser-qa"],
    allowedTools: ["mizan-verify", "playwright-qa", "gitleaks"],
    scaleTriggerPostsPerDay: 15,
  },
  {
    id: "forensic-or-optimizer",
    layer: "core-template",
    domain: "strategy-analytics",
    tags: ["forensic", "audit", "optimization", "monte-carlo", "or"],
    name: "Forensic Audit & OR Math Optimizer",
    pillar: "strategy_and_economics",
    idleCostTokens: 0,
    mode: "stateless-on-demand",
    voice: "Evidence or null, 0-token Python Markov/Queueing/FFT/DES before LLM synthesis, ROI knapsack",
    guards: ["evidence-or-null", "zero-token-math-first", "fft-sufficiency-gates", "filter-synthetic-pollution"],
    allowedTools: ["mizan-dag", "python-or-des", "forensic-audit"],
    scaleTriggerPostsPerDay: 15,
  },
];

export function normalizePlatform(raw) {
  const key = String(raw || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  return PLATFORM_ALIASES[key] || key || "unknown";
}

function parseTimestampMs(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  const iso = s.length === 10 ? `${s}T12:00:00+02:00` : s;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function loadPersonas(personasDir = DEFAULT_PERSONAS_DIR) {
  const byId = new Map();
  for (const p of BUILTIN_PERSONAS) byId.set(p.id, p);
  if (fs.existsSync(personasDir)) {
    for (const f of fs.readdirSync(personasDir)) {
      if (!f.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(personasDir, f), "utf8").replace(/^\uFEFF/, ""));
        if (parsed?.id) byId.set(parsed.id, { layer: "instance", idleCostTokens: 0, mode: "stateless-on-demand", ...parsed });
      } catch {
        // ignore malformed json
      }
    }
  }
  return [...byId.values()];
}

export function loadCalendar(calPath = DEFAULT_CALENDAR) {
  if (!fs.existsSync(calPath)) {
    return { collisionRules: {}, published: [], scheduled: [] };
  }
  return JSON.parse(fs.readFileSync(calPath, "utf8").replace(/^\uFEFF/, ""));
}

function getRuleForPlatform(rules, canonicalPlatform) {
  if (rules[canonicalPlatform]) return rules[canonicalPlatform];
  const base = canonicalPlatform.split("_")[0];
  return rules[base] || { minHoursBetweenPosts: 4, maxPerDay: 3 };
}

function collectCalendarEvents(cal) {
  const out = [];
  for (const bucket of ["published", "scheduled"]) {
    for (const item of cal[bucket] || []) {
      const plats = item.platforms || (item.platform ? [item.platform] : []);
      const ms = parseTimestampMs(item.scheduledAt || item.date || item.earliestDate);
      if (!ms) continue;
      for (const p of plats) {
        out.push({
          id: item.id || "?",
          project: item.project || "unknown",
          rawPlatform: p,
          platform: normalizePlatform(p),
          ms,
          iso: new Date(ms).toISOString(),
        });
      }
    }
  }
  return out;
}

export function checkSlot({ platform, atIso, project = "unknown", calPath = DEFAULT_CALENDAR }) {
  const cal = loadCalendar(calPath);
  const canonical = normalizePlatform(platform);
  const targetMs = parseTimestampMs(atIso);
  if (!targetMs) {
    return { ok: false, error: `Invalid --at timestamp: ${atIso}` };
  }
  const rule = getRuleForPlatform(cal.collisionRules || {}, canonical);
  const minHours = Number(rule.minHoursBetweenPosts ?? 4);
  const maxPerDay = Number(rule.maxPerDay ?? 3);

  const events = collectCalendarEvents(cal).filter((e) => e.platform === canonical);
  const conflicts = [];
  let sameDayCount = 0;
  const targetDay = new Date(targetMs).toISOString().slice(0, 10);

  for (const e of events) {
    const gapH = Math.abs(targetMs - e.ms) / 3_600_000;
    if (gapH < minHours) {
      conflicts.push({
        withId: e.id,
        withProject: e.project,
        withAt: e.iso,
        gapHours: Number(gapH.toFixed(2)),
        requiredMinHours: minHours,
        crossProject: e.project !== project,
      });
    }
    if (e.iso.slice(0, 10) === targetDay) sameDayCount++;
  }

  const capExceeded = sameDayCount >= maxPerDay;
  const ok = conflicts.length === 0 && !capExceeded;

  let nextValidIso = null;
  if (!ok) {
    let probe = targetMs;
    for (let step = 0; step < 336; step++) {
      probe += 1_800_000;
      const pDay = new Date(probe).toISOString().slice(0, 10);
      const dayCount = events.filter((e) => e.iso.slice(0, 10) === pDay).length;
      const hasConflict = events.some((e) => Math.abs(probe - e.ms) / 3_600_000 < minHours);
      if (!hasConflict && dayCount < maxPerDay) {
        nextValidIso = new Date(probe).toISOString();
        break;
      }
    }
  }

  return {
    ok,
    canonicalPlatform: canonical,
    requestedAt: new Date(targetMs).toISOString(),
    rule: { minHoursBetweenPosts: minHours, maxPerDay },
    sameDayCount,
    capExceeded,
    conflicts,
    nextValidIso,
  };
}

export function auditCalendar(calPath = DEFAULT_CALENDAR) {
  const cal = loadCalendar(calPath);
  const events = collectCalendarEvents(cal);
  const byPlat = new Map();
  for (const e of events) {
    if (!byPlat.has(e.platform)) byPlat.set(e.platform, []);
    byPlat.get(e.platform).push(e);
  }
  const collisions = [];
  const rawAliasDrift = new Set();
  for (const e of events) {
    if (e.rawPlatform !== e.platform) rawAliasDrift.add(`${e.rawPlatform}->${e.platform}`);
  }
  for (const [plat, list] of byPlat.entries()) {
    list.sort((a, b) => a.ms - b.ms);
    const rule = getRuleForPlatform(cal.collisionRules || {}, plat);
    const minH = Number(rule.minHoursBetweenPosts ?? 0);
    if (minH <= 0) continue;
    for (let i = 0; i < list.length - 1; i++) {
      const gapH = (list[i + 1].ms - list[i].ms) / 3_600_000;
      if (gapH < minH) {
        collisions.push({
          platform: plat,
          gapHours: Number(gapH.toFixed(2)),
          minHours: minH,
          a: `${list[i].id} (${list[i].project})`,
          b: `${list[i + 1].id} (${list[i + 1].project})`,
          crossProject: list[i].project !== list[i + 1].project,
        });
      }
    }
  }
  return {
    totalEvents: events.length,
    canonicalPlatforms: byPlat.size,
    rawAliasDrift: [...rawAliasDrift].sort(),
    collisionCount: collisions.length,
    crossProjectCollisions: collisions.filter((c) => c.crossProject).length,
    collisions,
  };
}

export function scaleCheck(calPath = DEFAULT_CALENDAR, thresholdPerDay = 15) {
  const cal = loadCalendar(calPath);
  const events = collectCalendarEvents(cal);
  const uniqueIds = new Map();
  for (const e of events) {
    if (!uniqueIds.has(e.id)) uniqueIds.set(e.id, e.ms);
  }
  const times = [...uniqueIds.values()].sort((a, b) => a - b);
  const spanDays = times.length >= 2 ? Math.max(1, (times.at(-1) - times[0]) / 86_400_000) : 1;
  const postsPerDay = Number((times.length / spanDays).toFixed(2));
  const audit = auditCalendar(calPath);
  const recommendation =
    postsPerDay > thresholdPerDay
      ? "PROMOTE_TO_PILLAR_AGENTS"
      : "STAY_SINGLE_HUB_WITH_DETERMINISTIC_LOCK";
  return {
    uniquePosts: times.length,
    spanDays: Number(spanDays.toFixed(1)),
    postsPerDay,
    scaleThresholdPerDay: thresholdPerDay,
    currentCollisions: audit.collisionCount,
    recommendation,
    rationale:
      recommendation === "PROMOTE_TO_PILLAR_AGENTS"
        ? `Volume (${postsPerDay}/day) exceeds ${thresholdPerDay}/day threshold; split by Business Pillar (not platform or product).`
        : `Volume (${postsPerDay}/day <= ${thresholdPerDay}/day); 1 Hub + Deterministic Collision Guard + Zero-Idle Personas saves ~4-5x tokens vs per-platform agents.`,
  };
}

export function compileBrief({ personaId, task, platform = null, atIso = null, project = "unknown", personasDir = DEFAULT_PERSONAS_DIR, calPath = DEFAULT_CALENDAR }) {
  const personas = loadPersonas(personasDir);
  const p = personas.find((x) => x.id === personaId);
  if (!p) {
    return { ok: false, error: `Unknown persona '${personaId}'. Available: ${personas.map((x) => x.id).join(", ")}` };
  }
  let slotCheck = null;
  if (platform && atIso) {
    slotCheck = checkSlot({ platform, atIso, project, calPath });
    if (!slotCheck.ok) {
      return { ok: false, blockedBy: "COLLISION_GUARD", slotCheck };
    }
  }
  return {
    ok: true,
    wireBrief: {
      PERSONA: p.id,
      PILLAR: p.pillar,
      VOICE: p.voice,
      GUARDS: p.guards,
      TOOLS: p.allowedTools,
      GOAL: task,
      SLOT: slotCheck ? { platform: slotCheck.canonicalPlatform, at: slotCheck.requestedAt, verified: true } : "UNSCHEDULED_DRAFT",
    },
  };
}

export function computePersonaDigest(p) {
  const canonical = {
    id: p.id,
    domain: p.domain || "general",
    pillar: p.pillar || "general",
    guards: [...(p.guards || [])].sort(),
    allowedTools: [...(p.allowedTools || [])].sort(),
    governance: p.governance || {},
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function defaultGovernance(p) {
  const isHigh = p.domain === "engineering-ops" || (p.guards || []).includes("rls-security-definer-guard");
  const isMed = p.domain === "growth-social" || p.domain === "media-studio";
  return {
    owner: p.layer === "core-template" ? "mizan-core" : "workspace-owner",
    riskTier: isHigh ? "high" : isMed ? "medium" : "low",
    blastRadius: p.platforms?.length ? `channels:${p.platforms.length}` : "workspace-local",
    maxTokenBudgetPerRun: isHigh ? 25000 : 12000,
    killSwitch: "armed",
    humanApprovalRequired: (p.guards || []).includes("human-only-never-delegate")
      ? ["external-publish", "human-only-communities"]
      : ["irreversible-publish", "paid-api-spend"],
  };
}

export function buildPersonaRegistry(personasDir = DEFAULT_PERSONAS_DIR) {
  const personas = loadPersonas(personasDir).map((p) => {
    const normalized = {
      domain: p.domain || (p.id.startsWith("social-") ? "growth-social" : "general"),
      tags: Array.isArray(p.tags) ? p.tags : [],
      platforms: Array.isArray(p.platforms) ? p.platforms.map(normalizePlatform) : [],
      ...p,
    };
    const governance = { ...defaultGovernance(normalized), ...(p.governance || {}) };
    const enriched = { ...normalized, governance };
    return { ...enriched, sha256: computePersonaDigest(enriched) };
  });
  const byDomain = {};
  const byChannel = {};
  const byLayer = { "core-template": [], instance: [] };
  for (const p of personas) {
    (byDomain[p.domain] ||= []).push(p.id);
    (byLayer[p.layer] ||= []).push(p.id);
    for (const ch of p.platforms || []) {
      const canon = normalizePlatform(ch);
      (byChannel[canon] ||= []).push(p.id);
    }
  }
  return {
    schema: "mizan.aprs.v1",
    standardsAlignment: ["AGNTCY-OASF", "A2A-AgentCard-v1", "MCP", "NIST-NCCoE-NHI"],
    updatedAt: new Date().toISOString(),
    totalPersonas: personas.length,
    indexes: { byDomain, byChannel, byLayer },
    personas,
  };
}

export function exportA2AAgentCard(personaId, personasDir = DEFAULT_PERSONAS_DIR) {
  const reg = buildPersonaRegistry(personasDir);
  const p = reg.personas.find((x) => x.id === personaId);
  if (!p) return { ok: false, error: `Unknown persona '${personaId}'` };
  return {
    ok: true,
    agentCard: {
      protocolVersion: "1.0",
      schema: "a2a.agent-card.v1",
      name: p.name,
      id: `urn:mizan:persona:${p.id}`,
      description: `${p.voice} (Zero-Idle APRS v1.0 Persona)`,
      version: "1.0.0",
      capabilities: {
        streaming: false,
        pushNotifications: false,
        stateTransitionHistory: true,
        zeroIdleCost: true,
      },
      defaultInputModes: ["application/json", "text/plain"],
      defaultOutputModes: ["application/json", "text/plain"],
      skills: [
        {
          id: p.pillar,
          name: p.name,
          description: p.voice,
          tags: [p.domain, ...(p.tags || [])],
        },
      ],
      extensions: {
        "mizan.aprs.v1": {
          layer: p.layer,
          domain: p.domain,
          channels: p.platforms,
          deterministicGuards: p.guards,
          allowedTools: p.allowedTools,
          governance: p.governance,
          sha256: p.sha256,
        },
      },
    },
  };
}

export function verifyPersonaRegistry(registryPath = DEFAULT_REGISTRY_PATH) {
  if (!fs.existsSync(registryPath)) {
    return { ok: false, error: `Registry not found: ${registryPath}` };
  }
  const reg = JSON.parse(fs.readFileSync(registryPath, "utf8").replace(/^\uFEFF/, ""));
  const mismatches = [];
  for (const p of reg.personas || []) {
    const expected = computePersonaDigest(p);
    if (p.sha256 !== expected) {
      mismatches.push({ id: p.id, recorded: p.sha256, computed: expected });
    }
  }
  return {
    ok: mismatches.length === 0,
    schema: reg.schema,
    checked: (reg.personas || []).length,
    mismatches,
  };
}

export function syncPersonaRegistry(personasDir = DEFAULT_PERSONAS_DIR, registryPath = DEFAULT_REGISTRY_PATH) {
  const reg = buildPersonaRegistry(personasDir);
  fs.mkdirSync(path.dirname(registryPath), { recursive: true });
  const tmp = `${registryPath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(reg, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, registryPath);
  return { ok: true, registryPath, totalPersonas: reg.totalPersonas, domains: Object.keys(reg.indexes.byDomain) };
}

export function findPersonas({ domain = null, channel = null, tag = null, layer = null, personasDir = DEFAULT_PERSONAS_DIR }) {
  const reg = buildPersonaRegistry(personasDir);
  const canonCh = channel ? normalizePlatform(channel) : null;
  return reg.personas.filter((p) => {
    if (domain && p.domain !== domain) return false;
    if (layer && p.layer !== layer) return false;
    if (tag && !(p.tags || []).includes(tag)) return false;
    if (canonCh && !(p.platforms || []).map(normalizePlatform).includes(canonCh)) return false;
    return true;
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const sub = args[0] || "help";
  const opt = (k, def = null) => {
    const i = args.indexOf(k);
    return i >= 0 && args[i + 1] ? args[i + 1] : def;
  };
  const calPath = opt("--calendar", DEFAULT_CALENDAR);
  const personasDir = opt("--personas-dir", DEFAULT_PERSONAS_DIR);

  if (sub === "list") {
    const list = loadPersonas(personasDir);
    console.log(JSON.stringify({ count: list.length, personas: list }, null, 2));
  } else if (sub === "init") {
    const id = args[1];
    if (!id) {
      console.error("Usage: mizan persona init <id> [--pillar <name>] [--voice <desc>]");
      process.exit(2);
    }
    const dir = opt("--out", personasDir);
    fs.mkdirSync(dir, { recursive: true });
    const outFile = path.join(dir, `${id}.json`);
    const spec = {
      id,
      name: opt("--name", id),
      pillar: opt("--pillar", "general"),
      idleCostTokens: 0,
      mode: "stateless-on-demand",
      voice: opt("--voice", "Clear, grounded, zero-fluff"),
      guards: ["canonical-collision-guard", "no-em-dash"],
      allowedTools: ["mizan-publisher"],
      scaleTriggerPostsPerDay: 15,
    };
    fs.writeFileSync(outFile, JSON.stringify(spec, null, 2) + "\n", "utf8");
    console.log(JSON.stringify({ ok: true, created: outFile, spec }, null, 2));
  } else if (sub === "check-slot") {
    const res = checkSlot({
      platform: opt("--platform"),
      atIso: opt("--at"),
      project: opt("--project", "unknown"),
      calPath,
    });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 2);
  } else if (sub === "audit-calendar") {
    console.log(JSON.stringify(auditCalendar(calPath), null, 2));
  } else if (sub === "scale-check") {
    console.log(JSON.stringify(scaleCheck(calPath, Number(opt("--threshold", "15"))), null, 2));
  } else if (sub === "compile-brief") {
    const res = compileBrief({
      personaId: args[1],
      task: opt("--task", ""),
      platform: opt("--platform"),
      atIso: opt("--at"),
      project: opt("--project", "unknown"),
      personasDir,
      calPath,
    });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 2);
  } else if (sub === "sync-registry") {
    console.log(JSON.stringify(syncPersonaRegistry(personasDir, opt("--out", DEFAULT_REGISTRY_PATH)), null, 2));
  } else if (sub === "verify-registry") {
    const res = verifyPersonaRegistry(opt("--registry", DEFAULT_REGISTRY_PATH));
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 2);
  } else if (sub === "export-a2a") {
    const res = exportA2AAgentCard(args[1], personasDir);
    console.log(JSON.stringify(res.ok ? res.agentCard : res, null, 2));
    process.exit(res.ok ? 0 : 2);
  } else if (sub === "find") {
    const matches = findPersonas({
      domain: opt("--domain"),
      channel: opt("--channel"),
      tag: opt("--tag"),
      layer: opt("--layer"),
      personasDir,
    });
    console.log(JSON.stringify({ count: matches.length, personas: matches }, null, 2));
  } else {
    console.log(
      "Mizan APRS v1.0 — Zero-Idle Persona Factory & Deterministic Collision Guard\n" +
        "  mizan persona list\n" +
        "  mizan persona sync-registry [--out <path>]\n" +
        "  mizan persona verify-registry [--registry <path>]\n" +
        "  mizan persona export-a2a <id>\n" +
        "  mizan persona find [--domain <d>] [--channel <c>] [--tag <t>] [--layer <l>]\n" +
        "  mizan persona init <id> [--pillar <p>] [--voice <v>]\n" +
        "  mizan persona check-slot --platform <p> --at <iso> [--project <proj>]\n" +
        "  mizan persona audit-calendar\n" +
        "  mizan persona scale-check\n" +
        "  mizan persona compile-brief <id> --task <goal> [--platform <p> --at <iso>]",
    );
  }
}
