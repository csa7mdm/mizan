#!/usr/bin/env node
/** `node ops/work-hook.mjs <tool> [data folder]`: record one hook event from another agent. Observes only; never blocks, always exits 0. */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ops = path.dirname(fileURLToPath(import.meta.url)), tool = process.argv[2];
const dir = process.argv[3] || process.env.MIZAN_LOG_DIR || (process.env.BRAIN_ROOT ? path.join(process.env.BRAIN_ROOT, "ops") : ops);
try {
  if (!/^(claude|codex|antigravity)$/.test(tool)) throw 0;
  const recipe = await import(`./recipes/${tool}.mjs`);
  let text = ""; for await (const c of process.stdin) text += c;
  const raw = JSON.parse(text.replace(/^\uFEFF/, "")), payload = recipe.normalize(raw);
  try {
    const { recordWork } = await import("./work-log.mjs"), { resolveProjectName } = await import("./session-hook.mjs");
    if (payload) recordWork(path.join(dir, "WORK-LOG.jsonl"), payload, { project: resolveProjectName(payload.cwd), agent: recipe.agent, prefix: recipe.prefix });
    if (payload?.hook_event_name === "Stop" && !process.env.MIZAN_LOG_DIR && path.basename(dir) === "ops")
      spawn(process.execPath, [path.join(ops, "agent-log.mjs"), "sync"], { detached: true, stdio: "ignore", windowsHide: true, env: { ...process.env, BRAIN_ROOT: path.dirname(dir) } }).on("error", () => {}).unref();
  } catch {}
  process.stdout.write(recipe.reply(raw));
} catch {}
