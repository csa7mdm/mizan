#!/usr/bin/env node
/**
 * Brain v2 Local Hub MCP Server (stdio-only, zero external dependencies, Node 24 node:sqlite FTS5).
 *
 * Security invariants:
 *  - Transport is strictly stdio (zero network ports -> immune to browser DNS rebinding & CSRF).
 *  - A short tool list, to protect agent fixed-prefix token budget.
 *  - File access strictly confined to BRAIN_ROOT by default; external catalogs require explicit
 *    BRAIN_SHARED_COMPONENTS_DIR / BRAIN_AGENTS_DIR or MIZAN_ALLOW_EXTERNAL_CATALOGS=1
 *    (and MIZAN_STRICT_CONFINEMENT=1 blocks all paths outside BRAIN_ROOT).
 *  - SQLite FTS5 index supports ephemeral in-memory mode via MIZAN_HUB_MEMORY=1.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { resolveComponent } from "../ops/paths.mjs";
import { buildFleetTree, buildMizanTakeoverPayload } from "../ops/super-view-core.mjs";
import { reportRow } from "../ops/work-log.mjs";
import { runDiskGuard } from "../ops/disk-guard.mjs";
import { getBenchSummary, runBenchLocal } from "./bench-tool.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BRAIN_ROOT = process.env.BRAIN_ROOT || path.resolve(__dirname, "..");
const OPS_DIR = path.join(BRAIN_ROOT, "ops");

function safeRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

export function isInsideRoot(candidate, root) {
  if (!candidate || !root) return false;
  const realRoot = safeRealpath(root);
  const realCand = safeRealpath(candidate);
  const rel = path.relative(realRoot, realCand);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function resolveConfinedCatalog(name, envVar, { brainRoot = BRAIN_ROOT, env = process.env } = {}) {
  const strict = env.MIZAN_STRICT_CONFINEMENT === "1";
  const allowExternal = !strict && env.MIZAN_ALLOW_EXTERNAL_CATALOGS === "1";
  const explicitEnv = Boolean(envVar && env[envVar] && String(env[envVar]).trim());

  // 1. Prefer in-root catalog first when no explicit override is set
  if (!explicitEnv) {
    const inRoot = path.join(brainRoot, name);
    try {
      if (fs.existsSync(inRoot) && isInsideRoot(inRoot, brainRoot)) return inRoot;
    } catch {}
  }

  // 2. Resolve via standard component resolver, then enforce root confinement
  const resolved = resolveComponent(name, { envVar, brainRoot });
  if (!resolved) return null;
  if (isInsideRoot(resolved, brainRoot)) return resolved;
  if (!strict && (allowExternal || explicitEnv)) return resolved;
  return null;
}

const SHARED_DIR = resolveConfinedCatalog("shared-components", "BRAIN_SHARED_COMPONENTS_DIR");
const AGENTS_DIR = resolveConfinedCatalog("agents", "BRAIN_AGENTS_DIR");
const INSTRUCTIONS = "When you finish, fail or get stuck on a task the user gave you, call mizan_report once. Never report a check as passed unless you ran it and saw it pass.";
const REPORT_SESSION = `RP-${crypto.randomUUID().slice(0, 12)}`;
let clientName = "";
const reporter = () => clientName.toLowerCase().match(/codex|antigravity|cursor|opencode|claude/)?.[0].replace("claude", "claude-code") || clientName.replace(/[^\w.-]/g, "").slice(0, 40) || "unknown";
const SERVER_INFO = { name: "brain-v2-hub-mcp", version: "1.1.0" };
const PROTOCOL_VERSION = "2024-11-05";
const INDEX_SCHEMA_VERSION = "2";
const MAX_CHUNK_CHARS = 600;

let dbHandle = null;
let lastIndexSig = "";

function safeRead(p) {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return "";
  }
}

function safeStatSig(p) {
  try {
    const st = fs.statSync(p);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return "0";
  }
}

/**
 * Arabic orthographic normalization:
 * fold alef variants -> ا, alef maksura -> ي, teh marbuta -> ه,
 * and strip diacritics/tashkeel and tatweel.
 */
export function normalizeArabic(text) {
  return String(text || "")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه");
}

function openHubDatabase() {
  const publicOnly = process.env.MIZAN_PUBLIC_ONLY === "1";
  const cacheFile = publicOnly ? ".hub-fts-public.sqlite" : ".hub-fts.sqlite";
  if (dbHandle && dbHandle.publicOnly === publicOnly) return dbHandle;
  if (dbHandle) {
    try {
      dbHandle.conn.close();
    } catch {}
    dbHandle = null;
    lastIndexSig = "";
  }
  const useMemory = process.env.MIZAN_HUB_MEMORY === "1";
  const target = useMemory
    ? ":memory:"
    : process.env.MIZAN_HUB_DB_PATH
      ? path.resolve(process.env.MIZAN_HUB_DB_PATH)
      : path.join(OPS_DIR, cacheFile);

  let conn = null;
  let dbMode = "memory";

  const initConn = (candidate) => {
    candidate.exec("PRAGMA busy_timeout = 3000;");
    candidate.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);");
    const row = candidate.prepare("SELECT v FROM meta WHERE k = 'schema_version'").get();
    if (!row || row.v !== INDEX_SCHEMA_VERSION) {
      candidate.exec(`
        DROP TABLE IF EXISTS lessons_fts;
        DROP TABLE IF EXISTS components_fts;
        CREATE VIRTUAL TABLE lessons_fts USING fts5(source, tag, body, norm_body, tokenize='porter unicode61');
        CREATE VIRTUAL TABLE components_fts USING fts5(section, entry, norm_entry, tokenize='porter unicode61');
      `);
      candidate.prepare("INSERT OR REPLACE INTO meta(k, v) VALUES ('schema_version', ?)").run(INDEX_SCHEMA_VERSION);
      candidate.prepare("DELETE FROM meta WHERE k = 'sig'").run();
    } else {
      candidate.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS lessons_fts USING fts5(source, tag, body, norm_body, tokenize='porter unicode61');
        CREATE VIRTUAL TABLE IF NOT EXISTS components_fts USING fts5(section, entry, norm_entry, tokenize='porter unicode61');
      `);
    }
  };

  if (target !== ":memory:") {
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      conn = new DatabaseSync(target);
      initConn(conn);
      dbMode = "disk";
    } catch {
      try { conn?.close(); } catch {}
      conn = null;
    }
  }

  if (!conn) {
    conn = new DatabaseSync(":memory:");
    initConn(conn);
    dbMode = "memory";
  }

  dbHandle = { conn, dbMode, dbPath: dbMode === "disk" ? target : ":memory:", publicOnly };
  return dbHandle;
}

export function listKnowledgeFiles(brainRoot = BRAIN_ROOT, publicOnly = process.env.MIZAN_PUBLIC_ONLY === "1") {
  const kbDir = path.join(brainRoot, "knowledge");
  if (!fs.existsSync(kbDir)) return [];
  const files = [];
  const skipDirs = new Set(["node_modules", "_archive"]);

  function walk(dir, relPrefix) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue;
        if (publicOnly && (rel === "brand" || rel === "funding")) continue;
        walk(full, rel);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        files.push({ fullPath: full, relPath: rel });
      }
    }
  }

  walk(kbDir, "");
  files.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return files;
}

function isTableSeparatorRow(trimmed) {
  return trimmed.startsWith("|") && trimmed.includes("-") && /^\|[\s:|-]+\|$/.test(trimmed);
}

/**
 * Chunk Markdown headings + paragraphs + tables (skipping separator rows) + bullets
 * into clean <=600-char chunks tagged by section heading.
 */
export function chunkMarkdown(content, maxChunkChars = MAX_CHUNK_CHARS) {
  const chunks = [];
  let section = "General";
  let buf = "";
  let inFence = false;

  const flush = () => {
    const clean = buf.trim();
    if (clean) chunks.push({ section, body: clean });
    buf = "";
  };

  const pushText = (text) => {
    const clean = text.trim();
    if (!clean) return;
    if (clean.length > maxChunkChars) {
      flush();
      let rest = clean;
      while (rest.length > maxChunkChars) {
        let cut = rest.lastIndexOf(" ", maxChunkChars);
        if (cut < Math.floor(maxChunkChars * 0.5)) cut = maxChunkChars;
        const part = rest.slice(0, cut).trim();
        if (part) chunks.push({ section, body: part });
        rest = rest.slice(cut).trim();
      }
      if (rest) buf = rest;
      return;
    }
    if (!buf) {
      buf = clean;
    } else if (buf.length + 1 + clean.length <= maxChunkChars) {
      buf += "\n" + clean;
    } else {
      flush();
      buf = clean;
    }
  };

  for (const rawLine of String(content || "").split(/\r?\n/)) {
    const t = rawLine.trim();
    if (t.startsWith("```") || t.startsWith("~~~")) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) {
      const heading = t.match(/^#{1,6}\s+(.+)$/);
      if (heading) {
        flush();
        section = heading[1].trim();
        continue;
      }
      if (!t) {
        continue;
      }
      if (isTableSeparatorRow(t)) {
        continue;
      }
      if (t.startsWith("- ") || t.startsWith("* ")) {
        pushText(t.slice(2).trim());
        continue;
      }
    }
    if (t) pushText(t);
  }
  flush();
  return chunks;
}

export function ensureIndexFresh() {
  const { conn: db } = openHubDatabase();
  const lessonsPath = path.join(BRAIN_ROOT, "LESSONS.md");
  const archivePath = path.join(BRAIN_ROOT, "LESSONS-ARCHIVE.md");
  const catalogPath = SHARED_DIR ? path.join(SHARED_DIR, "CATALOG.md") : null;
  const toolsPath = SHARED_DIR ? path.join(SHARED_DIR, "inventory", "TOOLS.md") : null;
  const agentsCatalogPath = AGENTS_DIR ? path.join(AGENTS_DIR, "CATALOG.md") : null;
  const publicOnly = process.env.MIZAN_PUBLIC_ONLY === "1";
  const kbFiles = listKnowledgeFiles(BRAIN_ROOT, publicOnly);
  const kbSig = kbFiles.map((k) => `${k.relPath}@${safeStatSig(k.fullPath)}`).join(",");
  const sig = [
    INDEX_SCHEMA_VERSION,
    publicOnly ? "1" : "0",
    SHARED_DIR || "",
    AGENTS_DIR || "",
    safeStatSig(lessonsPath),
    safeStatSig(archivePath),
    catalogPath ? safeStatSig(catalogPath) : "0",
    toolsPath ? safeStatSig(toolsPath) : "0",
    agentsCatalogPath ? safeStatSig(agentsCatalogPath) : "0",
    kbSig,
  ].join("|");

  if (sig === lastIndexSig) {
    return { rebuilt: false, cacheHit: true, kbCount: kbFiles.length };
  }

  const metaSig = db.prepare("SELECT v FROM meta WHERE k = 'sig'").get();
  if (metaSig && metaSig.v === sig) {
    lastIndexSig = sig;
    return { rebuilt: false, cacheHit: true, kbCount: kbFiles.length };
  }

  const prevBuildRow = db.prepare("SELECT v FROM meta WHERE k = 'build_count'").get();
  const nextBuildCount = String((Number(prevBuildRow?.v) || 0) + 1);

  db.exec("BEGIN IMMEDIATE;");
  try {
    db.exec("DELETE FROM lessons_fts; DELETE FROM components_fts;");
    const insLesson = db.prepare("INSERT INTO lessons_fts(source, tag, body, norm_body) VALUES (?, ?, ?, ?)");

    for (const [src, filePath] of [["active", lessonsPath], ["archive", archivePath]]) {
      for (const line of safeRead(filePath).split(/\r?\n/)) {
        const m = line.trim().match(/^-\s+\[([^\]]+)\]\s+(.+)$/);
        if (m) insLesson.run(src, m[1], m[2], normalizeArabic(`${m[1]} ${m[2]}`));
      }
    }

    for (const kb of kbFiles) {
      const relNoExt = kb.relPath.replace(/\.md$/i, "");
      const src = `kb:${relNoExt.toLowerCase()}`;
      for (const chunk of chunkMarkdown(safeRead(kb.fullPath), MAX_CHUNK_CHARS)) {
        insLesson.run(src, chunk.section, chunk.body, normalizeArabic(`${chunk.section} ${chunk.body}`));
      }
    }

    if (SHARED_DIR) {
      const insComp = db.prepare("INSERT INTO components_fts(section, entry, norm_entry) VALUES (?, ?, ?)");
      let section = "General";
      for (const line of safeRead(catalogPath).split(/\r?\n/)) {
        const t = line.trim();
        if (t.startsWith("#")) {
          section = t.replace(/^#+\s*/, "");
        } else if (t.startsWith("-") || (t.startsWith("|") && !isTableSeparatorRow(t) && !t.toLowerCase().startsWith("| name"))) {
          insComp.run(section, t, normalizeArabic(`${section} ${t}`));
        }
      }
      let toolHeading = "General";
      for (const line of safeRead(toolsPath).split(/\r?\n/)) {
        const t = line.trim();
        if (t.startsWith("#")) {
          toolHeading = t.replace(/^#+\s*/, "");
        } else if (t.startsWith("- ")) {
          const sec = `tools/${toolHeading}`;
          insComp.run(sec, t, normalizeArabic(`${sec} ${t}`));
        }
      }
    }

    if (agentsCatalogPath && fs.existsSync(agentsCatalogPath)) {
      const insComp = db.prepare("INSERT INTO components_fts(section, entry, norm_entry) VALUES (?, ?, ?)");
      let section = "Agents";
      for (const line of safeRead(agentsCatalogPath).split(/\r?\n/)) {
        const t = line.trim();
        if (t.startsWith("#")) {
          section = `agents/${t.replace(/^#+\s*/, "")}`;
        } else if (t.startsWith("-") || (t.startsWith("|") && !isTableSeparatorRow(t) && !t.toLowerCase().startsWith("| name"))) {
          insComp.run(section, t, normalizeArabic(`${section} ${t}`));
        }
      }
    }

    const upsertMeta = db.prepare("INSERT OR REPLACE INTO meta(k, v) VALUES (?, ?)");
    upsertMeta.run("sig", sig);
    upsertMeta.run("kb_count", String(kbFiles.length));
    upsertMeta.run("build_count", nextBuildCount);
    upsertMeta.run("built_at", new Date().toISOString());
    db.exec("COMMIT;");
    lastIndexSig = sig;
  } catch (err) {
    try { db.exec("ROLLBACK;"); } catch {}
    throw err;
  }

  return { rebuilt: true, cacheHit: false, kbCount: kbFiles.length };
}

function extractQueryTerms(q) {
  return normalizeArabic(String(q || ""))
    .replace(/[^\p{L}\p{N}_-]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8);
}

function queryFtsWithFallback(table, selectCols, terms, cap) {
  if (!terms.length) return [];
  const { conn: db } = openHubDatabase();
  const stmt = db.prepare(
    `SELECT rowid, ${selectCols}, bm25(${table}) AS rank FROM ${table} WHERE ${table} MATCH ? ORDER BY rank LIMIT ?`,
  );
  const andExpr = terms.map((t) => `"${t}"*`).join(" AND ");
  const andRows = stmt.all(andExpr, cap);
  if (andRows.length >= cap || terms.length === 1) {
    return andRows.map(({ rowid: _rowid, ...rest }) => rest);
  }
  const seen = new Set(andRows.map((r) => r.rowid));
  const orExpr = terms.map((t) => `"${t}"*`).join(" OR ");
  const orRows = stmt.all(orExpr, cap * 2);
  const merged = [...andRows];
  for (const r of orRows) {
    if (seen.has(r.rowid)) continue;
    seen.add(r.rowid);
    merged.push(r);
    if (merged.length >= cap) break;
  }
  return merged.map(({ rowid: _rowid, ...rest }) => rest);
}

/**
 * Pluggable Vector Adapter Interface (Default = "none" / pure FTS5, fail-safe fallback).
 */
export async function maybeBlendVectorHits(ftsHits, query, cap = 5, opts = {}) {
  const provider = String(opts.provider ?? process.env.MIZAN_VECTOR_PROVIDER ?? "none")
    .trim()
    .toLowerCase();
  if (!provider || provider === "none") return ftsHits;
  const timeoutMs = Math.max(100, Math.min(5000, Number(opts.timeoutMs ?? process.env.MIZAN_VECTOR_TIMEOUT_MS ?? 800)));

  try {
    let vecHits = [];
    if (provider === "sqlite-vec") {
      const vecPath = opts.sqliteVecPath || process.env.MIZAN_SQLITE_VEC_PATH || "";
      if (!vecPath || !fs.existsSync(vecPath)) return ftsHits;
      return ftsHits;
    } else if (provider === "cloudflare-bge") {
      const endpoint = opts.endpoint || process.env.MIZAN_CF_VECTOR_URL || "";
      const token = opts.token || process.env.MIZAN_CF_API_TOKEN || "";
      if (!endpoint || !token) return ftsHits;
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ query: String(query || ""), topK: cap }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return ftsHits;
      const data = await res.json();
      vecHits = Array.isArray(data?.hits) ? data.hits : [];
    } else if (provider === "qdrant") {
      const endpoint = opts.endpoint || process.env.MIZAN_QDRANT_URL || "";
      if (!endpoint) return ftsHits;
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: String(query || ""), limit: cap }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return ftsHits;
      const data = await res.json();
      vecHits = Array.isArray(data?.result) ? data.result : Array.isArray(data?.hits) ? data.hits : [];
    } else {
      return ftsHits;
    }

    if (!vecHits.length) return ftsHits;
    const out = [...ftsHits];
    const seen = new Set(out.map((h) => `${h.source}|${h.tag}|${h.body}`));
    for (const vh of vecHits) {
      if (!vh || typeof vh.body !== "string") continue;
      const item = {
        source: String(vh.source || `vec:${provider}`),
        tag: String(vh.tag || "vector"),
        body: vh.body,
        rank: typeof vh.score === "number" ? -vh.score : 0,
      };
      const key = `${item.source}|${item.tag}|${item.body}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= cap) break;
    }
    return out.slice(0, cap);
  } catch {
    return ftsHits;
  }
}

export async function searchLessons(query, limit = 5) {
  ensureIndexFresh();
  const cap = Math.max(1, Math.min(20, Number(limit) || 5));
  const terms = extractQueryTerms(query);
  if (!terms.length) return { count: 0, hits: [], note: "Empty query" };
  const publicOnly = process.env.MIZAN_PUBLIC_ONLY === "1";
  const ftsHits = queryFtsWithFallback("lessons_fts", "source, tag, body", terms, cap);
  let hits = await maybeBlendVectorHits(ftsHits, query, cap);
  if (publicOnly) {
    hits = hits.filter((h) => !/^kb:(brand|funding)(\/|$)/i.test(String(h.source || "")));
  }
  return { count: hits.length, hits };
}

export function searchComponents(query, limit = 5) {
  ensureIndexFresh();
  const cap = Math.max(1, Math.min(20, Number(limit) || 5));
  const terms = extractQueryTerms(query);
  if (!terms.length) return { count: 0, catalogDir: SHARED_DIR, hits: [], note: "Empty query" };
  const rows = queryFtsWithFallback("components_fts", "section, entry", terms, cap);
  return { count: rows.length, catalogDir: SHARED_DIR, hits: rows };
}

function getOpsState() {
  const readJson = (name, fb) => {
    try {
      return JSON.parse(safeRead(path.join(OPS_DIR, name)));
    } catch {
      return fb;
    }
  };
  const fleet = readJson("FLEET-STATUS.json", { agents: [] });
  const decisions = readJson("DECISION-QUEUE.json", { items: [] });
  const directives = readJson("DIRECTIVES.json", { activeBroadcast: null, items: [] });
  return {
    fleetQuotas: (fleet.agents || []).map((a) => ({
      id: a.id,
      quotaState: a.quotaState,
      planTier: a.planTier,
      fallbackChain: a.fallbackChain,
    })),
    activeBroadcast: directives.activeBroadcast || null,
    pendingDecisions: (decisions.items || []).filter((i) => i.status === "pending"),
    unreadDirectives: (directives.items || []).filter((i) => i.status === "unread").slice(0, 5),
  };
}

function maybeSendPushAlert(entry) {
  // Optional push-only alert (sends ONLY id/project/title, never code or secrets).
  const hookFile = path.join(OPS_DIR, ".notify-webhook");
  const url = safeRead(hookFile).trim();
  if (!url || !/^https:\/\//i.test(url)) return;
  try {
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "text/plain; charset=utf-8", Title: `Brain v2 Decision: ${entry.id}` },
      body: `[${entry.project}] ${entry.title}. Open Action Center via Tailscale to approve.`,
    }).catch(() => {});
  } catch {
    // non-fatal
  }
}

function logDecision(args) {
  const project = String(args.project || "brain-v2").trim();
  const title = String(args.title || "").trim();
  const context = String(args.context || "").trim();
  const recommendation = String(args.recommendation || "").trim();
  const options = Array.isArray(args.options) ? args.options.map((o) => String(o).trim()).filter(Boolean) : [];
  if (!title || options.length < 2) {
    throw new Error("title and at least 2 options are required");
  }
  const decPath = path.join(OPS_DIR, "DECISION-QUEUE.json");
  let queue = { updatedAt: "", items: [] };
  try {
    queue = JSON.parse(safeRead(decPath));
  } catch {}
  const nextNum = (queue.items?.length || 0) + 1;
  const entry = {
    id: `DEC-${String(nextNum).padStart(3, "0")}`,
    project,
    title,
    context,
    recommendation,
    options,
    status: "pending",
    selectedOption: null,
    resolvedAt: null,
  };
  queue.items = [entry, ...(queue.items || [])];
  queue.updatedAt = new Date().toISOString();
  fs.mkdirSync(OPS_DIR, { recursive: true });
  fs.writeFileSync(decPath, JSON.stringify(queue, null, 2) + "\n", "utf8");
  maybeSendPushAlert(entry);
  return { ok: true, decision: entry };
}

const TOOLS = [
  {
    name: "mizan_report",
    description: "Tell the user's local work log what you did. Call once when a task ends, fails or is blocked. Recorded as your report, not as proof.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", description: "What the user asked for, in one line" },
        status: { type: "string", enum: ["done", "failed", "blocked"] },
        project: { type: "string", description: "Name of the project folder" },
        files: { type: "array", items: { type: "string" }, description: "Files you changed" },
        check: { type: "object", properties: { command: { type: "string" }, result: { type: "string", enum: ["passed", "failed", "not run"] } }, description: "The last check you ran on this work" },
        approval: { type: "string", description: "What you needed the user's approval for, if anything" },
      },
      required: ["task", "status"],
    },
  },
  {
    name: "brain_search_lessons",
    description: "Search Brain v2 lessons + knowledge/ playbooks (browser, mobile ADB/Wi-Fi/iOS, token-optimal patterns) via FTS5 before starting a risky task.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords to search (e.g. 'windows powershell git commit')" },
        limit: { type: "integer", description: "Max results (default 5, max 20)" },
      },
      required: ["query"],
    },
  },
  {
    name: "brain_search_components",
    description: "Search shared-components/CATALOG.md and inventory/TOOLS.md (FTS5) for reusable components and custom tools before building something new.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Capability or stack keywords" },
        limit: { type: "integer", description: "Max results (default 5, max 20)" },
      },
      required: ["query"],
    },
  },
  {
    name: "brain_get_ops_state",
    description: "Read current 5-agent quota states, active fleet broadcast, pending decisions, and unread directives.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "brain_log_decision",
    description: "Log a blocking architectural ambiguity into ops/DECISION-QUEUE.json for Founder approval in Action Center.",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
        title: { type: "string" },
        context: { type: "string" },
        recommendation: { type: "string" },
        options: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 4 },
      },
      required: ["project", "title", "options"],
    },
  },
  {
    name: "brain_disk_guard",
    description: "0-token SSD longevity & collision guard: reports drive free% + estimated WAF cliff (<15% warn), .git-in-sync-boundary hazards, and live coding-agent write churn (GB written).",
    inputSchema: {
      type: "object",
      properties: {
        target_dir: { type: "string", description: "Optional workspace path to audit for .git-in-sync-boundary hazards" },
        include_processes: { type: "boolean", description: "Include live OS agent write-churn process scan (default true)" },
      },
    },
  },
  {
    name: "bench_summary",
    description: "Return live Open-Bench-2027 comparison summary (pass rate, median wall time, tokens/pass, null-honest buckets) from COMPARISON.json.",
    inputSchema: {
      type: "object",
      properties: {
        refresh: { type: "boolean", description: "Rebuild COMPARISON.json from runs/run-*/results.json before reading (default false)" },
      },
    },
  },
  {
    name: "bench_run_local",
    description: "Run Open-Bench-2027 selftest or a $0 local/free benchmark (ollama or opencode/*-free only; never spends paid quota).",
    inputSchema: {
      type: "object",
      properties: {
        selftest: { type: "boolean", description: "Run zero-model-call deterministic selftest (default false)" },
        adapter: { type: "string", enum: ["ollama", "opencode"], description: "Local/free adapter (ollama or opencode)" },
        model: { type: "string", description: "Model id (required unless selftest=true; opencode must end in -free)" },
        run_id: { type: "string", description: "Optional run identifier" },
        timeout: { type: "number", description: "Per-task timeout seconds (10-300, default 90)" },
      },
    },
  },
];

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

async function handleRequest(req) {
  const { id, method, params } = req;
  if (method === "notifications/initialized") return;

  if (method === "server/discover") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2026-07-28",
        stateless: true,
        serverInfo: SERVER_INFO,
        capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
        _meta: { ttlMs: 60000, cacheScope: "workspace" },
      },
    });
    return;
  }

  if (method === "initialize") {
    const requested = params?.protocolVersion;
    clientName = String(params?.clientInfo?.name || "");
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: requested === "2026-07-28" ? "2026-07-28" : PROTOCOL_VERSION,
        capabilities: { tools: {}, prompts: {} },
        instructions: INSTRUCTIONS,
        serverInfo: SERVER_INFO,
      },
    });
    return;
  }

  if (method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        tools: TOOLS,
        _meta: { ttlMs: 60000, cacheScope: "workspace" },
      },
    });
    return;
  }

  if (method === "prompts/list") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        prompts: [
          {
            name: "mizan_takeover",
            description: "Activate Mizan Persona Takeover mode directly in chat/mobile sessions (0 extra tool-prefix tokens).",
            arguments: [{ name: "lang", description: "ar (default) or en", required: false }],
          },
        ],
      },
    });
    return;
  }

  if (method === "prompts/get") {
    if (params?.name === "mizan_takeover") {
      const fleet = (() => { try { return JSON.parse(safeRead(path.join(OPS_DIR, "FLEET-STATUS.json")) || "{}"); } catch { return { agents: [] }; } })();
      const portfolio = (() => { try { return JSON.parse(safeRead(path.join(OPS_DIR, "PORTFOLIO.json")) || "{}"); } catch { return { cards: [] }; } })();
      const decisions = (() => { try { return JSON.parse(safeRead(path.join(OPS_DIR, "DECISION-QUEUE.json")) || "{}"); } catch { return { items: [] }; } })();
      const directives = (() => { try { return JSON.parse(safeRead(path.join(OPS_DIR, "DIRECTIVES.json")) || "{}"); } catch { return { activeBroadcast: null }; } })();
      const tree = buildFleetTree({ fleet, portfolio, depth: 2 });
      const payload = buildMizanTakeoverPayload({
        tree,
        fleet,
        decisions,
        activeBroadcast: directives.activeBroadcast || null,
        lang: params?.arguments?.lang === "en" ? "en" : "ar",
      });
      send({
        jsonrpc: "2.0",
        id,
        result: {
          description: "Mizan Persona Takeover contract + live fleet snapshot",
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
      });
      return;
    }
    send({ jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown prompt: ${params?.name}` } });
    return;
  }

  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments || {};
    try {
      let data;
      if (name === "mizan_report") {
        if (typeof args.task !== "string" || !args.task.trim()) throw new Error("task is required");
        const row = reportRow(args, { agent: reporter(), session: REPORT_SESSION });
        fs.appendFileSync(path.join(process.env.MIZAN_LOG_DIR || path.join(BRAIN_ROOT, "ops"), "WORK-LOG.jsonl"), JSON.stringify(row) + "\n");
        data = { ok: true, recorded: "as your report, not as proof" };
      }
      else if (name === "brain_search_lessons") data = await searchLessons(args.query, args.limit);
      else if (name === "brain_search_components") data = searchComponents(args.query, args.limit);
      else if (name === "brain_get_ops_state") data = getOpsState();
      else if (name === "brain_log_decision") data = logDecision(args);
      else if (name === "brain_disk_guard") data = runDiskGuard({
        targetDir: args.target_dir || process.cwd(),
        brainRoot: BRAIN_ROOT,
        includeProcesses: args.include_processes !== false,
      });
      else if (name === "bench_summary") data = getBenchSummary({ refresh: Boolean(args.refresh) });
      else if (name === "bench_run_local") data = runBenchLocal({
        selftest: Boolean(args.selftest),
        adapter: args.adapter,
        model: args.model,
        runId: args.run_id,
        timeout: args.timeout,
      });
      else throw new Error(`Unknown tool: ${name}`);

      send({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] },
      });
    } catch (err) {
      send({
        jsonrpc: "2.0",
        id,
        result: { isError: true, content: [{ type: "text", text: err?.message || "Tool error" }] },
      });
    }
    return;
  }

  if (id !== undefined) {
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

function isEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(path.resolve(process.argv[1]));
    const b = fs.realpathSync(__filename);
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return path.resolve(process.argv[1]).toLowerCase() === __filename.toLowerCase();
  }
}

if (isEntrypoint()) {
  try {
    ensureIndexFresh();
  } catch {
    // Non-fatal: individual tool calls retry index freshness.
  }
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      void handleRequest(JSON.parse(trimmed));
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    }
  });
}
