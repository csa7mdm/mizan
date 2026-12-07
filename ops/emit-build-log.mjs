#!/usr/bin/env node
/**
 * Mizan Core: Build-Log Context Isolation Emitter (`ops/emit-build-log.mjs`)
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Emits tiny structured milestone/decision facts from coding sessions into:
 *   1. <repo>/docs/build-log.jsonl (append-only structured facts)
 *   2. <repo>/ops/STORY_AND_PITCH_LOG.md (if present, Venture Triad format)
 *   3. <brainRoot>/ops/social-hub/INBOX-MILESTONES.jsonl (lightweight pointer for Social Media Agent)
 *
 * Fail-closed: rejects obvious secret patterns so raw tokens never cross into social/content pipelines.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BRAIN_ROOT = process.env.BRAIN_ROOT ? path.resolve(process.env.BRAIN_ROOT) : path.resolve(__dirname, "..");

const SECRET_RE = /\b(?:sk-ant-[A-Za-z0-9_-]{12,}|sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{25,}|Bearer\s+[A-Za-z0-9._~+/=-]{16,})\b|-----BEGIN\s+[A-Z ]*PRIVATE KEY-----/i;

function sanitize(v, maxLen = 280) {
  return String(v || "").replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

export function emitBuildLog({
  repoPath = process.cwd(),
  project = null,
  milestone = "M0",
  friction = "",
  decision = "",
  proof = "",
  valueAngle = "",
  storyHook = "",
  verifiedBy = "ops/verify.mjs",
  brainRoot = DEFAULT_BRAIN_ROOT,
  emitSocialInbox = false,
} = {}) {
  const absRepo = path.resolve(repoPath);
  const projName = sanitize(project || path.basename(absRepo), 80);
  const fields = {
    milestone: sanitize(milestone, 40),
    friction: sanitize(friction),
    decision: sanitize(decision),
    proof: sanitize(proof),
    valueAngle: sanitize(valueAngle),
    storyHook: sanitize(storyHook),
    verifiedBy: sanitize(verifiedBy, 120),
  };

  if (!fields.decision && !fields.proof) {
    throw new Error("emitBuildLog requires at least --decision or --proof.");
  }

  const combined = Object.values(fields).join(" ");
  if (SECRET_RE.test(combined)) {
    throw new Error("Refused: secret/token pattern detected in build-log payload.");
  }

  const now = new Date().toISOString();
  const entry = {
    schema: "mizan-build-log-v1",
    ts: now,
    project: projName,
    ...fields,
  };

  // 1. Append to <repo>/docs/build-log.jsonl
  const jsonlPath = path.join(absRepo, "docs", "build-log.jsonl");
  fs.mkdirSync(path.dirname(jsonlPath), { recursive: true });
  fs.appendFileSync(jsonlPath, JSON.stringify(entry) + "\n", "utf8");

  // 2. Append to <repo>/ops/STORY_AND_PITCH_LOG.md if it exists
  const storyPath = path.join(absRepo, "ops", "STORY_AND_PITCH_LOG.md");
  let storyUpdated = false;
  if (fs.existsSync(storyPath)) {
    const mdBlock = [
      ``,
      `### ${now.slice(0, 10)} | ${fields.milestone}`,
      `- **The Friction:** ${fields.friction || "n/a"}`,
      `- **The Bet & Decision:** ${fields.decision || "n/a"}`,
      `- **Hard Proof (Metrics):** ${fields.proof || "n/a"}`,
      `- **Product Value Angle:** ${fields.valueAngle || "n/a"}`,
      `- **Story Hook:** ${fields.storyHook || "n/a"}`,
      ``,
    ].join("\n");
    fs.appendFileSync(storyPath, mdBlock, "utf8");
    storyUpdated = true;
  }

  // 3. Drop lightweight pointer into <brainRoot>/ops/social-hub/INBOX-MILESTONES.jsonl
  let socialInboxPath = null;
  if (emitSocialInbox && brainRoot) {
    const socialDir = path.join(path.resolve(brainRoot), "ops", "social-hub");
    fs.mkdirSync(socialDir, { recursive: true });
    socialInboxPath = path.join(socialDir, "INBOX-MILESTONES.jsonl");
    const pointer = {
      schema: "mizan-social-inbox-v1",
      ts: now,
      project: projName,
      milestone: fields.milestone,
      proof: fields.proof,
      storyHook: fields.storyHook || fields.decision,
      sourceLog: jsonlPath,
      status: "unprocessed",
    };
    fs.appendFileSync(socialInboxPath, JSON.stringify(pointer) + "\n", "utf8");
  }

  return { ok: true, entry, jsonlPath, storyUpdated, socialInboxPath };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const argv = process.argv.slice(2);
  const getArg = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
  };
  if (argv.includes("--help") || argv.includes("-h") || argv.length === 0) {
    console.log(
      "Mizan Build-Log Context Isolation Emitter\n" +
        "Usage:\n" +
        '  node ops/emit-build-log.mjs --repo <path> --milestone M1 --decision "..." --proof "..." [--friction "..."] [--value "..."] [--hook "..."]'
    );
    process.exit(0);
  }
  try {
    const res = emitBuildLog({
      repoPath: getArg("--repo") || process.cwd(),
      project: getArg("--project"),
      milestone: getArg("--milestone") || "M0",
      friction: getArg("--friction") || "",
      decision: getArg("--decision") || "",
      proof: getArg("--proof") || "",
      valueAngle: getArg("--value") || "",
      storyHook: getArg("--hook") || "",
      verifiedBy: getArg("--verified-by") || "ops/verify.mjs",
      emitSocialInbox: argv.includes("--emit-social-inbox"),
    });
    console.log(JSON.stringify(res, null, 2));
    process.exit(0);
  } catch (err) {
    console.error(`[emit-build-log] ERROR: ${err.message}`);
    process.exit(1);
  }
}
