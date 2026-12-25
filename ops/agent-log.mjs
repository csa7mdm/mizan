#!/usr/bin/env node
/**
 * Mizan agent log (`ops/agent-log.mjs`): what the agents did, on every machine you use, with edits detectable.
 *
 * - The existing *.jsonl logs stay where every writer already appends. `ingest` seals new lines into
 *   ops/.agent-log.sqlite, one hash chain per device.
 * - `sync` exchanges write-once, AES-256-GCM encrypted segments through any folder the user already
 *   shares between machines. A device only writes its own subfolder, so there is nothing to merge.
 * - Each segment is signed by the device that wrote it. A row that was already seen and comes back
 *   different is refused and reported.
 *
 * Limit: a line is protected from the moment it is sealed, not from the moment it was written. Someone
 * holding this file can rebuild this device's chain; the copy on another device is what exposes that.
 *
 *   mizan log [show] [--limit N] [--device ID] [--stream NAME] [--json]
 *   mizan log work [--project NAME] [--limit N] [--all] [--json]   what needs a look, then work by project
 *   mizan log ingest | sync | verify | status
 *   mizan log folder <dir>          choose the shared folder
 *   mizan log key --copy            put the pairing key on the clipboard (never printed)
 *   mizan log join <dir>            on another machine; reads the pairing key from stdin or MIZAN_LOG_KEY
 */
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { importLogs } from "./connections.mjs";
import { formatWork, summarize } from "./work-log.mjs";

const sha = (x) => crypto.createHash("sha256").update(x).digest("hex");
const rowHash = (r) => sha(JSON.stringify([r.prev, r.device, r.seq, r.rec, r.ts, r.stream, r.actor, r.body]));
const pad = (n) => String(n).padStart(9, "0");
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
const deviceId = (pub) => sha(Buffer.from(pub, "base64")).slice(0, 16);

export const DEFAULT_SOURCES = [
  "ops/WORK-LOG.jsonl", "ops/ACTIVITY-LOG.jsonl", "ops/AUDIT-TRAIL.jsonl", "ops/MISSIONS.jsonl", "ops/TOKEN-CALIBRATION-LEDGER.jsonl",
  "ops/ORGANIC-TRACKER.jsonl", "ops/optimizer-telemetry.jsonl", "benchmarks/dag-telemetry.jsonl",
  "benchmarks/testing-squad-telemetry.jsonl", "benchmarks/council-telemetry.jsonl",
  "benchmarks/wave1-telemetry.jsonl", "benchmarks/ux-telemetry.jsonl",
];

export function openAgentLog(root, { host = os.hostname(), file = path.join(root, "ops", ".agent-log.sqlite"), sources = DEFAULT_SOURCES } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file, { timeout: 15000 });
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, name TEXT NOT NULL, pub TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS sources(name TEXT PRIMARY KEY, bytes INTEGER NOT NULL, sha TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS events(device TEXT NOT NULL, seq INTEGER NOT NULL, rec TEXT NOT NULL, ts TEXT NOT NULL,
      stream TEXT NOT NULL, actor TEXT NOT NULL, body TEXT NOT NULL, prev TEXT NOT NULL, hash TEXT NOT NULL,
      PRIMARY KEY(device, seq)) STRICT;
    CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT,'append-only'); END;
    CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT,'append-only'); END;`);

  const get = (k) => db.prepare("SELECT v FROM meta WHERE k=?").get(k)?.v;
  const set = (k, v) => db.prepare("INSERT INTO meta VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(k, v);
  const tx = (fn) => {
    db.exec("BEGIN IMMEDIATE");
    try { const out = fn(); db.exec("COMMIT"); return out; } catch (e) { db.exec("ROLLBACK"); throw e; }
  };

  // A copied folder must not become a second writer of the same chain, so identity is tied to the host.
  tx(() => {
    if (get("host") === host && get("priv")) return;
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const pub = publicKey.export({ type: "spki", format: "der" }).toString("base64");
    set("host", host);
    set("priv", privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"));
    set("device", deviceId(pub));
    db.prepare("INSERT INTO devices VALUES(?,?,?)").run(deviceId(pub), host, pub);
    if (!get("key")) set("key", crypto.randomBytes(32).toString("base64url"));
  });
  const me = get("device");

  const head = (d) => db.prepare("SELECT seq, hash FROM events WHERE device=? ORDER BY seq DESC LIMIT 1").get(d) || { seq: 0, hash: "GENESIS" };
  const insert = (r) => db.prepare("INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?)").run(r.device, r.seq, r.rec, r.ts, r.stream, r.actor, r.body, r.prev, r.hash);
  const seal = (stream, body) => {
    const j = parse(body) || {};
    const h = head(me);
    const r = {
      device: me, seq: h.seq + 1, rec: new Date().toISOString(), ts: String(j.ts ?? j.at ?? j.timestamp ?? ""),
      stream, actor: String(j.agent ?? j.actor ?? ""), body, prev: h.hash,
    };
    insert({ ...r, hash: rowHash(r) });
    return r.seq;
  };
  const append = (stream, row) => tx(() => seal(stream, JSON.stringify(row)));

  function ingest() {
    return tx(() => {
      const out = { added: 0, changed: [] };
      for (const name of sources) {
        const src = db.prepare("SELECT * FROM sources WHERE name=?").get(name);
        let buf;
        try { buf = fs.readFileSync(path.join(root, name)); } catch (e) {
          if (e.code !== "ENOENT") throw e;
          if (src?.bytes) { // sealed rows stay; say once that the file is gone
            seal("integrity", JSON.stringify({ event: "source_missing", source: name }));
            db.prepare("UPDATE sources SET bytes=0, sha=? WHERE name=?").run(sha(""), name);
            out.changed.push(name);
          }
          continue;
        }
        const end = buf.lastIndexOf(10) + 1; // a half-written last line waits for the next run
        const intact = !src || (end >= src.bytes && sha(buf.subarray(0, src.bytes)) === src.sha);
        const lines = (from) => buf.subarray(from, end).toString("utf8").split(/\r?\n/).filter((l) => l.trim());
        let fresh;
        if (intact) fresh = lines(src?.bytes ?? 0);
        else {
          const known = new Map();
          for (const { body } of db.prepare("SELECT body FROM events WHERE device=? AND stream=?").all(me, name)) known.set(body, (known.get(body) || 0) + 1);
          fresh = lines(0).filter((l) => { const n = known.get(l) || 0; if (n) known.set(l, n - 1); return !n; });
          const gone = [...known.values()].reduce((a, b) => a + b, 0);
          seal("integrity", JSON.stringify({ event: "source_changed", source: name, sealed_lines_no_longer_in_file: gone, lines_not_seen_before: fresh.length }));
          out.changed.push(name);
        }
        for (const l of fresh) seal(name, l);
        out.added += fresh.length;
        db.prepare("INSERT INTO sources VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET bytes=excluded.bytes, sha=excluded.sha").run(name, end, sha(buf.subarray(0, end)));
      }
      return out;
    });
  }

  function verify() {
    const devices = {};
    for (const { id, name } of db.prepare("SELECT id,name FROM devices").all()) {
      let prev = "GENESIS", seq = 0, brokenAt = null;
      for (const r of db.prepare("SELECT * FROM events WHERE device=? ORDER BY seq").iterate(id)) {
        if (r.seq !== seq + 1 || r.prev !== prev || rowHash(r) !== r.hash) { brokenAt = seq + 1; break; }
        prev = r.hash; seq = r.seq;
      }
      devices[id] = { name, mine: id === me, ok: brokenAt === null, count: seq, brokenAt, head: prev };
    }
    return { ok: Object.values(devices).every((d) => d.ok), devices };
  }

  const fileName = /^(\d{9})-(\d{9})\.mzl$/;
  const aesKey = () => crypto.hkdfSync("sha256", Buffer.from(get("key"), "base64url"), "", "mizan-agent-log-v1", 32);

  function writeSegment(dir, rows) {
    const from = rows[0].seq, to = rows.at(-1).seq;
    const payload = JSON.stringify({ device: me, name: host, pub: db.prepare("SELECT pub FROM devices WHERE id=?").get(me).pub, rows });
    const priv = crypto.createPrivateKey({ key: Buffer.from(get("priv"), "base64"), format: "der", type: "pkcs8" });
    const plain = Buffer.from(JSON.stringify({ payload, sig: crypto.sign(null, Buffer.from(payload), priv).toString("base64") }));
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv("aes-256-gcm", Buffer.from(aesKey()), iv);
    c.setAAD(Buffer.from(`${me}/${from}-${to}`));
    const data = Buffer.concat([c.update(plain), c.final()]);
    const target = path.join(dir, `${pad(from)}-${pad(to)}.mzl`), tmp = `${target}.${process.pid}.tmp`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, Buffer.concat([iv, c.getAuthTag(), data]));
    fs.renameSync(tmp, target);
  }

  function readSegment(device, f, from, to) {
    const b = fs.readFileSync(f);
    const d = crypto.createDecipheriv("aes-256-gcm", Buffer.from(aesKey()), b.subarray(0, 12), { authTagLength: 16 });
    d.setAAD(Buffer.from(`${device}/${from}-${to}`));
    d.setAuthTag(b.subarray(12, 28));
    const { payload, sig } = JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8"));
    const p = JSON.parse(payload);
    const pub = crypto.createPublicKey({ key: Buffer.from(p.pub, "base64"), format: "der", type: "spki" });
    if (p.device !== device || deviceId(p.pub) !== device || !crypto.verify(null, Buffer.from(payload), pub, Buffer.from(sig, "base64"))) throw new Error("bad signature");
    if (p.rows[0].seq !== from || p.rows.at(-1).seq !== to) throw new Error("range does not match file name");
    return p;
  }

  const segments = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []).map((n) => fileName.exec(n)).filter(Boolean)
    .map((m) => ({ file: m[0], from: +m[1], to: +m[2] })).sort((a, b) => a.from - b.from || b.to - a.to);

  /** Read everyone's segments, then publish ours. Safe to repeat and to interrupt at any point. */
  function sync(dir = get("folder")) {
    if (!dir) return { ok: true, folder: null, imported: 0, exported: 0, problems: [] };
    const base = path.join(dir, "mizan-agent-log");
    const problems = [];
    let imported = 0;
    fs.mkdirSync(base, { recursive: true });
    for (const device of fs.readdirSync(base).filter((n) => /^[0-9a-f]{16}$/.test(n))) {
      for (const s of segments(path.join(base, device))) {
        try {
          const p = readSegment(device, path.join(base, device, s.file), s.from, s.to);
          imported += tx(() => {
            let n = 0;
            db.prepare("INSERT INTO devices VALUES(?,?,?) ON CONFLICT DO NOTHING").run(device, p.name, p.pub);
            for (const r of p.rows) {
              if (r.device !== device || rowHash(r) !== r.hash) throw new Error(`row ${r.seq} does not match its hash`);
              const have = db.prepare("SELECT hash FROM events WHERE device=? AND seq=?").get(device, r.seq);
              if (have) { if (have.hash !== r.hash) throw new Error(`row ${r.seq} differs from the copy already held`); continue; }
              const h = head(device);
              if (r.seq !== h.seq + 1) throw new Error(`rows ${h.seq + 1} to ${r.seq - 1} are missing`);
              if (r.prev !== h.hash) throw new Error(`row ${r.seq} does not follow row ${h.seq}`);
              insert(r); n++;
            }
            if (n && device === me) problems.push({ device, file: s.file, error: `${n} rows had been removed from this machine; restored from the shared copy` });
            return n;
          });
        } catch (e) {
          const sealed = /authenticate|signature|range does not/.test(e.message);
          problems.push({ device, file: s.file, error: sealed ? "cannot be opened: altered file or a different pairing key" : e.message });
          // Our own damaged file: set it aside and publish that range again below.
          if (sealed && device === me) fs.renameSync(path.join(base, device, s.file), path.join(base, device, `${s.file}.${Date.now()}.altered`));
        }
      }
    }
    // Republish from the first number not covered in the folder, so a lost file or a new folder heals itself.
    // ponytail: one small file per sync; compact old segments if a device ever passes a few thousand files.
    let next = 1;
    const mine = path.join(base, me);
    for (const s of segments(mine)) if (s.from <= next) next = Math.max(next, s.to + 1);
    let exported = 0;
    if (!problems.some((p) => p.device === me && /differs|does not follow/.test(p.error))) {
      for (;;) {
        const rows = db.prepare("SELECT * FROM events WHERE device=? AND seq>=? ORDER BY seq LIMIT 5000").all(me, next);
        if (!rows.length) break;
        writeSegment(mine, rows);
        next = rows.at(-1).seq + 1; exported += rows.length;
      }
    }
    set("lastSync", new Date().toISOString());
    set("problems", JSON.stringify(problems));
    return { ok: !problems.length, folder: dir, imported, exported, problems };
  }

  /** Merged view. The same line sealed by two machines (git-tracked logs) is shown once. */
  function show({ limit = 30, device = "", stream = "" } = {}) {
    return db.prepare(`WITH n AS (SELECT *, row_number() OVER (PARTITION BY device,stream,body ORDER BY seq) AS copy FROM events
        WHERE (?1='' OR device LIKE ?1||'%') AND (?2='' OR stream LIKE '%'||?2||'%'))
      SELECT CASE WHEN ts='' THEN rec ELSE ts END AS at, stream, actor, body, min(rec) AS sealed, group_concat(DISTINCT device) AS devices
      FROM n GROUP BY stream, body, copy ORDER BY at DESC LIMIT ?3`).all(device, stream, limit);
  }

  return {
    db, me, append, ingest, verify, sync, show, get,
    setFolder(dir) { const d = path.resolve(dir); fs.accessSync(d, fs.constants.W_OK); set("folder", d); return d; },
    join(dir, key) {
      if (!/^[\w-]{43}$/.test(key || "")) throw new Error("That is not a Mizan pairing key.");
      this.setFolder(dir); set("key", key);
    },
    close: () => db.close(),
  };
}

async function cli([cmd = "show", ...args]) {
  const root = process.env.BRAIN_ROOT ? path.resolve(process.env.BRAIN_ROOT) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const opt = (n) => { const i = args.indexOf(`--${n}`); return i < 0 ? undefined : args[i + 1]; };
  const log = openAgentLog(root);
  const print = (x) => console.log(JSON.stringify(x, null, 2));
  let ok = true;
  try {
    if (cmd === "ingest") print(log.ingest());
    else if (cmd === "sync") { await importLogs(); const i = log.ingest(); const s = log.sync(); print({ ...i, ...s }); ok = s.ok; }
    else if (cmd === "verify") { const v = log.verify(); print(v); ok = v.ok; }
    else if (cmd === "status") {
      const v = log.verify();
      print({ device: log.me, folder: log.get("folder") || null, lastSync: log.get("lastSync") || null, problems: JSON.parse(log.get("problems") || "[]"), ...v });
      ok = v.ok;
    } else if (cmd === "folder") print({ folder: log.setFolder(args[0] || ".") });
    else if (cmd === "join") { log.join(args[0] || ".", (process.env.MIZAN_LOG_KEY || fs.readFileSync(0, "utf8")).trim()); log.ingest(); const s = log.sync(); print(s); ok = s.ok; }
    else if (cmd === "key" && args.includes("--copy")) {
      const [bin, ...a] = process.platform === "win32" ? ["clip"] : process.platform === "darwin" ? ["pbcopy"] : ["xclip", "-selection", "clipboard"];
      const r = spawnSync(bin, a, { input: log.get("key") });
      ok = r.status === 0;
      console.log(ok ? "Pairing key copied. On the other machine: mizan log join <folder>, then paste it." : `Could not reach the clipboard (${bin}).`);
    } else if (cmd === "work") {
      await importLogs();
      log.ingest();
      const sessions = summarize(log.show({ limit: 20000, stream: "WORK-LOG" }).map((r) => parse(r.body))), limit = Number(opt("limit")) || 15, project = opt("project") || "";
      if (args.includes("--json")) print(sessions.filter((s) => !project || s.project.toLowerCase() === project.toLowerCase()).slice(0, limit));
      else console.log(formatWork(sessions, { limit, all: args.includes("--all"), project, width: Math.min(process.stdout.columns || 100, 120) }));
    } else if (cmd === "show") {
      const rows = log.show({ limit: Number(opt("limit")) || 30, device: opt("device"), stream: opt("stream") });
      if (args.includes("--json")) print(rows);
      else for (const r of rows) {
        const j = parse(r.body) || {};
        console.log([r.at.slice(0, 19), r.actor || "-", j.project || "-", j.action || j.type || j.event || j.run || path.basename(r.stream, ".jsonl"), j.status || "", String(j.summary || j.reason || "").slice(0, 110)].join(" | "));
      }
    } else { console.log("mizan log show|work|ingest|sync|verify|status|folder <dir>|key --copy|join <dir>"); ok = cmd === "help"; }
  } finally { log.close(); }
  process.exitCode = ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { await cli(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
