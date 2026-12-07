#!/usr/bin/env node
/**
 * Mizan Core: Plan Rev-1 Pre-Flight Injector (`ops/preflight-injector.mjs`, OPT2)
 * Zero external dependencies, 0 LLM tokens.
 *
 * Reads LESSONS.md + domain checklists and emits a compact (<25 lines) pre-flight
 * checklist before Plan Rev 1 to prevent recurring review blocks (grants, RLS,
 * lock order, DTO allowlists, RTL parity, rollback scripts).
 *
 * Usage:
 *   node ops/preflight-injector.mjs --topic "supabase rls rpc migration"
 *   node ops/preflight-injector.mjs --topic "ui rtl mobile" --json
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BRAIN_ROOT = process.env.BRAIN_ROOT ? path.resolve(process.env.BRAIN_ROOT) : path.resolve(__dirname, "..");
const DEFAULT_SHARED_CATALOG = process.env.MIZAN_SHARED_CATALOG || "E:\\workspace\\shared-components\\CATALOG.md";
const DEFAULT_CLAIM_TTL_MS = 30 * 60 * 1000;

function writeJsonAtomic(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

export function manageClaims({
  brainRoot = DEFAULT_BRAIN_ROOT,
  action = "list", // list | claim | release
  agent = "unknown",
  scope = "",
  ttlMs = DEFAULT_CLAIM_TTL_MS,
  nowMs = Date.now(),
} = {}) {
  const claimPath = path.join(brainRoot, "ops", "ACTIVE-CLAIMS.json");
  let claims = [];
  try {
    const raw = JSON.parse(fs.readFileSync(claimPath, "utf8").replace(/^\uFEFF/, ""));
    if (Array.isArray(raw.claims)) claims = raw.claims;
  } catch {}
  // Prune expired claims (TTL expiry)
  claims = claims.filter((c) => Number(c.expiresAtMs || 0) > nowMs);
  const normScope = String(scope || "").trim();
  if (action === "claim" && normScope) {
    const peerConflict = claims.find((c) => c.scope.toLowerCase() === normScope.toLowerCase() && c.agent !== agent);
    claims = [
      { scope: normScope, agent, claimedAt: new Date(nowMs).toISOString(), expiresAtMs: nowMs + ttlMs },
      ...claims.filter((c) => !(c.scope.toLowerCase() === normScope.toLowerCase() && c.agent === agent)),
    ].slice(0, 100);
    writeJsonAtomic(claimPath, { updatedAt: new Date(nowMs).toISOString(), claims });
    return { claims, conflict: peerConflict || null };
  }
  if (action === "release" && normScope) {
    claims = claims.filter((c) => !(c.scope.toLowerCase() === normScope.toLowerCase() && (!agent || c.agent === agent)));
    writeJsonAtomic(claimPath, { updatedAt: new Date(nowMs).toISOString(), claims });
    return { claims, conflict: null };
  }
  return { claims, conflict: null };
}

export function searchSharedCatalog(tokens, catalogPath = DEFAULT_SHARED_CATALOG, limit = 5) {
  if (!tokens.length || !fs.existsSync(catalogPath)) return [];
  const lines = fs.readFileSync(catalogPath, "utf8").split(/\r?\n/);
  const matches = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t.startsWith("|") && !t.startsWith("- ")) continue;
    if (t.startsWith("| Name |") || t.startsWith("|---")) continue;
    const low = t.toLowerCase();
    const hits = tokens.reduce((acc, tok) => acc + (low.includes(tok) ? 1 : 0), 0);
    if (hits > 0) matches.push({ line: t.slice(0, 180), hits });
  }
  return matches.sort((a, b) => b.hits - a.hits).slice(0, limit).map((m) => m.line);
}

const DOMAIN_GUARDS = [
  {
    domain: "db-rls-rpc",
    re: /\b(sql|migration|supabase|rls|rpc|postgres|pglite|grant|policy|rollback|table|schema)\b/i,
    checks: [
      "Enable deny-all RLS + REVOKE ALL client writes; verify EXECUTE grants on every RPC (service_role-only SECURITY INVOKER + search_path).",
      "Ship paired down/rollback SQL script and state destructive rollback consequences explicitly.",
      "Acquire advisory/row locks in a strict global order (e.g. collab -> user) to prevent deadlocks.",
      "Hash only sealed ciphertext bytes publicly; never leak private fields across public DTO allowlists.",
    ],
  },
  {
    domain: "security-auth",
    re: /\b(auth|token|cookie|webhook|hmac|oauth|admin|csrf|origin|tailscale|shell|spawn)\b/i,
    checks: [
      "Use timingSafeEqual for secret/HMAC checks and never print bearer tokens to stdout or logs.",
      "Enforce Host + Origin allowlist (no wildcard tunnel hosts) and bind Tailscale IP specifically (never 0.0.0.0).",
      "Never pass user/goal text to shell:true; use argv arrays + explicit binary resolution (fail closed).",
    ],
  },
  {
    domain: "ui-rtl-mobile",
    re: /\b(ui|rtl|arabic|mobile|pwa|nav|card|empty|stepper|css|locale|i18n|375px)\b/i,
    checks: [
      "Verify 100% AR/EN locale key parity and RTL spacing (letter-spacing: 0 in Arabic) at 375px viewport.",
      "Include warm empty states, persistent navigation, and zero dead-end screens.",
    ],
  },
  {
    domain: "multi-agent-harness",
    re: /\b(agent|worker|subagent|worktree|hook|quota|verify|mcp|proxy|hot-swap)\b/i,
    checks: [
      "Enforce fail-closed projectPath containment, wire every selftest into `mizan test`, and filter structured JSONL telemetry out of loop detectors.",
      "Run fast-tier static checks (`eslint`, `tsc`, `privacy`) before heavy DB/Vitest suites.",
    ],
  },
];

export function buildPreflight({ topic = "", brainRoot = DEFAULT_BRAIN_ROOT, catalogPath = DEFAULT_SHARED_CATALOG, maxLessons = 5 } = {}) {
  const query = String(topic || "").trim();
  const matchedDomains = [];
  const checklist = [];

  for (const g of DOMAIN_GUARDS) {
    if (!query || g.re.test(query)) {
      matchedDomains.push(g.domain);
      checklist.push(...g.checks);
    }
  }

  const tokens = query
    .toLowerCase()
    .split(/[^a-z0-9_-]+/)
    .filter((t) => t.length >= 3);

  const lessonsPath = path.join(brainRoot, "LESSONS.md");
  const matchedLessons = [];
  if (fs.existsSync(lessonsPath) && tokens.length > 0) {
    const lines = fs.readFileSync(lessonsPath, "utf8").split(/\r?\n/).filter((l) => l.startsWith("- "));
    const scored = lines
      .map((line) => {
        const low = line.toLowerCase();
        const hits = tokens.reduce((acc, t) => acc + (low.includes(t) ? 1 : 0), 0);
        return { line, hits };
      })
      .filter((x) => x.hits > 0)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, maxLessons);
    for (const s of scored) matchedLessons.push(s.line);
  }

  const { claims: activeClaims } = manageClaims({ brainRoot, action: "list" });
  const sharedMatches = searchSharedCatalog(tokens, catalogPath);
  return {
    topic: query || "all",
    matchedDomains,
    checklist: checklist.slice(0, 12),
    matchedLessons,
    activeClaims,
    sharedMatches,
  };
}

function main() {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] || "" : "";
  };
  const claimScope = flag("--claim");
  const releaseScope = flag("--release");
  const agent = flag("--agent") || "lead";
  if (claimScope) {
    process.stdout.write(JSON.stringify(manageClaims({ action: "claim", agent, scope: claimScope }), null, 2) + "\n");
    return;
  }
  if (releaseScope) {
    process.stdout.write(JSON.stringify(manageClaims({ action: "release", agent, scope: releaseScope }), null, 2) + "\n");
    return;
  }
  const topic = flag("--topic") || args.filter((a) => !a.startsWith("--")).join(" ");
  const asJson = args.includes("--json");
  const res = buildPreflight({ topic });
  if (asJson) {
    process.stdout.write(JSON.stringify(res, null, 2) + "\n");
    return;
  }
  const out = [
    `# Plan Rev-1 Pre-Flight Checklist (${res.matchedDomains.join(", ") || "general"})`,
    ...res.checklist.map((c, i) => `${i + 1}. ${c}`),
    ...(res.activeClaims.length
      ? ["", "## Active Peer Claims (Non-Blocking — Work Against Interface or Pick Independent Task)", ...res.activeClaims.map((c) => `- [${c.agent}] ${c.scope} (expires ${new Date(c.expiresAtMs).toISOString()})`)]
      : []),
    ...(res.sharedMatches.length ? ["", "## Shared Library Check (Reuse Before Building)", ...res.sharedMatches] : []),
    ...(res.matchedLessons.length ? ["", "## Matched Lessons", ...res.matchedLessons] : []),
  ];
  process.stdout.write(out.join("\n") + "\n");
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  main();
}
