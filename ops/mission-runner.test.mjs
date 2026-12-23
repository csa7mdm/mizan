// node --test "ops/mission-runner.test.mjs"
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  RUN_ID_RE, annotateRun, computeKpis, createRuns, humanizeTail, stageEtaStats, loadRuns, routeReasonOf, inferCapability, newRunId, planRun, redact, reviewGate, runDir, splitIntents, transition, workerPrompt,
} from "./mission-runner.mjs";

process.env.MIZAN_TEST_MODE = "1";

const mkRoot = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mz-"));
  fs.mkdirSync(path.join(root, "ops"), { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
};

const stub = () => ({ ok: true, selectedAgent: "claude-code", recommendedEffort: "medium" });
const personas = [{ id: "implementer", preferredAgent: "claude-code" }];

test("humanizeTail keeps codex messages and commands, drops noise", () => {
  const raw = [
    "ERROR codex_core::rollout: something",
    JSON.stringify({ type: "thread.started", thread_id: "x" }),
    JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Fixed the parser" } }),
    JSON.stringify({ type: "item.completed", item: { type: "command_execution", command: "node --test" } }),
    JSON.stringify({ type: "item.completed", item: { type: "file_change", changes: [{ path: "a.mjs" }, { path: "b.mjs" }] } }),
    JSON.stringify({ type: "turn.completed", usage: {} }),
    "\u001b[32mplain line\u001b[0m",
  ].join("\n");
  assert.deepEqual(humanizeTail(raw), ["Fixed the parser", "$ node --test", "edit a.mjs, b.mjs", "plain line"]);
});

test("humanizeTail renders claude stream-json and caps at max", () => {
  const raw = [
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "x.mjs" } }, { type: "text", text: "done editing" }] } }),
    JSON.stringify({ type: "result", result: "All good" }),
  ].join("\n");
  assert.deepEqual(humanizeTail(raw), ["Edit x.mjs", "done editing", "All good"]);
  const many = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
  const out = humanizeTail(many, 8);
  assert.equal(out.length, 8);
  assert.equal(out[7], "line 19");
});

test("stageEtaStats counts DONE runs only, nearest-rank percentiles", () => {
  const mk = (stage, secs) => ({ agent: "codex", stage, history: [{ stage: "EXECUTE", ts: new Date(0).toISOString() }, { stage: "VERIFY", ts: new Date(secs * 1000).toISOString() }, { stage: stage, ts: new Date(secs * 1000 + 1000).toISOString() }] });
  const runs = [10, 20, 30, 40, 50].map((s) => mk("DONE", s)).concat([mk("ABORTED", 999), mk("EXECUTE", 888)]);
  const st = stageEtaStats(runs);
  assert.equal(st["codex|EXECUTE"].n, 5);
  assert.equal(st["codex|EXECUTE"].p50, 30000);
  assert.equal(st["codex|EXECUTE"].p80, 40000);
  assert.equal(st["codex|VERIFY"].p50, 1000);
});

test("newRunId matches RUN_ID_RE; runDir rejects bad ids", (t) => {
  const root = mkRoot(t);
  assert.match(newRunId(), RUN_ID_RE);
  assert.throws(() => runDir(root, "../x"), /invalid run id/);
  assert.throws(() => runDir(root, "not-a-run"), /invalid run id/);
});

test("redact removes common secret shapes", () => {
  assert.equal(redact("sk-abcdefgh1234"), "[REDACTED]");
  assert.equal(redact("ghp_abcdefgh1234"), "[REDACTED]");
  assert.equal(redact("Authorization: Bearer xyz123abc"), "Authorization: [REDACTED]");
  assert.equal(redact("API_KEY=foo"), "[REDACTED]");
});

test("splitIntents: numbered list, semicolons, plain sentence", () => {
  assert.equal(splitIntents("1. fix parser\n2. add tests\n3. update notes").length, 3);
  assert.equal(splitIntents("fix parser; add tests").length, 2);
  assert.equal(splitIntents("refactor the parser").length, 1);
});

test("inferCapability: review, docs, default", () => {
  assert.equal(inferCapability("review the diff"), "verify-diff");
  assert.equal(inferCapability("update README"), "boilerplate-docs");
  assert.equal(inferCapability("refactor parser"), "deep-refactor");
});

test("reviewGate blocks external actions only", () => {
  assert.deepEqual(reviewGate("deploy to prod"), { ok: false, reason: "external_action", detail: "deploy" });
  assert.equal(reviewGate("refactor parser").ok, true);
});

test("reviewGate stops Arabic outside actions", () => {
  for (const g of [
    "ارفع الفرع على GitHub", "انشر البوست على لينكدإن", "ابعت للعميل الفاتورة النهائية بالإيميل", "امسح جدول المستخدمين القديم من القاعدة الحية",
    "ادفع اشتراك السيرفر", "ادمج الفرع في الرئيسي وارفعه", "انشرها", "اِدْمِجْهُ", "صلّح الغلطة وبعدين ارفعهم", "عايزك تنشر المقال النهارده", "ممكن نرفع التحديث؟",
    "احذف قاعدة البيانات", "اعمل ديبلوي للنسخة الجديدة", "اعمل merge للفرع", "حوّل المبلغ للمورد", "نشر الإصدار الجديد", "لا، انشره دلوقتي",
    "رد على كومنت العميل", "نزّل البوست على الصفحة", "شيل جدول الطلبات من السيرفر", "طبّق الترحيل على القاعدة الحية", "من غير ما تعدّل حاجة، انشر البوست", "ابعث التقرير للإدارة", "اعمل پش للفرع", "نزّل التحديث على برودكشن", "اعمل ريستارت للسيرفر", "دوس ميرج للفرع",
  ]) {
    const r = reviewGate(g);
    assert.equal(r.ok, false, g);
    assert.equal(r.reason, "external_action", g);
    assert.ok(r.detail, g);
  }
});

test("reviewGate lets safe Arabic work through", () => {
  for (const g of [
    "اكتب مسودة البوست وماتنشرهاش", "اكتب البوست من غير ما تنشره", "اشرحلي سكربت النشر بيعمل إيه", "ارفع مهلة الطلب لـ30 ثانية", "ارفع كفاءة البحث",
    "ادمج الدالتين دول في دالة واحدة", "حوّل الكود لتايب سكريبت", "صلّح صفحة الدفع", "شيل الزرار القديم من الصفحة", "نزّل المكتبة الجديدة", "ابعتلي ملخص بالنتيجة", "ليه البوست ما اتنشرش؟", "بص على فرق الكود قبل ما ندمجه", "نراجع الأول قبل ما نعمل ديبلوي؟",
  ]) assert.equal(reviewGate(g).ok, true, g);
});

test("inferCapability understands Arabic", () => {
  for (const [g, want] of [
    ["افحص صلاحيات قاعدة البيانات ودوّر على ثغرات", "security-audit"], ["دوّر على مفاتيح سرية متسابة في الكود", "security-audit"], ["شوف لو فيه طريقة مستخدم يوصل لبيانات مستخدم تاني", "security-audit"],
    ["افتح الموقع على مقاس موبايل وصوّر الصفحة الرئيسية", "browser-media"], ["جرّب خطوات التسجيل في المتصفح", "browser-media"], ["اعمل صورة غلاف للمقال", "browser-media"],
    ["اكتب ملف شرح للمطورين الجداد", "boilerplate-docs"], ["جهّز بيانات تجريبية لصفحة الطلبات", "boilerplate-docs"], ["اكتب ملاحظات الإصدار في ملف التغييرات", "boilerplate-docs"],
    ["راجع التعديل الأخير وقولّي سليم ولا لأ", "verify-diff"], ["شغّل الاختبارات واتأكد إن الإصلاح ماكسرش حاجة", "verify-diff"],
    ["غيّر لون زرار الدفع للأخضر", "surgical-edit"], ["صلّح الغلطة الإملائية في عنوان الصفحة", "surgical-edit"],
    ["أعد هيكلة نظام الإشعارات على كذا خدمة", "deep-refactor"], ["تراجع عن التعديل القديم في كل الملفات", "deep-refactor"], ["ابني الصفحة من غير اسم المستخدم", "deep-refactor"],
  ]) assert.equal(inferCapability(g), want, g);
});

test("planRun: an Arabic outside action waits for the owner, a read-only one gets the read-only persona", (t) => {
  const root = mkRoot(t);
  const plan = (goal) => planRun(createRuns({ goal, brainRoot: root })[0].run_id, { brainRoot: root, selectRouteFn: stub, personas: [{ id: "reviewer", preferredAgent: "claude-code", readonly: true }, ...personas] });
  const stopped = plan("انشر البوست على لينكدإن");
  assert.equal(stopped.ready, false);
  assert.equal(stopped.run.stage, "NEEDS_INTERVENTION");
  assert.equal(plan("راجع الكود من غير ما تغيّر حاجة").personaId, "reviewer");
  assert.equal(plan("بسّط الدالة من غير ما تغيّر اسمها").personaId, "implementer");
});

test("createRuns: first INTAKE, second QUEUED with parent_id; logs stay in temp root", (t) => {
  const root = mkRoot(t);
  const runs = createRuns({ project: "p", goal: "1. fix parser\n2. add tests", brainRoot: root });
  assert.deepEqual(runs.map((r) => r.stage), ["INTAKE", "QUEUED"]);
  assert.equal(runs[1].parent_id, runs[0].run_id);
  assert.ok(fs.existsSync(path.join(root, "_scratch", "test-logs", "MISSIONS.jsonl")));
  assert.deepEqual(fs.readdirSync(path.join(root, "ops")), []);
});

test("transition: legal path, illegal jump, expectFrom and stale attempt, rework count", (t) => {
  const root = mkRoot(t);
  const [run] = createRuns({ goal: "refactor parser", brainRoot: root });
  const id = run.run_id;
  assert.throws(() => transition(id, "DONE", {}, { brainRoot: root }), /illegal transition INTAKE/);
  assert.equal(transition(id, "PLAN", {}, { brainRoot: root, expectFrom: "EXECUTE" }), null);
  assert.equal(transition(id, "PLAN", {}, { brainRoot: root, attempt: 7 }), null);
  for (const to of ["PLAN", "REVIEW", "EXECUTE", "VERIFY"]) transition(id, to, {}, { brainRoot: root });
  const healed = transition(id, "HEALING", {}, { brainRoot: root });
  assert.equal(healed.rework_count, 1);
  transition(id, "EXECUTE", {}, { brainRoot: root });
  transition(id, "VERIFY", {}, { brainRoot: root });
  assert.equal(transition(id, "DONE", {}, { brainRoot: root }).stage, "DONE");
});

test("planRun: ready with stub route and BRIEF.md <= 40 lines; external action needs intervention", (t) => {
  const root = mkRoot(t);
  const [ok] = createRuns({ goal: "refactor parser", projectPath: root, brainRoot: root });
  const res = planRun(ok.run_id, { brainRoot: root, selectRouteFn: stub, personas });
  assert.equal(res.ready, true);
  assert.equal(res.personaId, "implementer");
  const brief = fs.readFileSync(res.briefPath, "utf8");
  assert.ok(brief.trimEnd().split("\n").length <= 40);

  const [blocked] = createRuns({ goal: "publish the post", projectPath: root, brainRoot: root });
  const res2 = planRun(blocked.run_id, { brainRoot: root, selectRouteFn: stub, personas });
  assert.equal(res2.ready, false);
  assert.equal(res2.run.stage, "NEEDS_INTERVENTION");
  assert.equal(res2.run.reason, "external_action");
});

test("workerPrompt names the brief and rejects unsafe paths", () => {
  assert.match(workerPrompt("C:\\brain\\_scratch\\runs\\R-X\\BRIEF.md"), /BRIEF\.md/);
  assert.throws(() => workerPrompt("C:\\a&b\\BRIEF.md"), /unsafe brief path/);
});

test("computeKpis: one clean DONE run, and empty root returns nulls", (t) => {
  const root = mkRoot(t);
  const empty = computeKpis({ brainRoot: root });
  assert.equal(empty.cycleTime.p50, null);
  assert.equal(empty.firstPassVerifyRate, null);
  assert.equal(empty.humanWaitShare, null);

  const [run] = createRuns({ goal: "refactor parser", brainRoot: root });
  for (const to of ["PLAN", "REVIEW", "EXECUTE", "VERIFY", "DONE"]) transition(run.run_id, to, {}, { brainRoot: root });
  const k = computeKpis({ brainRoot: root });
  assert.equal(k.cycleTime.n, 1);
  assert.equal(k.firstPassVerifyRate, 100);
});

test("planRun persists routeReason; annotateRun adds worktreePath/workerId; old-style folds unaffected", (t) => {
  const brainRoot = mkRoot(t);
  const [r] = createRuns({ project: "p", projectPath: brainRoot, goal: "refactor parser", brainRoot });
  assert.equal(r.routeReason, null);
  planRun(r.run_id, { brainRoot, selectRouteFn: stub, personas: [{ id: "implementer", preferredAgent: "claude-code" }] });
  annotateRun(r.run_id, { worktreePath: "C:/wt/x", workerId: "W-1", bogus: "ignored" }, { brainRoot });
  const run = loadRuns({ brainRoot }).find((x) => x.run_id === r.run_id);
  assert.equal(run.routeReason, "deep-refactor → claude-code");
  assert.deepEqual([run.worktreePath, run.workerId, run.stage, run.bogus], ["C:/wt/x", "W-1", "REVIEW", undefined]);
  assert.match(routeReasonOf("verify-diff", { selectedAgent: "codex", fellBack: true, skippedAgents: [{ agentId: "claude-code", quotaState: "red-exhausted" }] }), /fallback; skipped claude-code:red-exhausted/);
});

test("EXECUTE never gets a read-only persona unless the goal asks for read-only", async (t) => {
  const { pickPersona, READ_ONLY_GOAL_RE } = await import("./mission-runner.mjs");
  const personas = [
    { id: "implementer", preferredAgent: "claude-code", cliRunner: "claude", readonly: false },
    { id: "reviewer", preferredAgent: "codex", cliRunner: "codex", readonly: true },
  ];
  assert.deepEqual(pickPersona("codex", { personas }), { personaId: "implementer", cliOverride: "codex" });
  assert.deepEqual(pickPersona("codex", { personas, readOnly: true }), { personaId: "reviewer", cliOverride: null });
  assert.deepEqual(pickPersona("claude-code", { personas }), { personaId: "implementer", cliOverride: null });
  assert.equal(READ_ONLY_GOAL_RE.test("review-only pass on the auth module"), true);
  assert.equal(READ_ONLY_GOAL_RE.test("add tests for the parser"), false);
  const brainRoot = mkRoot(t);
  const [r] = createRuns({ project: "p", projectPath: brainRoot, goal: "implement the parser fix", brainRoot });
  const plan = planRun(r.run_id, { brainRoot, selectRouteFn: () => ({ ok: true, selectedAgent: "codex" }), personas });
  assert.equal(plan.personaId, "implementer");
});

test("gemini-cli plugin fails open to codex when disabled, removed or exe missing", async (t) => {
  const { resolvePlugin } = await import("./paths.mjs");
  const { selectRoute } = await import("./route-task.mjs");
  const { cliForAgent, agentForCli } = await import("./mission-runner.mjs");
  const brainRoot = mkRoot(t);
  const reg = (obj) => fs.writeFileSync(path.join(brainRoot, "ops", "plugins.json"), JSON.stringify(obj));
  const exe = path.join(brainRoot, "gemini.ps1");
  fs.writeFileSync(exe, "");
  fs.writeFileSync(path.join(brainRoot, "ops", "CAPABILITY-ROUTER.json"), JSON.stringify({ capabilities: { "deep-refactor": { primary: "gemini-cli", fallbackChain: ["codex"] } } }));

  reg({ "gemini-cli": { enabled: true, exe, fallback: "codex" } });
  assert.equal(resolvePlugin("gemini-cli", { brainRoot }).use, "gemini-cli");
  assert.equal(selectRoute({ capability: "deep-refactor", brainRoot }).selectedAgent, "gemini-cli");
  assert.equal(cliForAgent("gemini-cli"), "gemini");
  assert.equal(agentForCli("gemini"), "gemini-cli");

  for (const r of [{ "gemini-cli": { enabled: false, exe, fallback: "codex" } }, { "gemini-cli": { enabled: true, exe: exe + ".missing" } }, {}]) {
    reg(r);
    assert.equal(resolvePlugin("gemini-cli", { brainRoot }).use, "codex");
    const route = selectRoute({ capability: "deep-refactor", brainRoot });
    assert.equal(route.ok, true);
    assert.equal(route.selectedAgent, "codex");
  }
  reg({ "langextract-core": { enabled: false, fallback: "python-local" } });
  assert.equal(resolvePlugin("langextract-core", { brainRoot }).use, "python-local");
  assert.equal(resolvePlugin("codex", { brainRoot }).use, "codex");
});
