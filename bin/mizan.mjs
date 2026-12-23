#!/usr/bin/env node
/**
 * Mizan Zero-Dependency CLI Entrypoint (`bin/mizan.mjs`)
 * Usage:
 *   mizan start                Start the hardened Action Center (127.0.0.1:4321)
 *   mizan connect [args...]    List the agents on this machine and choose which to connect
 *   mizan log [work|verify]    What every agent did, with edits to the log detectable
 *   mizan sync-feed [args...]  Sync Ed25519-signed community knowledge feed
 *   mizan distill [args...]    Run fail-closed Privacy Distiller (--preview/--sign/--verify/--scan-md)
 *   mizan doctor [--json]      Run environment/health checks (JSON with --json for CI)
 *   mizan test                 Run all isolated selftest suites
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchKernelIfNeeded } from "../ops/kernel-plugin.mjs";
import { emitMizanEvent } from "../ops/usage-core.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const rawArgs = process.argv.slice(2);
let cliRootOverride = null;
const cleanArgs = [];
for (let i = 0; i < rawArgs.length; i++) {
  if (rawArgs[i] === "--root" && rawArgs[i + 1]) {
    cliRootOverride = path.resolve(rawArgs[++i]);
  } else {
    cleanArgs.push(rawArgs[i]);
  }
}
const [cmd = "help", ...rest] = cleanArgs;

// Resolve BRAIN_ROOT deterministically: --root > MIZAN_BRAIN_ROOT > BRAIN_ROOT > ~/.claude/brain > CWD(if ops/) > ~/.mizan
function resolveBrainEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  if (cliRootOverride) {
    env.BRAIN_ROOT = cliRootOverride;
    return env;
  }
  if (env.MIZAN_BRAIN_ROOT && !env.BRAIN_ROOT) {
    env.BRAIN_ROOT = path.resolve(env.MIZAN_BRAIN_ROOT);
    return env;
  }
  if (!env.BRAIN_ROOT && ROOT.replace(/\\/g, "/").includes("/node_modules/")) {
    const claudeBrain = path.join(os.homedir(), ".claude", "brain");
    const cwdOps = path.join(process.cwd(), "ops");
    if (fs.existsSync(path.join(claudeBrain, "ops"))) {
      env.BRAIN_ROOT = claudeBrain;
    } else if (!["log", "connect", "mcp", "plan", "dag"].includes(cmd) && fs.existsSync(cwdOps)) { // these run from any project, which may have its own ops/
      env.BRAIN_ROOT = process.cwd();
    } else {
      const homeState = path.join(os.homedir(), ".mizan");
      fs.mkdirSync(path.join(homeState, "ops"), { recursive: true });
      env.BRAIN_ROOT = homeState;
      if (cmd === "start") {
        console.log(`[mizan] No ops/ found in CWD or ~/.claude/brain; using ${homeState} (override with --root <path> or MIZAN_BRAIN_ROOT)`);
      }
    }
  }
  return env;
}

function resolveRepoFlagArgs(args) {
  const out = [...args];
  const callerCwd = process.cwd();
  for (let i = 0; i < out.length; i++) {
    if (out[i] === "--repo" && out[i + 1] && !path.isAbsolute(out[i + 1])) {
      out[i + 1] = path.resolve(callerCwd, out[i + 1]);
    }
  }
  return out;
}

function resolvePositionalRepoArg(args, index = 0) {
  const out = [...args];
  if (out[index] && !out[index].startsWith("-") && !path.isAbsolute(out[index])) {
    out[index] = path.resolve(process.cwd(), out[index]);
  }
  return out;
}

function runNode(relScript, args = [], extraEnv = {}) {
  const res = spawnSync(process.execPath, [path.join(ROOT, relScript), ...args], {
    stdio: "inherit",
    cwd: ROOT,
    env: resolveBrainEnv(extraEnv),
  });
  return res.status ?? 1;
}

if (cmd === "start") {
  const extra = {};
  const pIdx = rest.indexOf("--port");
  if (pIdx >= 0 && rest[pIdx + 1]) {
    extra.BRAIN_AC_PORT = String(rest[pIdx + 1]);
  }
  const resolved = resolveBrainEnv(extra);
  const kernelRes = await launchKernelIfNeeded(resolved.BRAIN_ROOT || ROOT);
  if (kernelRes.installed) {
    console.log(`[mizan] ai-os kernel plugin: ${kernelRes.status}${kernelRes.pid ? ` (pid ${kernelRes.pid})` : ""}`);
  }
  process.exit(runNode("action-center/server.mjs", [], extra));
} else if (cmd === "log") {
  process.exit(runNode("ops/agent-log.mjs", rest));
} else if (cmd === "connect") {
  process.exit(runNode("hub-mcp/connect.mjs", rest));
} else if (cmd === "mcp") {
  process.exit(runNode("hub-mcp/index.mjs", rest));
} else if (cmd === "sync-feed") {
  const args = rest.length ? rest : ["--source", path.join(ROOT, "feed", "lessons")];
  process.exit(runNode("ops/feed-sync.mjs", args));
} else if (cmd === "distill") {
  process.exit(runNode("ops/distill-lesson.mjs", rest));
} else if (cmd === "route") {
  process.exit(runNode("ops/route-task.mjs", rest));
} else if (cmd === "update-router") {
  process.exit(runNode("ops/update-router-intel.mjs", rest));
} else if (cmd === "quota") {
  process.exit(runNode("ops/quota-meter.mjs", rest));
} else if (cmd === "breaker") {
  process.exit(runNode("ops/circuit-breaker.mjs", rest));
} else if (cmd === "log-milestone") {
  process.exit(runNode("ops/emit-build-log.mjs", resolveRepoFlagArgs(rest)));
} else if (cmd === "install-pack") {
  process.exit(runNode("ops/install-pack.mjs", resolvePositionalRepoArg(rest, 0)));
} else if (cmd === "agents" && rest[0] === "discover") {
  process.exit(runNode("ops/agent-discovery.mjs", rest.slice(1)));
} else if (cmd === "agents") {
  const mapped = rest[0] === "recommend" ? resolvePositionalRepoArg(rest, 1) : rest;
  process.exit(runNode("ops/install-pack.mjs", mapped.length ? mapped : ["list"]));
} else if (cmd === "prepare") {
  process.exit(runNode("ops/prepare-workspace.mjs", resolvePositionalRepoArg(rest, 0)));
} else if (cmd === "storage") {
  const mapped = (rest[0] === "audit" || rest[0] === "plan") ? resolvePositionalRepoArg(rest, 1) : rest;
  process.exit(runNode("ops/storage.mjs", mapped));
} else if (cmd === "extract") {
  const mapped = [...rest];
  const callerCwd = process.cwd();
  for (let i = 0; i < mapped.length; i++) {
    if (mapped[i] === "--input" && mapped[i + 1] && !path.isAbsolute(mapped[i + 1])) {
      mapped[i + 1] = path.resolve(callerCwd, mapped[i + 1]);
    }
  }
  process.exit(runNode("ops/extract.mjs", mapped));
} else if (cmd === "plan" || cmd === "dag") {
  const dagCrate = path.join(ROOT, "crates", "mizan-dag");
  if (!rest.length || rest.includes("--help") || rest.includes("-h")) {
    console.log("Usage: mizan plan <tasks.json> [--runs 5000] [--prefix 3000] [--paid-factor 1.0] [--log <file>]\nThe planner is Rust source, built on first use. It needs cargo: https://rustup.rs");
    process.exit(rest.length ? 0 : 2);
  }
  // Build in the data folder: an installed package folder can be read-only and is replaced on update.
  const env = resolveBrainEnv();
  const data = env.BRAIN_ROOT || ROOT;
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const target = path.join(data, ".mizan", `dag-${version}`);
  // Cargo skips the work when nothing changed. Run from the crate so a project's own .cargo/config.toml is not used.
  const build = spawnSync("cargo", ["build", "--release", "--locked", "--quiet", "--target-dir", target], { stdio: ["ignore", "inherit", "inherit"], cwd: dagCrate, env });
  if (build.error) {
    console.error(fs.existsSync(dagCrate)
      ? "[mizan plan] This command needs Rust. Install it from https://rustup.rs and run it again."
      : `[mizan plan] The planner source is missing from ${dagCrate}. The Docker image does not include it.`);
    process.exit(1);
  }
  if (build.status !== 0) process.exit(build.status ?? 1);
  const args = [...rest];
  if (!args.includes("--log")) {
    fs.mkdirSync(path.join(data, "benchmarks"), { recursive: true });
    args.push("--log", path.join(data, "benchmarks", "dag-telemetry.jsonl"));
  }
  const res = spawnSync(path.join(target, "release", process.platform === "win32" ? "mizan-dag.exe" : "mizan-dag"), args, { stdio: "inherit", env });
  if (res.error) console.error(`[mizan plan] Could not start the planner: ${res.error.message}`);
  process.exit(res.status ?? 1);
} else if (cmd === "verify") {
  const started = Date.now();
  const callerCwd = process.cwd();
  const env = resolveBrainEnv();
  const forwardArgs = [];
  let repoTarget = cliRootOverride || callerCwd;
  let forceStandalone = false;
  for (let i = 0; i < rest.length; i++) {
    const tok = rest[i];
    if (tok === "--standalone") {
      forceStandalone = true;
    } else if (!tok.startsWith("-") && i === 0) {
      repoTarget = path.isAbsolute(tok) ? tok : path.resolve(callerCwd, tok);
    } else {
      forwardArgs.push(tok);
    }
  }
  const mode = forwardArgs.includes("--fast") ? "fast" : "full";
  const repoVerify = path.join(repoTarget, "ops", "verify.mjs");
  const standaloneVerify =
    env.MIZAN_VERIFY_CLI || "E:\\workspace\\shared-components\\scripts\\mizan-verify\\cli.mjs";
  let scriptPath = "";
  let spawnArgs = [];
  if (!forceStandalone && fs.existsSync(repoVerify)) {
    scriptPath = repoVerify;
    spawnArgs = forwardArgs;
  } else if (fs.existsSync(standaloneVerify)) {
    scriptPath = standaloneVerify;
    spawnArgs = ["--root", repoTarget, ...forwardArgs];
  } else {
    console.error(`[mizan verify] Neither ${repoVerify} nor ${standaloneVerify} found.`);
    process.exit(2);
  }
  const res = spawnSync(process.execPath, [scriptPath, ...spawnArgs], {
    stdio: "inherit",
    cwd: repoTarget,
    env,
  });
  const code = res.status ?? 1;
  try {
    const brainRoot = env.BRAIN_ROOT || ROOT;
    emitMizanEvent(
      {
        tool: "mizan-verify",
        event: `verify_${mode}`,
        latencyMs: Date.now() - started,
        ok: code === 0,
        meta: {
          repo: path.basename(repoTarget),
          runner: scriptPath === repoVerify ? "repo-local" : "standalone",
          mode,
          exitCode: code,
        },
      },
      path.join(brainRoot, "benchmarks", "verify-telemetry.jsonl")
    );
  } catch {}
  process.exit(code);
} else if (cmd === "init" || cmd === "sync") {
  process.exit(runNode("ops/init-sync.mjs", [cmd, ...resolvePositionalRepoArg(rest, 0)]));
} else if (cmd === "update") {
  process.exit(runNode("ops/mizan-update.mjs", rest));
} else if (cmd === "qa") {
  process.exit(runNode("action-center/testing-squad.mjs", rest));
} else if (cmd === "doctor") {
  process.exit(runNode("ops/doctor.mjs", rest));
} else if (cmd === "daemon") {
  process.exit(runNode("ops/daemon.mjs", rest));
} else if (cmd === "bench") {
  process.exit(runNode("hub-mcp/bench-tool.mjs", rest));
} else if (cmd === "disk-guard") {
  process.exit(runNode("ops/disk-guard.mjs", rest));
} else if (cmd === "guard") {
  process.exit(runNode("ops/action-guard.mjs", rest));
} else if (cmd === "performance") {
  const pyBin = process.platform === "win32" ? "python" : "python3";
  const mapped = [...rest];
  const callerCwd = process.cwd();
  for (let i = 0; i < mapped.length; i++) {
    if (mapped[i] === "--tasks" && mapped[i + 1] && !path.isAbsolute(mapped[i + 1])) {
      mapped[i + 1] = path.resolve(callerCwd, mapped[i + 1]);
    }
  }
  const pyRes = spawnSync(pyBin, [path.join(ROOT, "ops", "performance-sim.py"), ...mapped], {
    stdio: "inherit",
    cwd: ROOT,
    env: resolveBrainEnv(),
  });
  process.exit(pyRes.status ?? 1);
} else if (cmd === "persona") {
  process.exit(runNode("ops/persona-factory.mjs", rest));
} else if (cmd === "test") {
  const nodeSuites = [
    ["hub-mcp/selftest.mjs"],
    ["ops/paths-selftest.mjs"],
    ["ops/backup-audit.mjs", "selftest"],
    ["ops/distill-selftest.mjs"],
    ["ops/kernel-selftest.mjs"],
    ["ops/core-upgrades-selftest.mjs"],
    ["ops/router-selftest.mjs"],
    ["ops/switchboard-selftest.mjs"],
    ["ops/system-optimizer-selftest.mjs"],
    ["ops/prepare-workspace-selftest.mjs"],
    ["ops/init-sync-selftest.mjs"],
    ["ops/lint-hygiene.mjs", "--selftest"],
    ["ops/viz-render.mjs", "--selftest"],
    ["ops/qr-totp.mjs", "--selftest"],
    ["ops/lesson-distill-trigger.mjs", "--selftest"],
    ["ops/mizan-update.mjs", "--selftest"],
    ["06-VENTURE-OS/packs/product-vibe-engineer/selftest.mjs"],
    ["action-center/mcp-selftest.mjs"],
    ["ops/disk-guard-selftest.mjs"],
    ["ops/action-guard-selftest.mjs"],
    ["ops/persona-factory-selftest.mjs"],
  ];
  const nodeTestFiles = [
    "ops/daemon.test.mjs",
    "ops/agent-log.test.mjs",
    "ops/work-log.test.mjs",
    "ops/plan.test.mjs",
    "ops/agent-discovery.test.mjs",
    "ops/connect-tools.test.mjs",
    "ops/settings-write.test.mjs",
    "ops/surface-protocol.test.mjs",
    "ops/doctor.test.mjs",
    "ops/session-hook-selftest.mjs",
    "ops/session-hook.test.mjs",
    "ops/waves-1-2-selftest.mjs",
  ].filter((f) => fs.existsSync(path.join(ROOT, f)));
  for (const [script, ...sArgs] of nodeSuites) {
    if (!fs.existsSync(path.join(ROOT, script))) continue;
    const code = runNode(script, sArgs);
    if (code !== 0) process.exit(code);
  }
  if (nodeTestFiles.length) {
    const tRes = spawnSync(process.execPath, ["--test", ...nodeTestFiles], { stdio: "inherit", cwd: ROOT, env: resolveBrainEnv() });
    if ((tRes.status ?? 1) !== 0) process.exit(tRes.status ?? 1);
  }
  const setupCheck = path.join(ROOT, "ops", "setup-check.py");
  if (fs.existsSync(setupCheck)) {
    const pyBin = process.platform === "win32" ? "python" : "python3";
    const pyRes = spawnSync(pyBin, [setupCheck, "selftest"], { stdio: "inherit", cwd: ROOT, env: resolveBrainEnv() });
    if ((pyRes.status ?? 1) !== 0) process.exit(pyRes.status ?? 1);
  }
  const perfSim = path.join(ROOT, "ops", "performance-sim.py");
  if (fs.existsSync(perfSim)) {
    const pyBin = process.platform === "win32" ? "python" : "python3";
    const pRes = spawnSync(pyBin, [perfSim, "--selftest"], { stdio: "inherit", cwd: ROOT, env: resolveBrainEnv() });
    if ((pRes.status ?? 1) !== 0) process.exit(pRes.status ?? 1);
  }
  const secretsTest = path.join(ROOT, "ops", "secrets-selftest.ps1");
  if (process.platform === "win32" && fs.existsSync(secretsTest)) {
    const psRes = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", secretsTest], {
      stdio: "inherit",
      cwd: ROOT,
      env: resolveBrainEnv(),
    });
    if ((psRes.status ?? 1) !== 0) process.exit(psRes.status ?? 1);
  }
  process.exit(0);
} else {
  console.log(
    "Mizan - Local-First Multi-Agent Control Plane (Zero-Dep Node 24)\n\n" +
      "Commands:\n" +
      "  mizan start                Start hardened Action Center (127.0.0.1:4321)\n" +
      "  mizan mcp                  Run zero-dep stdio SQLite FTS5 Hub MCP server\n" +
      "  mizan connect              List the agents on this machine and choose which to connect\n" +
      "  mizan connect --agents claude,codex,antigravity --hooks [--dry-run]  Same, without the questions\n" +
      "  mizan log work [--project NAME]  What each agent did, problems first\n" +
      "  mizan log verify           Check that no sealed log line was changed\n" +
      "  mizan init <repo> [--force] Scaffold ops/, _scratch/, _archive/ & .gitignore block\n" +
      "  mizan sync <repo>          Idempotently sync <!-- MIZAN:START/END --> in AGENTS.md & CLAUDE.md\n" +
      "  mizan verify [repo] [--fast|--full] Run repo ops/verify.mjs or standalone mizan-verify + mizan.event.v1\n" +
      "  mizan update [--channel stable|lab] [--check] Check/backup/verify Mizan releases (Blue-Green + SHA-256)\n" +
      "  mizan qa [--report <file>] [--json] Run isolated 6-pillar Testing Squad (Playwright E2E, RTL, WCAG, Stress, OWASP Fuzz)\n" +
      "  mizan doctor [--json]      Run environment/health checks (JSON with --json for CI)\n" +
      "  mizan daemon <render|install|uninstall|status> Manage headless OS service (systemd/launchd/schtasks)\n" +
      "  mizan performance [--tasks dag.json] Run 0-token Rust mizan-dag + 0/1 Knapsack Diamond planner\n" +
      "  mizan sync-feed [--source] Sync Ed25519-signed community lessons into knowledge/community/\n" +
      "  mizan distill [flags]      Run Fail-Closed Privacy Distiller (--preview/--sign/--verify/--scan-md)\n" +
      "  mizan breaker [flags]      Hard Circuit Breaker (--record-failure/--reset/--status)\n" +
      "  mizan guard <claim|stage|complete|fail|check|radar|list>  3-tier cross-agent SHA-256 idempotency gate\n" +
      "  mizan persona <list|sync-registry|verify-registry|export-a2a|find|check-slot|audit-calendar|scale-check>  APRS v1.0 Zero-Idle Persona Factory\n" +
      "  mizan log-milestone [args] Emit isolated build-log fact to repo + social-hub inbox\n" +
      "  mizan agents [list|recommend <repo>]  Browse or auto-recommend specialized agents/packs\n" +
      "  mizan prepare <repo>       Generate .mizan/toolbox.json with domains, MCPs & agent packs\n" +
      "  mizan storage [status|audit|plan] <path>  Zero-token local Rust storage audit & cleanup planner\n" +
      "  mizan extract [status|clean|chunk|align]  Zero-token local Rust grounding, chunking & alignment\n" +
      "  mizan plan <tasks.json> [--runs 5000]     Which tasks can run in parallel without touching the same file (needs Rust)\n" +
      "  mizan install-pack <repo> <pack>  Install a modular agent pack (e.g. product-vibe-engineer)\n" +
      "  mizan test                 Run all isolated selftests\n"
  );
  process.exit(0);
}
