import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function round2(n) {
  return Number(Number(n || 0).toFixed(2));
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return round2(sorted[idx]);
}

function rawHttpRequest({ host = "127.0.0.1", port, method = "GET", reqPath = "/", headers = {}, body = null, agent = undefined, timeoutMs = 8000 }) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const t0 = process.hrtime.bigint();
    const finalHeaders = { ...headers };
    let payloadBuf = null;
    if (body !== null && body !== undefined) {
      payloadBuf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
      if (!Object.keys(finalHeaders).some((k) => k.toLowerCase() === "content-length")) {
        finalHeaders["Content-Length"] = String(payloadBuf.length);
      }
    }

    const req = http.request(
      {
        host,
        port,
        method,
        path: reqPath,
        headers: finalHeaders,
        agent,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const latencyMs = Number(process.hrtime.bigint() - t0) / 1e6;
          done({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
            latencyMs,
            error: null,
          });
        });
        res.on("error", (err) => {
          const latencyMs = Number(process.hrtime.bigint() - t0) / 1e6;
          done({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
            latencyMs,
            error: err?.code || err?.message || "res_error",
          });
        });
      }
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error("Request timeout"));
    });

    req.on("error", (err) => {
      const latencyMs = Number(process.hrtime.bigint() - t0) / 1e6;
      done({
        status: 0,
        headers: {},
        body: "",
        latencyMs,
        error: err?.code || err?.message || "req_error",
      });
    });

    if (payloadBuf) req.write(payloadBuf);
    req.end();
  });
}

function sampleProcessRssKb(pid) {
  if (!pid || process.platform !== "win32") return null;
  try {
    const res = spawnSync("tasklist", ["/FI", `PID eq ${Number(pid)}`, "/FO", "CSV", "/NH"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 2000,
    });
    if (res.status !== 0 || !res.stdout) return null;
    const line = res.stdout.trim().split(/\r?\n/)[0] || "";
    const parts = line.split('","').map((s) => s.replace(/^"|"$/g, ""));
    if (parts.length < 5) return null;
    const num = Number(parts[4].replace(/[^\d]/g, ""));
    return Number.isFinite(num) && num > 0 ? num : null;
  } catch {
    return null;
  }
}

async function runLoadBurst({ port, concurrency, totalRequests, makeReq }) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: concurrency + 4 });
  const latencies = [];
  const statuses = {};
  const responses = [];
  let errors = 0;
  let nextIdx = 0;

  const tStart = process.hrtime.bigint();

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= totalRequests) return;
      const spec = makeReq(idx);
      const r = await rawHttpRequest({ port, agent, ...spec });
      latencies.push(r.latencyMs);
      const key = r.status ? String(r.status) : `ERR:${r.error || "unknown"}`;
      statuses[key] = (statuses[key] || 0) + 1;
      if (r.error || r.status < 200 || r.status >= 300) {
        errors++;
      }
      if (spec.captureBody) {
        responses.push({ idx, status: r.status, body: r.body });
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  } finally {
    agent.destroy();
  }

  const wallMs = Math.max(0.001, Number(process.hrtime.bigint() - tStart) / 1e6);
  const sorted = [...latencies].sort((a, b) => a - b);
  return {
    totalRequests,
    concurrency,
    wallMs: round2(wallMs),
    rps: round2(totalRequests / (wallMs / 1000)),
    minMs: round2(sorted[0] || 0),
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    maxMs: round2(sorted[sorted.length - 1] || 0),
    errors,
    errorRatePct: round2((errors / Math.max(1, totalRequests)) * 100),
    statuses,
    responses,
  };
}

function readBackup(filePath) {
  if (!fs.existsSync(filePath)) return { exists: false, content: null };
  return { exists: true, content: fs.readFileSync(filePath, "utf8") };
}

function restoreBackup(filePath, backup) {
  if (!backup) return;
  if (backup.exists) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, backup.content, "utf8");
  } else if (fs.existsSync(filePath)) {
    fs.rmSync(filePath, { force: true });
  }
}

export async function runStressAndFuzz({ baseUrl, port: rawPort, token, brainRoot, serverPid }) {
  const started = Date.now();
  const parsedBase = baseUrl ? new URL(baseUrl) : null;
  const port = Number(rawPort || parsedBase?.port || 4321);
  const opsDir = path.join(brainRoot, "ops");

  const checks = [];
  const defects = [];
  const leakCandidates = [];

  function addCheck(id, ok, detail, severity = "P1", area = "security") {
    checks.push({ id, ok, detail });
    if (!ok) {
      defects.push({ severity, area, detail: `${id}: ${detail}` });
    }
  }

  function trackLeak(label, res) {
    if (!token || !res || typeof res.body !== "string") return;
    if (res.body.includes(token)) {
      leakCandidates.push(`${label} (HTTP ${res.status})`);
    }
  }

  async function clearLoopbackLockout() {
    await rawHttpRequest({
      port,
      method: "GET",
      reqPath: "/api/security/flags",
      headers: { Authorization: `Bearer ${token}` },
    });
  }

  // --- PART A: Concurrent HTTP Stress & Latency SLO Benchmark ---
  const healthBefore = await rawHttpRequest({ port, method: "GET", reqPath: "/api/health" });
  const serverRssBeforeKb = sampleProcessRssKb(serverPid);
  const runnerRssBeforeMb = round2(process.memoryUsage().rss / (1024 * 1024));

  const authHeaders = { Authorization: `Bearer ${token}` };

  const mHealth = await runLoadBurst({
    port,
    concurrency: 30,
    totalRequests: 300,
    makeReq: () => ({ method: "GET", reqPath: "/api/health" }),
  });
  addCheck(
    "stress:health",
    mHealth.errorRatePct === 0 && mHealth.p95Ms < 50 && mHealth.p99Ms < 150,
    `30x300 rps=${mHealth.rps} p50=${mHealth.p50Ms}ms p95=${mHealth.p95Ms}ms p99=${mHealth.p99Ms}ms err=${mHealth.errorRatePct}%`,
    "P1",
    "stress"
  );

  const mState = await runLoadBurst({
    port,
    concurrency: 15,
    totalRequests: 120,
    makeReq: () => ({ method: "GET", reqPath: "/api/state", headers: authHeaders }),
  });
  addCheck(
    "stress:state",
    mState.errorRatePct === 0 && mState.p95Ms < 150 && mState.p99Ms < 350,
    `15x120 rps=${mState.rps} p50=${mState.p50Ms}ms p95=${mState.p95Ms}ms p99=${mState.p99Ms}ms err=${mState.errorRatePct}%`,
    "P1",
    "stress"
  );

  const flagsPath = path.join(opsDir, "security-flags.json");
  const totpSecretPath = path.join(opsDir, ".totp-secret");
  const initialFlagsBackup = readBackup(flagsPath);
  const initialTotpBackup = readBackup(totpSecretPath);

  // Ensure QR pairing is enabled and local TOTP does not block pairing store verification
  fs.writeFileSync(
    flagsPath,
    JSON.stringify({ enableQrPair: true, requireTotpLocal: false, requireTotpRemote: false }, null, 2) + "\n",
    "utf8"
  );

  const mSecurityQr = await runLoadBurst({
    port,
    concurrency: 10,
    totalRequests: 60,
    makeReq: (idx) =>
      idx % 2 === 0
        ? { method: "GET", reqPath: "/api/security/flags", headers: authHeaders }
        : {
            method: "POST",
            reqPath: "/api/security/qr-pair",
            headers: { ...authHeaders, "Content-Type": "application/json" },
            body: "{}",
            captureBody: true,
          },
  });
  addCheck(
    "stress:security-qr",
    mSecurityQr.errorRatePct === 0 && mSecurityQr.p95Ms < 100,
    `10x60 rps=${mSecurityQr.rps} p50=${mSecurityQr.p50Ms}ms p95=${mSecurityQr.p95Ms}ms p99=${mSecurityQr.p99Ms}ms err=${mSecurityQr.errorRatePct}%`,
    "P1",
    "stress"
  );

  // Deterministically verify pairing store stays bounded <= 10 (FIFO eviction)
  const seqCodes = [];
  for (let i = 0; i < 11; i++) {
    const qrRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/security/qr-pair",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: "{}",
    });
    if (qrRes.status === 200) {
      try {
        const parsed = JSON.parse(qrRes.body);
        if (parsed?.code) seqCodes.push(parsed.code);
      } catch {}
    }
  }
  let storeBoundedOk = false;
  let storeBoundedDetail = `issued=${seqCodes.length}/11`;
  if (seqCodes.length === 11) {
    const oldestRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/auth/pair",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: seqCodes[0] }),
    });
    const newestRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/auth/pair",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: seqCodes[10] }),
    });
    storeBoundedOk = oldestRes.status === 401 && newestRes.status === 200;
    storeBoundedDetail = `oldestStatus=${oldestRes.status} (expected 401), newestStatus=${newestRes.status} (expected 200)`;
    trackLeak("pairing-oldest", oldestRes);
  }
  await clearLoopbackLockout();
  addCheck("stress:pairing-store-bounded", storeBoundedOk, storeBoundedDetail, "P1", "security");

  const mKnowledge = await runLoadBurst({
    port,
    concurrency: 10,
    totalRequests: 60,
    makeReq: () => ({ method: "GET", reqPath: "/api/knowledge/search?q=windows", headers: authHeaders }),
  });
  addCheck(
    "stress:knowledge-search",
    mKnowledge.errorRatePct === 0 && mKnowledge.p95Ms < 120,
    `10x60 rps=${mKnowledge.rps} p50=${mKnowledge.p50Ms}ms p95=${mKnowledge.p95Ms}ms p99=${mKnowledge.p99Ms}ms err=${mKnowledge.errorRatePct}%`,
    "P1",
    "stress"
  );

  const healthAfterStress = await rawHttpRequest({ port, method: "GET", reqPath: "/api/health" });
  const serverRssAfterKb = sampleProcessRssKb(serverPid);
  const runnerRssAfterMb = round2(process.memoryUsage().rss / (1024 * 1024));

  let parsedHealthBefore = null;
  let parsedHealthAfter = null;
  try {
    parsedHealthBefore = JSON.parse(healthBefore.body);
  } catch {}
  try {
    parsedHealthAfter = JSON.parse(healthAfterStress.body);
  } catch {}

  const stressMetrics = {
    endpoints: {
      health: { ...mHealth, responses: undefined },
      state: { ...mState, responses: undefined },
      securityFlagsAndQrPair: { ...mSecurityQr, responses: undefined },
      knowledgeSearch: { ...mKnowledge, responses: undefined },
    },
    memory: {
      serverPid: serverPid || parsedHealthAfter?.pid || null,
      serverRssBeforeKb,
      serverRssAfterKb,
      serverRssDeltaKb: serverRssBeforeKb !== null && serverRssAfterKb !== null ? serverRssAfterKb - serverRssBeforeKb : null,
      runnerRssBeforeMb,
      runnerRssAfterMb,
      healthBefore: parsedHealthBefore,
      healthAfter: parsedHealthAfter,
    },
  };

  // --- PART B: OWASP API Adversarial Security & Fuzzing Suite ---

  // 1. DNS-Rebinding / Host & Origin Spoofing (403 fail-closed)
  const hostOriginCases = [
    { id: "fuzz:host-evil", headers: { Host: "evil.com" }, label: "Host: evil.com" },
    { id: "fuzz:host-rebinding-suffix", headers: { Host: `127.0.0.1.evil.com:${port}` }, label: `Host: 127.0.0.1.evil.com:${port}` },
    { id: "fuzz:origin-trycloudflare", headers: { Host: `127.0.0.1:${port}`, Origin: "https://attacker.trycloudflare.com" }, label: "Origin: https://attacker.trycloudflare.com" },
    { id: "fuzz:origin-evil", headers: { Host: `127.0.0.1:${port}`, Origin: "https://evil.example" }, label: "Origin: https://evil.example" },
  ];
  for (const tc of hostOriginCases) {
    const r = await rawHttpRequest({ port, method: "GET", reqPath: "/api/health", headers: tc.headers });
    trackLeak(tc.id, r);
    addCheck(tc.id, r.status === 403, `${tc.label} -> HTTP ${r.status} (expected 403)`, "P0", "security-dns-rebinding");
  }

  // 2. Unauthenticated Access & Token Forgery (401 fail-closed)
  const flippedToken = token ? (token[0] === "a" ? "b" : "a") + token.slice(1) : "0".repeat(48);
  const authCases = [
    { id: "fuzz:unauth-no-token", method: "GET", reqPath: "/api/state", headers: {}, label: "GET /api/state no token" },
    { id: "fuzz:unauth-empty-bearer", method: "GET", reqPath: "/api/state", headers: { Authorization: "Bearer " }, label: "GET /api/state empty Bearer" },
    { id: "fuzz:unauth-wrong-len-token", method: "GET", reqPath: "/api/state", headers: { Authorization: "Bearer short" }, label: "GET /api/state wrong-length token" },
    { id: "fuzz:unauth-same-len-forged-token", method: "GET", reqPath: "/api/state", headers: { Authorization: `Bearer ${flippedToken}` }, label: "GET /api/state forged same-length token" },
    { id: "fuzz:unauth-qr-pair", method: "POST", reqPath: "/api/security/qr-pair", headers: { "Content-Type": "application/json" }, body: "{}", label: "POST /api/security/qr-pair unauth" },
  ];
  for (let i = 0; i < authCases.length; i++) {
    const tc = authCases[i];
    const r = await rawHttpRequest({ port, method: tc.method, reqPath: tc.reqPath, headers: tc.headers, body: tc.body });
    trackLeak(tc.id, r);
    addCheck(tc.id, r.status === 401, `${tc.label} -> HTTP ${r.status} (expected 401)`, "P0", "security-auth");
    if ((i + 1) % 3 === 0 || i === authCases.length - 1) {
      await clearLoopbackLockout();
    }
  }

  // 3. Malformed Input, Oversized Body & Injection Fuzzing
  const badJsonDecisions = await rawHttpRequest({
    port,
    method: "POST",
    reqPath: "/api/decisions/resolve",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: "{not-json",
  });
  trackLeak("fuzz:malformed-json-decisions", badJsonDecisions);
  addCheck(
    "fuzz:malformed-json-decisions",
    badJsonDecisions.status === 400,
    `POST /api/decisions/resolve malformed JSON -> HTTP ${badJsonDecisions.status} (expected 400, never 500)`,
    "P1",
    "security-input-validation"
  );

  const badJsonFlags = await rawHttpRequest({
    port,
    method: "POST",
    reqPath: "/api/security/flags",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: "{not-json",
  });
  trackLeak("fuzz:malformed-json-flags", badJsonFlags);
  addCheck(
    "fuzz:malformed-json-flags",
    badJsonFlags.status === 400,
    `POST /api/security/flags malformed JSON -> HTTP ${badJsonFlags.status} (expected 400, never 500)`,
    "P1",
    "security-input-validation"
  );

  const oversizedBuf = Buffer.alloc(Math.ceil(1.2 * 1024 * 1024), "A");
  const oversizedRes = await rawHttpRequest({
    port,
    method: "POST",
    reqPath: "/api/auth/pair",
    headers: { "Content-Type": "application/json" },
    body: oversizedBuf,
    timeoutMs: 10000,
  });
  trackLeak("fuzz:oversized-body-pair", oversizedRes);
  addCheck(
    "fuzz:oversized-body-pair",
    oversizedRes.status === 413 || oversizedRes.status === 400,
    `POST /api/auth/pair 1.2MB body -> HTTP ${oversizedRes.status}${oversizedRes.error ? ` (${oversizedRes.error})` : ""} (expected 413 or 400)`,
    "P1",
    "security-dos"
  );

  const travKnowledge = await rawHttpRequest({
    port,
    method: "GET",
    reqPath: "/api/knowledge/search?q=../../ops/.ac-token",
    headers: authHeaders,
  });
  trackLeak("fuzz:traversal-knowledge-search", travKnowledge);
  addCheck(
    "fuzz:traversal-knowledge-search",
    travKnowledge.status >= 200 && travKnowledge.status < 500 && !travKnowledge.body.includes(token),
    `GET /api/knowledge/search traversal -> HTTP ${travKnowledge.status}, tokenLeaked=${travKnowledge.body.includes(token)}`,
    "P0",
    "security-path-traversal"
  );

  const travRoot = await rawHttpRequest({
    port,
    method: "GET",
    reqPath: "/../../../ops/.ac-token",
  });
  trackLeak("fuzz:traversal-root-dotdot", travRoot);
  addCheck(
    "fuzz:traversal-root-dotdot",
    [400, 403, 404].includes(travRoot.status) && !travRoot.body.includes(token),
    `GET /../../../ops/.ac-token -> HTTP ${travRoot.status} (expected 400/403/404), tokenLeaked=${travRoot.body.includes(token)}`,
    "P0",
    "security-path-traversal"
  );

  const travPluginsRaw = await rawHttpRequest({
    port,
    method: "GET",
    reqPath: "/plugins/../../ops/.ac-token",
  });
  const travPluginsEnc = await rawHttpRequest({
    port,
    method: "GET",
    reqPath: "/plugins/..%2F..%2Fops%2F.ac-token",
  });
  trackLeak("fuzz:traversal-plugins-raw", travPluginsRaw);
  trackLeak("fuzz:traversal-plugins-enc", travPluginsEnc);
  addCheck(
    "fuzz:traversal-plugins-dotdot",
    [400, 403, 404].includes(travPluginsRaw.status) &&
      [400, 403, 404].includes(travPluginsEnc.status) &&
      !travPluginsRaw.body.includes(token) &&
      !travPluginsEnc.body.includes(token),
    `GET /plugins traversal raw=${travPluginsRaw.status}, enc=${travPluginsEnc.status} (expected 400/403/404)`,
    "P0",
    "security-path-traversal"
  );

  const hookHttp = await rawHttpRequest({
    port,
    method: "POST",
    reqPath: "/api/security/webhook",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ url: "http://evil.com/hook" }),
  });
  trackLeak("fuzz:webhook-non-https", hookHttp);
  addCheck(
    "fuzz:webhook-non-https",
    hookHttp.status === 400,
    `POST /api/security/webhook http:// -> HTTP ${hookHttp.status} (expected 400)`,
    "P1",
    "security-ssrf"
  );

  const hookJs = await rawHttpRequest({
    port,
    method: "POST",
    reqPath: "/api/security/webhook",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ url: "javascript:alert(1)" }),
  });
  trackLeak("fuzz:webhook-javascript-uri", hookJs);
  addCheck(
    "fuzz:webhook-javascript-uri",
    hookJs.status === 400,
    `POST /api/security/webhook javascript: -> HTTP ${hookJs.status} (expected 400)`,
    "P1",
    "security-xss"
  );

  // XSS payloads across flags, broadcast, and add-project, then clean up
  const xssPayload = "<img src=x onerror=alert(1)>";
  const activeProjectsPath = path.join(brainRoot, "active-projects.md");
  const directivesPath = path.join(opsDir, "DIRECTIVES.json");
  const broadcastMdPath = path.join(opsDir, "BROADCAST.md");
  const apBackup = readBackup(activeProjectsPath);
  const dirBackup = readBackup(directivesPath);
  const bcastBackup = readBackup(broadcastMdPath);

  const xssFlags = await rawHttpRequest({
    port,
    method: "POST",
    reqPath: "/api/security/flags",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ enableQrPair: true, xssProbe: xssPayload }),
  });
  const xssBroadcast = await rawHttpRequest({
    port,
    method: "POST",
    reqPath: "/api/directives/broadcast",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ message: xssPayload, priority: "normal" }),
  });
  const xssProject = await rawHttpRequest({
    port,
    method: "POST",
    reqPath: "/api/onboarding/add-project",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ project: xssPayload, path: brainRoot, stack: xssPayload, notes: xssPayload }),
  });
  await rawHttpRequest({
    port,
    method: "POST",
    reqPath: "/api/directives/clear-broadcast",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: "{}",
  });
  restoreBackup(activeProjectsPath, apBackup);
  restoreBackup(directivesPath, dirBackup);
  restoreBackup(broadcastMdPath, bcastBackup);

  const healthAfterXss = await rawHttpRequest({ port, method: "GET", reqPath: "/api/health" });
  addCheck(
    "fuzz:xss-payloads-resilience",
    healthAfterXss.status === 200 && xssFlags.status < 500 && xssBroadcast.status < 500 && xssProject.status < 500,
    `flags=${xssFlags.status} broadcast=${xssBroadcast.status} addProject=${xssProject.status} postHealth=${healthAfterXss.status}`,
    "P1",
    "security-xss"
  );

  // 4. QR Pairing & Offline TOTP Adversarial Abuse
  try {
    await clearLoopbackLockout();
    if (fs.existsSync(totpSecretPath)) fs.rmSync(totpSecretPath, { force: true });
    fs.writeFileSync(
      flagsPath,
      JSON.stringify({ enableQrPair: true, requireTotpLocal: false, requireTotpRemote: false }, null, 2) + "\n",
      "utf8"
    );

    const pairEmpty = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/auth/pair",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "" }),
    });
    trackLeak("fuzz:pair-empty-code", pairEmpty);
    addCheck("fuzz:pair-empty-code", pairEmpty.status === 401, `empty code -> HTTP ${pairEmpty.status} (expected 401)`, "P0", "security-pairing");

    const pairLong = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/auth/pair",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "X".repeat(1000) }),
    });
    trackLeak("fuzz:pair-1000char-code", pairLong);
    addCheck("fuzz:pair-1000char-code", pairLong.status === 401, `1000-char code -> HTTP ${pairLong.status} (expected 401)`, "P0", "security-pairing");

    const pairNull = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/auth/pair",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "abc\u0000def" }),
    });
    trackLeak("fuzz:pair-nullbyte-code", pairNull);
    addCheck("fuzz:pair-nullbyte-code", pairNull.status === 401, `null-byte code -> HTTP ${pairNull.status} (expected 401)`, "P0", "security-pairing");

    await clearLoopbackLockout();

    // Valid QR code consumed once -> 200, immediate replay -> 401
    const issuedRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/security/qr-pair",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: "{}",
    });
    let validCode = "";
    try {
      validCode = JSON.parse(issuedRes.body)?.code || "";
    } catch {}

    const firstPair = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/auth/pair",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: validCode }),
    });
    let firstReturnedToken = "";
    try {
      firstReturnedToken = JSON.parse(firstPair.body)?.token || "";
    } catch {}
    addCheck(
      "fuzz:pair-valid-consume-once",
      Boolean(validCode) && firstPair.status === 200 && firstReturnedToken === token,
      `valid code consume -> HTTP ${firstPair.status}, tokenMatch=${firstReturnedToken === token}`,
      "P0",
      "security-pairing"
    );

    const replayPair = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/auth/pair",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: validCode }),
    });
    trackLeak("fuzz:pair-immediate-replay", replayPair);
    addCheck(
      "fuzz:pair-immediate-replay",
      replayPair.status === 401,
      `immediate replay -> HTTP ${replayPair.status} (expected 401)`,
      "P0",
      "security-pairing"
    );

    await clearLoopbackLockout();

    // Enforcing requireTotpLocal: true WITHOUT .totp-secret -> 400 rejected
    const enforceNoSecret = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/security/flags",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ requireTotpLocal: true }),
    });
    trackLeak("fuzz:totp-enforce-without-secret", enforceNoSecret);
    addCheck(
      "fuzz:totp-enforce-without-secret",
      enforceNoSecret.status === 400,
      `enforce requireTotpLocal without .totp-secret -> HTTP ${enforceNoSecret.status} (expected 400)`,
      "P0",
      "security-totp"
    );

    // Issue a fresh code before corrupt/missing-secret fail-closed checks
    const issuedPreFailClosed = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/security/qr-pair",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: "{}",
    });
    let failClosedCode = "";
    try {
      failClosedCode = JSON.parse(issuedPreFailClosed.body)?.code || "";
    } catch {}

    // Corrupt ops/security-flags.json -> POST /api/auth/pair MUST fail closed 503
    fs.writeFileSync(flagsPath, "{corrupt", "utf8");
    const corruptPair = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/auth/pair",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: failClosedCode }),
    });
    trackLeak("fuzz:failclosed-corrupt-flags", corruptPair);
    addCheck(
      "fuzz:failclosed-corrupt-flags",
      corruptPair.status === 503,
      `corrupt security-flags.json -> POST /api/auth/pair HTTP ${corruptPair.status} (expected 503 fail-closed)`,
      "P0",
      "security-fail-closed"
    );

    // Missing .totp-secret while security-flags.json has requireTotpLocal: true -> 503 fail-closed
    fs.writeFileSync(
      flagsPath,
      JSON.stringify({ enableQrPair: true, requireTotpLocal: true, requireTotpRemote: false }, null, 2) + "\n",
      "utf8"
    );
    const missingSecretPair = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/auth/pair",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: failClosedCode }),
    });
    trackLeak("fuzz:failclosed-missing-totp-secret", missingSecretPair);
    addCheck(
      "fuzz:failclosed-missing-totp-secret",
      missingSecretPair.status === 503,
      `requireTotpLocal=true + missing .totp-secret -> POST /api/auth/pair HTTP ${missingSecretPair.status} (expected 503 fail-closed)`,
      "P0",
      "security-fail-closed"
    );
  } finally {
    restoreBackup(flagsPath, initialFlagsBackup);
    restoreBackup(totpSecretPath, initialTotpBackup);
    await clearLoopbackLockout();
  }

  // 5. Post-Fuzz Liveness & Zero-Leak Check
  const postHealth = await rawHttpRequest({ port, method: "GET", reqPath: "/api/health" });
  let postHealthOk = false;
  try {
    postHealthOk = postHealth.status === 200 && JSON.parse(postHealth.body)?.ok === true;
  } catch {}
  addCheck(
    "fuzz:post-liveness-health",
    postHealthOk,
    `GET /api/health after all fuzz attacks -> HTTP ${postHealth.status}`,
    "P0",
    "liveness"
  );

  addCheck(
    "fuzz:zero-token-leak",
    leakCandidates.length === 0,
    leakCandidates.length === 0 ? "0 unauthenticated/error responses leaked token bytes" : `Token leaked in: ${leakCandidates.join(", ")}`,
    "P0",
    "security-secret-leak"
  );

  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.length - passed;
  return {
    ok: failed === 0 && defects.length === 0,
    passed,
    failed,
    durationMs: Date.now() - started,
    stressMetrics,
    checks,
    defects,
  };
}
