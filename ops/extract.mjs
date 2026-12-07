#!/usr/bin/env node
/**
 * Mizan Core: Optional Local LangExtract CLI Bridge (`ops/extract.mjs`)
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Resolves `langextract-core.exe` via:
 *   1. MIZAN_LANGEXTRACT_EXE env var
 *   2. ops/plugins.json -> "langextract-core".exe (respecting enabled !== false)
 *   3. <workspace>/langextract-core/target/release/langextract-core.exe
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultBrainRoot, readRegistry, resolveWorkspaceRoot } from "./paths.mjs";

export function resolveExtractExe({ brainRoot = defaultBrainRoot() } = {}) {
  const candidates = [];
  if (process.env.MIZAN_LANGEXTRACT_EXE) {
    candidates.push(path.resolve(process.env.MIZAN_LANGEXTRACT_EXE));
  }
  const reg = readRegistry(brainRoot);
  const entry = reg?.["langextract-core"];
  if (entry && entry.enabled === false) {
    return null;
  }
  if (entry?.exe) {
    candidates.push(path.resolve(entry.exe));
  }
  const ws = resolveWorkspaceRoot({ brainRoot });
  candidates.push(
    path.join(
      ws,
      "langextract-core",
      "target",
      "release",
      process.platform === "win32" ? "langextract-core.exe" : "langextract-core"
    )
  );
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const brainRoot = defaultBrainRoot();
  const argv = process.argv.slice(2);
  const sub = argv[0] || "help";
  const exe = resolveExtractExe({ brainRoot });

  if (sub === "status") {
    console.log(
      JSON.stringify(
        {
          plugin: "langextract-core",
          available: Boolean(exe),
          exe,
          fallback: "python-local",
        },
        null,
        2
      )
    );
    process.exit(0);
  }

  if (sub === "help" || sub === "--help" || sub === "-h") {
    console.log(
      "Usage: mizan extract <status|clean|chunk|align> [options]\n\n" +
        "Examples:\n" +
        "  mizan extract status\n" +
        "  mizan extract clean --input log.txt\n" +
        "  mizan extract chunk --input doc.txt --max-chars 4000 --overlap 200\n" +
        '  mizan extract align --input doc.txt --snippets \'["Aspirin 100mg"]\' --fuzzy-threshold 0.80\n'
    );
    process.exit(0);
  }

  if (!exe) {
    console.error(
      "[mizan extract] langextract-core binary is unavailable or disabled in ops/plugins.json (fallback: python-local / pip install langextract-core)."
    );
    process.exit(1);
  }

  const res = spawnSync(exe, argv, { stdio: "inherit" });
  process.exit(res.status ?? 1);
}
