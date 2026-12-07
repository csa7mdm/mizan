#!/usr/bin/env node
/**
 * Mizan Core: Hard Circuit Breaker (`ops/circuit-breaker.mjs`)
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Protects any autonomous loop, Stop hook, or worker from burning tokens on
 * repeated identical failures. Trips on 3 consecutive identical error signatures
 * (configurable via --max-strikes), writes a concise Blocker Report (<25 lines),
 * logs to ops/ACTIVITY-LOG.jsonl, and exits with code 42 (TRIPPED).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BRAIN_ROOT = process.env.BRAIN_ROOT ? path.resolve(process.env.BRAIN_ROOT) : path.resolve(__dirname, "..");
export const TRIPPED_EXIT_CODE = 42;

export function isTelemetryNoise(raw) {
  const s = String(raw || "").trim();
  if (!s) return true;
  if (/^\{"type"\s*:\s*"(event_msg|step_finish|tool_use|text|turn\.|item\.)/i.test(s)) return true;
  if (/^(step done|tool:|tokens:|thinking\.\.\.|\[heartbeat\])/i.test(s)) return true;
  return false;
}

export function normalizeSignature(raw) {
  const cleaned = String(raw || "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\r?\n/g, " ")
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, "<TS>")
    .replace(/\b0x[0-9a-f]+\b/gi, "<HEX>")
    .replace(/:\d+:\d+/g, ":<LINE>:<COL>")
    .replace(/\b\d{4,}\b/g, "<NUM>")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  const hash = crypto.createHash("sha256").update(cleaned).digest("hex").slice(0, 12);
  return { hash, normalized: cleaned.slice(0, 180) };
}

function readJsonSafe(p, fb) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fb;
  }
}

function writeJsonAtomic(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

function resolveStatePaths(stateDir) {
  const dir = path.resolve(stateDir);
  return {
    dir,
    stateFile: path.join(dir, "breaker-state.json"),
    reportFile: path.join(dir, "BLOCKER-REPORT.md"),
  };
}

export function recordFailure({
  sessionId = "default",
  errorText = "",
  stateDir = path.join(process.cwd(), ".mizan"),
  reportDir = null,
  maxStrikes = 3,
  maxTotalRuns = 6,
  project = path.basename(process.cwd()),
  brainRoot = DEFAULT_BRAIN_ROOT,
  logToBrain = true,
} = {}) {
  const { dir, stateFile, reportFile: defaultReportFile } = resolveStatePaths(stateDir);
  const reportFile = reportDir ? path.join(path.resolve(reportDir), "BLOCKER-REPORT.md") : defaultReportFile;
  if (isTelemetryNoise(errorText)) {
    return { tripped: false, skippedNoise: true, consecutiveCount: 0, totalRuns: 0, reportPath: null };
  }
  fs.mkdirSync(dir, { recursive: true });
  const db = readJsonSafe(stateFile, { sessions: {} });
  const sig = normalizeSignature(errorText || "unknown-error");
  const prev = db.sessions[sessionId] || {
    lastHash: null,
    consecutiveCount: 0,
    totalRuns: 0,
    tripped: false,
    history: [],
  };

  const consecutiveCount = prev.lastHash === sig.hash ? prev.consecutiveCount + 1 : 1;
  const totalRuns = (prev.totalRuns || 0) + 1;
  const tripReason =
    consecutiveCount >= maxStrikes
      ? `${consecutiveCount} / ${maxStrikes} consecutive identical failures`
      : totalRuns >= maxTotalRuns
        ? `Total run budget exceeded (${totalRuns} / ${maxTotalRuns} failed runs)`
        : null;
  const tripped = Boolean(tripReason);
  const now = new Date().toISOString();

  const entry = {
    lastHash: sig.hash,
    lastNormalized: sig.normalized,
    consecutiveCount,
    totalRuns,
    maxStrikes,
    maxTotalRuns,
    tripped,
    updatedAt: now,
    history: [...(prev.history || []), { ts: now, hash: sig.hash, snippet: String(errorText).slice(0, 140) }].slice(-6),
  };
  db.sessions[sessionId] = entry;
  writeJsonAtomic(stateFile, db);

  let reportPath = null;
  if (tripped) {
    reportPath = reportFile;
    fs.mkdirSync(path.dirname(reportFile), { recursive: true });
    const report = [
      `# Blocker Report — Circuit Breaker Tripped`,
      ``,
      `- **Timestamp:** ${now}`,
      `- **Project:** ${project}`,
      `- **Session:** \`${sessionId}\``,
      `- **Reason:** ${tripReason}`,
      `- **Error Signature (\`${sig.hash}\`):**`,
      `  \`${sig.normalized}\``,
      ``,
      `## Last Raw Error Snippet`,
      `\`\`\``,
      String(errorText).trim().slice(0, 600),
      `\`\`\``,
      ``,
      `## Action Required`,
      `Autonomous retries halted to prevent token burn. Inspect the failure above, fix the root cause or update the spec, then reset the breaker.`,
      ``,
    ].join("\n");
    fs.writeFileSync(reportFile, report, "utf8");

    if (logToBrain && brainRoot && fs.existsSync(path.join(brainRoot, "ops"))) {
      try {
        const row = {
          ts: now,
          category: "control-plane",
          action: "circuit_breaker_tripped",
          project,
          agent: sessionId,
          status: "blocked",
          summary: `Halted (${tripReason}, ${sig.hash}): ${sig.normalized.slice(0, 110)}`,
        };
        fs.appendFileSync(path.join(brainRoot, "ops", "ACTIVITY-LOG.jsonl"), JSON.stringify(row) + "\n", "utf8");
      } catch {}
    }
  }

  return {
    ok: !tripped,
    tripped,
    tripReason,
    exitCode: tripped ? TRIPPED_EXIT_CODE : 0,
    sessionId,
    signatureHash: sig.hash,
    consecutiveCount,
    totalRuns,
    maxStrikes,
    maxTotalRuns,
    reportPath,
  };
}

export function resetBreaker({ sessionId = "default", stateDir = path.join(process.cwd(), ".mizan") } = {}) {
  const { stateFile, reportFile } = resolveStatePaths(stateDir);
  const db = readJsonSafe(stateFile, { sessions: {} });
  delete db.sessions[sessionId];
  if (fs.existsSync(stateFile)) writeJsonAtomic(stateFile, db);
  if (fs.existsSync(reportFile)) {
    try { fs.rmSync(reportFile, { force: true }); } catch {}
  }
  return { ok: true, sessionId, reset: true };
}

export function getBreakerStatus({ sessionId = "default", stateDir = path.join(process.cwd(), ".mizan") } = {}) {
  const { stateFile } = resolveStatePaths(stateDir);
  const db = readJsonSafe(stateFile, { sessions: {} });
  return db.sessions[sessionId] || { lastHash: null, consecutiveCount: 0, tripped: false, history: [] };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const argv = process.argv.slice(2);
  const getArg = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
  };
  const sessionId = getArg("--session") || "default";
  const stateDir = getArg("--state-dir") || path.join(process.cwd(), ".mizan");
  const reportDir = getArg("--report-dir") || null;
  const maxStrikes = Number(getArg("--max-strikes") || 3);
  const maxTotalRuns = Number(getArg("--max-total-runs") || 6);
  const project = getArg("--project") || path.basename(process.cwd());

  if (argv.includes("--reset")) {
    console.log(JSON.stringify(resetBreaker({ sessionId, stateDir }), null, 2));
    process.exit(0);
  }
  if (argv.includes("--status")) {
    console.log(JSON.stringify(getBreakerStatus({ sessionId, stateDir }), null, 2));
    process.exit(0);
  }
  const errText = getArg("--record-failure");
  if (errText !== null) {
    const res = recordFailure({ sessionId, errorText: errText, stateDir, reportDir, maxStrikes, maxTotalRuns, project });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.exitCode);
  }
  console.log(
    "Mizan Hard Circuit Breaker\n" +
      "Usage:\n" +
      "  node ops/circuit-breaker.mjs --record-failure <errorText> [--session <id>] [--state-dir <dir>] [--max-strikes 3]\n" +
      "  node ops/circuit-breaker.mjs --reset [--session <id>] [--state-dir <dir>]\n" +
      "  node ops/circuit-breaker.mjs --status [--session <id>] [--state-dir <dir>]"
  );
  process.exit(0);
}
