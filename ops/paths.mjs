#!/usr/bin/env node
/**
 * Machine-registry path resolver (docs/STANDARD-LAYOUT.md).
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Resolution order:
 *   1. Env var override (if envVar is provided and set)
 *   2. Registry entry <name>.path in <brainRoot>/ops/plugins.json
 *   3. <workspace.path>/<name> (where workspace.path is from MIZAN_WORKSPACE or registry workspace.path)
 *   4. ~/workspace/<name>
 *   5. null (not installed)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function defaultBrainRoot() {
  return process.env.MIZAN_BRAIN_ROOT || process.env.BRAIN_ROOT || path.resolve(__dirname, "..");
}

export function expandHome(p) {
  if (!p || typeof p !== "string") return "";
  const trimmed = p.trim();
  if (!trimmed) return "";
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

/** Read a JSON file that is about to be rewritten. Missing or empty gives {}; anything else that is not an object throws, so it is never overwritten. */
export function readJsonForUpdate(file) {
  let raw = "";
  try { raw = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim(); } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (!raw) return {};
  let data, reason = "it is not a JSON object";
  try { data = JSON.parse(raw); } catch (e) { reason = e.message; }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error(`Mizan cannot read ${file}, so nothing was changed. Fix the file and try again (${reason}).`);
  return data;
}

export function readRegistry(brainRoot = defaultBrainRoot()) {
  const regPath = path.join(brainRoot, "ops", "plugins.json");
  try {
    const raw = fs.readFileSync(regPath, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// Fail-open targets used when a plugin's plugins.json entry is missing entirely.
const PLUGIN_FALLBACKS = { "gemini-cli": "codex", "langextract-core": "python-local" };

/**
 * Removable plugin worker: { use } is the id itself when the plugin is enabled and its exe exists,
 * otherwise its fallback. Ids that are not plugins pass through unchanged. Never throws.
 */
export function resolvePlugin(id, { brainRoot = defaultBrainRoot() } = {}) {
  const entry = readRegistry(brainRoot)[id];
  const fallback = (entry && typeof entry.fallback === "string" && entry.fallback) || PLUGIN_FALLBACKS[id] || null;
  if (!fallback) return { id, isPlugin: false, available: true, exe: null, fallback: null, use: id };
  const exe = expandHome(entry?.exe || "");
  let available = false;
  try { available = Boolean(entry) && entry.enabled !== false && Boolean(exe) && fs.existsSync(exe); } catch {}
  return { id, isPlugin: true, available, exe: available ? exe : null, fallback, use: available ? id : fallback };
}

export function resolveWorkspaceRoot({ brainRoot = defaultBrainRoot() } = {}) {
  const envWs = expandHome(process.env.MIZAN_WORKSPACE || "");
  if (envWs) return path.resolve(envWs);
  const reg = readRegistry(brainRoot);
  const regWs = expandHome(reg?.workspace?.path || "");
  if (regWs) return path.resolve(regWs);
  return path.join(os.homedir(), "workspace");
}

export function resolveComponent(name, { envVar = "", brainRoot = defaultBrainRoot() } = {}) {
  const compName = String(name || "").trim();
  if (!compName) return null;

  const candidates = [];

  if (envVar) {
    const fromEnv = expandHome(process.env[envVar] || "");
    if (fromEnv) candidates.push(path.resolve(fromEnv));
  }

  const reg = readRegistry(brainRoot);
  const fromReg = expandHome(reg?.[compName]?.path || "");
  if (fromReg) candidates.push(path.resolve(fromReg));

  const regWs = expandHome(process.env.MIZAN_WORKSPACE || reg?.workspace?.path || "");
  if (regWs) candidates.push(path.resolve(regWs, compName));

  candidates.push(path.resolve(os.homedir(), "workspace", compName));

  const seen = new Set();
  for (const cand of candidates) {
    const key = process.platform === "win32" ? cand.toLowerCase() : cand;
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      if (fs.existsSync(cand)) return cand;
    } catch {}
  }
  return null;
}
