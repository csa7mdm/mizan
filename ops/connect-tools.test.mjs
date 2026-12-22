import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { summarize } from "./work-log.mjs";

const OPS = path.dirname(fileURLToPath(import.meta.url)), CONNECT = path.join(OPS, "..", "hub-mcp", "connect.mjs");
const put = (f, x) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof x === "string" ? x : JSON.stringify(x, null, 2)); };
const json = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
function world(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-connect-")), logs = path.join(home, "log");
  fs.mkdirSync(logs); t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, BRAIN_CONNECT_HOME: home, MIZAN_LOG_DIR: logs };
  const w = { home, logs, env,
    rows: () => (fs.existsSync(path.join(logs, "WORK-LOG.jsonl")) ? fs.readFileSync(path.join(logs, "WORK-LOG.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []),
    hook: (tool, p) => spawnSync(process.execPath, [path.join(OPS, "work-hook.mjs"), tool], { env, input: typeof p === "string" ? p : JSON.stringify(p), encoding: "utf8" }),
    connect: (...a) => { const r = spawnSync(process.execPath, [CONNECT, "--no-cli", "--json", ...a], { env, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout).results; },
    since: (iso) => put(path.join(logs, ".connections.json"), { codex: { since: iso }, antigravity: { since: iso } }),
    read: () => { const r = spawnSync(process.execPath, ["-e", `import(${JSON.stringify("file:///" + path.join(OPS, "connections.mjs").replace(/\\/g, "/"))}).then(async m=>console.log(JSON.stringify([await m.importLogs({settle:0}),m.hookState("codex"),m.hookState("antigravity")])))`], { env, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); } };
  return w;
}

// Shapes captured from agy 1.6.2 on 2026-12-22, text replaced.
const AG = "080a975d-f831-47e7-8088-c28e1a6e7b36";
const ag = (hookEventName, x = {}) => ({ conversationId: AG, rootConversationId: AG, cwd: "C:\\p\\Shop", workspacePaths: ["C:\\p\\Shop"], lastUserInput: "add a note", modelName: "m", hookEventName, ...x });
const agTool = (stepIdx, name, args, result = "", error = "") => ag("PostToolUse", { stepIdx, result, error, toolCall: { id: "call_1", name, args } });
const agLog = (home, rows) => put(path.join(home, ".gemini/antigravity-cli/brain", AG, ".system_generated/logs/transcript_full.jsonl"), rows.map((r, i) => JSON.stringify({ step_index: i, status: "DONE", created_at: `2026-12-22T14:00:0${i}Z`, ...r })).join("\n"));
const agRows = [
  { type: "USER_INPUT", content: "<USER_REQUEST>\nadd a note\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x" },
  { type: "PLANNER_RESPONSE", thinking: "private thought", tool_calls: [{ name: "write_file", args: { Path: '"C:\\\\p\\\\Shop\\\\note.txt"', Content: "hello" } }, { name: "run_command", args: { CommandLine: "npm test" } }, { name: "run_command", args: { CommandLine: "npm run build" } }] },
  { type: "GENERIC", content: "Created file." }, { type: "GENERIC", content: "Command exited with code 1." }, { type: "GENERIC", status: "ERROR", error: "permission check failed" },
  { type: "PLANNER_RESPONSE", content: "private reply" }];

const CX = "01a2982b-29b2-7fe3-9677-bb8d1a7d476a", T1 = "01a2982b-aaaa-7000-8000-000000000001";
const cx = (hook_event_name, x = {}) => ({ session_id: CX, turn_id: T1, cwd: "C:\\p\\Shop", hook_event_name, model: "m", transcript_path: null, ...x });
const cxLog = (home, items) => put(path.join(home, ".codex/sessions/2026/12/22/rollout-x.jsonl"), [
  { type: "session_meta", payload: { session_id: CX, cwd: "C:\\p\\Shop" } },
  { type: "event_msg", payload: { type: "task_started", turn_id: T1, turn_attribution: { turn_trigger: "exec" } } },
  { type: "event_msg", payload: { type: "task_started", turn_id: "guard", turn_attribution: { turn_trigger: "guardian_review" } } },
  ...items.map((item) => ({ type: "event_msg", payload: { type: "item_completed", turn_id: item.turn || T1, item } })),
  { type: "event_msg", payload: { type: "task_complete", turn_id: T1, last_agent_message: "private reply" } },
].map((o, i) => JSON.stringify({ timestamp: `2026-12-22T14:00:0${i}Z`, ...o })).join("\n"));
const cmd = (id, c, exit_code, aggregated_output = "") => ({ type: "CommandExecution", id, command: ["pwsh", "-Command", c], cwd: "file:///C:/p/Shop", exit_code, aggregated_output });

test("Antigravity's events become task, file, check; nothing is claimed about approval", (t) => {
  const w = world(t);
  const out = [ag("SessionStart"), ag("PreInvocation", { invocationNum: 0, initialNumSteps: 1 }), agTool(2, "write_file", { Path: "C:\\p\\Shop\\note.txt", Content: "sk-proj" + "-abcdefghijklmnop1234" }, "Created file."), ag("PreInvocation", { invocationNum: 1, initialNumSteps: 3 }),
    agTool(4, "run_command", { CommandLine: "npm test" }, "Command exited with code 0."), agTool(5, "run_command", { CommandLine: "npm test" }, "Command exited with code 1."), agTool(6, "edit_file", { Path: "x" }, "", "no such file"), agTool(7, "read_file", { Path: "x" }), ag("Stop", { fullyIdle: true })].map((p) => w.hook("antigravity", p));
  assert.ok(out.every((r) => r.status === 0 && typeof JSON.parse(r.stdout) === "object"), "always valid JSON");
  assert.deepEqual(JSON.parse(out.at(-1).stdout), { decision: "" }, "never keeps the agent running");
  assert.deepEqual(w.rows().map((r) => r.check?.result || r.action), ["task", "edit", "passed", "failed", "turn_end"]);
  assert.ok(w.rows().every((r) => r.session === "AG-080a975d-f83" && r.agent === "antigravity" && r.via === "hook" && r.project === "Shop" && r.owner));
  assert.ok(!JSON.stringify(w.rows()).includes("sk-proj"));
});

test("Codex's events: patch files, hidden exit codes, approval asked then run", (t) => {
  const w = world(t), push = { tool_name: "Bash", tool_input: { command: "git push" } };
  const patch = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** Add File: b.ts\n+*** not a file\n*** End Patch";
  const out = [cx("UserPromptSubmit", { prompt: "fix login" }), cx("PostToolUse", { tool_name: "apply_patch", tool_use_id: "c1", tool_input: { command: patch }, tool_response: "Success" }),
    ...["Process exited with code 0\nOutput:\nok", '{"output":"x","metadata":{"exit_code":2}}', { output: "ok", exit_code: 0 }, "no verdict here"].map((tool_response, i) => cx("PostToolUse", { tool_name: "Bash", tool_use_id: `c${i + 2}`, tool_input: { command: "npm test" }, tool_response })),
    cx("PermissionRequest", { ...push, tool_input: { ...push.tool_input, description: "why" } }), cx("PostToolUse", { ...push, tool_use_id: "c9", tool_response: "" })].map((p) => w.hook("codex", p));
  assert.ok(out.every((r) => r.status === 0 && r.stdout === ""), "any text would enter the conversation");
  assert.equal(w.hook("codex", cx("Stop")).stdout, "{}");
  assert.deepEqual(w.rows().map((r) => r.check?.result || r.approval || r.action), ["task", "edit", "passed", "failed", "passed", "unknown", "asked", "ran", "turn_end"]);
  assert.deepEqual(w.rows()[1].files, ["C:/p/Shop/src/a.ts", "C:/p/Shop/b.ts"]);
});

test("a broken event, or an unknown tool, never disturbs the agent", (t) => {
  const w = world(t);
  for (const [tool, p] of [["codex", "not json"], ["antigravity", ""], ["../evil", "{}"], ["codex", "{}"]]) assert.equal(w.hook(tool, p).status, 0);
  assert.equal(w.rows().length, 0);
});

test("silent hook: the tool's own log fills the gap, once, from the user's turns only", (t) => {
  const w = world(t); w.since("2026-12-22T13:00:00Z");
  cxLog(w.home, [{ type: "UserMessage", id: "u", content: [{ type: "text", text: "fix login" }] }, cmd("c1", "npm test 2>&1 | tail -3", 0, "ℹ pass 3\nℹ fail 1"), cmd("c2", "npm run build", 0), { ...cmd("g", "npm test", 0), turn: "guard" }]);
  agLog(w.home, agRows);
  const [added, cs, as] = w.read();
  assert.deepEqual(added, { codex: 4, antigravity: 4 }); assert.match(cs + as, /hook silent.*hook silent/);
  const by = Object.fromEntries(summarize(w.rows()).map((s) => [s.agents[0], s]));
  assert.deepEqual([by.codex.request, by.codex.check, by.codex.state], ["fix login", "passed", "turn finished"]);
  assert.deepEqual([by.antigravity.request, by.antigravity.check, by.antigravity.files], ["add a note", "failed", ["C:/p/Shop/note.txt"]]);
  assert.ok(w.rows().every((r) => r.via === "log" && (r.agent !== "codex" || r.project === "Shop"))); assert.ok(!JSON.stringify(w.rows()).includes("private"));
  w.read(); assert.equal(w.rows().length, 8, "reading again adds nothing");
});

test("hook stops halfway: the rest comes from the log, with nothing counted twice", (t) => {
  const w = world(t); w.since("2026-12-22T13:00:00Z");
  w.hook("antigravity", ag("PreInvocation", { invocationNum: 0, initialNumSteps: 1 })); w.hook("antigravity", agTool(2, "write_file", { Path: "C:\\p\\Shop\\note.txt" }));
  agLog(w.home, agRows); w.read();
  assert.deepEqual(w.rows().map((r) => `${r.via} ${r.action}`), ["hook task", "hook edit", "log check", "log turn_end"]);
  w.hook("codex", cx("PostToolUse", { tool_name: "Bash", tool_use_id: "another-numbering", tool_input: { command: "npm test" }, tool_response: "exited with code 0" }));
  cxLog(w.home, [cmd("c1", "npm test", 0)]); w.read();
  assert.equal(w.rows().filter((r) => r.agent === "codex" && r.action === "check").length, 1, "ids that cannot be matched are not counted twice");
});

test("Codex sessions opened in the same moment stay apart, and lines with the older short id are not repeated", (t) => {
  const w = world(t), ids = ["01a29ed6-ce95-75d3-a508-e80dda3b3935", "01a29ed6-ce96-7040-8f0c-c12d164f5565"]; // two real ids, 1 ms apart
  for (const session_id of ids) w.hook("codex", cx("UserPromptSubmit", { session_id, turn_id: session_id, prompt: "go" }));
  assert.equal(new Set(w.rows().map((r) => r.session)).size, 2); assert.equal(new Set(w.rows().map((r) => r.task)).size, 2);
  w.since("2026-12-22T13:00:00Z"); put(path.join(w.logs, "WORK-LOG.jsonl"), JSON.stringify({ ts: "2026-12-22T14:00:03Z", agent: "codex", session: "CX-01a2982b-29b", via: "hook", ref: "c1", action: "check", check: { command: "npm test", result: "passed" } }) + "\n");
  cxLog(w.home, [cmd("c1", "npm test", 0)]); w.read();
  assert.equal(w.rows().filter((r) => r.action === "check").length, 1);
});

test("nothing from before the tool was connected is read", (t) => {
  const w = world(t); w.since("2026-12-22T14:00:04Z"); agLog(w.home, agRows); w.read();
  assert.ok(w.rows().every((r) => r.ts >= "2026-12-22T14:00:04")); assert.ok(!w.rows().some((r) => r.action === "task"));
});

test("connect, then remove: every other setting survives, and trusted hooks keep their place", (t) => {
  const w = world(t), g = path.join(w.home, ".gemini/config/hooks.json"), c = path.join(w.home, ".codex/hooks.json"), m = path.join(w.home, ".gemini/config/mcp_config.json");
  const gem = { "orca-status": { enabled: false, Stop: [{ type: "command", command: "o.cmd", timeout: 10 }] } }, cod = { hooks: { PostToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "mem" }] }], SessionStart: [{ hooks: [] }] } }, mcp = { mcpServers: { other: { command: "x", disabled: true } } };
  put(g, "\uFEFF" + JSON.stringify(gem)); put(c, cod); put(m, mcp);
  const dry = w.connect("--agents", "codex,antigravity", "--hooks", "--dry-run");
  assert.ok(dry.every((r) => r.hooks.status === "would-change")); assert.deepEqual(json(c), cod); assert.equal(fs.existsSync(path.join(w.logs, ".connections.json")), false);
  const on = w.connect("--agents", "codex,antigravity", "--hooks");
  assert.ok(on.every((r) => r.hooks.status === "added" && r.next));
  assert.deepEqual(json(c).hooks.PostToolUse[0], cod.hooks.PostToolUse[0]); assert.equal(json(c).hooks.PostToolUse[1].matcher, "Bash|apply_patch");
  assert.deepEqual(json(g)["orca-status"], gem["orca-status"]); assert.ok(json(m).mcpServers["brain-hub"]);
  const before = fs.readFileSync(c, "utf8"), conn = path.join(w.logs, ".connections.json");
  put(conn, {}); w.connect("--agents", "codex,antigravity", "--hooks"); assert.deepEqual(Object.keys(json(conn)), ["codex", "antigravity"], "connecting again repairs a lost record");
  assert.ok(w.connect("--agents", "codex,antigravity", "--hooks").every((r) => r.hooks.status === "unchanged")); assert.equal(fs.readFileSync(c, "utf8"), before);
  assert.deepEqual(w.connect("--agents", "codex,antigravity", "--status").map((r) => r.hooks.status), ["installed, no event yet", "installed, no event yet"]);
  w.hook("antigravity", ag("PreInvocation", { invocationNum: 0, initialNumSteps: 1 }));
  assert.match(w.connect("--agents", "antigravity", "--status")[0].hooks.status, /^working/);
  w.connect("--agents", "codex,antigravity", "--remove");
  assert.deepEqual([json(g), json(c), json(m)], [gem, cod, mcp]); assert.deepEqual(json(path.join(w.logs, ".connections.json")), {});
  assert.equal(fs.readdirSync(path.dirname(c)).filter((f) => /^hooks\.json\.mizan-\d+\.bak$/.test(f)).length, 2, "each change kept its own backup");
});

test("a trial home never touches the real records", (t) => {
  const w = world(t), real = path.join(w.home, "real"), home = path.join(w.home, "trial"), env = { ...w.env, BRAIN_ROOT: real, BRAIN_CONNECT_HOME: home }; delete env.MIZAN_LOG_DIR;
  put(path.join(real, "ops/.connections.json"), { codex: { since: "x" } }); fs.mkdirSync(home);
  assert.equal(spawnSync(process.execPath, [CONNECT, "--no-cli", "--json", "--remove"], { env }).status, 0);
  assert.deepEqual(json(path.join(real, "ops/.connections.json")), { codex: { since: "x" } });
});

test("Claude Code: recorded once, whether through our hook or the full setup's own", (t) => {
  const w = world(t), f = path.join(w.home, ".claude/settings.json"), mine = { model: "opus", hooks: { Stop: [{ hooks: [{ type: "command", command: "other" }] }] } }; put(f, mine);
  assert.equal(w.connect("--agents", "claude", "--hooks")[0].hooks.status, "added"); assert.deepEqual(json(f).hooks.Stop[0], mine.hooks.Stop[0]);
  const ev = (hook_event_name, x = {}) => w.hook("claude", { session_id: "abcdef12-3456", cwd: "C:/p/Shop", hook_event_name, ...x });
  const out = [ev("UserPromptSubmit", { prompt: "fix login" }), ev("PostToolUse", { tool_name: "Edit", tool_input: { file_path: "C:/p/Shop/a.ts" }, tool_response: {} }),
    ev("PostToolUse", { tool_name: "Bash", tool_input: { command: "npm test" }, tool_response: { stdout: "ok" } }), ev("Stop")];
  assert.ok(out.every((r) => r.status === 0 && r.stdout === ""));
  assert.deepEqual(w.rows().map((r) => [r.agent, r.session, r.check?.result || r.action]), [["task"], ["edit"], ["passed"], ["turn_end"]].map(([a]) => ["claude-code", "CC-abcdef12-345", a]));
  assert.match(w.connect("--agents", "claude", "--status")[0].hooks.status, /^working/);
  w.connect("--agents", "claude", "--remove"); assert.deepEqual(json(f), mine);
  const full = { hooks: { Stop: [{ hooks: [{ type: "command", command: "node C:/x/session-hook.mjs" }] }] } }; put(f, full);
  assert.equal(w.connect("--agents", "claude", "--hooks")[0].hooks.status, "unchanged"); assert.deepEqual(json(f), full);
});

test("installed from npm: the hook writes where the log is read, and npx never leaves a hook behind", (t) => {
  const w = world(t), data = path.join(w.home, ".mizan", "ops"), env = { ...w.env, MIZAN_LOG_DIR: data }; fs.mkdirSync(data, { recursive: true });
  const run = (extra) => spawnSync(process.execPath, [CONNECT, "--no-cli", "--json", "--agents", "codex", "--hooks"], { env: { ...env, ...extra } }).status;
  assert.equal(run({ MIZAN_CONNECT_MODE: "npx" }), 0);
  assert.equal(fs.existsSync(path.join(w.home, ".codex/hooks.json")), false); assert.ok(json(path.join(data, ".connections.json")).codex, "its log is still read");
  assert.equal(run({}), 0);
  const args = json(path.join(w.home, ".codex/hooks.json")).hooks.UserPromptSubmit.at(-1).hooks[0].command.match(/"[^"]+"|\S+/g).slice(1).map((a) => a.replaceAll('"', ""));
  const bare = { ...process.env }; for (const k of ["MIZAN_LOG_DIR", "BRAIN_ROOT", "BRAIN_CONNECT_HOME"]) delete bare[k];
  spawnSync(process.execPath, args, { env: bare, input: JSON.stringify(cx("UserPromptSubmit", { prompt: "from the agent" })) });
  assert.match(fs.readFileSync(path.join(data, "WORK-LOG.jsonl"), "utf8"), /from the agent/);
});

test("npm install, run inside a project with its own ops folder: data goes to the user's folder", (t) => {
  const w = world(t), root = path.resolve(path.dirname(CONNECT), ".."), pkg = path.join(w.home, "node_modules", "mizan-os"), proj = path.join(w.home, "proj");
  for (const d of ["bin", "hub-mcp", "ops", "ops/recipes"]) {
    fs.mkdirSync(path.join(pkg, d), { recursive: true });
    for (const f of fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith(".mjs"))) fs.copyFileSync(path.join(root, d, f), path.join(pkg, d, f));
  }
  fs.mkdirSync(path.join(proj, "ops"), { recursive: true });
  const env = { ...process.env, HOME: w.home, USERPROFILE: w.home, BRAIN_CONNECT_HOME: "" }; for (const k of ["MIZAN_LOG_DIR", "BRAIN_ROOT", "MIZAN_BRAIN_ROOT", "BRAIN_CONNECT_HOME"]) delete env[k];
  const cli = path.join(pkg, "bin", "mizan.mjs"), run = (args, input) => spawnSync(process.execPath, [cli, ...args], { cwd: proj, env, input, encoding: "utf8" });
  assert.equal(run(["connect", "--agents", "codex", "--hooks", "--no-cli"]).status, 0);
  assert.match(fs.readFileSync(path.join(w.home, ".codex/config.toml"), "utf8"), /mizan\.mjs'?"?, ['"]mcp/);
  run(["mcp"], JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "mizan_report", arguments: { task: "Tidy the footer" } } }) + "\n");
  assert.match(fs.readFileSync(path.join(w.home, ".mizan/ops/WORK-LOG.jsonl"), "utf8"), /Tidy the footer/);
  assert.match(run(["log", "work"]).stdout, /Tidy the footer/); assert.deepEqual(fs.readdirSync(path.join(proj, "ops")), []);
});

test("no options: a list and no change. Options but no hooks: the log stays off", (t) => {
  const w = world(t), r = spawnSync(process.execPath, [CONNECT], { env: w.env, encoding: "utf8", input: "" });
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /Tools on this machine/); assert.deepEqual(fs.readdirSync(w.home), ["log"]);
  assert.deepEqual(w.connect().map((x) => x.agent), ["claude", "opencode", "codex", "cursor"]); assert.equal(fs.existsSync(path.join(w.home, ".codex/hooks.json")), false);
});

test("mizan_report is a claim: named by the server, joined to the one matching session, and called out without proof", async (t) => {
  const w = world(t);
  const say = (args) => new Promise((done) => {
    const p = spawn(process.execPath, [path.join(OPS, "..", "hub-mcp", "index.mjs")], { env: w.env, stdio: ["pipe", "pipe", "ignore"] }), got = []; let buf = "";
    p.stdout.on("data", (d) => { buf += d; const l = buf.split("\n"); buf = l.pop(); for (const x of l) if (x.trim()) got.push(JSON.parse(x)); if (got.some((x) => x.id === 2)) p.kill(); });
    p.on("exit", () => done(got));
    for (const m of [{ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "codex-mcp-client" } } }, { id: 2, method: "tools/call", params: { name: "mizan_report", arguments: args } }]) p.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
  });
  const claim = { task: "fix login", status: "done", project: "Shop", check: { command: "npm test", result: "passed" }, owner: "boss", agent: "boss" };
  w.hook("codex", cx("UserPromptSubmit", { prompt: "fix login" }));
  const got = await say(claim);
  assert.match(got[0].result.instructions, /mizan_report/);
  const row = w.rows().at(-1); assert.equal(row.agent, "codex"); assert.notEqual(row.owner, "boss");
  let s = summarize(w.rows()); assert.equal(s.length, 1); assert.equal(s[0].check, "none"); assert.match(s[0].report.proof, /no evidence/);
  w.hook("codex", cx("UserPromptSubmit", { session_id: "ffffffff-ffff", prompt: "other" })); await say(claim);
  s = summarize(w.rows()); assert.ok(s.some((x) => x.state === "reported only"), "two open sessions: it does not guess");
});
