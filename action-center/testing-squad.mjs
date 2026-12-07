#!/usr/bin/env node
/**
 * Mizan Testing Squad Orchestrator (`action-center/testing-squad.mjs`)
 * Runs an isolated 6-pillar E2E + RTL/Mobile + WCAG 2.2 AA + Spelling/DOM +
 * Concurrent Stress SLO + OWASP API Security Fuzzing + Subsystem Truth audit
 * against an ephemeral Action Center instance (port 0, zero collision with live :4321).
 *
 * Usage:
 *   node action-center/testing-squad.mjs [--report benchmarks/testing-squad-report.json] [--json]
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runBrowserE2E } from "./qa-e2e-browser.mjs";
import { runStressAndFuzz } from "./qa-stress-fuzz.mjs";
import { emitMizanEvent } from "../ops/usage-core.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REAL_BRAIN_ROOT = path.resolve(__dirname, "..");

function buildIsolatedBrainFixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-testing-squad-"));
  const ops = path.join(tmp, "ops");
  const kb = path.join(tmp, "knowledge");
  fs.mkdirSync(ops, { recursive: true });
  fs.mkdirSync(path.join(kb, "analytics"), { recursive: true });

  fs.writeFileSync(
    path.join(tmp, "active-projects.md"),
    [
      "# Active Projects",
      "",
      "| Project | Path | Stack | Notes |",
      "|---|---|---|---|",
      `| Mizan Core | \`${tmp}\` | Node 24 + Rust | Control Plane |`,
      `| Safy Platform | \`${path.join(tmp, "safy-mock")}\` | Next.js + Supabase | Bilingual AR/EN |`,
    ].join("\n") + "\n",
    "utf8"
  );
  fs.mkdirSync(path.join(tmp, "safy-mock"), { recursive: true });

  fs.writeFileSync(
    path.join(tmp, "LESSONS.md"),
    "# Lessons\n\n<!-- ai-os:lessons:start -->\n- [process] Verify before claiming done. (2026-12-07)\n- [tool] Use fileURLToPath in Node ESM scripts. (2026-12-07)\n<!-- ai-os:lessons:end -->\n",
    "utf8"
  );
  fs.writeFileSync(path.join(tmp, "LESSONS-ARCHIVE.md"), "- [tool] Archive unused skills. (2026-11-10)\n", "utf8");
  fs.writeFileSync(
    path.join(kb, "windows-quirks.md"),
    "# Windows Quirks\n- PowerShell 7 uses pwsh.exe.\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(kb, "analytics", "growth.md"),
    "# Growth\nإدارة المنتجات المحلية بسرعة عالية.\n",
    "utf8"
  );

  fs.writeFileSync(
    path.join(ops, "FLEET-STATUS.json"),
    JSON.stringify(
      {
        updatedAt: new Date().toISOString(),
        agents: [
          { id: "antigravity", name: "Antigravity (agy)", planTier: "capped-pro", quotaState: "green", quotaNote: "Lead", fallbackChain: ["codex"] },
          { id: "claude-code", name: "Claude Code", planTier: "capped-pro", quotaState: "green", quotaNote: "Deep", fallbackChain: ["antigravity"] },
          { id: "codex", name: "Codex CLI", planTier: "capped-pro", quotaState: "green", quotaNote: "Review", fallbackChain: ["antigravity"] },
          { id: "opencode", name: "OpenCode Free", planTier: "free-tier", quotaState: "green", quotaNote: "$0", fallbackChain: ["antigravity"] },
          { id: "cursor", name: "Cursor Entry", planTier: "tight-entry", quotaState: "yellow-conserve", quotaNote: "Surgical", fallbackChain: ["antigravity"] },
        ],
      },
      null,
      2
    ) + "\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(ops, "DECISION-QUEUE.json"),
    JSON.stringify(
      {
        updatedAt: new Date().toISOString(),
        items: [
          {
            id: "DEC-QA-001",
            project: "Mizan Core",
            title: "Enable Offline TOTP for remote sessions?",
            context: "Evaluated during Testing Squad QA run",
            recommendation: "Enable on Tailscale remote sessions",
            options: ["Enable remote only", "Keep optional"],
            status: "pending",
          },
        ],
      },
      null,
      2
    ) + "\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(ops, "DIRECTIVES.json"),
    JSON.stringify({ updatedAt: new Date().toISOString(), activeBroadcast: "Testing Squad isolated QA run active.", items: [] }, null, 2) + "\n",
    "utf8"
  );
  fs.writeFileSync(path.join(ops, "LIVE-SESSIONS.json"), JSON.stringify({ sessions: [] }, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(ops, "EXECUTION-BOARD.json"), JSON.stringify({ version: "2.0", title: "Mizan QA Board", phases: [] }, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(ops, "PERSONAS.json"), JSON.stringify({ maxConcurrentWorkers: 3, personas: [{ id: "qa-echo", name: "QA Echo", cliRunner: "mock-echo", preferredAgent: "opencode" }] }, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(ops, "BROADCAST.md"), "# Active Fleet Broadcast\n- Isolated Testing Squad verification.\n", "utf8");

  return tmp;
}

async function startEphemeralServer(tmpBrain) {
  const proc = spawn(process.execPath, [path.join(REAL_BRAIN_ROOT, "action-center", "server.mjs")], {
    cwd: REAL_BRAIN_ROOT,
    env: {
      ...process.env,
      BRAIN_ROOT: tmpBrain,
      BRAIN_AC_HOST: "127.0.0.1",
      BRAIN_AC_PORT: "0",
      BRAIN_AC_TAILSCALE: "0",
      BRAIN_AC_AGY_BRAIN_DIR: path.join(tmpBrain, "_empty_agy"),
      BRAIN_AC_CC_PROJECTS_DIR: path.join(tmpBrain, "_empty_cc"),
      BRAIN_AC_CODEX_SESSIONS_DIR: path.join(tmpBrain, "_empty_codex"),
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  let stdoutBuf = "";
  let stderrBuf = "";
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Ephemeral server boot timeout:\n${stdoutBuf}\n${stderrBuf}`)), 12000);
    proc.stdout.on("data", (chunk) => {
      stdoutBuf += chunk.toString("utf8");
      const m = stdoutBuf.match(/running at http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    proc.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString("utf8");
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Ephemeral server exited early (${code}):\n${stdoutBuf}\n${stderrBuf}`));
    });
  });

  const token = fs.readFileSync(path.join(tmpBrain, "ops", ".ac-token"), "utf8").trim();
  // Verify stdout did NOT leak the bearer token!
  const tokenLeakedInStdout = stdoutBuf.includes(token) || stderrBuf.includes(token);
  return { proc, port, baseUrl: `http://127.0.0.1:${port}`, token, tokenLeakedInStdout };
}

function runSubsystemChecks() {
  const checks = [];
  const defects = [];
  const cmds = [
    ["hub-mcp", process.execPath, ["hub-mcp/selftest.mjs"]],
    ["qr-totp", process.execPath, ["ops/qr-totp.mjs", "--selftest"]],
    ["lesson-distill-trigger", process.execPath, ["ops/lesson-distill-trigger.mjs", "--selftest"]],
    ["mizan-update", process.execPath, ["ops/mizan-update.mjs", "--selftest"]],
    ["lint-hygiene", process.execPath, ["ops/lint-hygiene.mjs", "--selftest"]],
    ["viz-render", process.execPath, ["ops/viz-render.mjs", "--selftest"]],
    ["performance-sim", process.platform === "win32" ? "python" : "python3", ["ops/performance-sim.py", "--selftest"]],
    ["map-eval", process.platform === "win32" ? "python" : "python3", ["ops/map-eval.py"]],
  ];
  for (const [id, exe, args] of cmds) {
    const t0 = Date.now();
    const res = spawnSync(exe, args, { cwd: REAL_BRAIN_ROOT, encoding: "utf8", windowsHide: true, timeout: 45000 });
    const ms = Date.now() - t0;
    const ok = (res.status ?? 1) === 0;
    checks.push({ id: `subsystem:${id}`, ok, detail: ok ? `PASS (${ms}ms)` : (res.stderr || res.stdout || `exit ${res.status}`).trim().slice(-240) });
    if (!ok) defects.push({ severity: "P1", area: `subsystem:${id}`, detail: checks[checks.length - 1].detail });
  }
  return { ok: defects.length === 0, passed: checks.filter((c) => c.ok).length, failed: defects.length, checks, defects };
}

async function main() {
  const started = Date.now();
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const repIdx = args.indexOf("--report");
  const reportPath = repIdx >= 0 && args[repIdx + 1] ? path.resolve(args[repIdx + 1]) : null;

  const tmpBrain = buildIsolatedBrainFixture();
  let server = null;
  try {
    server = await startEphemeralServer(tmpBrain);

    const bootCheck = {
      id: "boot:no-stdout-token-leak",
      ok: !server.tokenLeakedInStdout,
      detail: server.tokenLeakedInStdout ? "CRITICAL: Bearer token appeared in server stdout/stderr!" : "0 token bytes in stdout/stderr",
    };

    // Run browser E2E first (clean state + accurate nav timing), then stress + destructive security fuzzing
    const browserRes = await runBrowserE2E({ baseUrl: server.baseUrl, token: server.token, opsDir: path.join(tmpBrain, "ops") });
    const stressRes = await runStressAndFuzz({ baseUrl: server.baseUrl, port: server.port, token: server.token, brainRoot: tmpBrain, serverPid: server.proc.pid });

    const subRes = runSubsystemChecks();

    const allChecks = [bootCheck, ...(browserRes.checks || []), ...(stressRes.checks || []), ...(subRes.checks || [])];
    const allDefects = [
      ...(bootCheck.ok ? [] : [{ severity: "P0", area: "boot", detail: bootCheck.detail }]),
      ...(browserRes.defects || []),
      ...(stressRes.defects || []),
      ...(subRes.defects || []),
    ];

    const passed = allChecks.filter((c) => c.ok).length;
    const failed = allChecks.length - passed;
    const ok = failed === 0 && allDefects.length === 0;
    const durationMs = Date.now() - started;

    const summary = {
      schema: "mizan.testing-squad.v1",
      timestampUtc: new Date().toISOString(),
      ok,
      durationMs,
      totals: { checks: allChecks.length, passed, failed, defects: allDefects.length },
      pillars: {
        browserE2E: { ok: browserRes.ok, passed: browserRes.passed, failed: browserRes.failed, durationMs: browserRes.durationMs, metrics: browserRes.metrics || {} },
        stressAndFuzz: { ok: stressRes.ok, passed: stressRes.passed, failed: stressRes.failed, durationMs: stressRes.durationMs, stressMetrics: stressRes.stressMetrics || {} },
        subsystems: { ok: subRes.ok, passed: subRes.passed, failed: subRes.failed },
      },
      defects: allDefects,
      checks: allChecks,
    };

    if (reportPath) {
      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      fs.writeFileSync(reportPath, JSON.stringify(summary, null, 2) + "\n", "utf8");
    }

    try {
      emitMizanEvent(
        {
          tool: "mizan-testing-squad",
          event: "qa_full_run",
          latencyMs: durationMs,
          ok,
          meta: { checks: allChecks.length, passed, failed, defects: allDefects.length },
        },
        path.join(REAL_BRAIN_ROOT, "benchmarks", "testing-squad-telemetry.jsonl")
      );
    } catch {}

    if (asJson) {
      process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
    } else {
      console.log(`Mizan Testing Squad ${ok ? "PASSED" : "FAILED"}: ${passed}/${allChecks.length} checks, ${allDefects.length} defect(s) in ${(durationMs / 1000).toFixed(2)}s`);
      if (allDefects.length) {
        for (const d of allDefects) {
          console.error(`  [${d.severity}] ${d.area}: ${d.detail}`);
        }
      }
    }
    process.exit(ok ? 0 : 1);
  } finally {
    if (server?.proc) {
      try { server.proc.kill(); } catch {}
    }
    await new Promise((r) => setTimeout(r, 200));
    try { fs.rmSync(tmpBrain, { recursive: true, force: true }); } catch {}
  }
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === __filename.toLowerCase()) {
  main().catch((err) => {
    console.error("Testing Squad fatal:", err.message);
    process.exit(1);
  });
}
