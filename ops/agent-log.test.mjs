import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openAgentLog } from "./agent-log.mjs";

const SRC = ["ops/A.jsonl"];
function world(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-log-"));
  const opened = [];
  t.after(() => { for (const l of opened) try { l.close(); } catch {} fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 }); });
  const shared = path.join(base, "shared"); fs.mkdirSync(shared);
  const machine = (n) => {
    const root = path.join(base, n); fs.mkdirSync(path.join(root, "ops"), { recursive: true });
    const open = (host = n) => { const l = openAgentLog(root, { host, sources: SRC }); opened.push(l); return l; };
    return { root, file: path.join(root, SRC[0]), open, log: open(), write(...rows) { fs.appendFileSync(this.file, rows.map((r) => JSON.stringify(r) + "\n").join("")); } };
  };
  const pair = () => { const a = machine("a"), b = machine("b"); a.log.setFolder(shared); b.log.join(shared, a.log.get("key")); return { a, b }; };
  const segs = (m) => { const d = path.join(shared, "mizan-agent-log", m.log.me); return fs.readdirSync(d).map((f) => path.join(d, f)); };
  return { base, shared, machine, pair, segs };
}
const row = (i, agent = "x") => ({ ts: `2026-12-22T10:00:${String(i).padStart(2, "0")}Z`, agent, n: i });
const unlock = (l) => l.db.exec("DROP TRIGGER events_no_update; DROP TRIGGER events_no_delete;");

test("two machines working offline end with the same history", (t) => {
  const { a, b } = world(t).pair();
  a.write(row(1), row(3)); b.write(row(2, "y"));
  a.log.ingest(); b.log.ingest();
  a.log.sync(); b.log.sync(); a.log.sync();
  const view = (m) => m.log.show().map((r) => JSON.parse(r.body).n);
  assert.deepEqual(view(a), [3, 2, 1]); assert.deepEqual(view(b), [3, 2, 1]);
  assert.ok(a.log.verify().ok && b.log.verify().ok);
  const again = a.log.sync(); assert.equal(again.imported + again.exported, 0);
});
test("ingest is repeatable, keeps the exact line, waits for a half-written one", (t) => {
  const m = world(t).machine("a");
  fs.writeFileSync(m.file, '{"ts":"1",  "agent":"x"}\nnot json\n{"ts":"2"');
  assert.equal(m.log.ingest().added, 2); assert.equal(m.log.ingest().added, 0);
  fs.appendFileSync(m.file, "}\n"); assert.equal(m.log.ingest().added, 1);
  assert.equal(m.log.db.prepare("SELECT body FROM events WHERE seq=1").get().body, '{"ts":"1",  "agent":"x"}');
});
test("editing or deleting a sealed source line is recorded once and the original stays", (t) => {
  const m = world(t).machine("a"); m.write(row(1), row(2)); m.log.ingest();
  fs.writeFileSync(m.file, JSON.stringify({ ...row(1), n: 99 }) + "\n" + JSON.stringify(row(2)) + "\n");
  assert.deepEqual(m.log.ingest(), { added: 1, changed: SRC });
  assert.deepEqual(m.log.ingest(), { added: 0, changed: [] });
  const note = JSON.parse(m.log.show({ stream: "integrity" })[0].body);
  assert.equal(note.sealed_lines_no_longer_in_file, 1);
  assert.ok(m.log.show().some((r) => JSON.parse(r.body).n === 1));
  fs.rmSync(m.file); assert.deepEqual(m.log.ingest().changed, SRC); assert.deepEqual(m.log.ingest().changed, []);
});
test("editing the database directly is blocked, and found if forced", (t) => {
  const m = world(t).machine("a"); m.write(row(1), row(2), row(3)); m.log.ingest();
  assert.throws(() => m.log.db.exec("UPDATE events SET body='x' WHERE seq=2"), /append-only/);
  unlock(m.log); m.log.db.exec("UPDATE events SET body='x' WHERE seq=2");
  assert.equal(m.log.verify().devices[m.log.me].brokenAt, 2);
});
test("history rebuilt with valid hashes on one machine is exposed by the shared copy", (t) => {
  const { a, b } = world(t).pair(); a.write(row(1), row(2)); a.log.ingest(); a.log.sync(); b.log.sync();
  unlock(a.log); a.log.db.exec("DELETE FROM events; DELETE FROM sources;");
  fs.writeFileSync(a.file, JSON.stringify(row(7)) + "\n" + JSON.stringify(row(8)) + "\n" + JSON.stringify(row(9)) + "\n"); a.log.ingest();
  assert.ok(a.log.verify().ok, "looks clean on its own");
  const s = a.log.sync(); assert.equal(s.ok, false); assert.match(s.problems[0].error, /differs/); assert.equal(s.exported, 0);
  assert.ok(b.log.show().some((r) => JSON.parse(r.body).n === 1));
});
test("rows cut from the end are restored and reported", (t) => {
  const { a } = world(t).pair(); a.write(row(1), row(2), row(3)); a.log.ingest(); a.log.sync();
  unlock(a.log); a.log.db.exec("DELETE FROM events WHERE seq>1");
  const s = a.log.sync(); assert.equal(s.imported, 2); assert.match(s.problems[0].error, /restored/); assert.ok(a.log.verify().ok);
});
test("altered, swapped and missing shared files are refused, then heal", (t) => {
  const w = world(t), { a, b } = w.pair();
  a.write(row(1)); a.log.ingest(); a.log.sync(); a.write(row(2)); a.log.ingest(); a.log.sync();
  const [one, two] = w.segs(a); const good = fs.readFileSync(one);
  const bad = Buffer.from(good); bad[60] ^= 1; fs.writeFileSync(one, bad);
  let s = b.log.sync(); assert.equal(s.imported, 0); assert.equal(s.problems.length, 2);
  fs.writeFileSync(one, fs.readFileSync(two)); assert.equal(b.log.sync().imported, 0);
  fs.rmSync(one); assert.match(b.log.sync().problems[0].error, /missing/);
  a.log.sync(); s = b.log.sync(); assert.ok(s.ok); assert.equal(s.imported, 2);
  fs.writeFileSync(w.segs(a)[0], "rubbish that is long enough to look like a file"); assert.equal(a.log.sync().ok, false); assert.ok(a.log.sync().ok);
  const c = w.machine("c"); c.log.join(w.shared, a.log.get("key")); assert.ok(c.log.sync().ok); assert.equal(c.log.show().length, 2);
});
test("without the pairing key nothing is readable, and nothing in the folder is plain text", (t) => {
  const w = world(t), { a } = w.pair(); a.write({ ...row(1), summary: "SECRET-WORDS" }); a.log.ingest(); a.log.sync();
  assert.ok(!fs.readFileSync(w.segs(a)[0]).includes("SECRET-WORDS"));
  const c = w.machine("c"); c.log.setFolder(w.shared);
  const s = c.log.sync(); assert.equal(s.ok, false); assert.equal(c.log.show().length, 0);
  assert.throws(() => c.log.join(w.shared, "nope"), /pairing key/);
});
test("a folder copied to a new machine becomes a new device, not a second writer", (t) => {
  const { a } = world(t).pair(); a.write(row(1)); a.log.ingest(); const id = a.log.me; a.log.close();
  const copy = a.open("other-host"); assert.notEqual(copy.me, id); a.write(row(2)); copy.ingest(); assert.ok(copy.verify().ok);
  // the new device re-seals the copied file, but the merged view shows each line once
  assert.deepEqual(copy.show().map((r) => JSON.parse(r.body).n), [2, 1]);
});
test("killed at random moments while ingesting and syncing: nothing lost or doubled", async (t) => {
  const w = world(t), { a, b } = w.pair(); const N = 1500;
  a.write(...Array.from({ length: N }, (_, i) => ({ ts: String(i).padStart(6, "0"), n: i }))); a.log.close();
  const url = JSON.stringify(new URL("./agent-log.mjs", import.meta.url).href);
  const code = `const {openAgentLog}=await import(${url});const l=openAgentLog(${JSON.stringify(a.root)},{host:"a",sources:["ops/A.jsonl"]});l.ingest();l.sync();l.close();`;
  const run = (ms) => new Promise((r) => { const p = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: "ignore" }); const k = ms && setTimeout(() => p.kill("SIGKILL"), ms); p.on("exit", () => { clearTimeout(k); r(); }); });
  for (const ms of [60, 80, 100, 120, 140, 170, 200, 240]) await run(ms);
  await Promise.all([run(), run(), run()]); // and three at once
  assert.ok(b.log.sync().ok); assert.equal(b.log.db.prepare("SELECT count(*) n FROM events").get().n, N);
  assert.ok(b.log.verify().ok);
});
