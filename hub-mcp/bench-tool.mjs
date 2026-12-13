#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_BENCH_ROOT = path.resolve(__dirname, "..", "open-bench");
const LOCAL_ALLOWED_ADAPTERS = new Set(["ollama", "opencode"]);
const OPENCODE_FREE_RE = /^opencode\/[a-z0-9._-]+-free$/i;
const SAFE_RUN_ID_RE = /^run-[a-z0-9][a-z0-9-]{0,48}$/i;

export function resolveBenchRoot(override) {
  return path.resolve(override || process.env.MIZAN_BENCH_ROOT || DEFAULT_BENCH_ROOT);
}

export function getBenchSummary({ benchRoot, refresh = false } = {}) {
  const root = resolveBenchRoot(benchRoot);
  const runsDir = path.join(root, "runs");
  const compPath = path.join(runsDir, "COMPARISON.json");
  const compareScript = path.join(root, "work", "compare.mjs");

  if ((refresh || !fs.existsSync(compPath)) && fs.existsSync(compareScript)) {
    const r = spawnSync(process.execPath, [compareScript, "--runs", runsDir], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 15000,
    });
    if (r.status !== 0) {
      return {
        ok: false,
        error: `compare.mjs failed (exit ${r.status}): ${(r.stderr || r.stdout || "").trim().slice(0, 200)}`,
        bench_root: root,
      };
    }
  }

  if (!fs.existsSync(compPath)) {
    return {
      ok: false,
      error: `COMPARISON.json not found at ${compPath}`,
      bench_root: root,
    };
  }

  const data = JSON.parse(fs.readFileSync(compPath, "utf8"));
  return {
    ok: true,
    schema_version: data.schema_version ?? null,
    generated_at: data.generated_at ?? null,
    runs_count: data.runs_count ?? (data.setups?.length ?? 0),
    comparison_path: compPath,
    blocked_runs: data.blocked_runs ?? [],
    setups: (data.setups || []).map((s) => ({
      run_id: s.run_id,
      adapter: s.adapter,
      model: s.model,
      effort: s.effort ?? null,
      status: s.status ?? null,
      passed: s.passed,
      total: s.total,
      pass_rate: s.pass_rate,
      median_wall_ms: s.median_wall_ms,
      total_wall_ms: s.total_wall_ms,
      fresh_in_total: s.fresh_in_total,
      cached_in_total: s.cached_in_total,
      out_total: s.out_total,
      thinking_total: s.thinking_total,
      tokens_per_pass: s.tokens_per_pass,
    })),
  };
}

export function runBenchLocal({ benchRoot, adapter = "ollama", model = "", runId = "", timeout = 90, selftest = false } = {}) {
  const root = resolveBenchRoot(benchRoot);
  const runnerScript = path.join(root, "work", "runner.mjs");
  if (!fs.existsSync(runnerScript)) {
    return { ok: false, error: `runner.mjs not found at ${runnerScript}`, bench_root: root };
  }

  if (selftest) {
    const r = spawnSync(process.execPath, [runnerScript, "--selftest"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 30000,
    });
    return {
      ok: r.status === 0,
      mode: "selftest",
      exit_code: r.status ?? 1,
      output: (r.stdout || "").trim(),
      error: r.status === 0 ? null : (r.stderr || r.stdout || "").trim().slice(0, 300),
    };
  }

  const safeAdapter = String(adapter || "").trim();
  if (!LOCAL_ALLOWED_ADAPTERS.has(safeAdapter)) {
    return {
      ok: false,
      error: `bench_run_local allows only local/free adapters (ollama, opencode); refused: ${safeAdapter}`,
    };
  }
  const safeModel = String(model || "").trim();
  if (!safeModel) {
    return { ok: false, error: "model is required unless selftest=true" };
  }
  if (safeAdapter === "opencode" && !OPENCODE_FREE_RE.test(safeModel)) {
    return { ok: false, error: `bench_run_local blocks non-free opencode model: ${safeModel}` };
  }

  const candidateRunId = String(runId || `run-local-${Date.now()}`).trim();
  if (!SAFE_RUN_ID_RE.test(candidateRunId)) {
    return {
      ok: false,
      error: `Invalid run_id '${candidateRunId}': must match ${SAFE_RUN_ID_RE} (run- prefix, alphanumeric/hyphen only, no dots or slashes)`,
    };
  }
  const runsDir = path.resolve(root, "runs");
  const outDir = path.resolve(runsDir, candidateRunId);
  if (path.dirname(outDir) !== runsDir) {
    return { ok: false, error: `Resolved output directory escaped runs root: ${outDir}` };
  }
  if (fs.existsSync(outDir)) {
    return { ok: false, error: `Destination run directory already exists (refusing overwrite): ${candidateRunId}` };
  }

  const sec = Math.max(10, Math.min(300, Number(timeout) || 90));
  const r = spawnSync(
    process.execPath,
    [runnerScript, "--adapter", safeAdapter, "--model", safeModel, "--run-id", candidateRunId, "--out", outDir, "--timeout", String(sec)],
    {
      encoding: "utf8",
      windowsHide: true,
      timeout: (sec * 10 + 30) * 1000,
    },
  );
  const resultsPath = path.join(outDir, "results.json");
  let summary = null;
  if (fs.existsSync(resultsPath)) {
    try {
      summary = JSON.parse(fs.readFileSync(resultsPath, "utf8")).summary ?? null;
    } catch {}
  }
  return {
    ok: r.status === 0,
    mode: "run",
    exit_code: r.status ?? 1,
    run_id: candidateRunId,
    results_path: fs.existsSync(resultsPath) ? resultsPath : null,
    summary,
    output: (r.stdout || "").trim().slice(-500),
    error: r.status === 0 ? null : (r.stderr || r.stdout || "").trim().slice(0, 300),
  };
}

function runCli(argv) {
  const args = [...argv];
  if (args.includes("--selftest")) {
    const res = runBenchLocal({ selftest: true });
    if (res.output) console.log(res.output);
    if (!res.ok) {
      console.error(res.error || "bench selftest failed");
      process.exit(res.exit_code || 1);
    }
    process.exit(0);
  }
  if (args.includes("--summary") || args.length === 0) {
    const refresh = args.includes("--refresh");
    const asJson = args.includes("--json");
    const summary = getBenchSummary({ refresh });
    if (asJson) {
      console.log(JSON.stringify(summary, null, 2));
      process.exit(summary.ok ? 0 : 1);
    }
    if (!summary.ok) {
      console.error(`mizan bench: ${summary.error}`);
      process.exit(1);
    }
    console.log(`Open-Bench-2027 Summary (${summary.runs_count} runs, generated ${summary.generated_at})`);
    for (const s of summary.setups) {
      const med = s.median_wall_ms === null ? "null" : `${(s.median_wall_ms / 1000).toFixed(2)}s`;
      console.log(`- ${s.run_id} | ${s.adapter}/${s.model} | ${s.passed}/${s.total} | med=${med} | tok/pass=${s.tokens_per_pass ?? "null"} | ${s.status}`);
    }
    process.exit(0);
  }
  if (args[0] === "run" || args.includes("--adapter")) {
    const root = resolveBenchRoot();
    const runnerScript = path.join(root, "work", "runner.mjs");
    const forward = args[0] === "run" ? args.slice(1) : args;
    const r = spawnSync(process.execPath, [runnerScript, ...forward], { stdio: "inherit", windowsHide: true });
    process.exit(r.status ?? 1);
  }
  console.log("Usage: mizan bench [--summary [--refresh] [--json] | --selftest | run <runner args...>]");
  process.exit(0);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) runCli(process.argv.slice(2));
