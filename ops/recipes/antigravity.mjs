/** Antigravity: https://antigravity.google/docs/hooks. It has no approval event, so approvals are never claimed. */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { lines } from "./codex.mjs";

export const agent = "antigravity", prefix = "AG", label = "Antigravity";
export const hookFile = (home) => path.join(home, ".gemini", "config", "hooks.json");
export const mcpFile = (home) => path.join(home, ".gemini", "config", "mcp_config.json");
export const afterInstall = "Restart Antigravity. It has no approval event, so that field stays empty.";
export const reads = "your request, commands and their results, file paths (not the model's thinking or replies)";
const NAME = "mizan-work-log";

export const addHooks = (cfg, command) => {
  const h = { type: "command", command, timeout: 10 };
  cfg[NAME] = { PreInvocation: [h], PostToolUse: [{ matcher: "write_file|edit_file|run_command", hooks: [h] }], Stop: [h] };
};
export const dropHooks = (cfg) => { delete cfg[NAME]; };
export const reply = (raw) => (raw.hookEventName === "Stop" ? '{"decision":""}' : "{}");

const exitOf = (text) => { const m = String(text ?? "").match(/exit(?:ed with)? code:?\s*(-?\d+)/i); return m ? m[1] === "0" : null; };
const plain = (v) => { try { const x = JSON.parse(v); return typeof x === "string" ? x : v; } catch { return v; } }; // the short log quotes its arguments twice
const tool = (name, args = {}, text, failed) =>
  name === "run_command" ? { tool_name: "Bash", tool_input: { command: plain(args.CommandLine) }, output: text, ok: exitOf(text) }
  : /^(write|edit)_file$/.test(name) && !failed ? { tool_name: "Edit", files: [plain(args.Path)] } : null;

export function normalize(raw) {
  const ev = raw.hookEventName, sub = raw.rootConversationId && raw.rootConversationId !== raw.conversationId;
  const base = { session_id: raw.rootConversationId || raw.conversationId, cwd: raw.workspacePaths?.[0] || raw.cwd,
    prompt_id: crypto.createHash("sha256").update(String(raw.lastUserInput)).digest("hex"), ...(sub && { agent_id: raw.conversationId }) };
  if (ev === "PreInvocation") return sub ? null : { ...base, hook_event_name: "UserPromptSubmit", prompt: raw.lastUserInput, ref: `t:${raw.initialNumSteps - 1}`, once: raw.invocationNum !== 0 };
  if (ev === "Stop") return sub ? null : { ...base, hook_event_name: "Stop", background_tasks: raw.fullyIdle === false ? [1] : [] };
  const t = ev === "PostToolUse" && tool(raw.toolCall?.name, raw.toolCall?.args, `${raw.result ?? ""}\n${raw.error ?? ""}`, raw.error);
  return t ? { ...base, ...t, hook_event_name: "PostToolUse", ref: `s:${sub ? raw.conversationId.slice(0, 8) : ""}${raw.stepIdx}` } : null;
}

function* logs(brain, since) {
  let ids; try { ids = fs.readdirSync(brain); } catch { return; }
  for (const id of ids) {
    const file = path.join(brain, id, ".system_generated", "logs", "transcript_full.jsonl");
    if (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs >= since) yield [id, file];
  }
}

export function* readLog(home, since) {
  for (const app of ["antigravity-cli", "antigravity"]) for (const [id, file] of logs(path.join(home, ".gemini", app, "brain"), since)) {
    const rows = [...lines(file)], at = new Map(rows.map((r) => [r.step_index, r]));
    let prompt_id = "";
    for (const r of rows) {
      const base = { session_id: id, ts: new Date(r.created_at).toISOString() };
      if (r.type === "USER_INPUT") {
        const text = String(r.content ?? ""), prompt = (text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/)?.[1] ?? text);
        prompt_id = crypto.createHash("sha256").update(prompt).digest("hex");
        yield { ...base, prompt_id, hook_event_name: "UserPromptSubmit", prompt, ref: `t:${r.step_index}` };
      }
      if (r.type !== "PLANNER_RESPONSE") continue;
      if (!r.tool_calls?.length && r.status === "DONE") yield { ...base, prompt_id, hook_event_name: "Stop", ref: `e:${r.step_index}` };
      for (const [i, c] of (r.tool_calls || []).entries()) {
        const res = at.get(r.step_index + 1 + i);
        if (!res || res.status !== "DONE") continue; // refused, cancelled or still running
        const t = tool(c.name, c.args, res.content, res.error);
        if (t) yield { ...base, ...t, ts: new Date(res.created_at).toISOString(), prompt_id, hook_event_name: "PostToolUse", ref: `s:${res.step_index}` };
      }
    }
  }
}
