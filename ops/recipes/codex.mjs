/** Codex: https://learn.chatgpt.com/docs/hooks.md. Hook events, plus its own session log as the fallback. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const agent = "codex", prefix = "CX", label = "Codex";
export const hookFile = (home) => path.join(home, ".codex", "hooks.json");
export const afterInstall = "Codex runs a new hook only after you trust it: in the app open Settings > Hooks; in the terminal run codex, then type /hooks. Approve the Mizan lines. (/hooks does not work inside an app chat.)";
export const reads = "your request, commands and their results, file paths (not Codex's thinking or replies)";

// Appended after existing entries: Codex remembers trust by position, so nothing already trusted moves.
export const addHooks = (cfg, command) => {
  const hooks = (cfg.hooks ??= {}), h = { type: "command", command, timeout: 10 };
  for (const [event, matcher] of [["UserPromptSubmit"], ["PermissionRequest", "*"], ["PostToolUse", "Bash|apply_patch"], ["Stop"]])
    (hooks[event] ??= []).push({ ...(matcher && { matcher }), hooks: [h] });
};
export const dropHooks = (cfg, mine) => {
  for (const [event, groups] of Object.entries(cfg.hooks || {})) {
    const left = groups.map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !mine(h)) })).filter((g, i) => g.hooks.length || !(groups[i].hooks || []).length);
    if (left.length) cfg.hooks[event] = left; else delete cfg.hooks[event];
  }
};

// Plain text here would be added to the conversation, so only Stop, which demands JSON, gets an answer.
export const reply = (raw) => (raw.hook_event_name === "Stop" ? "{}" : "");

const patchFiles = (patch, cwd) => [...String(patch ?? "").matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\s*$/gm)]
  .map((m) => (cwd && !path.isAbsolute(m[1]) ? path.join(cwd, m[1]) : m[1]));
const exitOf = (text) => { const m = String(text).match(/exit(?:ed with)?[ _]code["']?:?\s*(-?\d+)/i); return m ? m[1] === "0" : null; };

export function normalize(raw) {
  const p = { ...raw, prompt_id: raw.turn_id, ref: raw.tool_use_id };
  if (raw.hook_event_name === "UserPromptSubmit") p.ref = `t:${raw.turn_id}`;
  if (raw.hook_event_name === "Stop") p.ref = `e:${raw.turn_id}`;
  if (raw.hook_event_name === "PostToolUse") {
    const res = raw.tool_response, out = typeof res === "string" ? res : JSON.stringify(res ?? "");
    p.output = typeof res === "string" ? res : String(res?.output ?? res?.stdout ?? out);
    p.ok = typeof res?.exit_code === "number" ? res.exit_code === 0 : exitOf(out.slice(0, 400));
  }
  if (raw.tool_name === "apply_patch") { p.files = patchFiles(raw.tool_input?.command, raw.cwd); if (p.ok === false) p.files = []; }
  return p;
}

const OWN_REVIEW = /review/; // guardian_review turns are Codex checking itself; people start theirs from composer, exec, remote_ios...
const local = (p) => (String(p).startsWith("file:") ? fileURLToPath(p) : p);
export function* readLog(home, since) {
  const root = path.join(home, ".codex", "sessions");
  for (const file of newer(root, since, /^rollout-.*\.jsonl$/)) {
    let meta = {}; const turns = new Map();
    for (const o of lines(file)) {
      const p = o.payload || {}, it = p.item, ts = o.timestamp;
      if (o.type === "session_meta") { meta = p; continue; }
      if (p.type === "task_started") turns.set(p.turn_id, p.turn_attribution?.turn_trigger || "");
      const base = { session_id: meta.session_id || meta.id, prompt_id: p.turn_id, cwd: meta.cwd, ts };
      if (!base.session_id || OWN_REVIEW.test(turns.get(p.turn_id) ?? "")) continue;
      if (p.type === "task_complete") yield { ...base, hook_event_name: "Stop", ref: `e:${p.turn_id}` };
      if (p.type !== "item_completed" || !it) continue;
      if (it.type === "UserMessage") yield { ...base, hook_event_name: "UserPromptSubmit", ref: `t:${p.turn_id}`, prompt: (it.content || []).map((c) => c.text || "").join(" ") };
      if (it.type === "CommandExecution") yield { ...base, hook_event_name: "PostToolUse", ref: it.id, cwd: local(it.cwd || meta.cwd), tool_name: "Bash", tool_input: { command: [it.command].flat().at(-1) },
        ok: typeof it.exit_code === "number" ? it.exit_code === 0 : null, output: it.aggregated_output };
      if (it.type === "FileChange" && it.status !== "failed") yield { ...base, hook_event_name: "PostToolUse", ref: it.id, tool_name: "apply_patch", files: Array.isArray(it.changes) ? it.changes.map((c) => c.path) : Object.keys(it.changes || {}) };
    }
  }
}

export function* newer(dir, since, name, depth = 6) {
  let items; try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const d of items) {
    const f = path.join(dir, d.name);
    if (d.isDirectory()) { if (depth) yield* newer(f, since, name, depth - 1); }
    else if (name.test(d.name) && fs.statSync(f).mtimeMs >= since) yield f;
  }
}
export function* lines(file) {
  for (const l of fs.readFileSync(file, "utf8").split("\n")) { if (!l) continue; let o; try { o = JSON.parse(l); } catch { continue; } if (o) yield o; }
}
