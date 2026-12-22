// Property tests: whatever an agent, a model or a settings file sends, these must not throw, hang or leak.
import test from "node:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { checkOf, countsIn, redact, reportRow, workRow } from "../ops/work-log.mjs";
import * as codex from "../ops/recipes/codex.mjs";
import * as antigravity from "../ops/recipes/antigravity.mjs";
import { resolveProjectName } from "../ops/session-hook.mjs";
import { resolveQrBaseOrigin } from "../ops/super-view-core.mjs";
import { isStructuredLimitEvent } from "../ops/usage-core.mjs";
import { expandDepPath } from "../ops/backup-audit.mjs";
import { applyManaged } from "../ops/init-sync.mjs";
import { toggleMcp } from "../ops/switchboard.mjs";

const text = fc.string({ unit: "binary", maxLength: 400, size: "max" });
const shell = fc.array(fc.oneof(text, fc.constantFrom("npm test", " && ", " || ", "; ", " | tail", "'", '"', "<<EOF\n", "\nEOF\n", "2>&1", "\\")), { maxLength: 12 }).map((x) => x.join(""));
const EVENTS = ["UserPromptSubmit", "PermissionRequest", "PostToolUse", "PostToolUseFailure", "Stop", "StopFailure"];

test("a well-typed hook event gives one line of valid JSON or nothing", async () => {
  await fc.assert(fc.property(fc.record({ session_id: text, prompt_id: text, prompt: text, cwd: text, hook_event_name: fc.constantFrom(...EVENTS), tool_name: fc.constantFrom("Bash", "Edit", "Write", "apply_patch", "x"),
    tool_input: fc.record({ command: shell, file_path: text }), tool_response: fc.record({ stdout: text, stderr: text }) }), (p) => {
    const row = workRow(p); if (!row) return;
    const line = JSON.stringify(row); assert.equal(line.includes("\n"), false); assert.deepEqual(JSON.parse(line).action, row.action);
  }), { numRuns: 2000 });
});

test("a check is called passed only when the command succeeded or printed passing counts", async () => {
  await fc.assert(fc.property(shell, (c) => { const r = checkOf(c, false, { output: "" }); assert.notEqual(r?.result, "passed"); }), { numRuns: 2000 });
});

test("a known secret never survives redaction, wherever it stands", async () => {
  const key = "sk-" + "proj-abcdefghijklmnop1234567890";
  await fc.assert(fc.property(text, text, (a, b) => { assert.equal(redact(`${a} ${key} ${b}`, 5000).includes(key), false); }), { numRuns: 2000 });
});

test("a secret at the cut is dropped or hidden, never kept in part", async () => {
  const key = "sk-" + "proj-abcdefghijklmnop1234567890";
  for (let i = 3950; i < 4010; i++) assert.equal(redact("token=x ".repeat(8) + "b ".repeat(2000).slice(0, i) + key, 4000).includes("proj-"), false);
});

test("a model's report cannot choose its owner, agent or source", async () => {
  await fc.assert(fc.property(fc.dictionary(fc.constantFrom("owner", "agent", "via", "session", "task", "status", "files", "check", "project"), fc.jsonValue()), (a) => {
    const r = reportRow(a, { agent: "real", session: "S", owner: "me" });
    assert.deepEqual([r.agent, r.owner, r.via, r.session], ["real", "me", "report", "S"]);
  }), { numRuns: 1000 });
});

test("agent recipes accept any strings in the fields they read", async () => {
  await fc.assert(fc.property(text, shell, fc.constantFrom(...EVENTS), (s, c, hook_event_name) => {
    codex.normalize({ session_id: s, turn_id: s, cwd: s, hook_event_name, tool_name: "apply_patch", tool_input: { command: c }, tool_response: s });
    antigravity.normalize({ conversationId: s, rootConversationId: s, lastUserInput: s, workspacePaths: [s], hookEventName: hook_event_name, stepIdx: 1, result: s, error: "", toolCall: { name: "run_command", args: { CommandLine: c } } });
  }), { numRuns: 1000 });
});

test("reserved names never reach the settings objects", async () => {
  for (const mcp of ["__proto__", "constructor", "prototype"]) assert.throws(() => toggleMcp({ agent: "opencode", mcp, enabled: false, homeDir: "/nowhere", brainRoot: "/nowhere" }), /Invalid/);
});

test("long repeated input stays fast", async () => {
  const n = 50000, slow = [], time = (name, f) => { const t = performance.now(); f(); const ms = performance.now() - t; if (ms > 500) slow.push(`${name} ${ms | 0} ms`); };
  time("project path", () => resolveProjectName("C:/" + "/".repeat(n) + "x"));
  time("tunnel url", () => resolveQrBaseOrigin({ tunnelUrl: "https://a" + "/".repeat(n) + "x" }));
  time("limit text", () => isStructuredLimitEvent({ isApiErrorMessage: true, message: { content: "hit your".repeat(n / 8) + "exceeded".repeat(n / 8) } }));
  time("repo path", () => expandDepPath("{repo:".repeat(n / 6), {}));
  time("managed block", () => applyManaged("a" + " ".repeat(n) + "b", "x"));
  time("unclosed heredocs", () => checkOf("<<a\n".repeat(2500), true)); // still quadratic, but only in the number of unclosed heredocs
  for (const c of ["fail", "pass", "1"]) time(`counts ${c}`, () => countsIn((c + " ".repeat(500)).repeat(n / 500)));
  for (const c of ["'", '"', "\\", "&& ", "a=b ", "timeout 1 ", "npm test;"]) time(`command ${JSON.stringify(c)}`, () => checkOf(c.repeat(n / c.length), true));
  for (const c of ["a", "sk-", "=", "/", "Bearer ", "@", "-----BEGIN "]) time(`redact ${JSON.stringify(c)}`, () => redact(c.repeat(n / c.length)));
  assert.deepEqual(slow, []);
});
