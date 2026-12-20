#!/usr/bin/env node
/**
 * Isolated selftest for the optional ai-os kernel plugin (ops/kernel-plugin.mjs + Action Center proxy).
 * Uses a fake HTTP kernel on a random ephemeral port (NEVER 7411) and temporary directories (NEVER real LESSONS.md).
 * Zero external dependencies (Node 24 built-ins only).
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createKernelSupervisor,
  drainPendingLessons,
  launchKernelIfNeeded,
  loadAiOsPluginConfig,
  syncAgentsFromLessons,
  verifyLessonsAgainstKernel,
} from "./kernel-plugin.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

function createFakeKernel() {
  const state = {
    healthy: true,
    failPostMatch: null,
    candidates: [
      { id: "C1", rule: "[tool] Always run selftest on random ports.", scope: "global", evidence: "selftest", source: "learn", status: "Candidate" },
    ],
    validated: [
      { id: "L1", rule: "Keep lessons synced through the kernel.", scope: "global", evidence: "2026-12-03", source: "LESSONS.md", status: "Validated" },
    ],
    posted: [],
    statusCalls: [],
  };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch {}

      if (req.method === "GET" && u.pathname === "/health") {
        res.writeHead(state.healthy ? 200 : 503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: state.healthy ? "ok" : "down" }));
        return;
      }

      if (req.method === "GET" && u.pathname === "/lessons") {
        const st = (u.searchParams.get("status") || "").toLowerCase();
        const out = st === "candidate" ? state.candidates : state.validated;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(out));
        return;
      }

      if (req.method === "POST" && u.pathname === "/lessons") {
        if (state.failPostMatch && body?.rule?.includes(state.failPostMatch)) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "injected failure" }));
          return;
        }
        state.posted.push(body);
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "P" + state.posted.length, ...body }));
        return;
      }

      const m = u.pathname.match(/^\/lessons\/([^/]+)\/status$/);
      if (req.method === "POST" && m) {
        const id = decodeURIComponent(m[1]);
        state.statusCalls.push({ id, status: body?.status });
        const idx = state.candidates.findIndex((c) => c.id === id);
        if (idx >= 0) {
          const [item] = state.candidates.splice(idx, 1);
          if (body?.status === "Validated") state.validated.push({ ...item, status: "Validated" });
        }
        res.writeHead(204);
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });

  return { server, state };
}

async function waitForServer(url, token, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/state`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(30000),
      });
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for Action Center at ${url}`);
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-kernel-selftest-"));
const tmpBrain = path.join(tmpRoot, "brain");
const tmpHome = path.join(tmpRoot, "home");
fs.mkdirSync(path.join(tmpBrain, "ops"), { recursive: true });
fs.mkdirSync(tmpHome, { recursive: true });

let fakeServer = null;
let acProc = null;

try {
  // 1. Missing plugin -> "not installed", nothing fails
  const missingCfg = loadAiOsPluginConfig(tmpBrain);
  assert.equal(missingCfg.installed, false);
  const missingLaunch = await launchKernelIfNeeded(tmpBrain);
  assert.equal(missingLaunch.status, "not_installed");
  const missingVerify = await verifyLessonsAgainstKernel(tmpBrain);
  assert.equal(missingVerify.ok, true);
  assert.equal(missingVerify.skipped, true);

  // Missing exe path in plugins.json -> still not installed
  fs.writeFileSync(
    path.join(tmpBrain, "ops", "plugins.json"),
    JSON.stringify({ "ai-os": { exe: path.join(tmpRoot, "does-not-exist.exe"), url: "http://127.0.0.1:1" } }),
    "utf8"
  );
  assert.equal(loadAiOsPluginConfig(tmpBrain).installed, false);

  // 2. Start fake kernel on random ephemeral port
  const fake = createFakeKernel();
  fakeServer = fake.server;
  await new Promise((resolve) => fakeServer.listen(0, "127.0.0.1", resolve));
  const kernelPort = fakeServer.address().port;
  assert.notEqual(kernelPort, 7411, "selftest must never use port 7411");
  const kernelUrl = `http://127.0.0.1:${kernelPort}`;

  const dummyExe = path.join(tmpRoot, "fake-kernel.exe");
  fs.writeFileSync(dummyExe, "stub", "utf8");
  fs.writeFileSync(
    path.join(tmpBrain, "ops", "plugins.json"),
    JSON.stringify({ "ai-os": { exe: dummyExe, url: kernelUrl } }, null, 2),
    "utf8"
  );
  fs.writeFileSync(path.join(tmpBrain, "AGENTS-CORE.md"), "# Core Rules\n- Rule A\n\n", "utf8");
  fs.writeFileSync(
    path.join(tmpBrain, "LESSONS.md"),
    "# Lessons\n\n<!-- ai-os:lessons:start -->\n- [process] Keep lessons synced through the kernel. (2026-12-03)\n<!-- ai-os:lessons:end -->\n",
    "utf8"
  );

  assert.equal(loadAiOsPluginConfig(tmpBrain).installed, true);

  // 3. Pending drain: partial failure keeps file, full success deletes file
  const pendingPath = path.join(tmpBrain, "LESSONS-PENDING.jsonl");
  const p1 = { rule: "[tool] First pending lesson.", scope: "global", evidence: "test", source: "learn" };
  const p2 = { rule: "[tool] FAIL_ME second pending lesson.", scope: "global", evidence: "test", source: "learn" };
  fs.writeFileSync(pendingPath, JSON.stringify(p1) + "\n" + JSON.stringify(p2) + "\n", "utf8");

  fake.state.failPostMatch = "FAIL_ME";
  const partial = await drainPendingLessons(tmpBrain, kernelUrl);
  assert.equal(partial.ok, false);
  assert.equal(partial.drained, 1);
  assert.equal(partial.remaining, 1);
  assert.equal(fs.existsSync(pendingPath), true, "LESSONS-PENDING.jsonl must remain when any row fails");

  fake.state.failPostMatch = null;
  const activityEvents = [];
  const spawnCalls = [];
  const supervisor = createKernelSupervisor({
    brainRoot: tmpBrain,
    logActivity: (e) => activityEvents.push(e),
    backoffScheduleMs: [60000],
    spawnFn: (exe) => {
      spawnCalls.push(exe);
      return { pid: 99999, unref() {} };
    },
  });

  const healthyTick = await supervisor.tick();
  assert.equal(healthyTick.status, "healthy");
  assert.equal(fs.existsSync(pendingPath), false, "LESSONS-PENDING.jsonl must be deleted when all rows succeed");
  assert.equal(fake.state.posted.length, 2);
  assert.ok(activityEvents.some((e) => e.action === "kernel_pending_drain"));

  // 4. Supervision backoff when kernel turns unhealthy
  fake.state.healthy = false;
  const down1 = await supervisor.tick();
  assert.equal(down1.restartAttempts, 1);
  assert.ok(activityEvents.some((e) => e.action === "kernel_restart"));
  const down2 = await supervisor.tick();
  assert.equal(down2.restartAttempts, 1, "second tick inside backoff window must not retry");
  fake.state.healthy = true;

  // 5. Hand-edit guard (verifyLessonsAgainstKernel)
  const cleanVerify = await verifyLessonsAgainstKernel(tmpBrain);
  assert.equal(cleanVerify.ok, true);
  assert.equal(cleanVerify.checked, 1);

  fs.writeFileSync(
    path.join(tmpBrain, "LESSONS.md"),
    "# Lessons\n\n<!-- ai-os:lessons:start -->\n- [process] Keep lessons synced through the kernel. (2026-12-03)\n- [process] Sneaky hand edit not in kernel. (2026-12-03)\n<!-- ai-os:lessons:end -->\n",
    "utf8"
  );
  const dirtyVerify = await verifyLessonsAgainstKernel(tmpBrain);
  assert.equal(dirtyVerify.ok, false, "hand-edited lesson inside markers must fail guard");
  assert.equal(dirtyVerify.extras.length, 1);

  // Restore clean LESSONS.md for Action Center proxy test
  fs.writeFileSync(
    path.join(tmpBrain, "LESSONS.md"),
    "# Lessons\n\n<!-- ai-os:lessons:start -->\n- [process] Keep lessons synced through the kernel. (2026-12-03)\n<!-- ai-os:lessons:end -->\n",
    "utf8"
  );

  // 6. Action Center Bearer-auth proxy + getKaizenCandidates + agent sync on Validate
  // Pre-seed one agent file so we verify .bak creation
  fs.mkdirSync(path.join(tmpHome, ".codex"), { recursive: true });
  fs.writeFileSync(path.join(tmpHome, ".codex", "AGENTS.md"), "old codex content\n", "utf8");
  // Seed one pending row to test getKaizenCandidates parsing (we pause drain by making /health fail during boot? No, drain only runs on tick; test getKaizenCandidates directly via /api/state before drain or after writing row)
  const acPort = await getFreePort();
  const acToken = "a".repeat(48);
  fs.writeFileSync(path.join(tmpBrain, "ops", ".ac-token"), acToken + "\n", "utf8");

  acProc = spawn(process.execPath, [path.join(REPO_ROOT, "action-center", "server.mjs")], {
    env: {
      ...process.env,
      BRAIN_ROOT: tmpBrain,
      BRAIN_AC_PORT: String(acPort),
      BRAIN_SYNC_HOME: tmpHome,
      BRAIN_KERNEL_POLL_MS: "600000",
    },
    stdio: "ignore",
  });

  const acUrl = `http://127.0.0.1:${acPort}`;
  await waitForServer(acUrl, acToken);

  // Unauthenticated request rejected with 401
  const unauth = await fetch(`${acUrl}/api/lessons/candidates`);
  assert.equal(unauth.status, 401);

  // Authenticated GET /api/lessons/candidates
  const candRes = await fetch(`${acUrl}/api/lessons/candidates`, {
    headers: { Authorization: `Bearer ${acToken}` },
  });
  assert.equal(candRes.status, 200);
  const candData = await candRes.json();
  assert.equal(candData.installed, true);
  assert.equal(candData.items.length, 1);
  assert.equal(candData.items[0].id, "C1");

  // Write a {rule, scope, evidence, source} pending row and verify /api/state kaizenCandidates parses it
  fs.writeFileSync(
    pendingPath,
    JSON.stringify({ rule: "[tool] Pending rule format check.", scope: "stack:dotnet", evidence: "test", source: "learn" }) + "\n",
    "utf8"
  );
  const stateRes = await fetch(`${acUrl}/api/state`, {
    headers: { Authorization: `Bearer ${acToken}` },
  });
  const stateData = await stateRes.json();
  assert.equal(stateData.kaizenCandidates[0].domain_tag, "tool");
  assert.equal(stateData.kaizenCandidates[0].root_cause_summary, "Pending rule format check.");
  assert.equal(stateData.kaizenCandidates[0].scope, "stack:dotnet");

  // POST /api/lessons/C1/status -> Validated -> proxies to kernel, logs activity, syncs agents with .bak
  const valRes = await fetch(`${acUrl}/api/lessons/C1/status`, {
    method: "POST",
    headers: { Authorization: `Bearer ${acToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ status: "Validated" }),
  });
  assert.equal(valRes.status, 200);
  const valData = await valRes.json();
  assert.equal(valData.ok, true);
  assert.equal(valData.agentSync.ok, true);
  assert.equal(valData.agentSync.synced.length, 3);
  assert.equal(fake.state.statusCalls.length, 1);
  assert.equal(fake.state.statusCalls[0].status, "Validated");

  // Check synced agent files + .bak
  const codexFile = fs.readFileSync(path.join(tmpHome, ".codex", "AGENTS.md"), "utf8");
  assert.ok(codexFile.includes("<!-- brain-v2:identity:codex -->"));
  assert.ok(codexFile.includes("Keep lessons synced through the kernel."));
  const codexBaks = fs.readdirSync(path.join(tmpHome, ".codex")).filter((f) => f.startsWith("AGENTS.md.bak-"));
  assert.equal(codexBaks.length, 1);
  assert.ok(fs.existsSync(path.join(tmpHome, ".gemini", "GEMINI.md")));
  assert.ok(fs.existsSync(path.join(tmpHome, ".config", "opencode", "AGENTS.md")));

  // Check activity log recorded the review
  const actRaw = fs.readFileSync(path.join(tmpBrain, "ops", "ACTIVITY-LOG.jsonl"), "utf8");
  assert.ok(actRaw.includes("lesson_review"));

  console.log("PASS: ops/kernel-selftest.mjs (all 6 ai-os plugin checks passed)");
} finally {
  if (acProc) {
    try { acProc.kill(); } catch {}
  }
  if (fakeServer) {
    await new Promise((r) => fakeServer.close(r));
  }
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {}
}
