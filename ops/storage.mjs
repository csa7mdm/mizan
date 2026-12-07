#!/usr/bin/env node
/**
 * Mizan Core: Optional Local Storage CLI Bridge (`ops/storage.mjs`)
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Resolves `mizan-storage.exe` via:
 *   1. MIZAN_STORAGE_EXE env var
 *   2. ops/plugins.json -> "mizan-storage".exe
 *   3. <workspace>/mizan-storage/target/release/mizan-storage.exe
 *
 * Automatically passes `--projects-file <brainRoot>/active-projects.md` so active
 * Mizan workspaces are protected by default during audit and plan runs.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultBrainRoot, readRegistry, resolveWorkspaceRoot } from "./paths.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function resolveStorageExe({ brainRoot = defaultBrainRoot() } = {}) {
  const candidates = [];
  if (process.env.MIZAN_STORAGE_EXE) candidates.push(path.resolve(process.env.MIZAN_STORAGE_EXE));
  const reg = readRegistry(brainRoot);
  if (reg?.["mizan-storage"]?.exe) candidates.push(path.resolve(reg["mizan-storage"].exe));
  const ws = resolveWorkspaceRoot({ brainRoot });
  candidates.push(path.join(ws, "mizan-storage", "target", "release", process.platform === "win32" ? "mizan-storage.exe" : "mizan-storage"));
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const brainRoot = defaultBrainRoot();
  const argv = process.argv.slice(2);
  const sub = argv[0] || "help";
  const exe = resolveStorageExe({ brainRoot });

  if (sub === "status") {
    console.log(
      JSON.stringify(
        {
          ok: Boolean(exe),
          installed: Boolean(exe),
          exe,
          hint: exe ? "Ready: run `mizan storage audit <path>` or `mizan storage plan <path>`" : "Build with `cargo build --release` in <workspace>/mizan-storage and register in ops/plugins.json",
        },
        null,
        2
      )
    );
    process.exit(0);
  }

  if (sub === "help" || sub === "--help" || sub === "-h") {
    console.log(
      "Mizan Storage (Zero-Token Local Rust Auditor & Planner)\n" +
        "Usage:\n" +
        "  mizan storage status\n" +
        "  mizan storage audit <path> [--json] [--top 15] [--duplicates] [--hash-budget-mb 256]\n" +
        "  mizan storage plan  <path> [--json] [--out <manifest.json>]"
    );
    process.exit(0);
  }

  if (!exe) {
    console.error("[mizan storage] mizan-storage executable not found. Build it with `cargo build --release` in <workspace>/mizan-storage and register `mizan-storage.exe` in ops/plugins.json.");
    process.exit(1);
  }

  const forwardArgs = [...argv];
  const hasProjectsFlag = forwardArgs.includes("--projects-file");
  const activeProjects = path.join(brainRoot, "active-projects.md");
  if ((sub === "audit" || sub === "plan") && !hasProjectsFlag && fs.existsSync(activeProjects)) {
    forwardArgs.push("--projects-file", activeProjects);
  }

  const res = spawnSync(exe, forwardArgs, { stdio: "inherit", windowsHide: true });
  process.exit(res.status ?? 1);
}
