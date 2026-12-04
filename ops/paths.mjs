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
