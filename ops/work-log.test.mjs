import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkOf, recordWork, redact, formatWork, summarize } from "./work-log.mjs";

const at = (n) => `2026-12-22T10:00:${String(n).padStart(2, "0")}Z`;
function file(t) { const d = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-work-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return path.join(d, "W.jsonl"); }
const ev = (hook_event_name, x = {}) => ({ hook_event_name, session_id: "abcdefabcdef9999", prompt_id: "11111111-2222", cwd: "C:/x", ...x });
const o = (n) => ({ now: at(n), owner: "me", agent: "claude-code", project: "p" });

test("a check counts only when its own result is visible", () => {
  const r = (c, ok = true, x) => checkOf(c, ok, x)?.result ?? null;
  assert.equal(r("cd a && npm test"), "passed");
  assert.equal(r("cd a && npm test", false), "failed");
  assert.equal(r("CI=1 timeout 60 node --test ops/a.test.mjs"), "passed");
  assert.equal(r("npx vitest run && echo ok"), "passed");
  for (const c of ["npm test && deploy", "npm run build && npm test", "npm test | tail"]) assert.equal(r(c, false), "unknown", c);
  assert.equal(r("npm test", false, { exited: false }), "unknown");
  for (const c of ["npm test | tail -3", "npm test; echo done", "npm test || true", "npm test\necho done", "npm test & wait"]) assert.equal(r(c), "unknown", c);
  assert.equal(r("npm test 2>&1"), "passed"); assert.equal(r("npm test > a.log 2>&1", false), "failed");
  const cut = (output) => checkOf('node --test "a b.test.mjs" 2>&1 | tail -9', true, { output });
  assert.deepEqual(cut("ℹ tests 4\nℹ pass 4\nℹ fail 0"), { command: 'node --test "a b.test.mjs"', result: "passed", by: "output" });
  for (const [out, want] of [["ℹ pass 3\nℹ fail 1", "failed"], ["Tests: 1 failed, 6 passed, 7 total", "failed"], ["== 12 passed in 1.2s ==", "passed"], ["Failed: 0, Passed: 9, Skipped: 0", "passed"], ["all good", "unknown"], ["ℹ pass 0\nℹ fail 0", "unknown"]]) assert.equal(cut(out).result, want, out);
  assert.equal(r("npm test", true, { background: true }), "started");
  assert.equal(r("npm test", false, { interrupted: true }), "unknown");
  for (const c of ["ls", 'grep -r "npm test" .', "echo 'x; npm test'", "cat > a <<'EOT'\nnpm test\nEOT", "git commit -m 'npm test'", "npm install"]) assert.equal(r(c), null, c);
});
test("secrets do not reach the log", () => {
  for (const s of ["curl -H 'Authorization: Bearer abc123def456ghi789'", "password=hunter2x", "export API_KEY='zz top'", "MY_TOKEN: qwertyqwerty", "use sk-" + "proj-abcdefghijklmnop1234", "ghp" + "_abcdefghijklmnopqrstuvwxyz0123456789", "postgres://u:hunter2x@host/db", "ey" + "JhbGciOiJIUzI1NiJ9.x.abcdef", "key 9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e"])
    assert.ok(!/abc123def|hunter2x|zz top|qwertyqwerty|abcdefghijkl|eyJhb|9f8e7d/.test(redact(s)), redact(s));
  assert.equal(redact("fix the login page in src/app.ts"), "fix the login page in src/app.ts");
});
test("a session's story: task, file, check, approval, owner", (t) => {
  const f = file(t), rec = (n, p) => recordWork(f, p, o(n));
  const cmd = { tool_name: "Bash", tool_input: { command: "git push" } };
  rec(1, ev("UserPromptSubmit", { prompt: "fix it", session_title: "Login bug", source: "user" }));
  assert.equal(rec(2, ev("PostToolUse", { tool_name: "Read", tool_input: { file_path: "a" } })), null);
  rec(3, ev("PostToolUse", { tool_name: "Bash", tool_input: { command: "npm test" }, tool_response: {} }));
  rec(4, ev("PermissionRequest", cmd));
  const rows = () => fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  let s = summarize(rows())[0];
  assert.equal(s.check, "passed"); assert.deepEqual(s.asks, ["Bash: git push"]);
  assert.equal(rec(5, ev("PostToolUse", { ...cmd, session_id: "other0000000" })), null, "another session's run is not this approval");
  assert.equal(rec(6, ev("PostToolUse", { ...cmd, tool_response: {} })).approval, "ran");
  assert.equal(rec(7, ev("PostToolUse", { ...cmd, tool_response: {} })), null, "a later run was not asked about");
  rec(8, ev("PostToolUse", { tool_name: "Edit", tool_input: { file_path: "C:\\x\\a.ts" }, agent_id: "z", agent_type: "Explore" }));
  rec(9, ev("Stop", { background_tasks: [] }));
  assert.equal(rec(10, ev("UserPromptSubmit", { prompt: "<task-notification>", source: "system" })), null);
  s = summarize(rows().reverse())[0];
  assert.deepEqual([s.title, s.owner, s.check, s.state, s.asks, s.files, s.agents], ["Login bug", "me", "edited after it passed", "turn finished", [], ["C:/x/a.ts"], ["claude-code", "claude-code/Explore"]]);
  assert.ok(rows().every((r) => r.session === "CC-abcdefabcdef" && r.task === "11111111-222" && r.owner));
});
test("the real hook writes the line, and parallel hooks lose none", async (t) => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const brain = path.dirname(file(t)), out = path.join(brain, "_scratch", "test-logs", "WORK-LOG.jsonl");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const { spawn } = await import("node:child_process");
  const run = (p) => new Promise((done) => { const c = spawn(process.execPath, [path.join(root, "ops", "session-hook.mjs")], { env: { ...process.env, BRAIN_ROOT: brain, MIZAN_TEST_MODE: "1" }, stdio: ["pipe", "ignore", "ignore"] }); c.on("close", done); c.stdin.end(JSON.stringify(p)); });
  const codes = await Promise.all(Array.from({ length: 12 }, (_, i) => run(ev("PostToolUse", { tool_name: "Write", tool_input: { file_path: `f${i}` }, cwd: brain }))));
  assert.deepEqual([...new Set(codes)], [0]);
  assert.equal(new Set(fs.readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l).files[0])).size, 12);
});
test("the readable view: problems first, grouped by project, trials and empty sessions out of the way", () => {
  const at = (m) => new Date(Date.UTC(2026, 11, 22, 12, m)).toISOString(), row = (m, session, project, x) => ({ ts: at(m), session, project, agent: "codex", owner: "me", ...x });
  const rows = [row(1, "a", "Shop", { action: "task", request: "fix login ".repeat(30) }), row(2, "a", "Shop", { action: "edit", files: ["C:/Shop/a.ts"] }), row(3, "a", "Shop", { action: "check", check: { result: "failed" } }), row(4, "a", "Shop", { action: "turn_end" }),
    row(5, "b", "Blog", { action: "task", request: "write" }), row(6, "c", "try", { action: "task", request: "trial" }), row(6, "c", "try", { action: "edit", files: ["C:/Temp/x/n.txt"] }), row(7, "d", "", { action: "turn_end" })];
  const show = (o) => formatWork(summarize(rows), { now: Date.parse(at(59)), tmp: "C:\\Temp", width: 80, ...o }), text = show();
  assert.match(text, /^NEEDS A LOOK\n  ! Shop, Codex, .*the last check failed\n\nBlog\n.*stopped, no finish seen/);
  assert.match(text, /1 file changed  \|  check: failed/); assert.match(text, /2 empty or temporary-folder sessions hidden/); assert.ok(!text.includes("trial"));
  assert.ok(text.split("\n").every((l) => l.length <= 80)); assert.match(show({ all: true }), /trial/); assert.ok(!show({ project: "blog" }).includes("Shop")); assert.match(show({ limit: 1 }), /1 older/);
});

test("mizan log work --json prints valid JSON and obeys --project and --limit", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-work-")); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const row = (n, session, project, x) => ({ ts: at(n), session, project, agent: "codex", owner: "me", ...x });
  fs.mkdirSync(path.join(root, "ops"));
  fs.writeFileSync(path.join(root, "ops", "WORK-LOG.jsonl"), [row(1, "a", "Shop", { action: "task", request: "fix login" }), row(2, "a", "Shop", { action: "check", check: { result: "failed" } }), row(3, "b", "Blog", { action: "task", request: "write" })].map((r) => JSON.stringify(r) + "\n").join(""));
  const cli = fileURLToPath(new URL("../bin/mizan.mjs", import.meta.url)), env = { ...process.env, BRAIN_ROOT: root, MIZAN_BRAIN_ROOT: root, BRAIN_CONNECT_HOME: root };
  const work = (...a) => { const r = spawnSync(process.execPath, [cli, "log", "work", "--json", ...a], { cwd: root, env, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
  assert.deepEqual(work().map((s) => s.project), ["Blog", "Shop"]);
  const [shop, ...rest] = work("--project", "shop");
  assert.equal(rest.length, 0); assert.equal(shop.session, "a"); assert.equal(shop.request, "fix login"); assert.equal(shop.check, "failed");
  assert.equal(work("--limit", "1").length, 1); assert.deepEqual(work("--project", "none"), []);
});
