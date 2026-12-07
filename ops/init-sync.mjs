#!/usr/bin/env node
/**
 * Mizan Core: Repo Init & Idempotent Managed-Block Sync (`ops/init-sync.mjs`)
 * Zero external dependencies (Node 24 built-ins only).
 * Ported from eng-os CLI delta (`init <repo>`, `sync <repo>`).
 *
 * Usage:
 *   node ops/init-sync.mjs init <repo> [--force]
 *   node ops/init-sync.mjs sync <repo>
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { emitMizanEvent } from "./usage-core.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BRAIN_ROOT = process.env.BRAIN_ROOT
  ? path.resolve(process.env.BRAIN_ROOT)
  : path.resolve(__dirname, "..");

export const START = "<!-- MIZAN:START -->";
export const END = "<!-- MIZAN:END -->";

export function applyManaged(existing, body) {
  const block = `${START}\n${String(body || "").trim()}\n${END}`;
  let next;
  if (!existing) {
    next = `${block}\n`;
  } else {
    const startIdx = existing.indexOf(START);
    const endIdx = existing.indexOf(END);
    if (startIdx !== -1 && endIdx > startIdx) {
      next = `${existing.slice(0, startIdx)}${block}${existing.slice(endIdx + END.length)}`;
    } else {
      next = `${existing.replace(/\s*$/, "")}\n\n${block}\n`;
    }
  }
  return next.endsWith("\n") ? next : `${next}\n`;
}

function defaultOpsTemplates(repoName) {
  return {
    "STATE.md": `# ${repoName} - State\n\n- Current phase: initialized\n- Verify command: \`mizan verify --fast\` / \`mizan verify --full\`\n`,
    "CONTROL_BOARD.md": `# ${repoName} - Control Board\n\n| Track | Owner | Status | Verify |\n|---|---|---|---|`,
    "DECISIONS.md": `# ${repoName} - Decisions\n\nAppend-only architectural decisions.\n`,
    "DECISION_QUEUE.md": `# ${repoName} - Decision Queue\n\nLog blocking ambiguities with 2-3 options + 1 recommendation.\n`,
    "LESSONS.md": `# ${repoName} - Repo Lessons\n\nProject-only lessons (cross-project lessons go to Brain \`LESSONS.md\`).\n`,
    "project.json": JSON.stringify(
      {
        schema: "mizan.project.v1",
        name: repoName,
        verifyFast: "mizan verify --fast",
        verifyFull: "mizan verify --full",
        scratchDir: "_scratch",
        archiveDir: "_archive",
      },
      null,
      2
    ) + "\n",
  };
}

function defaultManagedBlock(repoName) {
  return [
    `## Mizan Managed Operating Rules (${repoName})`,
    "- **Scope & Hygiene:** Temporary files live only in `_scratch/`; move suspected unused files to `_archive/` instead of deleting.",
    "- **Shared Library Check:** Read `E:\\workspace\\shared-components\\CATALOG.md` before designing new shared utilities.",
    "- **Verification Gate:** Run `mizan verify --fast` during iteration and `mizan verify --full` before commits. Never claim done without verified output.",
    "- **Visual Output:** Default to Mizan Tier-1 Visual Grammar (1-line KPI Pulse + <=5 col Table-Charts, zero em-dashes, minimal prose).",
    "- **State & Decisions:** Track active status in `ops/STATE.md` and blocking ambiguities in `ops/DECISION_QUEUE.md`.",
  ].join("\n");
}

function ensureGitignore(target) {
  const giPath = path.join(target, ".gitignore");
  const current = fs.existsSync(giPath) ? fs.readFileSync(giPath, "utf8") : "";
  const next = applyManaged(current || null, "_scratch/\n.mizan/");
  if (next !== current) {
    fs.writeFileSync(giPath, next, "utf8");
    return true;
  }
  return false;
}

export function initRepo(targetRepo, { force = false, brainRoot = DEFAULT_BRAIN_ROOT, telemetryPath = null } = {}) {
  const started = Date.now();
  const absRepo = path.resolve(targetRepo || process.cwd());
  if (!fs.existsSync(absRepo)) {
    fs.mkdirSync(absRepo, { recursive: true });
  }
  const repoName = path.basename(absRepo);
  const templates = defaultOpsTemplates(repoName);
  const planned = Object.entries(templates).map(([rel, content]) => ({
    dest: path.join(absRepo, "ops", rel),
    content,
  }));

  if (!force) {
    const conflicts = planned.filter((item) => fs.existsSync(item.dest));
    if (conflicts.length > 0) {
      throw new Error(
        `ops files already exist (re-run with --force to overwrite): ${conflicts.map((c) => path.basename(c.dest)).join(", ")}`
      );
    }
  }

  const created = [];
  const skipped = [];
  for (const item of planned) {
    fs.mkdirSync(path.dirname(item.dest), { recursive: true });
    fs.writeFileSync(item.dest, item.content, "utf8");
    created.push(item.dest);
  }
  for (const dir of ["_scratch", "_archive"]) {
    const keep = path.join(absRepo, dir, ".gitkeep");
    if (!fs.existsSync(keep) || force) {
      fs.mkdirSync(path.dirname(keep), { recursive: true });
      fs.writeFileSync(keep, "", "utf8");
      created.push(keep);
    } else {
      skipped.push(keep);
    }
  }
  const gitignoreUpdated = ensureGitignore(absRepo);

  const outTelemetry = telemetryPath || path.join(brainRoot, "benchmarks", "wave1-telemetry.jsonl");
  emitMizanEvent(
    {
      tool: "mizan-init-sync",
      event: "init",
      latencyMs: Date.now() - started,
      ok: true,
      meta: { repo: repoName, created: created.length, skipped: skipped.length, force },
    },
    outTelemetry
  );

  return { repo: absRepo, created, skipped, gitignoreUpdated };
}

export function syncRepo(targetRepo, { brainRoot = DEFAULT_BRAIN_ROOT, telemetryPath = null } = {}) {
  const started = Date.now();
  const absRepo = path.resolve(targetRepo || process.cwd());
  if (!fs.existsSync(absRepo)) {
    throw new Error(`Target repository does not exist: ${absRepo}`);
  }
  const repoName = path.basename(absRepo);
  const managedBody = defaultManagedBlock(repoName);
  const written = [];

  for (const file of ["AGENTS.md", "CLAUDE.md"]) {
    const dest = path.join(absRepo, file);
    const existing = fs.existsSync(dest) ? fs.readFileSync(dest, "utf8") : null;
    const next = applyManaged(existing, managedBody);
    fs.writeFileSync(dest, next, "utf8");
    written.push(dest);
  }

  const outTelemetry = telemetryPath || path.join(brainRoot, "benchmarks", "wave1-telemetry.jsonl");
  emitMizanEvent(
    {
      tool: "mizan-init-sync",
      event: "sync",
      latencyMs: Date.now() - started,
      ok: true,
      meta: { repo: repoName, files: written.length },
    },
    outTelemetry
  );

  return { repo: absRepo, written };
}

function main() {
  const args = process.argv.slice(2);
  const [subcmd, ...rest] = args;
  const force = rest.includes("--force");
  const asJson = rest.includes("--json");
  const target = rest.find((a) => !a.startsWith("-")) || process.cwd();

  try {
    if (subcmd === "init") {
      const res = initRepo(target, { force });
      if (asJson) process.stdout.write(JSON.stringify(res, null, 2) + "\n");
      else console.log(`mizan init OK: ${res.repo} (created=${res.created.length}, skipped=${res.skipped.length})`);
      return;
    }
    if (subcmd === "sync") {
      const res = syncRepo(target);
      if (asJson) process.stdout.write(JSON.stringify(res, null, 2) + "\n");
      else console.log(`mizan sync OK: ${res.repo} (${res.written.map((f) => path.basename(f)).join(", ")})`);
      return;
    }
    console.log("Usage: node ops/init-sync.mjs <init|sync> <repo> [--force] [--json]");
    process.exit(subcmd ? 2 : 0);
  } catch (err) {
    console.error(`mizan ${subcmd || "init-sync"} failed: ${err.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  main();
}
