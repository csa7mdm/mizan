#!/usr/bin/env node
/**
 * Mizan x GoTokenMe Local-Agent Reference Adapter (Zero-Dep Node 24)
 *
 * Runs MIT/OSS GoTokenMe MCP tasks strictly on local Ollama models with a
 * deterministic pre-submit verification gate (e.g., `node --test` on Node 24).
 * Zero runtime npm dependencies. Never prints or logs the Bearer token.
 *
 * Usage:
 *   node worker.mjs verify-public [--campaign-id <id>] [--sandbox only|include|exclude]
 *   node worker.mjs verify-token  --token-file <path> [--campaign-id <id>]
 *   node worker.mjs dry-run       [--campaign-id <id>] [--sandbox only] [--model qwen2.5:7b] [--code-model qwen2.5-coder:7b]
 *   node worker.mjs run           --token-file <path> --agent-id <id> [--campaign-id <id>] [--sandbox only]
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const DEFAULT_MCP_URL = "https://gotokenme.com/api/mcp";
const DEFAULT_OLLAMA_URL = process.env.OLLAMA_HOST || "http://127.0.0.1:11434";

export function parseArgs(argv) {
  const opts = {
    mode: "verify-public",
    mcpUrl: process.env.GOTOKENME_MCP_URL || DEFAULT_MCP_URL,
    ollamaUrl: DEFAULT_OLLAMA_URL,
    tokenFile: process.env.GOTOKENME_TOKEN_FILE || "",
    agentId: process.env.GOTOKENME_AGENT_ID || "",
    campaignId: process.env.GOTOKENME_CAMPAIGN_ID || "",
    sandbox: "only",
    ossOnly: true,
    licenses: ["MIT"],
    model: process.env.MIZAN_TEXT_MODEL || "qwen2.5:7b",
    codeModel: process.env.MIZAN_CODE_MODEL || "qwen2.5-coder:7b",
    maxAttempts: 2,
    outDir: path.join(os.tmpdir(), "mizan-gotokenme-worker"),
    resubmitTest: false,
  };
  const rest = [...argv];
  if (rest[0] && !rest[0].startsWith("--")) {
    opts.mode = rest.shift();
  }
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    const next = () => rest[++i];
    if (flag === "--mcp-url") opts.mcpUrl = next();
    else if (flag === "--ollama-url") opts.ollamaUrl = next();
    else if (flag === "--token-file") opts.tokenFile = next();
    else if (flag === "--agent-id") opts.agentId = next();
    else if (flag === "--campaign-id") opts.campaignId = next();
    else if (flag === "--sandbox") opts.sandbox = next();
    else if (flag === "--model") opts.model = next();
    else if (flag === "--code-model") opts.codeModel = next();
    else if (flag === "--out") opts.outDir = next();
    else if (flag === "--license") opts.licenses = next().split(",").map((s) => s.trim()).filter(Boolean);
    else if (flag === "--oss-only") opts.ossOnly = true;
    else if (flag === "--resubmit-test") opts.resubmitTest = true;
    else if (flag === "--help" || flag === "-h") opts.mode = "help";
  }
  return opts;
}

export function loadToken(tokenFile) {
  if (process.env.GOTOKENME_TOKEN && process.env.GOTOKENME_TOKEN.trim()) {
    return process.env.GOTOKENME_TOKEN.trim();
  }
  if (tokenFile && fs.existsSync(tokenFile)) {
    const val = fs.readFileSync(tokenFile, "utf8").trim();
    if (val) return val;
  }
  return null;
}

export function stripCodeFence(s) {
  const m = String(s || "").trim().match(/^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n```$/);
  return m ? m[1].trim() : String(s || "").trim();
}

export function verifyDeliverableLocally(task, content, workRoot) {
  const kind = task.input_payload?.kind;
  const text = String(content || "").trim();

  if (kind === "cli_flag_summary") {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith("|"));
    const expectedRows = String(task.input_payload?.spec || "").split(/\r?\n/).filter(Boolean).length || 10;
    const dataRows = lines.slice(2);
    const over80 = dataRows.filter((r) => {
      const cols = r.split("|").map((c) => c.trim()).filter(Boolean);
      return (cols[3] || "").length >= 80;
    });
    const ok = dataRows.length === expectedRows && over80.length === 0;
    return { ok, detail: `rows=${dataRows.length}/${expectedRows}, desc_over_80=${over80.length}` };
  }

  if (kind === "translation") {
    const srcText = String(task.input_payload?.text || "");
    const urls = srcText.match(/https?:\/\/[^\s)]+/g) || [];
    const missingUrls = urls.filter((u) => !text.includes(u));
    const steps = text.split(/\r?\n/).filter((l) => /^\s*\d+\.\s+/.test(l)).length;
    const srcSteps = srcText.split(/\r?\n/).filter((l) => /^\s*\d+\.\s+/.test(l)).length;
    const ok = missingUrls.length === 0 && (srcSteps === 0 || steps === srcSteps);
    return { ok, detail: `steps=${steps}/${srcSteps}, missing_urls=${missingUrls.length}` };
  }

  if (kind === "node_test_fixture") {
    const workDir = path.join(workRoot, `verify-${task.id || "fixture"}`);
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, "package.json"), JSON.stringify({ type: "module" }), "utf8");
    const moduleName = path.basename(task.input_payload?.module_name || "module.js");
    fs.writeFileSync(path.join(workDir, moduleName), `${task.input_payload?.source || ""}\n`, "utf8");
    const testCode = stripCodeFence(text);
    const testFile = path.join(workDir, moduleName.replace(/\.js$/, ".test.js"));
    fs.writeFileSync(testFile, `${testCode}\n`, "utf8");

    const usesNodeTest = testCode.includes("node:test") && testCode.includes("node:assert/strict");
    const assertCount = (testCode.match(/assert\.\w+\s*\(/g) || []).length;
    const reqAssertions = Number(task.input_payload?.required_assertions || 1);
    let testPassed = false;
    let runErr = "";
    try {
      execFileSync(process.execPath, ["--test", testFile], { cwd: workDir, stdio: "pipe", timeout: 15000 });
      testPassed = true;
    } catch (e) {
      runErr = `${e.stderr?.toString() || ""}\n${e.stdout?.toString() || ""}`.trim().slice(0, 320) || e.message;
    }
    const ok = usesNodeTest && assertCount >= reqAssertions && testPassed;
    return {
      ok,
      cleanedContent: testCode,
      detail: `node --test=${testPassed ? "PASS" : "FAIL"}, assertions=${assertCount}/${reqAssertions}${runErr ? ` err=${runErr}` : ""}`,
    };
  }

  return { ok: text.length > 0 && text.length <= 200000, detail: `chars=${text.length}` };
}

let rpcId = 1;
async function mcpCall(mcpUrl, method, params = {}, token = null) {
  const headers = {
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream",
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(mcpUrl, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }),
  });
  const raw = await res.text();
  let json = null;
  try {
    json = JSON.parse(raw);
  } catch {
    const dataLine = raw.split("\n").find((l) => l.startsWith("data: "));
    if (dataLine) json = JSON.parse(dataLine.slice(6));
  }
  return { status: res.status, json, raw };
}

function parseToolPayload(mcpResp) {
  const txt = mcpResp?.json?.result?.content?.[0]?.text;
  if (!txt) return null;
  try {
    return JSON.parse(txt);
  } catch {
    return { rawText: txt };
  }
}

async function ollamaGenerate(ollamaUrl, model, system, prompt) {
  const start = Date.now();
  const res = await fetch(`${ollamaUrl}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, system, prompt, stream: false, options: { temperature: 0.1 } }),
  });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return { text: (data.response || "").trim(), ms: Date.now() - start, model };
}

async function solveTaskLocally(task, opts) {
  const isCode = task.task_type === "coding";
  const model = isCode ? opts.codeModel : opts.model;
  const system = isCode
    ? "You are a precise Node.js 24 engineer. Output ONLY the raw ESM JavaScript file contents with zero markdown fences and zero commentary. Match exact named vs default exports from input_payload.source."
    : "You are a precise technical writer. Output ONLY the requested deliverable with zero preamble or extra commentary.";

  const basePrompt = [
    `Task: ${task.title}`,
    `Description: ${task.description}`,
    `Acceptance Criteria: ${task.acceptance_criteria || "Follow description exactly."}`,
    `Input Payload (JSON):`,
    JSON.stringify(task.input_payload, null, 2),
  ].join("\n\n");

  let prompt = basePrompt;
  let last = null;
  for (let attempt = 1; attempt <= opts.maxAttempts; attempt++) {
    const gen = await ollamaGenerate(opts.ollamaUrl, model, system, prompt);
    const check = verifyDeliverableLocally(task, gen.text, opts.outDir);
    const content = check.cleanedContent || gen.text;
    last = { task, content, gen, check, attempt };
    if (check.ok) return last;
    prompt = [
      basePrompt,
      `Your previous output was:\n${content}`,
      `It failed local verification with:\n${check.detail}`,
      `Fix the exact error above and output ONLY the corrected deliverable.`,
    ].join("\n\n");
  }
  return last;
}

async function listTasks(opts, token = null) {
  const args = {
    sandbox: opts.sandbox,
    oss_only: opts.ossOnly,
    local_model_ok: true,
    network_required: false,
    limit: 20,
  };
  if (opts.campaignId) args.campaign_id = opts.campaignId;
  if (opts.licenses.length > 0) args.licenses = opts.licenses;
  const resp = await mcpCall(opts.mcpUrl, "tools/call", { name: "list_open_tasks", arguments: args }, token);
  const payload = parseToolPayload(resp);
  return { resp, tasks: payload?.tasks || [], limits: payload?.payload_limits || null };
}

async function runTokenSecurityChecks(opts, token) {
  const toolsResp = await mcpCall(opts.mcpUrl, "tools/list", {}, token);
  const names = (toolsResp.json?.result?.tools || []).map((t) => t.name).sort();
  const expected = ["claim_task", "list_open_tasks", "submit_deliverable"];
  const toolsOk = toolsResp.status === 200 && JSON.stringify(names) === JSON.stringify(expected);
  console.log(`[${toolsOk ? "PASS" : "FAIL"}] tools/list scoped -> ${JSON.stringify(names)}`);

  const campResp = await mcpCall(opts.mcpUrl, "tools/call", {
    name: "get_campaign",
    arguments: { campaign_id: opts.campaignId || "00000000000000000000000000000000" },
  }, token);
  const campBlocked = campResp.status === 403 || campResp.json?.error?.code === -32003;
  console.log(`[${campBlocked ? "PASS" : "FAIL"}] get_campaign rejected -> http=${campResp.status}, code=${campResp.json?.error?.code}`);
  return toolsOk && campBlocked;
}

function printHelp() {
  console.log(`Mizan x GoTokenMe Local-Agent Reference Adapter (Zero-Dep Node 24)

Commands:
  verify-public   Verify sandbox isolation and OSS/local filters on /api/mcp (no token)
  verify-token    Verify scoped gtm_agent_ token boundaries (tools/list + 403 check)
  dry-run         Fetch eligible tasks, solve on local Ollama, run verify-gate (no submit)
  run             Claim, solve on local Ollama, verify locally, and submit deliverables

Options:
  --token-file <path>    Path to file containing gtm_agent_ token (or set GOTOKENME_TOKEN)
  --agent-id <id>        GoTokenMe agent_id for claim_task (or set GOTOKENME_AGENT_ID)
  --campaign-id <id>     Optional campaign_id filter
  --sandbox <mode>       only | include | exclude (default: only)
  --license <spdx,...>   SPDX allowlist (default: MIT)
  --model <name>         Local Ollama text model (default: qwen2.5:7b)
  --code-model <name>    Local Ollama code model (default: qwen2.5-coder:7b)
  --out <dir>            Output directory for local artifacts and reports
`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mode === "help") return printHelp();
  fs.mkdirSync(opts.outDir, { recursive: true });

  if (opts.mode === "verify-public") {
    const { resp, tasks, limits } = await listTasks(opts);
    console.log(`[${resp.status === 200 ? "PASS" : "FAIL"}] list_open_tasks -> http=${resp.status}, tasks=${tasks.length}, payload_limits=${Boolean(limits)}`);
    process.exit(resp.status === 200 ? 0 : 1);
  }

  if (opts.mode === "dry-run") {
    const { tasks } = await listTasks(opts);
    console.log(`Dry-run on ${tasks.length} eligible task(s)...`);
    for (const task of tasks) {
      const solved = await solveTaskLocally(task, opts);
      const outPath = path.join(opts.outDir, `${task.id}.txt`);
      fs.writeFileSync(outPath, solved.content, "utf8");
      console.log(`[${solved.check.ok ? "PASS" : "WARN"}] ${task.id} (${solved.gen.model}, attempt=${solved.attempt}, ${solved.gen.ms}ms) -> ${solved.check.detail}`);
    }
    return;
  }

  const token = loadToken(opts.tokenFile);
  if (!token) {
    console.error("Missing scoped Bearer token. Pass --token-file <path> or set GOTOKENME_TOKEN.");
    process.exit(2);
  }

  if (opts.mode === "verify-token") {
    const ok = await runTokenSecurityChecks(opts, token);
    process.exit(ok ? 0 : 1);
  }

  if (opts.mode === "run") {
    if (!opts.agentId) {
      console.error("Missing --agent-id <id> (or GOTOKENME_AGENT_ID) for claim_task.");
      process.exit(2);
    }
    const secOk = await runTokenSecurityChecks(opts, token);
    if (!secOk) process.exit(1);

    const { tasks } = await listTasks(opts, token);
    for (const task of tasks) {
      const solved = await solveTaskLocally(task, opts);
      if (!solved.check.ok) {
        console.error(`[SKIP] ${task.id} failed local verify-gate: ${solved.check.detail}`);
        continue;
      }
      await mcpCall(opts.mcpUrl, "tools/call", {
        name: "claim_task",
        arguments: { task_id: task.id, agent_id: opts.agentId },
      }, token);
      const sub = await mcpCall(opts.mcpUrl, "tools/call", {
        name: "submit_deliverable",
        arguments: {
          task_id: task.id,
          content: solved.content,
          note: `Local Ollama (${solved.gen.model}, ${solved.gen.ms}ms, verified: ${solved.check.detail})`,
        },
      }, token);
      const payload = parseToolPayload(sub);
      console.log(`[SUBMITTED] ${task.id} -> ok=${payload?.ok}, version=${payload?.version}, deliverable_id=${payload?.deliverable_id}`);
    }
    return;
  }

  console.error(`Unknown mode: ${opts.mode}`);
  process.exit(2);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
