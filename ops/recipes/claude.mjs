/** Claude Code: https://code.claude.com/docs/en/hooks. Its events already have the shape the work log expects. */
import path from "node:path";

export const agent = "claude-code", prefix = "CC", label = "Claude Code", hasLog = false;
export const hookFile = (home) => path.join(home, ".claude", "settings.json");
export const afterInstall = "New Claude Code sessions are recorded. Open ones start after a restart.";
export const reads = "your request, commands and their results, file paths, approval questions (not the model's thinking or replies)";
const TOOLS = "Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit";

/** The full Mizan setup records through session-hook.mjs; a second hook would count the work twice. */
export const alreadyRecording = (cfg) => /session-hook\.mjs/.test(JSON.stringify(cfg.hooks || {}));
export const addHooks = (cfg, command) => {
  cfg.hooks ??= {};
  for (const [ev, matcher] of [["UserPromptSubmit"], ["PostToolUse", TOOLS], ["PostToolUseFailure", TOOLS], ["PermissionRequest", TOOLS], ["Stop"], ["StopFailure"]])
    (cfg.hooks[ev] ??= []).push({ ...(matcher && { matcher }), hooks: [{ type: "command", command, timeout: 10 }] });
};
export { dropHooks } from "./codex.mjs";
export const reply = () => ""; // anything printed would enter the conversation
export const normalize = (raw) => raw;
export function* readLog() {}
