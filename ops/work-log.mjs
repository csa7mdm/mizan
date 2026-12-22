/**
 * Mizan work log (`ops/work-log.mjs`): one line per task, edit, check, approval and turn end, taken from the
 * agent's own hook events, so nobody has to remember to write it. Every line carries session, task, agent, owner.
 *
 * Limits: files changed by a shell command are not seen, only the editing tools. When a command hides its
 * exit code (`npm test | tail`) the result is read from the counts it printed (`by: "output"`), else "unknown". "ran" means the tool ran after approval was
 * asked; the hook is not told who approved it.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";

const EDIT = /^(Edit|MultiEdit|Write|NotebookEdit|apply_patch)$/;
const SHELL = /^(Bash|PowerShell)$/;
const RUNNER = /^(?:(?:npx|bunx|pnpm exec|uv run|poetry run|python3? -m)\s+(?:-\S+\s+)*)?(?:node\s+(?:-\S+\s+)*--test\b|node\s+\S*(?:selftest|\.test|\.spec)\S*|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|build|lint|typecheck|type-check|check|verify)\b|dotnet\s+(?:test|build)\b|cargo\s+(?:test|build|check|clippy)\b|go\s+(?:test|vet|build)\b|(?:pytest|vitest|jest|mocha|tsc|eslint|ruff|mypy|unittest|playwright\s+test)\b)/;

export function redact(s, max = 160) {
  let text = (s && typeof s === "object" ? JSON.stringify(s) ?? "" : String(s ?? "")).replace(/\s+/g, " ").trim();
  // Only the start is kept, so only the start is searched: these patterns are slow on very long words. Cut between words, never inside a key.
  const limit = Math.max(max, 4000);
  if (text.length > limit) { const space = text.lastIndexOf(" ", limit); text = text.slice(0, space > 0 ? space : limit); }
  return text
    .replace(/\b(authorization|bearer|basic)[:\s]+\S+(\s+\S{12,})?/gi, "$1 [hidden]")
    .replace(/([\w-]*(?:password|passwd|secret|token|api[_-]?key|pwd)[\w-]*["']?\s*[=: ]\s*)("[^"]*"|'[^']*'|\S+)/gi, "$1[hidden]")
    .replace(/:\/\/[^\s/@]+@/g, "://[hidden]@")
    .replace(/\b(?:sk|pk|rk|ghp|gho|ghs|github_pat|xox[a-z]|sbp|AIza|AKIA|eyJ)[\w.-]{12,}/g, "[hidden]")
    .replace(/\b(?=[\w+=-]*\d)(?=[\w+=-]*[A-Za-z])[\w+=-]{32,}/g, "[hidden]")
    .slice(0, max);
}

/** The verdict a test runner printed, or null. Any reported failure wins. */
export function countsIn(output) {
  const text = String(output ?? "").replace(/\x1b\[[\d;]*m/g, "");
  const sum = (...res) => res.flatMap((re) => [...text.matchAll(re)]).map((m) => +m[1]);
  const fails = sum(/\bfail(?:ed|ures?)?\s*[:=]?\s+(\d+)\b/gi, /\b(\d+)\s+(?:failed|failing|failures?)\b/gi);
  const passes = sum(/\bpass(?:ed)?\s*[:=]?\s+(\d+)\b/gi, /\b(\d+)\s+(?:passed|passing)\b/gi);
  if (fails.some((n) => n > 0)) return "failed";
  return passes.some((n) => n > 0) ? "passed" : null;
}

/** What a shell command proves: null when it runs no check. `ok` is whether the command itself succeeded. */
export function checkOf(command, ok, { interrupted = false, background = false, exited = true, output = "" } = {}) {
  const quoted = [];
  const bare = String(command ?? "").replace(/<<-?\s*(['"]?)(\w+)\1[\s\S]*?^\s*\2\s*$/gm, " ").replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (q) => `\u0001${quoted.push(q) - 1}\u0001`)
    .replace(/\d*>&\d|&>>?/g, " ");
  const parts = bare.split(/(&&|\|\||[;|\n&])/).map((x) => x.trim());
  const cmds = parts.filter((_, i) => i % 2 === 0).map((c) => c.replace(/^(?:\w+=\S*\s+|timeout\s+\S+\s+|time\s+|&\s*)+/, ""));
  const seps = parts.filter((_, i) => i % 2 === 1);
  const at = cmds.findLastIndex((c) => RUNNER.test(c));
  if (at < 0) return null;
  const after = seps.slice(at).filter((s, i) => s !== "" || cmds[at + 1 + i]);
  let result = "unknown";
  if (background) result = "started";
  else if (interrupted || ok === null) result = "unknown"; // null: the agent did not say how the command ended
  // Success reaches us only through &&; a failure is this check's only if nothing else could have failed the command.
  else if (ok) result = after.every((s) => s === "&&") ? "passed" : "unknown";
  else {
    let i = at, sure = exited && cmds.slice(at + 1).every((c) => !c) && !after.includes("&");
    while (sure && i > 0 && seps[i - 1] === "&&") sure = /^(cd|pushd|export|set)\b/.test(cmds[--i]);
    result = sure ? "failed" : "unknown";
  }
  let by = "exit";
  if (result === "unknown" && !interrupted) { const seen = countsIn(output); if (seen) { result = seen; by = "output"; } }
  return { command: redact(cmds[at].replace(/\u0001(\d+)\u0001/g, (_, i) => quoted[i]), 120), result, ...(/passed|failed/.test(result) ? { by } : {}) };
}

const sha = (x) => crypto.createHash("sha256").update(x).digest("hex").slice(0, 12);
const askKey = (p) => sha(JSON.stringify([p.tool_name, { ...p.tool_input, description: undefined }]));

/** What a model says it did (`mizan_report`). Owner, agent and time come from the server, never from the model. */
export function reportRow(a, { agent, session, now = new Date().toISOString(), owner = process.env.MIZAN_OWNER || os.userInfo().username }) {
  const pick = (v, of) => (of.includes(v) ? v : undefined);
  return { ts: now, agent, owner, session, task: "", project: redact(a.project, 80), via: "report", action: "report", request: redact(a.task),
    state: pick(a.status, ["done", "failed", "blocked"]) || "unknown", files: (Array.isArray(a.files) ? a.files : []).slice(0, 50).map((f) => redact(f, 200)),
    ...(a.check && { check: { command: redact(a.check.command, 120), result: pick(a.check.result, ["passed", "failed", "not run"]) || "unknown" } }),
    ...(a.approval && { approval: redact(a.approval, 120) }) };
}

// Codex ids start with the time, so sessions opened together share their first 12 characters; their end is random.
const shortId = (id) => { const s = String(id || "").replace(/[^\w-]/g, ""); return /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/i.test(s) ? s.slice(-12) : s.slice(0, 12); };

/** The line for one hook event, or null when there is nothing worth keeping. `wasAsked(key)` finds an open approval. */
export function workRow(p, { project = "", now = new Date().toISOString(), owner = process.env.MIZAN_OWNER || os.userInfo().username, agent = process.env.MIZAN_AGENT || "claude-code", prefix = "CC", wasAsked = () => false } = {}) {
  const id = shortId(p.session_id);
  if (!id) return null;
  const ev = p.hook_event_name, input = p.tool_input || {}, res = p.tool_response || {};
  const base = { ts: now, agent: p.agent_id ? `${agent}/${p.agent_type || "subagent"}` : agent, owner, session: `${prefix}-${id}`, task: shortId(p.prompt_id), project, via: p.via || "hook", ref: p.ref ?? p.tool_use_id };
  const files = p.files || [input.file_path || input.notebook_path].filter(Boolean), file = files[0];
  if (ev === "UserPromptSubmit") {
    if (p.source === "system" || p.source === "poll_event" || /^\s*(<|\[SYSTEM)/.test(p.prompt || "")) return null;
    return { ...base, action: "task", title: redact(p.session_title, 100), request: redact(p.prompt), source: p.source || "user" };
  }
  if (ev === "PermissionRequest") {
    if (p.tool_name === "AskUserQuestion") return null;
    return { ...base, action: "approval", approval: "asked", key: askKey(p), tool: p.tool_name, what: redact(file || input.command || "") };
  }
  if (ev === "Stop") return { ...base, action: "turn_end", background: (p.background_tasks || []).length };
  if (ev === "StopFailure") return { ...base, action: "turn_failed", reason: redact(p.error || p.message) };
  if (ev !== "PostToolUse" && ev !== "PostToolUseFailure") return null;

  const ran = ev === "PostToolUse", ok = p.ok === undefined ? ran : p.ok, row = { ...base, action: "" };
  if (ran && EDIT.test(p.tool_name) && file) Object.assign(row, { action: "edit", files: files.map((f) => String(f).replace(/\\/g, "/")) });
  else if (SHELL.test(p.tool_name)) {
    const check = checkOf(input.command, ok, { interrupted: res.interrupted || p.is_interrupt, background: Boolean(res.backgroundTaskId || input.run_in_background), output: p.output ?? `${res.stdout ?? ""}\n${res.stderr ?? ""}\n${p.error ?? ""}`, exited: p.ok === false || /exit(ed with)? code/i.test(p.error || "") });
    if (check) Object.assign(row, { action: "check", check });
  }
  if (ran) { const key = askKey(p); if (wasAsked(key, base.session)) { row.action ||= "approval"; Object.assign(row, { approval: "ran", key, tool: p.tool_name }); } }
  return row.action ? row : null;
}

const parse = (l) => { try { return JSON.parse(l); } catch { return null; } };
function tail(file, bytes = 256 * 1024) {
  let fd; try { fd = fs.openSync(file, "r"); } catch { return ""; }
  try {
    const size = fs.fstatSync(fd).size, len = Math.min(size, bytes), buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString("utf8");
  } finally { fs.closeSync(fd); }
}

export function recordWork(file, payload, opts = {}) {
  // ponytail: looks for the question in the last 256 KB; an approval answered later than that stays "asked".
  const wasAsked = (key, session) => {
    const last = tail(file).split("\n").filter((l) => l.includes(key)).map(parse).filter((r) => r?.session === session).at(-1);
    return last?.approval === "asked";
  };
  const row = workRow(payload, { wasAsked, ...opts });
  // Antigravity repeats the request at every model call; keep the first.
  if (row && payload.once && tail(file).split("\n").map(parse).some((r) => r?.action === "task" && r.session === row.session && r.task === row.task)) return null;
  if (row) fs.appendFileSync(file, JSON.stringify(row) + "\n", "utf8");
  return row;
}

/** One summary per session, newest first. Rows may arrive in any order. */
export function summarize(rows) {
  const by = new Map();
  for (const r of rows.filter((x) => x?.session && x.action && x.via !== "report").sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0))) {
    let s = by.get(r.session);
    if (!s) by.set(r.session, (s = { session: r.session, project: "", owner: r.owner, agents: new Set(), title: "", request: "", tasks: 0, files: new Set(), check: "none", asks: new Map(), state: "open", at: "" }));
    s.from ??= r.ts; s.at = r.ts; s.project = r.project || s.project; s.agents.add(r.agent);
    if (r.action === "task") { s.tasks++; s.title = r.title || s.title; s.request = r.request; s.state = "working"; }
    if (r.action === "turn_end") s.state = r.background ? "background work running" : "turn finished";
    if (r.action === "turn_failed") s.state = "turn failed";
    if (r.action === "edit") { for (const f of r.files) s.files.add(f); if (s.check === "passed") s.check = "edited after it passed"; }
    if (r.action === "check") s.check = r.check.result;
    if (r.approval === "asked") s.asks.set(r.key, `${r.tool}: ${r.what}`);
    if (r.approval === "ran") s.asks.delete(r.key);
  }
  // A report is the model's word. It joins a session only when exactly one fits, and never changes what Mizan saw.
  for (const r of rows.filter((x) => x?.via === "report")) {
    const fits = [...by.values()].filter((s) => !s.reportOnly && [...s.agents].some((a) => a.split("/")[0] === r.agent) && s.project.toLowerCase() === (r.project || "").toLowerCase() && s.from <= r.ts && Date.parse(r.ts) - Date.parse(s.at) < 3600e3);
    const claim = { state: r.state, summary: r.request, check: r.check?.result || "none", approval: r.approval || "", files: r.files || [] };
    if (fits.length === 1) fits[0].report = { ...claim, proof: r.check?.result !== "passed" ? "" : fits[0].check === "passed" ? "check seen" : "no evidence for the claimed check" };
    else by.set(`${r.session}/${r.ts}`, { session: r.session, project: r.project, owner: r.owner, agents: new Set([r.agent]), title: "", request: r.request, tasks: 0, files: new Set(), check: "none", asks: new Map(), state: "reported only", at: r.ts, reportOnly: true,
      report: { ...claim, proof: "no matching session, nothing seen" } });
  }
  return [...by.values()].sort((a, b) => (a.at < b.at ? 1 : -1))
    .map((s) => ({ ...s, agents: [...s.agents], files: [...s.files], asks: [...s.asks.values()] }));
}

const NAMES = { "claude-code": "Claude Code", codex: "Codex", antigravity: "Antigravity", cursor: "Cursor", opencode: "OpenCode" };
const cut = (s, n) => { const t = String(s).replace(/(?<=\S)\s*[\r\n]\s*/g, " ").trimEnd(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
/** Why a session needs a look, or "". */
function concern(s) {
  if (s.asks.length) return `${s.asks.length} asked for approval and did not run: ${s.asks[0]}`;
  if (s.state === "turn failed") return "the last turn failed";
  if (s.check === "failed") return "the last check failed";
  if (s.check === "edited after it passed") return "files changed after the check passed";
  return s.report?.proof?.startsWith("no evidence") ? "it says the check passed, but no check was seen" : "";
}
/** The readable view: what needs a look first, then each project with its newest work on top. Times are local. */
export function formatWork(sessions, { limit = 15, all = false, project = "", width = 100, now = Date.now(), tmp = os.tmpdir() } = {}) {
  const temp = `${tmp.replace(/\\/g, "/").toLowerCase()}/`, inTemp = (f) => f.toLowerCase().startsWith(temp);
  // A project whose files all sit in the system's temporary folder is a trial, not work.
  const trials = new Set(sessions.filter((s) => s.files.length && s.files.every(inTemp)).map((s) => s.project));
  for (const s of sessions) if (s.files.some((f) => !inTemp(f))) trials.delete(s.project);
  const empty = (s) => !s.title && !s.request && !s.files.length && s.check === "none" && !s.report;
  let list = sessions.filter((s) => !project || s.project.toLowerCase() === project.toLowerCase());
  const hidden = all ? 0 : list.length - (list = list.filter((s) => !empty(s) && (project || !trials.has(s.project)))).length;
  const more = Math.max(0, list.length - limit); list = list.slice(0, limit);

  const day = (t) => new Date(t).toDateString(), clock = (t) => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const when = (t) => (day(t) === day(now) ? clock(t) : `${new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${clock(t)}`);
  const who = (s) => { const main = [...new Set(s.agents.map((a) => a.split("/")[0]))], subs = s.agents.filter((a) => a.includes("/")).length; return main.map((a) => NAMES[a] || a).join(", ") + (subs ? ` +${subs} sub` : ""); };
  const state = (s) => (s.state === "working" || s.state === "open" ? (now - Date.parse(s.at) > 30 * 60e3 ? "stopped, no finish seen" : "working now") : s.state === "turn finished" ? "finished" : s.state);
  const name = (s) => s.project || "(project not known)";
  const out = [], look = list.filter(concern);
  if (look.length) out.push("NEEDS A LOOK", ...look.map((s) => cut(`  ! ${name(s)}, ${who(s)}, ${when(s.at)}: ${concern(s)}`, width)), "");
  for (const p of new Set(list.map(name))) {
    out.push(p);
    for (const s of list.filter((x) => name(x) === p)) {
      out.push(cut(`  ${when(s.at).padEnd(13)} ${who(s).padEnd(18)} ${state(s)}`, width), `      ${cut(s.title || s.request || "(no request recorded)", width - 6)}`);
      const facts = [s.files.length && `${s.files.length} file${s.files.length > 1 ? "s" : ""} changed`, s.check !== "none" && `check: ${s.check}`, s.report && `it says: ${s.report.state}`].filter(Boolean);
      if (facts.length) out.push(`      ${facts.join("  |  ")}`);
    }
    out.push("");
  }
  if (!list.length) out.push("Nothing recorded yet.", "");
  const notes = [hidden && `${hidden} empty or temporary-folder session${hidden > 1 ? "s" : ""} hidden (--all)`, more && `${more} older (--limit ${limit + more})`].filter(Boolean);
  if (notes.length) out.push(notes.join(", "));
  return out.join("\n").trimEnd();
}
