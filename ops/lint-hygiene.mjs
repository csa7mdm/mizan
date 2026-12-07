#!/usr/bin/env node
/**
 * Zero-dep Node 24 ESM Mizan Hygiene Linter (`ops/lint-hygiene.mjs`).
 * Exports `runHygieneLint({ brainRoot })` and provides CLI + `--selftest`.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BRAIN_ROOT = path.resolve(__dirname, "..");
const IGNORE_DIRS = new Set(["node_modules", ".git", "dist", ".mizan-worktrees", "Temp", "obj"]);
const PATHNAME_RE = new RegExp("new\\s+URL\\s*\\([^)]*\\)\\s*\\.pathname");

function walkFiles(dir, ext) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (IGNORE_DIRS.has(ent.name)) continue;
      out.push(...walkFiles(path.join(dir, ent.name), ext));
    } else if (ent.name.endsWith(ext)) {
      out.push(path.join(dir, ent.name));
    }
  }
  return out;
}

function extractLessonBullets(markdown, activeSectionOnly = false) {
  let content = markdown;
  if (activeSectionOnly) {
    const start = markdown.indexOf("<!-- ai-os:lessons:start -->");
    const end = markdown.indexOf("<!-- ai-os:lessons:end -->");
    if (start !== -1 && end !== -1 && end > start) {
      content = markdown.slice(start, end);
    }
  }
  const bullets = [];
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("- ")) bullets.push(trimmed);
  }
  return bullets;
}

function normalizeBullet(line) {
  return line
    .replace(/^-\s+/, "")
    .replace(/^\[[^\]]+\]\s*/, "")
    .replace(/\s*\(\d{4}-\d{2}-\d{2}\)\s*$/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function runHygieneLint({ brainRoot = DEFAULT_BRAIN_ROOT } = {}) {
  const root = path.resolve(brainRoot);
  const violations = [];
  const warnings = [];

  // (a) + (b) LESSONS.md cap <= 20 & 0 duplicates across LESSONS.md + LESSONS-ARCHIVE.md
  const lessonsPath = path.join(root, "LESSONS.md");
  const archivePath = path.join(root, "LESSONS-ARCHIVE.md");
  const activeBullets = fs.existsSync(lessonsPath)
    ? extractLessonBullets(fs.readFileSync(lessonsPath, "utf8"), true)
    : [];
  const archiveBullets = fs.existsSync(archivePath)
    ? extractLessonBullets(fs.readFileSync(archivePath, "utf8"), false)
    : [];

  if (activeBullets.length > 20) {
    violations.push({
      check: "lessons-cap",
      file: "LESSONS.md",
      detail: `Active lesson count ${activeBullets.length} exceeds cap 20`,
    });
  }

  const seenActive = new Map();
  for (const b of activeBullets) {
    const norm = normalizeBullet(b);
    if (seenActive.has(norm)) {
      violations.push({
        check: "lessons-dupe",
        file: "LESSONS.md",
        detail: `Internal duplicate in LESSONS.md: "${norm.slice(0, 80)}"`,
      });
    } else {
      seenActive.set(norm, b);
    }
  }

  const seenArchive = new Map();
  for (const b of archiveBullets) {
    const norm = normalizeBullet(b);
    if (seenArchive.has(norm)) {
      violations.push({
        check: "lessons-dupe",
        file: "LESSONS-ARCHIVE.md",
        detail: `Internal duplicate in LESSONS-ARCHIVE.md: "${norm.slice(0, 80)}"`,
      });
    } else {
      seenArchive.set(norm, b);
    }
    if (seenActive.has(norm)) {
      violations.push({
        check: "lessons-dupe",
        file: "LESSONS.md",
        detail: `Duplicate across LESSONS.md and LESSONS-ARCHIVE.md: "${norm.slice(0, 80)}"`,
      });
    }
  }

  // (c) 0 UTF-8 BOM in .json files under ops/, config/, action-center/, MODEL-REGISTRY.json
  const jsonTargets = [
    ...walkFiles(path.join(root, "ops"), ".json"),
    ...walkFiles(path.join(root, "config"), ".json"),
    ...walkFiles(path.join(root, "action-center"), ".json"),
  ];
  const registryPath = path.join(root, "MODEL-REGISTRY.json");
  if (fs.existsSync(registryPath)) jsonTargets.push(registryPath);

  for (const f of jsonTargets) {
    const buf = fs.readFileSync(f);
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
      violations.push({
        check: "json-bom",
        file: path.relative(root, f).replace(/\\/g, "/"),
        detail: "UTF-8 BOM (0xEF 0xBB 0xBF) detected",
      });
    }
  }

  // (d) 0 new URL(...).pathname in .mjs under bin/, ops/, action-center/, hub-mcp/
  const mjsTargets = [
    ...walkFiles(path.join(root, "bin"), ".mjs"),
    ...walkFiles(path.join(root, "ops"), ".mjs"),
    ...walkFiles(path.join(root, "action-center"), ".mjs"),
    ...walkFiles(path.join(root, "hub-mcp"), ".mjs"),
  ];
  for (const f of mjsTargets) {
    const rel = path.relative(root, f).replace(/\\/g, "/");
    if (rel === "ops/lint-hygiene.mjs") continue;
    const text = fs.readFileSync(f, "utf8");
    if (PATHNAME_RE.test(text)) {
      violations.push({
        check: "esm-pathname",
        file: rel,
        detail: "Use fileURLToPath(import.meta.url) instead of new URL(...).pathname",
      });
    }
  }

  // (e) 0 em-dashes (U+2014) in social/published docs + publishable drafts
  const emTargets = [
    path.join(root, "03-PERSONALIZED-SKILLS", "egyptian-video-studio", "SKILL.md"),
    path.join(root, "03-PERSONALIZED-SKILLS", "social-launch-snowball", "SKILL.md"),
    path.join(root, "ops", "social-hub", "AGENTS.md"),
  ];
  const draftsDir = path.join(root, "growth", "social-media-agent", "drafts");
  if (fs.existsSync(draftsDir)) {
    for (const ent of fs.readdirSync(draftsDir, { withFileTypes: true })) {
      if (ent.isFile() && ent.name.endsWith(".md")) {
        emTargets.push(path.join(draftsDir, ent.name));
      }
    }
  }

  for (const f of emTargets) {
    if (!fs.existsSync(f)) continue;
    const rel = path.relative(root, f).replace(/\\/g, "/");
    const lines = fs.readFileSync(f, "utf8").split(/\r?\n/);
    const hitLines = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes("\u2014")) hitLines.push(i + 1);
    }
    if (hitLines.length > 0) {
      if (rel.startsWith("growth/social-media-agent/drafts/") && rel.endsWith("-brief.md")) {
        warnings.push({
          check: "no-em-dash-preexisting-brief",
          file: rel,
          detail: `Preexisting brief has em-dash on lines: ${hitLines.join(",")}`,
        });
      } else {
        violations.push({
          check: "no-em-dash",
          file: rel,
          detail: `Em-dash U+2014 found on lines: ${hitLines.join(",")}`,
        });
      }
    }
  }

  return {
    ok: violations.length === 0,
    brainRoot: root,
    counts: {
      activeLessons: activeBullets.length,
      archiveLessons: archiveBullets.length,
      jsonChecked: jsonTargets.length,
      mjsChecked: mjsTargets.length,
      emDashFilesChecked: emTargets.filter((f) => fs.existsSync(f)).length,
      violations: violations.length,
      warnings: warnings.length,
    },
    violations,
    warnings,
  };
}

function makeFixture(dir, { lessonsCount = 2, dupeArchive = false, bomJson = false, badMjs = false, emDashDraft = false } = {}) {
  fs.mkdirSync(path.join(dir, "ops", "social-hub"), { recursive: true });
  fs.mkdirSync(path.join(dir, "03-PERSONALIZED-SKILLS", "egyptian-video-studio"), { recursive: true });
  fs.mkdirSync(path.join(dir, "03-PERSONALIZED-SKILLS", "social-launch-snowball"), { recursive: true });
  fs.mkdirSync(path.join(dir, "growth", "social-media-agent", "drafts"), { recursive: true });

  const lessonLines = [];
  for (let i = 1; i <= lessonsCount; i++) {
    lessonLines.push(`- [tool] Unique lesson number ${i}. (2026-12-07)`);
  }
  if (dupeArchive) {
    lessonLines[lessonsCount - 1] = lessonLines[0];
  }
  fs.writeFileSync(
    path.join(dir, "LESSONS.md"),
    `# Lessons\n<!-- ai-os:lessons:start -->\n${lessonLines.join("\n")}\n<!-- ai-os:lessons:end -->\n`,
    "utf8"
  );
  const archiveLine = dupeArchive
    ? "- [tool] Unique lesson number 1. (2026-12-01)"
    : "- [tool] Archived distinct lesson. (2026-11-10)";
  fs.writeFileSync(path.join(dir, "LESSONS-ARCHIVE.md"), `${archiveLine}\n`, "utf8");

  const jsonBytes = Buffer.from('{"ok":true}\n', "utf8");
  fs.writeFileSync(
    path.join(dir, "ops", "sample.json"),
    bomJson ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), jsonBytes]) : jsonBytes
  );

  const mjsBody = badMjs
    ? 'const p = new URL(import.meta.url)' + '.pathname;\nexport default p;\n'
    : 'import { fileURLToPath } from "node:url";\nexport const p = fileURLToPath(import.meta.url);\n';
  fs.writeFileSync(path.join(dir, "ops", "sample.mjs"), mjsBody, "utf8");

  fs.writeFileSync(path.join(dir, "03-PERSONALIZED-SKILLS", "egyptian-video-studio", "SKILL.md"), "# Clean\n", "utf8");
  fs.writeFileSync(path.join(dir, "03-PERSONALIZED-SKILLS", "social-launch-snowball", "SKILL.md"), "# Clean\n", "utf8");
  fs.writeFileSync(path.join(dir, "ops", "social-hub", "AGENTS.md"), "# Clean\n", "utf8");
  fs.writeFileSync(
    path.join(dir, "growth", "social-media-agent", "drafts", "MZ-test.md"),
    emDashDraft ? "Hello \u2014 world\n" : "Hello world\n",
    "utf8"
  );
}

function runSelftest() {
  const passDir = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-hygiene-pass-"));
  const failDir = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-hygiene-fail-"));
  try {
    makeFixture(passDir);
    const passRes = runHygieneLint({ brainRoot: passDir });
    assert.equal(passRes.ok, true, "Clean fixture must pass");
    assert.equal(passRes.violations.length, 0);

    makeFixture(failDir, {
      lessonsCount: 21,
      dupeArchive: true,
      bomJson: true,
      badMjs: true,
      emDashDraft: true,
    });
    const failRes = runHygieneLint({ brainRoot: failDir });
    assert.equal(failRes.ok, false, "Failing fixture must fail");
    const checks = new Set(failRes.violations.map((v) => v.check));
    for (const req of ["lessons-cap", "lessons-dupe", "json-bom", "esm-pathname", "no-em-dash"]) {
      assert.ok(checks.has(req), `Missing expected failure check: ${req}`);
    }
  } finally {
    fs.rmSync(passDir, { recursive: true, force: true });
    fs.rmSync(failDir, { recursive: true, force: true });
  }

  const realRes = runHygieneLint({ brainRoot: DEFAULT_BRAIN_ROOT });
  assert.equal(realRes.ok, true, `Real Brain root hygiene failed: ${JSON.stringify(realRes.violations)}`);
  console.log(
    `PASS: ops/lint-hygiene.mjs --selftest (pass+fail fixtures verified; realBrain ok=true, lessons=${realRes.counts.activeLessons}/20, warnings=${realRes.counts.warnings})`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes("--selftest")) {
    runSelftest();
    process.exit(0);
  }
  const rootIdx = args.indexOf("--root");
  const brainRoot = rootIdx >= 0 && args[rootIdx + 1] ? args[rootIdx + 1] : DEFAULT_BRAIN_ROOT;
  const result = runHygieneLint({ brainRoot });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}
