/** Which tools the user connected, their hooks, and the fallback that reads a tool's own log when its hook is silent. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as antigravity from "./recipes/antigravity.mjs";
import * as claude from "./recipes/claude.mjs";
import * as codex from "./recipes/codex.mjs";
import { workRow } from "./work-log.mjs";

const OPS = path.dirname(fileURLToPath(import.meta.url));
export const RECIPES = { claude, codex, antigravity };
// npx runs from a cache that npm may clear, so a hook must not point there; the tool's own log still works.
const NPX = process.env.MIZAN_CONNECT_MODE === "npx" || /[\\/]_npx[\\/]|[\\/]npm-cache[\\/]/i.test(OPS);
const slash = (p) => path.resolve(p).replace(/\\/g, "/");
const HOME = () => process.env.BRAIN_CONNECT_HOME || os.homedir();
// A trial home keeps its own records, so a test can never disconnect the real tools.
export const DIR = () => process.env.MIZAN_LOG_DIR || process.env.BRAIN_CONNECT_HOME || (process.env.BRAIN_ROOT ? path.join(process.env.BRAIN_ROOT, "ops") : OPS);
const read = (f) => { try { return fs.readFileSync(f, "utf8").replace(/^\uFEFF/, ""); } catch (e) { if (e.code === "ENOENT") return ""; throw e; } };
const parse = (l) => { try { return JSON.parse(l); } catch { return null; } };

/** Every write keeps its own dated copy of what was there. */
export function writeAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.mizan-${new Date().toISOString().replace(/\D/g, "").slice(0, 17)}.bak`);
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, file);
}

const connFile = () => path.join(DIR(), ".connections.json");
export const connections = () => parse(read(connFile())) || {};
const saveConnections = (c) => { const f = connFile(); fs.writeFileSync(`${f}.tmp`, JSON.stringify(c, null, 2)); fs.renameSync(`${f}.tmp`, f); };
const mine = (h) => /work-hook\.mjs/.test(h?.command || "");

/** Adds or removes only Mizan's own lines. Returns { file, changed }. */
export function setHooks(tool, on, { dryRun = false } = {}) {
  const r = RECIPES[tool], file = r.hookFile(HOME()), text = read(file), cfg = JSON.parse(text.trim() || "{}"), before = JSON.stringify(cfg);
  // The agent starts the hook without our environment, so a data folder outside this one is part of the command.
  const command = `node "${slash(path.join(OPS, "work-hook.mjs"))}" ${tool}${slash(DIR()) === slash(OPS) ? "" : ` "${slash(DIR())}"`}`;
  if (on && r.alreadyRecording?.(cfg)) return { file, changed: false };
  // Same lines already there: leave the file alone, so Codex keeps its trust.
  if (!on || !before.includes(JSON.stringify(command))) { r.dropHooks(cfg, mine); if (on && !NPX) r.addHooks(cfg, command); }
  const changed = JSON.stringify(cfg) !== before;
  if (changed && !dryRun) writeAtomic(file, JSON.stringify(cfg, null, 2) + "\n");
  if (!dryRun) {
    const c = connections();
    if (on) c[tool] ??= { since: new Date().toISOString() }; else delete c[tool];
    saveConnections(c);
  }
  return { file, changed };
}

const workRows = () => read(path.join(DIR(), "WORK-LOG.jsonl")).split("\n").map(parse).filter(Boolean);

/** Work the hooks missed, read from the tool's own log. Only since the tool was connected; safe to run again. */
export async function importLogs(opts = {}) {
  if (!Object.keys(connections()).some((t) => RECIPES[t])) return {};
  const lock = `${connFile()}.lock`; // two readers at once would write the same lines twice
  try { if (Date.now() - fs.statSync(lock).mtimeMs > 120e3) fs.unlinkSync(lock); } catch {}
  try { fs.closeSync(fs.openSync(lock, "wx")); } catch { return {}; }
  try { return await importNow(opts); } finally { fs.unlinkSync(lock); }
}
async function importNow({ now = Date.now(), settle = 60e3 }) {
  const c = connections(), added = {};
  const { resolveProjectName } = await import("./session-hook.mjs"), known = workRows();
  for (const [tool, conn] of Object.entries(c)) {
    const r = RECIPES[tool]; if (!r) continue;
    const since = Date.parse(conn.since), by = new Map(), out = [];
    for (const p of r.readLog(HOME(), Math.max(since, (Date.parse(conn.readTo) || 0) - 10 * 60e3))) {
      const t = Date.parse(p.ts);
      if (!(t >= since) || t > now - settle) continue; // the hook gets its chance first
      const row = workRow({ ...p, via: "log" }, { now: p.ts, agent: r.agent, prefix: r.prefix, project: p.cwd ? resolveProjectName(p.cwd) : "" });
      if (row) by.set(row.session, [...(by.get(row.session) || []), row]);
    }
    for (const [session, rows] of by) {
      const have = known.filter((k) => k.session === session), refs = new Set((tool === "codex" ? known : have).map((k) => k.ref)); // Codex refs are unique everywhere, also on lines written with the older, shorter session id
      const isTool = (x) => x.action === "edit" || x.action === "check";
      // If the hook's ids are not the log's ids, matching is impossible: trust the hook's lines rather than count work twice.
      const strangers = have.some((k) => k.via === "hook" && isTool(k)) && !rows.some((x) => isTool(x) && refs.has(x.ref));
      const project = have.find((k) => k.project)?.project;
      for (const x of rows) if (!refs.has(x.ref) && !(strangers && isTool(x))) { refs.add(x.ref); out.push({ ...x, project: x.project || project || "" }); }
    }
    if (out.length) fs.appendFileSync(path.join(DIR(), "WORK-LOG.jsonl"), out.map((x) => JSON.stringify(x) + "\n").join(""));
    conn.readTo = new Date(now).toISOString(); added[tool] = out.length;
  }
  saveConnections({ ...connections(), ...c });
  return added;
}

/** "working" is only ever said after a real event has arrived. */
export function hookState(tool) {
  const r = RECIPES[tool], own = r.alreadyRecording?.(parse(read(r.hookFile(HOME()))) || {});
  const conn = connections()[tool] || (own && { since: "" }); if (!conn) return "not connected";
  const rows = workRows().filter((x) => x.agent?.split("/")[0] === RECIPES[tool].agent && x.ts >= conn.since);
  const hook = rows.filter((x) => x.via === "hook").at(-1)?.ts, log = rows.filter((x) => x.via === "log").at(-1)?.ts;
  if (hook && !(log > hook)) return `working, last event ${hook.slice(0, 16)}`;
  if (log) return `hook silent, reading its log instead (last ${log.slice(0, 16)})`;
  if (NPX && r.hasLog === false) return "needs npm i -g mizan-os (npx has no live hook)";
  return NPX ? "reads its log (npx has no live hook; use npm i -g mizan-os)" : "installed, no event yet";
}
