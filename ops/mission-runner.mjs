#!/usr/bin/env node
/**
 * Mizan Mission Runner (ops/mission-runner.mjs)
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Run state machine for the Mission Workstation: intent split, capability routing,
 * BRIEF.md writer, append-only event log (ops/MISSIONS.jsonl) and KPI fold.
 * Pure functions + JSONL; no timers, no processes. Spec: _scratch/mission-workstation/PLAN.md.
 *
 * ponytail: events carry extra fields on "created" (project, projectPath, goal<=160, parent_id,
 * task_index, autoRunAll) and on stage events (rework_count, personaId). The full intent text
 * lives in runDir/GOAL.txt (redacted, <=2000 chars) so BRIEF.md is not limited to 160 chars.
 * ponytail: loadRuns re-reads the whole MISSIONS.jsonl; fine for a 2 s poll up to a few MB
 * (~10k events). Past that, add rotation or a snapshot file.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { selectRoute } from "./route-task.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BRAIN_ROOT = process.env.BRAIN_ROOT ? path.resolve(process.env.BRAIN_ROOT) : path.resolve(__dirname, "..");

export const STAGES = ["INTAKE", "PLAN", "REVIEW", "EXECUTE", "VERIFY", "DONE", "NEEDS_INTERVENTION", "HEALING", "ABORTED", "QUEUED"];
const TERMINAL = new Set(["DONE", "ABORTED"]);
const BASE = {
  QUEUED: ["INTAKE"],
  INTAKE: ["PLAN"],
  PLAN: ["REVIEW"],
  REVIEW: ["EXECUTE"],
  EXECUTE: ["VERIFY", "HEALING"],
  VERIFY: ["DONE", "HEALING"],
  HEALING: ["EXECUTE"],
  NEEDS_INTERVENTION: ["EXECUTE"],
  DONE: [],
  ABORTED: [],
};
export const TRANSITIONS = Object.fromEntries(
  Object.entries(BASE).map(([k, v]) => [k, TERMINAL.has(k) ? [] : [...new Set([...v, "NEEDS_INTERVENTION", "ABORTED"])].filter((s) => s !== k)])
);

export const RUN_ID_RE = /^R-[A-Z0-9-]{6,40}$/;

const testMode = () => process.env.MIZAN_TEST_MODE === "1";
export const missionsPath = (brainRoot = DEFAULT_BRAIN_ROOT) =>
  testMode() ? path.join(brainRoot, "_scratch", "test-logs", "MISSIONS.jsonl") : path.join(brainRoot, "ops", "MISSIONS.jsonl");
export const activityPath = (brainRoot = DEFAULT_BRAIN_ROOT) =>
  testMode() ? path.join(brainRoot, "_scratch", "test-logs", "ACTIVITY-LOG.jsonl") : path.join(brainRoot, "ops", "ACTIVITY-LOG.jsonl");

export function newRunId() {
  return `R-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
}

export function runDir(brainRoot = DEFAULT_BRAIN_ROOT, runId) {
  if (!RUN_ID_RE.test(String(runId))) throw new Error("invalid run id");
  const root = path.resolve(brainRoot, "_scratch", "runs");
  const dir = path.resolve(root, runId);
  if (!dir.startsWith(root + path.sep)) throw new Error("run dir escapes runs root");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function redact(s) {
  return String(s ?? "")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "[REDACTED]")
    .replace(/\bgh[po]_[A-Za-z0-9]{8,}/g, "[REDACTED]")
    .replace(/\bxox[A-Za-z]?-[A-Za-z0-9-]{8,}/g, "[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "[REDACTED]")
    .replace(/\b[A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)\s*=\s*\S+/gi, "[REDACTED]");
}

const redactObj = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "string" ? redact(v) : v]));

export function splitIntents(goal) {
  const text = String(goal ?? "").trim();
  const bullets = text.split(/\r?\n/).filter((l) => /^\s*(?:\d+[.)]|[-*])\s+/.test(l)).map((l) => l.replace(/^\s*(?:\d+[.)]|[-*])\s+/, "").trim()).filter(Boolean);
  if (bullets.length >= 2) return bullets;
  // Split on semicolons only outside parentheses (...) so inline clauses never fragment.
  const semi = [];
  let depth = 0, cur = "";
  for (const ch of text) {
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    if (ch === ";" && depth === 0) { if (cur.trim()) semi.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  if (cur.trim()) semi.push(cur.trim());
  if (semi.length >= 2) return semi;
  return [text];
}

// Arabic requests. JS \b does not work on Arabic letters, so words get their own edges, on text with one spelling per letter.
// ponytail: word lists, not understanding. New phrasings get missed; ask a small model when no word matches if that starts to hurt.
const plainAr = (s) => String(s ?? "").normalize("NFKC").replace(/[\u064B-\u0652\u0670\u0640]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/پ/g, "ب");
const ar = (words) => new RegExp(`(?<!\\p{L})[وف]?(?:${words})(?!\\p{L})`, "iu");
const AR_CAPABILITY = [
  ["security-audit", ar("(?:ال)?(?:ثغر\\p{L}*|امان|امني\\p{L}*|صلاحي\\p{L}*|اختراق|تسريب\\p{L}*)|مفاتيح (?:ال)?سريه|(?:ال)?مفاتيح السريه|مفتاح سري|كلم(?:ه|ات) (?:ال)?سر|ل?بيانات (?:مستخدم|عميل) (?:تاني|غيره)")],
  ["browser-media", ar("(?:ال)?متصفح|كروم|سكرين ?شوت|لقطه (?:ال)?شاشه|مقاس (?:ال)?موبايل|صور (?:ال)?(?:صفحه|شاشه|موقع)|(?:اعمل|ولد|صمم|جهز)\\p{L}* (?:ال)?(?:صوره|صور|غلاف|فيديو|تعليق صوتي|بوستر)")],
  ["boilerplate-docs", ar("(?:ال)?توثيق|وثق\\p{L}*|ملف (?:ال)?شرح|دليل (?:ال)?(?:استخدام|مستخدم|تركيب|مطور\\p{L}*)|ريدمي|ملاحظات (?:ال)?اصدار|(?:ملف|سجل) (?:ال)?تغييرات|بيانات (?:ال)?تجريبيه")],
  ["verify-diff", ar("راجع\\p{L}*|(?:ال)?مراجعه|اتاكد|تاكد|تحقق|افحص\\p{L}*|(?:ال)?اختبار(?:ات)?|اختبر\\p{L}*|بص علي")],
  ["surgical-edit", ar("(?:ال)?(?:املائي|مطبعي)\\p{L}*|سطر واحد|(?<!من )غير (?:ال)?(?:اسم|لون|عنوان|نص|قيمه|حجم)|سمي\\p{L}*|(?:زود|قلل|ارفع) (?:ال)?(?:مهله|حد)")],
];

export function inferCapability(goal) {
  const g = String(goal ?? "");
  if (/security|secret|vuln/i.test(g)) return "security-audit";
  if (/browser|screenshot|ui qa|playwright/i.test(g)) return "browser-media";
  if (/\bdocs?\b|readme|changelog/i.test(g)) return "boilerplate-docs";
  if (/review|verify|\btests?\b/i.test(g)) return "verify-diff";
  if (/typo|rename|one-line/i.test(g)) return "surgical-edit";
  const a = plainAr(g);
  return AR_CAPABILITY.find(([, re]) => re.test(a))?.[0] ?? "deep-refactor";
}

const EXTERNAL_RE = /\b(publish|post to|tweet|push|deploy|delete|drop table|rm -rf|pay|purchase|send (?:email|message)|merge to main)\b/i;
// Verb endings: him/her/them, then to-him/to-us. "to me" is left out: "send me a summary" stays inside.
const END = "(?:و?(?:ه|ها|هم|هالهم|هاله|هالها)|ل(?:ه|ها|هم|نا)|وا?)?";
// ا = do it, ت/ن = you/we do it. "من غير ما تنشر" and "بلاش ترفع" are not requests, but "لا، انشر" is one.
const act = (root) => `(?:(?<!(?:من غير ما|بدون ما|قبل ما|بلاش|اوعي|لا) )[هح]?[تن]|ا)${root}${END}`;
const NOT_UPLOAD = "(?! (?:ال)?(?:مهله|حد|سعر|اسعار|دقه|جوده|كفاءه|نسبه|مستوي|اداء|سرعه|عدد|درجه|قيمه))";
const DATA = "(?:ال)?(?:جدول|جداول|قاعده|بيانات|سيرفر|فرع|حساب|ريبو)";
const NAMED = "(?:ال)?(?:نشر|رفع|مسح|حذف|ارسال|دفع|دمج)"; // the action as a noun: only an order at the start or after "do"
const EXTERNAL_AR_RE = ar([
  `(?:${act("نشر")}|${act("بع[تث]")}|${act("رسل")}|${act("مسح")}|${act("حذف")}|${act("دفع")}|${act("شتر")}ي?|غرد)`,
  `${act("رفع")}${NOT_UPLOAD}`,
  `${act("دمج")}(?<=[هم])|${act("دمج")} (?:ال)?(?:فرع|رئيسي|تعديل|تعديلات|طلب|main|master|pr)`,
  `(?:نزل|علق علي|رد علي) (?:ال)?(?:بوست|منشور|اعلان|مقال|كومنت|كومنتات|تعليق|تعليقات|عميل|عملاء|ايميل)`,
  `(?:شيل|فضي|دمر) ${DATA}`,
  `نزل\\p{L}* .*(?:برودكشن|production|(?:ال)?لايف)`,
  `(?:حول|ابدا تحويل) (?:ال)?(?:مبلغ|فلوس|رصيد)`,
  `(?:اشترك في|جدد (?:ال)?اشتراك|الغي (?:ال)?(?:اشتراك|حساب)|اقفل (?:ال)?حساب)`,
  `طبق (?:ال)?(?:ترحيل|تعديل|تعديلات|migration).*(?:ال)?(?:حيه|حي|برودكشن|production)`,
  `(?<!(?:من غير ما|بدون ما|قبل ما|بلاش|اوعي|لا) )(?:اعمل|نعمل|تعمل|نفذ|دوس|اضغط)\\p{L}* (?:${NAMED}|(?:ال)?(?:ديبلوي|بوش|بش|ريستارت|ميرج|بابليش)|deploy|push|merge|publish)`,
  `(?<=^\\s*[وف]?)${NAMED}${NOT_UPLOAD}`,
].join("|"));
export function reviewGate(goal) {
  const m = EXTERNAL_RE.exec(String(goal ?? ""));
  if (m) return { ok: false, reason: "external_action", detail: m[1].toLowerCase() };
  const a = EXTERNAL_AR_RE.exec(plainAr(goal));
  return a ? { ok: false, reason: "external_action", detail: a[0].trim() } : { ok: true };
}

// ---- event log -------------------------------------------------------------

function appendLine(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(redactObj(obj)) + "\n", "utf8");
}

function readLines(file) {
  let raw;
  try { raw = fs.readFileSync(file, "utf8"); } catch { return []; }
  const out = [];
  for (const l of raw.split("\n")) {
    if (!l.trim()) continue;
    try { out.push(JSON.parse(l)); } catch {}
  }
  return out;
}

function foldAll(brainRoot) {
  const runs = new Map();
  for (const e of readLines(missionsPath(brainRoot))) {
    if (!e.run_id) continue;
    if (e.type === "created") {
      runs.set(e.run_id, {
        run_id: e.run_id, parent_id: e.parent_id ?? null, task_index: e.task_index ?? 1,
        project: e.project ?? "", projectPath: e.projectPath ?? "", goal: e.goal ?? "",
        stage: e.to, attempt: e.attempt ?? 0, heal_count: 0, rework_count: 0,
        agent: null, personaId: null, autoRunAll: !!e.autoRunAll, reason: null, detail: null,
        routeReason: null, worktreePath: null, workerId: null,
        createdAt: e.ts, stageSince: e.ts, history: [{ stage: e.to, ts: e.ts }],
      });
      continue;
    }
    const r = runs.get(e.run_id);
    if (r && e.type === "meta") {
      for (const k of META_FIELDS) if (e[k] != null) r[k] = e[k];
      continue;
    }
    if (!r || e.type !== "stage") continue;
    r.stage = e.to;
    r.attempt = e.attempt ?? r.attempt;
    r.heal_count = e.heal_count ?? r.heal_count;
    r.rework_count = e.rework_count ?? r.rework_count;
    r.agent = e.agent ?? r.agent;
    r.personaId = e.personaId ?? r.personaId;
    r.reason = e.reason ?? null;
    r.detail = e.detail ?? null;
    r.stageSince = e.ts;
    r.history.push({ stage: e.to, ts: e.ts });
  }
  return runs;
}

export function loadRuns({ brainRoot = DEFAULT_BRAIN_ROOT, limit = 50 } = {}) {
  return [...foldAll(brainRoot).values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.task_index - a.task_index)).slice(0, limit);
}

export function createRuns({ project = "", projectPath = "", goal, autoRunAll = false, brainRoot = DEFAULT_BRAIN_ROOT } = {}) {
  const intents = splitIntents(goal);
  const out = [];
  let parent = null;
  intents.forEach((intent, i) => {
    const run_id = newRunId();
    const stage = i === 0 ? "INTAKE" : "QUEUED";
    if (i === 0) parent = run_id;
    const ts = new Date().toISOString();
    appendLine(missionsPath(brainRoot), {
      ts, run_id, type: "created", from: null, to: stage, attempt: 0, heal_count: 0, agent: null, reason: null, detail: null,
      project, projectPath, goal: intent.slice(0, 160), parent_id: i === 0 ? null : parent, task_index: i + 1, autoRunAll: !!autoRunAll,
    });
    fs.writeFileSync(path.join(runDir(brainRoot, run_id), "GOAL.txt"), redact(intent.slice(0, 2000)), "utf8");
    out.push({
      run_id, parent_id: i === 0 ? null : parent, task_index: i + 1, project, projectPath, goal: redact(intent.slice(0, 160)),
      stage, attempt: 0, heal_count: 0, rework_count: 0, agent: null, personaId: null, autoRunAll: !!autoRunAll,
      reason: null, detail: null, routeReason: null, worktreePath: null, workerId: null, createdAt: ts, stageSince: ts, history: [{ stage, ts }],
    });
  });
  return out;
}

// Non-stage facts about a run (route choice, worktree, worker id). Old folds skip type "meta", so this is additive.
const META_FIELDS = ["routeReason", "worktreePath", "workerId"];
export function annotateRun(runId, fields = {}, { brainRoot = DEFAULT_BRAIN_ROOT } = {}) {
  const ev = { ts: new Date().toISOString(), run_id: runId, type: "meta" };
  for (const k of META_FIELDS) if (fields[k] != null) ev[k] = redact(String(fields[k])).slice(0, 240);
  appendLine(missionsPath(brainRoot), ev);
  return ev;
}

export function routeReasonOf(capability, route) {
  const skipped = (route?.skippedAgents || []).map((a) => `${a.agentId}:${a.quotaState}`).join(",");
  return `${capability} → ${route?.selectedAgent}${route?.fellBack ? ` (fallback; skipped ${skipped || route?.primaryAgent})` : ""}`.slice(0, 120);
}

export function transition(runId, to, meta = {}, { brainRoot = DEFAULT_BRAIN_ROOT, expectFrom, attempt } = {}) {
  const run = foldAll(brainRoot).get(runId);
  if (!run) throw new Error("unknown run");
  if (expectFrom && run.stage !== expectFrom) return null;
  if (attempt !== undefined && attempt !== run.attempt) return null;
  if (!(TRANSITIONS[run.stage] || []).includes(to)) throw new Error(`illegal transition ${run.stage}→${to}`);
  const now = new Date();
  const rework = meta.rework_count ?? run.rework_count + (run.stage === "VERIFY" && to === "HEALING" ? 1 : 0);
  const ev = {
    ts: now.toISOString(), run_id: runId, type: "stage", from: run.stage, to,
    attempt: meta.attempt ?? run.attempt, heal_count: meta.heal_count ?? run.heal_count, rework_count: rework,
    agent: meta.agent ?? run.agent, personaId: meta.personaId ?? run.personaId, reason: meta.reason ?? null, detail: meta.detail ?? null,
  };
  appendLine(missionsPath(brainRoot), ev);
  appendLine(activityPath(brainRoot), {
    ts: ev.ts, category: "control-plane", action: "phase_event", project: run.project, agent: ev.agent, status: "ok",
    run_id: runId, stage: to, from: run.stage, duration_ms: Math.max(0, now.getTime() - Date.parse(run.stageSince)),
    tokens: meta.tokens || 0, rework_count: rework, heal_action: meta.heal_action ?? null, summary: `${runId} ${run.stage}→${to}`,
  });
  return { ...run, stage: to, attempt: ev.attempt, heal_count: ev.heal_count, rework_count: rework, agent: ev.agent, personaId: ev.personaId,
    reason: ev.reason, detail: ev.detail, stageSince: ev.ts, history: [...run.history, { stage: to, ts: ev.ts }] };
}

// ---- planning --------------------------------------------------------------

export function workerPrompt(briefPath) {
  if (!/^[A-Za-z0-9:\\/._ -]+$/.test(briefPath)) throw new Error("unsafe brief path");
  return `Read and execute the mission brief at ${briefPath}. Write your result to RESULT.md next to it.`;
}

// EXECUTE must be able to write. A read-only persona (e.g. codex "reviewer") is used only when the goal asks for it;
// otherwise the writable "implementer" persona runs on the routed agent's CLI via cliOverride.
const CLI_FOR_AGENT = { "claude-code": "claude", codex: "codex", opencode: "opencode", "gemini-cli": "gemini" };
export function cliForAgent(agentId) {
  return CLI_FOR_AGENT[agentId] || null;
}
export function agentForCli(cli) {
  return Object.keys(CLI_FOR_AGENT).find((a) => CLI_FOR_AGENT[a] === cli) || null;
}
export const READ_ONLY_GOAL_RE = /\b(read[- ]only|review[- ]only|audit[- ]only|(?:no|without) (?:edits|changes|writes))\b/i;
const READ_ONLY_AR_RE = ar("للقراءه فقط|مراجعه (?:بس|فقط)|(?:من غير|بدون) (?:اي )?(?:تعديل|تغيير)(?:ات)?|(?:من غير|بدون) ما (?:تغير|تعدل|تلمس) (?:اي )?(?:حاجه|شيء|الكود|الملفات)|م(?:ا )?ا?ت(?:غير|عدل)ش (?:اي )?(?:حاجه|شيء|الكود)");
export function pickPersona(agentId, { personas = [], readOnly = false } = {}) {
  const mine = personas.filter((p) => p.preferredAgent === agentId);
  const p = (readOnly ? mine[0] : mine.find((x) => !x.readonly)) || personas.find((x) => x.id === "implementer" && !x.readonly) || { id: "implementer", cliRunner: "claude" };
  return { personaId: p.id, cliOverride: cliFor(agentId, p.id, [p]) };
}
export function cliFor(agentId, personaId, personas = []) {
  const cli = CLI_FOR_AGENT[agentId];
  const p = personas.find((x) => x.id === personaId);
  return cli && p && p.cliRunner && cli !== p.cliRunner ? cli : null;
}

export function planRun(runId, { brainRoot = DEFAULT_BRAIN_ROOT, selectRouteFn = selectRoute, personas } = {}) {
  const run = foldAll(brainRoot).get(runId);
  if (!run) throw new Error("unknown run");
  const dir = runDir(brainRoot, runId);
  let goal = run.goal;
  try { goal = fs.readFileSync(path.join(dir, "GOAL.txt"), "utf8") || goal; } catch {}
  const capability = inferCapability(goal);
  const route = selectRouteFn({ capability, brainRoot, cwd: run.projectPath || null });
  if (!route || !route.ok || !route.selectedAgent) {
    const r = transition(runId, "NEEDS_INTERVENTION", { reason: "no_agent", detail: String(route?.error || route?.reason || "no agent").slice(0, 160) }, { brainRoot });
    return { run: r, route, personaId: null, briefPath: null, ready: false };
  }
  const list = personas ?? readJson(path.join(brainRoot, "ops", "PERSONAS.json"), { personas: [] }).personas ?? [];
  const { personaId } = pickPersona(route.selectedAgent, { personas: list, readOnly: READ_ONLY_GOAL_RE.test(goal) || READ_ONLY_AR_RE.test(plainAr(goal)) });
  transition(runId, "PLAN", { agent: route.selectedAgent, personaId }, { brainRoot });
  annotateRun(runId, { routeReason: routeReasonOf(capability, route) }, { brainRoot });
  const tier = route.selectedAgent === "claude-code" ? (/\b(search|find|grep|triage|list)\b/i.test(goal) ? "haiku" : "sonnet") : "n/a";
  const briefPath = path.join(dir, "BRIEF.md");
  fs.writeFileSync(briefPath, [
    `# Mission brief ${runId}`,
    ``,
    `- Goal: ${redact(goal).replace(/\s+/g, " ")}`,
    `- Project: ${run.project} (${run.projectPath})`,
    `- Capability: ${capability}`,
    `- Agent: ${route.selectedAgent} (persona: ${personaId})`,
    `- Recommended effort: ${route.recommendedEffort || "medium"}`,
    `- Model tier hint: ${tier}`,
    ``,
    `## Rules`,
    `- Stay in scope: touch only what the goal requires, inside the project path above.`,
    `- No public or destructive actions (publish, push, deploy, delete, pay, send).`,
    `- Verify before claiming done: build and run the relevant tests, or say what was not run.`,
    `- Write your result (what changed, what was verified, what was not) to ${path.join(dir, "RESULT.md")}.`,
    ``,
  ].join("\n"), "utf8");
  transition(runId, "REVIEW", {}, { brainRoot });
  const gate = reviewGate(goal);
  if (!gate.ok) {
    const r = transition(runId, "NEEDS_INTERVENTION", { reason: gate.reason, detail: gate.detail }, { brainRoot });
    return { run: r, route, personaId, briefPath, ready: false };
  }
  return { run: foldAll(brainRoot).get(runId), route, personaId, briefPath, ready: true };
}

export function appendGuidance(runId, text, { brainRoot = DEFAULT_BRAIN_ROOT } = {}) {
  const briefPath = path.join(runDir(brainRoot, runId), "BRIEF.md");
  let cur = "";
  try { cur = fs.readFileSync(briefPath, "utf8"); } catch {}
  const head = cur.includes("## Owner guidance") ? "" : "\n## Owner guidance\n";
  fs.appendFileSync(briefPath, `${head}${String(text ?? "").slice(0, 2000)}\n`, "utf8");
  appendLine(missionsPath(brainRoot), { ts: new Date().toISOString(), run_id: runId, type: "meta", from: null, to: null, attempt: null, heal_count: null, agent: null, reason: null, detail: "guidance_added" });
}

// ---- Humanized tail + empirical ETA -----------------------------------------

const ANSI_RE = /\u001b\[[0-9;?]*[A-Za-z]/g;
const NOISE_RE = /codex_core|rmcp|plugins|thread\.started|turn\.started|^===\s*(?:W-|EXITED)|^(?:Project|Port Block|Worktree Branch|Goal):\s|^Reading additional input from stdin|^\s*$/;

function humanEvent(o) {
  if (!o || typeof o !== "object") return [];
  if (o.type === "item.completed" && o.item) {
    const it = o.item;
    if (it.type === "agent_message" && it.text) return [String(it.text)];
    if (it.type === "command_execution" && it.command) return [`$ ${it.command}`];
    if (it.type === "file_change") {
      const paths = (it.changes || []).map((c) => c.path).filter(Boolean).join(", ");
      return [`edit ${paths}`.trim()];
    }
    return [];
  }
  if (o.type === "assistant" && Array.isArray(o.message?.content)) {
    const out = [];
    for (const c of o.message.content) {
      if (c.type === "text" && c.text) out.push(String(c.text));
      else if (c.type === "tool_use") out.push(`${c.name} ${c.input?.file_path || c.input?.command || c.input?.pattern || ""}`.trim());
    }
    return out;
  }
  if (o.type === "result" && o.result) return [String(o.result)];
  return [];
}

export function humanizeTail(rawText, max = 8) {
  const out = [];
  for (const raw of String(rawText ?? "").replace(ANSI_RE, "").split(/\r?\n/)) {
    if (NOISE_RE.test(raw)) continue;
    const line = raw.trim();
    let items;
    if (line.startsWith("{")) {
      let o = null;
      try { o = JSON.parse(line); } catch {}
      items = o ? humanEvent(o) : [line];
    } else items = [line];
    for (const t of items) for (const part of String(t).split(/\r?\n/)) if (part.trim()) out.push(redact(part.trimEnd()).slice(0, 200));
  }
  return out.slice(-max);
}

// Empirical per-(agent,stage) durations from DONE runs only. Nearest-rank percentiles, ms.
export function stageEtaStats(runs) {
  const samples = {};
  for (const r of runs || []) {
    if (r.stage !== "DONE") continue;
    const h = r.history || [];
    for (let i = 0; i + 1 < h.length; i++) {
      const d = Math.max(0, Date.parse(h[i + 1].ts) - Date.parse(h[i].ts));
      (samples[`${r.agent}|${h[i].stage}`] ||= []).push(d);
    }
  }
  const out = {};
  for (const [k, arr] of Object.entries(samples)) {
    arr.sort((a, b) => a - b);
    out[k] = { n: arr.length, p50: pct(arr, 50), p80: pct(arr, 80) };
  }
  return out;
}

// ---- KPIs ------------------------------------------------------------------

function pct(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

export function computeKpis({ brainRoot = DEFAULT_BRAIN_ROOT, sinceMs = 0 } = {}) {
  const runs = loadRuns({ brainRoot, limit: Infinity }).filter((r) => Date.parse(r.createdAt) >= sinceMs);
  const done = runs.filter((r) => r.stage === "DONE");
  const cycles = done.map((r) => Date.parse(r.history[r.history.length - 1].ts) - Date.parse(r.createdAt)).sort((a, b) => a - b);
  let total = 0, wait = 0;
  const now = Date.now();
  for (const r of runs) {
    for (let i = 0; i < r.history.length; i++) {
      const s = r.history[i];
      const end = i + 1 < r.history.length ? Date.parse(r.history[i + 1].ts) : TERMINAL.has(s.stage) ? Date.parse(s.ts) : now;
      const d = Math.max(0, end - Date.parse(s.ts));
      if (s.stage === "QUEUED") continue;
      total += d;
      if (s.stage === "NEEDS_INTERVENTION") wait += d;
    }
  }
  const burn = {};
  let saves = 0;
  for (const row of readLines(activityPath(brainRoot))) {
    if (row.category !== "control-plane" || Date.parse(row.ts) < sinceMs) continue;
    if (row.action === "phase_event" && row.tokens) burn[row.agent || "unknown"] = (burn[row.agent || "unknown"] || 0) + row.tokens;
    if (row.action === "heal_event" && row.status === "ok") saves++;
  }
  return {
    cycleTime: { p50: pct(cycles, 50), p95: pct(cycles, 95), n: cycles.length },
    humanWaitShare: total > 0 ? Math.round((wait / total) * 1000) / 10 : null,
    firstPassVerifyRate: done.length ? Math.round((done.filter((r) => r.rework_count === 0).length / done.length) * 1000) / 10 : null,
    tokenBurnByAgent: burn,
    selfHealSaves: saves,
  };
}

function readJson(p, fb) {
  try { return JSON.parse(fs.readFileSync(p, "utf8").replace(/^﻿/, "")); } catch { return fb; }
}
