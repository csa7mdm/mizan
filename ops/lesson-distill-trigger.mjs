#!/usr/bin/env node
/**
 * Mizan Core: Deterministic Lesson Distillation Trigger (`ops/lesson-distill-trigger.mjs`)
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Strictly bounded proposal engine: NEVER mutates LESSONS.md directly.
 * Checks 3 deterministic triggers and optionally writes BOM-free ops/DISTILL-PROPOSALS.json.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { emitMizanEvent } from "./usage-core.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_BRAIN_ROOT = process.env.BRAIN_ROOT ? path.resolve(process.env.BRAIN_ROOT) : path.resolve(__dirname, "..");

export const ACTIVE_SOFT_THRESHOLD = 16;
export const ACTIVE_HARD_CAP = 20;
export const CANDIDATES_THRESHOLD = 5;
export const STALE_AGE_DAYS = 60;

function safeReadUtf8(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  } catch {
    return "";
  }
}

function writeJsonAtomicNoBom(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8" });
  fs.renameSync(tmp, filePath);
}

function normalizeForDedupe(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function parseLessonBullet(line) {
  const trimmed = line.trim();
  const tagMatch = trimmed.match(/^-\s+\[([^\]]+)\]/);
  const dateMatch = trimmed.match(/\((\d{4}-\d{2}-\d{2})\)\s*$/);
  const coreRaw = trimmed
    .replace(/^-\s+/, "")
    .replace(/^\[[^\]]+\]\s*/, "")
    .replace(/\(\d{4}-\d{2}-\d{2}\)\s*$/, "")
    .trim();
  return {
    raw: trimmed,
    tag: tagMatch ? tagMatch[1] : "general",
    dateStr: dateMatch ? dateMatch[1] : null,
    coreRaw,
    norm: normalizeForDedupe(coreRaw),
  };
}

function listKnowledgeMarkdownFiles(brainRoot) {
  const kbDir = path.join(brainRoot, "knowledge");
  if (!fs.existsSync(kbDir)) return [];
  const skipDirs = new Set(["node_modules", "_archive"]);
  const out = [];
  function walk(dir, relPrefix) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name)) continue;
        walk(full, rel);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
        out.push({ fullPath: full, relPath: rel });
      }
    }
  }
  walk(kbDir, "");
  return out;
}

function readPendingCandidatesCount(brainRoot) {
  const candPath = path.join(brainRoot, "ops", "LESSON-CANDIDATES.json");
  if (!fs.existsSync(candPath)) return 0;
  try {
    const parsed = JSON.parse(safeReadUtf8(candPath));
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.items)
        ? parsed.items
        : Array.isArray(parsed?.candidates)
          ? parsed.candidates
          : [];
    return list.filter((item) => !item?.status || String(item.status).toLowerCase() === "pending").length;
  } catch {
    return 0;
  }
}

export function evaluateDistillTriggers({ brainRoot = DEFAULT_BRAIN_ROOT, nowMs = Date.now() } = {}) {
  const root = path.resolve(brainRoot);
  const lessonsContent = safeReadUtf8(path.join(root, "LESSONS.md"));
  const activeLessons = lessonsContent
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("- "))
    .map(parseLessonBullet);

  const archiveContent = safeReadUtf8(path.join(root, "LESSONS-ARCHIVE.md"));
  const archiveEntries = archiveContent
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("- "))
    .map(parseLessonBullet);

  const kbEntries = listKnowledgeMarkdownFiles(root).map((f) => ({
    relPath: `knowledge/${f.relPath}`,
    norm: normalizeForDedupe(safeReadUtf8(f.fullPath)),
  }));

  const pendingCandidatesCount = readPendingCandidatesCount(root);
  const triggersFired = [];
  const proposals = [];

  if (activeLessons.length >= ACTIVE_SOFT_THRESHOLD) {
    triggersFired.push("active_lessons_high");
    proposals.push({
      id: "PROP-ACTIVE-CAP",
      trigger: "active_lessons_high",
      action: "distill_to_knowledge_or_archive",
      reason: `Active lessons (${activeLessons.length}) reached soft threshold (${ACTIVE_SOFT_THRESHOLD}/${ACTIVE_HARD_CAP}).`,
      target: "LESSONS.md",
    });
  }

  if (pendingCandidatesCount >= CANDIDATES_THRESHOLD) {
    triggersFired.push("candidates_queue_high");
    proposals.push({
      id: "PROP-CANDIDATES",
      trigger: "candidates_queue_high",
      action: "review_and_promote_candidates",
      reason: `Pending candidates (${pendingCandidatesCount}) reached queue threshold (${CANDIDATES_THRESHOLD}).`,
      target: "ops/LESSON-CANDIDATES.json",
    });
  }

  let staleOrDupFired = false;
  const seenActiveNorms = new Set();

  for (let i = 0; i < activeLessons.length; i++) {
    const lesson = activeLessons[i];
    if (lesson.dateStr) {
      const parsedMs = Date.parse(`${lesson.dateStr}T00:00:00Z`);
      if (Number.isFinite(parsedMs)) {
        const ageDays = (nowMs - parsedMs) / 86400000;
        if (ageDays > STALE_AGE_DAYS) {
          staleOrDupFired = true;
          proposals.push({
            id: `PROP-STALE-${i + 1}`,
            trigger: "stale_or_duplicate",
            action: "archive_or_revalidate",
            reason: `Active lesson is ${Math.floor(ageDays)} days old (>${STALE_AGE_DAYS}d, dated ${lesson.dateStr}).`,
            lesson: lesson.raw,
          });
        }
      }
    }

    if (lesson.norm.length >= 16) {
      let dupSource = null;
      if (seenActiveNorms.has(lesson.norm)) {
        dupSource = "LESSONS.md";
      } else {
        seenActiveNorms.add(lesson.norm);
      }

      if (!dupSource) {
        const inArchive = archiveEntries.some(
          (a) => a.norm === lesson.norm || (lesson.norm.length >= 24 && a.norm.includes(lesson.norm)),
        );
        if (inArchive) dupSource = "LESSONS-ARCHIVE.md";
      }

      if (!dupSource) {
        const kbHit = kbEntries.find((k) => k.norm.includes(lesson.norm));
        if (kbHit) dupSource = kbHit.relPath;
      }

      if (dupSource) {
        staleOrDupFired = true;
        proposals.push({
          id: `PROP-DUP-${i + 1}`,
          trigger: "stale_or_duplicate",
          action: "dedupe_to_archive",
          reason: `Active lesson duplicates entry already recorded in ${dupSource}.`,
          matchedSource: dupSource,
          lesson: lesson.raw,
        });
      }
    }
  }

  if (staleOrDupFired) {
    triggersFired.push("stale_or_duplicate");
  }

  return {
    schema: "mizan.distill-proposals.v1",
    generatedAt: new Date(nowMs).toISOString(),
    triggersFired,
    activeCount: activeLessons.length,
    cap: ACTIVE_HARD_CAP,
    pendingCandidatesCount,
    proposals,
  };
}

function runSelftest() {
  const tmpClean = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-distill-clean-"));
  const tmpDirty = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-distill-dirty-"));
  const fixedNowMs = Date.parse("2026-12-07T12:00:00Z");

  try {
    // 1. Clean repo fixture -> 0 triggers, LESSONS.md untouched, BOM-free output
    fs.mkdirSync(path.join(tmpClean, "ops"), { recursive: true });
    fs.mkdirSync(path.join(tmpClean, "knowledge"), { recursive: true });
    const cleanLessonsText = [
      "# Lessons",
      "<!-- ai-os:lessons:start -->",
      "- [tool] Recent clean active lesson one for isolated selftest. (2026-12-05)",
      "- [process] Recent clean active lesson two for isolated selftest. (2026-12-06)",
      "<!-- ai-os:lessons:end -->",
      "",
    ].join("\n");
    fs.writeFileSync(path.join(tmpClean, "LESSONS.md"), cleanLessonsText, "utf8");

    const cleanRes = evaluateDistillTriggers({ brainRoot: tmpClean, nowMs: fixedNowMs });
    assert.equal(cleanRes.schema, "mizan.distill-proposals.v1");
    assert.equal(cleanRes.cap, 20);
    assert.equal(cleanRes.activeCount, 2);
    assert.deepEqual(cleanRes.triggersFired, []);
    assert.deepEqual(cleanRes.proposals, []);

    // 2. High-count + candidates + stale + duplicate fixture
    fs.mkdirSync(path.join(tmpDirty, "ops"), { recursive: true });
    fs.mkdirSync(path.join(tmpDirty, "knowledge", "nested"), { recursive: true });

    const dirtyLines = [
      "# Lessons",
      "<!-- ai-os:lessons:start -->",
      "- [tool] Stale lesson older than sixty days should trigger archive proposal. (2026-09-01)",
      "- [process] Duplicate lesson already documented inside archive file for cleanup. (2026-12-05)",
      "- [env] Duplicate lesson already documented inside nested knowledge markdown file. (2026-12-05)",
    ];
    for (let i = 4; i <= 16; i++) {
      dirtyLines.push(`- [tool] Unique active invariant number ${i} verifying soft threshold behavior. (2026-12-06)`);
    }
    dirtyLines.push("<!-- ai-os:lessons:end -->");
    const dirtyLessonsText = dirtyLines.join("\n") + "\n";
    fs.writeFileSync(path.join(tmpDirty, "LESSONS.md"), dirtyLessonsText, "utf8");

    fs.writeFileSync(
      path.join(tmpDirty, "LESSONS-ARCHIVE.md"),
      "- [process] Duplicate lesson already documented inside archive file for cleanup. (2026-10-01)\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(tmpDirty, "knowledge", "nested", "sub.md"),
      "# Nested\nDuplicate lesson already documented inside nested knowledge markdown file.\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(tmpDirty, "ops", "LESSON-CANDIDATES.json"),
      JSON.stringify({
        items: [
          { id: "c1", status: "pending" },
          { id: "c2", status: "pending" },
          { id: "c3", status: "pending" },
          { id: "c4", status: "pending" },
          { id: "c5", status: "pending" },
        ],
      }, null, 2),
      "utf8",
    );

    const dirtyRes = evaluateDistillTriggers({ brainRoot: tmpDirty, nowMs: fixedNowMs });
    assert.equal(dirtyRes.activeCount, 16);
    assert.equal(dirtyRes.pendingCandidatesCount, 5);
    assert.ok(dirtyRes.triggersFired.includes("active_lessons_high"), "Expected active_lessons_high trigger");
    assert.ok(dirtyRes.triggersFired.includes("candidates_queue_high"), "Expected candidates_queue_high trigger");
    assert.ok(dirtyRes.triggersFired.includes("stale_or_duplicate"), "Expected stale_or_duplicate trigger");
    assert.ok(dirtyRes.proposals.some((p) => p.id.startsWith("PROP-STALE-")), "Expected stale proposal");
    assert.ok(dirtyRes.proposals.some((p) => p.matchedSource === "LESSONS-ARCHIVE.md"), "Expected archive duplicate proposal");
    assert.ok(dirtyRes.proposals.some((p) => p.matchedSource === "knowledge/nested/sub.md"), "Expected knowledge duplicate proposal");

    // 3. CLI --write + --telemetry in temp dir (verifies BOM-free JSON, immutable LESSONS.md, and telemetry event)
    const telemetryPath = path.join(tmpDirty, "ops", "telemetry.jsonl");
    const cliOut = execFileSync(
      process.execPath,
      [__filename, "--brain-root", tmpDirty, "--write", "--telemetry", telemetryPath, "--json"],
      { encoding: "utf8", windowsHide: true },
    );
    const cliParsed = JSON.parse(cliOut);
    assert.equal(cliParsed.schema, "mizan.distill-proposals.v1");

    const proposalsPath = path.join(tmpDirty, "ops", "DISTILL-PROPOSALS.json");
    assert.ok(fs.existsSync(proposalsPath), "Expected --write to create ops/DISTILL-PROPOSALS.json");
    const rawBytes = fs.readFileSync(proposalsPath);
    assert.equal(
      rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf,
      false,
      "DISTILL-PROPOSALS.json must be BOM-free UTF-8",
    );
    const writtenJson = JSON.parse(rawBytes.toString("utf8"));
    assert.equal(writtenJson.schema, "mizan.distill-proposals.v1");
    assert.equal(writtenJson.cap, 20);
    assert.equal(fs.readFileSync(path.join(tmpDirty, "LESSONS.md"), "utf8"), dirtyLessonsText, "LESSONS.md must never be mutated");

    const telemLine = fs.readFileSync(telemetryPath, "utf8").trim().split(/\r?\n/)[0];
    const telemEvent = JSON.parse(telemLine);
    assert.equal(telemEvent.schema, "mizan.event.v1");
    assert.equal(telemEvent.tool, "lesson-distill-trigger");

    console.log(
      `lesson-distill-trigger selftest PASSED (clean_triggers=${cleanRes.triggersFired.length}, dirty_triggers=${dirtyRes.triggersFired.length}, proposals=${dirtyRes.proposals.length}, bom_free=ok)`,
    );
  } finally {
    try { fs.rmSync(tmpClean, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(tmpDirty, { recursive: true, force: true }); } catch {}
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--selftest")) {
    runSelftest();
    return;
  }

  const flag = (name) => {
    const idx = args.indexOf(name);
    return idx >= 0 ? args[idx + 1] || "" : "";
  };

  const brainRoot = flag("--brain-root") ? path.resolve(flag("--brain-root")) : DEFAULT_BRAIN_ROOT;
  const doWrite = args.includes("--write");
  const asJson = args.includes("--json");
  const telemetryPath = flag("--telemetry");

  const t0 = Date.now();
  const result = evaluateDistillTriggers({ brainRoot, nowMs: Date.now() });
  const latencyMs = Date.now() - t0;

  if (doWrite) {
    writeJsonAtomicNoBom(path.join(brainRoot, "ops", "DISTILL-PROPOSALS.json"), result);
  }
  if (telemetryPath) {
    emitMizanEvent(
      {
        tool: "lesson-distill-trigger",
        event: "distill_trigger_check",
        latencyMs,
        ok: true,
        meta: {
          activeCount: result.activeCount,
          triggersCount: result.triggersFired.length,
          triggers: result.triggersFired.join(",") || "none",
          proposalCount: result.proposals.length,
        },
      },
      path.resolve(telemetryPath),
    );
  }

  if (asJson || !doWrite) {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } else {
    process.stdout.write(
      `DISTILL-PROPOSALS written (${result.activeCount}/${result.cap} active, triggers=${result.triggersFired.join(",") || "none"}, proposals=${result.proposals.length})\n`,
    );
  }
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(path.resolve(process.argv[1]));
    const b = fs.realpathSync(__filename);
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return path.resolve(process.argv[1]).toLowerCase() === __filename.toLowerCase();
  }
})();

if (isMain) {
  main();
}
