#!/usr/bin/env node
/**
 * Brain v2 Local Hub MCP Server (stdio-only, zero external dependencies, Node 24 node:sqlite FTS5).
 *
 * Security invariants:
 *  - Transport is strictly stdio (zero network ports -> immune to browser DNS rebinding & CSRF).
 *  - Strictly 4 lean tools to protect agent fixed-prefix token budget.
 *  - File access strictly sandboxed to BRAIN_ROOT and optional SHARED_COMPONENTS_DIR.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BRAIN_ROOT = process.env.BRAIN_ROOT || path.resolve(__dirname, "..");
const OPS_DIR = path.join(BRAIN_ROOT, "ops");
const SHARED_DIR = process.env.BRAIN_SHARED_COMPONENTS_DIR || "E:\\workspace\\shared-components";
const SERVER_INFO = { name: "brain-v2-hub-mcp", version: "1.0.0" };
const PROTOCOL_VERSION = "2024-11-05";

const db = new DatabaseSync(":memory:");
db.exec(`
  CREATE VIRTUAL TABLE lessons_fts USING fts5(source, tag, body, tokenize='porter unicode61');
  CREATE VIRTUAL TABLE components_fts USING fts5(section, entry, tokenize='porter unicode61');
`);

let lastIndexSig = "";

function safeRead(p) {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return "";
  }
}

function safeStatMtime(p) {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return 0;
  }
}

function listKnowledgeFiles() {
  const kbDir = path.join(BRAIN_ROOT, "knowledge");
  const out = [];
  for (const dir of [kbDir, path.join(kbDir, "community")]) {
    try {
      if (!fs.existsSync(dir)) continue;
      for (const f of fs.readdirSync(dir).filter((x) => x.toLowerCase().endsWith(".md")).sort()) {
        out.push(path.join(dir, f));
      }
    } catch {}
  }
  return out;
}

function ensureIndexFresh() {
  const lessonsPath = path.join(BRAIN_ROOT, "LESSONS.md");
  const archivePath = path.join(BRAIN_ROOT, "LESSONS-ARCHIVE.md");
  const catalogPath = path.join(SHARED_DIR, "CATALOG.md");
  const kbFiles = listKnowledgeFiles();
  const kbSig = kbFiles.map((p) => `${path.basename(p)}@${safeStatMtime(p)}`).join(",");
  const sig = `${safeStatMtime(lessonsPath)}:${safeStatMtime(archivePath)}:${safeStatMtime(catalogPath)}:${kbSig}`;
  if (sig === lastIndexSig) return;
  lastIndexSig = sig;

  db.exec("DELETE FROM lessons_fts; DELETE FROM components_fts;");
  const insLesson = db.prepare("INSERT INTO lessons_fts(source, tag, body) VALUES (?, ?, ?)");
  for (const [src, filePath] of [["active", lessonsPath], ["archive", archivePath]]) {
    for (const line of safeRead(filePath).split(/\r?\n/)) {
      const m = line.trim().match(/^-\s+\[([^\]]+)\]\s+(.+)$/);
      if (m) insLesson.run(src, m[1], m[2]);
    }
  }
  for (const kbPath of kbFiles) {
    const src = `kb:${path.basename(kbPath, ".md").toLowerCase()}`;
    let section = "General";
    for (const line of safeRead(kbPath).split(/\r?\n/)) {
      const t = line.trim();
      if (t.startsWith("#")) {
        section = t.replace(/^#+\s*/, "");
      } else if (t.startsWith("- ")) {
        insLesson.run(src, section, t.slice(2).trim());
      }
    }
  }

  const insComp = db.prepare("INSERT INTO components_fts(section, entry) VALUES (?, ?)");
  let section = "General";
  for (const line of safeRead(catalogPath).split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith("#")) {
      section = t.replace(/^#+\s*/, "");
    } else if (t.startsWith("-") || (t.startsWith("|") && !t.startsWith("|---") && !t.toLowerCase().startsWith("| name"))) {
      insComp.run(section, t);
    }
  }
}

function sanitizeFtsQuery(q) {
  const terms = String(q || "")
    .replace(/[^\p{L}\p{N}_-]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8);
  return terms.map((t) => `"${t}"*`).join(" OR ");
}

function searchLessons(query, limit = 5) {
  ensureIndexFresh();
  const cap = Math.max(1, Math.min(20, Number(limit) || 5));
  const fts = sanitizeFtsQuery(query);
  if (!fts) return { hits: [], note: "Empty query" };
  const rows = db
    .prepare("SELECT source, tag, body, bm25(lessons_fts) AS rank FROM lessons_fts WHERE lessons_fts MATCH ? ORDER BY rank LIMIT ?")
    .all(fts, cap);
  return { count: rows.length, hits: rows };
}

function searchComponents(query, limit = 5) {
  ensureIndexFresh();
  const cap = Math.max(1, Math.min(20, Number(limit) || 5));
  const fts = sanitizeFtsQuery(query);
  if (!fts) return { hits: [], note: "Empty query" };
  const rows = db
    .prepare("SELECT section, entry, bm25(components_fts) AS rank FROM components_fts WHERE components_fts MATCH ? ORDER BY rank LIMIT ?")
    .all(fts, cap);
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
      body: `[${entry.project}] ${entry.title} — Open Action Center via Tailscale to approve.`,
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
    description: "Search shared-components/CATALOG.md (FTS5) before designing a new reusable module.",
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
];

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

function handleRequest(req) {
  const { id, method, params } = req;
  if (method === "notifications/initialized") return;

  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      },
    });
    return;
  }

  if (method === "tools/list") {
    send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    return;
  }

  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments || {};
    try {
      let data;
      if (name === "brain_search_lessons") data = searchLessons(args.query, args.limit);
      else if (name === "brain_search_components") data = searchComponents(args.query, args.limit);
      else if (name === "brain_get_ops_state") data = getOpsState();
      else if (name === "brain_log_decision") data = logDecision(args);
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

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    handleRequest(JSON.parse(trimmed));
  } catch (err) {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  }
});
