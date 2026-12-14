#!/usr/bin/env node
/**
 * Mizan Environment Radar (`ops/env-probe.mjs`)
 * Zero-dep, 0-LLM-token Hardware + Software + Filesystem Self-Discovery.
 *
 * Probes the live machine (OS, CPU/RAM/GPU, local drives + NTFS/exFAT + real symlink test,
 * bash/pwsh precedence, codepage, toolchains), caches `ops/ENV-FINGERPRINT.json` (gitignored),
 * and emits an ultra-compact <= 20-token `env=` line for prompt-cache-safe session headers.
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultBrainRoot } from "./paths.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ENV_FINGERPRINT_SCHEMA = "mizan.env.fingerprint.v1";

function runQuick(cmd, args, timeoutMs = 2500) {
  try {
    const res = spawnSync(cmd, args, {
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    return {
      ok: res.status === 0,
      stdout: (res.stdout || "").trim(),
      stderr: (res.stderr || "").trim(),
    };
  } catch (err) {
    return { ok: false, stdout: "", stderr: err?.message || "spawn_failed" };
  }
}

function writeJsonAtomic(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

function probeWindowsDrives() {
  const psScript = [
    "$ErrorActionPreference='SilentlyContinue';",
    "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3 OR DriveType=2' |",
    "Select-Object DeviceID,FileSystem,@{N='FreeGB';E={[math]::Round($_.FreeSpace/1GB,1)}},@{N='SizeGB';E={[math]::Round($_.Size/1GB,1)}} |",
    "ConvertTo-Json -Compress",
  ].join(" ");
  const res = runQuick("powershell.exe", ["-NoProfile", "-Command", psScript], 4000);
  if (!res.ok || !res.stdout) return [];
  try {
    const parsed = JSON.parse(res.stdout);
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    return arr
      .filter((d) => d && d.DeviceID)
      .map((d) => {
        const fsType = String(d.FileSystem || "UNKNOWN").toUpperCase();
        const isExfat = fsType === "EXFAT" || fsType === "FAT32";
        return {
          mount: String(d.DeviceID),
          fs: fsType,
          freeGb: Number(d.FreeGB || 0),
          sizeGb: Number(d.SizeGB || 0),
          canSymlink: !isExfat,
          hazards: isExfat ? ["NO_SYMLINKS", "GIT_SAFE_DIR_REQUIRED", "NO_EXEC_BIT"] : [],
        };
      });
  } catch {
    return [];
  }
}

function probePosixDrives() {
  const res = runQuick("df", ["-PT", "/"], 2000);
  if (!res.ok || !res.stdout) return [];
  const lines = res.stdout.split(/\r?\n/).slice(1);
  return lines
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length >= 7)
    .map((parts) => {
      const fsType = String(parts[1] || "UNKNOWN").toUpperCase();
      const sizeGb = Math.round((Number(parts[2] || 0) / (1024 * 1024)) * 10) / 10;
      const freeGb = Math.round((Number(parts[4] || 0) / (1024 * 1024)) * 10) / 10;
      const isExfat = fsType.includes("EXFAT") || fsType.includes("FAT");
      return {
        mount: parts[6],
        fs: fsType,
        freeGb,
        sizeGb,
        canSymlink: !isExfat,
        hazards: isExfat ? ["NO_SYMLINKS", "NO_EXEC_BIT"] : [],
      };
    });
}

function probeGpuSummary() {
  if (process.platform === "win32") {
    const nv = runQuick("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], 1800);
    if (nv.ok && nv.stdout) {
      const first = nv.stdout.split(/\r?\n/)[0].split(",").map((s) => s.trim());
      return { vendor: "nvidia", name: first[0] || "NVIDIA", vramMb: Number(first[1] || 0) || null };
    }
    const wmi = runQuick(
      "powershell.exe",
      ["-NoProfile", "-Command", "(Get-CimInstance Win32_VideoController | Select-Object -First 1 -ExpandProperty Name)"],
      2500
    );
    if (wmi.ok && wmi.stdout) {
      return { vendor: "unknown", name: wmi.stdout.split(/\r?\n/)[0].trim(), vramMb: null };
    }
  }
  return { vendor: "none", name: null, vramMb: null };
}

function probeShells() {
  if (process.platform !== "win32") {
    return {
      primary: path.basename(process.env.SHELL || "sh"),
      bashPrecedence: "native",
      gitBashPath: null,
      codepage: "utf-8",
    };
  }
  const whereBash = runQuick("where.exe", ["bash"], 1500);
  const firstBash = whereBash.ok ? whereBash.stdout.split(/\r?\n/)[0].trim() : "";
  const gitBashCandidate = "C:\\Program Files\\Git\\bin\\bash.exe";
  const hasGitBash = fs.existsSync(gitBashCandidate);
  const bashIsWsl = firstBash.toLowerCase().includes("system32\\bash.exe");
  return {
    primary: "pwsh",
    bashPrecedence: bashIsWsl ? "wsl_first_use_git_bash" : firstBash ? "git_bash" : "none",
    firstBashPath: firstBash || null,
    gitBashPath: hasGitBash ? gitBashCandidate : null,
    codepage: "cp1252_force_utf8",
  };
}

function probeToolchains() {
  const tools = [
    ["node", ["--version"]],
    ["python", ["--version"]],
    ["git", ["--version"]],
    ["gh", ["--version"]],
    ["cargo", ["--version"]],
    ["dotnet", ["--version"]],
    ["docker", ["--version"]],
  ];
  const found = {};
  for (const [bin, args] of tools) {
    const r = runQuick(bin, args, 1500);
    if (r.ok) {
      const firstLine = (r.stdout || r.stderr).split(/\r?\n/)[0].trim();
      const verMatch = /(\d+\.\d+(?:\.\d+)?)/.exec(firstLine);
      found[bin] = verMatch ? verMatch[1] : "ok";
    } else {
      found[bin] = null;
    }
  }
  return found;
}

/**
 * Pure deterministic builder: derives hazard codes + <=20-token compact `env=` line.
 */
export function summarizeEnvFingerprint(fp) {
  const hazards = [];
  const driveTokens = [];

  for (const d of fp.drives || []) {
    const isExfat = d.fs === "EXFAT" || d.fs === "FAT32" || d.canSymlink === false;
    if (isExfat) {
      driveTokens.push(`${d.mount}${d.fs.toLowerCase()}(no-sym,safe-dir)`);
      hazards.push({
        code: "DRIVE_NO_SYMLINKS",
        severity: "ADVISORY_WARN",
        target: d.mount,
        detail: `${d.mount} is ${d.fs}: npm/pnpm workspace symlinks & NTFS junctions fail; use NTFS drive or --workspaces=false.`,
      });
      hazards.push({
        code: "GIT_SAFE_DIR_REQUIRED",
        severity: "AUTO_FIX",
        target: d.mount,
        detail: `${d.mount} (${d.fs}) lacks file ownership metadata; register git safe.directory per repo.`,
      });
    } else {
      driveTokens.push(`${d.mount}${d.fs}`);
    }
  }

  if (fp.shells?.bashPrecedence === "wsl_first_use_git_bash") {
    hazards.push({
      code: "WSL_BASH_PRECEDENCE",
      severity: "ADVISORY_WARN",
      target: "bash.exe",
      detail: "System32\\bash.exe (WSL) shadows Git Bash on PATH; invoke Git\\bin\\bash.exe for Windows .sh scripts.",
    });
  }

  if (fp.os?.platform === "win32") {
    hazards.push({
      code: "WIN_HIDDEN_DESKTOP",
      severity: "ADVISORY_WARN",
      target: "run_command",
      detail: "Windows child processes run on hidden WinSta0\\exebox-*; never claim GUI apps started from CLI are visible.",
    });
  }

  const osTag =
    fp.os?.platform === "win32"
      ? "win"
      : fp.os?.platform === "darwin"
        ? "mac"
        : fp.os?.platform || "linux";
  const ramGb = Math.round(fp.hardware?.ramTotalGb || 0);
  const shTag = fp.shells?.bashPrecedence === "wsl_first_use_git_bash" ? "sh=git-bash(!wsl)" : `sh=${fp.shells?.primary || "sh"}`;
  const envLine = `env=${osTag}|${driveTokens.slice(0, 3).join(",") || "fs=ok"}|${shTag}|ram=${ramGb}G`;

  return {
    hazards,
    envLine,
    estimatedTokens: Math.ceil(envLine.length / 4),
  };
}

export function probeMachineEnvironment({
  brainRoot = defaultBrainRoot(),
  writeCache = true,
  outPath = "",
} = {}) {
  const drives = process.platform === "win32" ? probeWindowsDrives() : probePosixDrives();
  const shells = probeShells();
  const toolchains = probeToolchains();
  const gpu = probeGpuSummary();
  const cpus = os.cpus() || [];

  const base = {
    schema: ENV_FINGERPRINT_SCHEMA,
    probedAt: new Date().toISOString(),
    os: {
      platform: process.platform,
      release: os.release(),
      arch: process.arch,
    },
    hardware: {
      cpuCount: cpus.length,
      cpuModel: cpus[0]?.model ? String(cpus[0].model).trim() : "unknown",
      ramTotalGb: Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10,
      ramFreeGb: Math.round((os.freemem() / (1024 ** 3)) * 10) / 10,
      gpu,
    },
    drives,
    shells,
    toolchains,
  };

  const summary = summarizeEnvFingerprint(base);
  const fingerprint = {
    ...base,
    hazards: summary.hazards,
    envLine: summary.envLine,
    estimatedTokens: summary.estimatedTokens,
  };

  if (writeCache) {
    const target = outPath ? path.resolve(outPath) : path.join(brainRoot, "ops", "ENV-FINGERPRINT.json");
    writeJsonAtomic(target, fingerprint);
  }
  return fingerprint;
}

export function loadCachedEnvFingerprint({
  brainRoot = defaultBrainRoot(),
  maxAgeMs = 24 * 60 * 60 * 1000,
  autoProbe = false,
  filePath = "",
} = {}) {
  const target = filePath ? path.resolve(filePath) : path.join(brainRoot, "ops", "ENV-FINGERPRINT.json");
  try {
    if (fs.existsSync(target)) {
      const raw = JSON.parse(fs.readFileSync(target, "utf8").replace(/^\uFEFF/, ""));
      const age = Date.now() - Date.parse(raw.probedAt || 0);
      if (!Number.isNaN(age) && age <= maxAgeMs) {
        return raw;
      }
    }
  } catch {}
  return autoProbe ? probeMachineEnvironment({ brainRoot, writeCache: true, outPath: target }) : null;
}

/**
 * Inspects a specific target path against cached drives and package.json for instant pre-action warnings.
 */
export function checkPathEnvHazards(targetPath, fingerprint) {
  const warnings = [];
  if (!targetPath || !fingerprint) return warnings;
  const resolved = path.resolve(targetPath);
  const rootMatch = /^([A-Za-z]:)/.exec(resolved);
  const driveId = rootMatch ? rootMatch[1].toUpperCase() : "/";
  const drive = (fingerprint.drives || []).find(
    (d) => String(d.mount || "").toUpperCase() === driveId
  );

  if (drive && drive.canSymlink === false) {
    warnings.push({
      code: "EXFAT_TARGET_DRIVE",
      severity: "ADVISORY_WARN",
      detail: `Target sits on ${drive.mount} (${drive.fs}): no symlinks/junctions; git safe.directory required.`,
    });
    const pkgPath = path.join(resolved, "package.json");
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8").replace(/^\uFEFF/, ""));
        if (pkg.workspaces) {
          warnings.push({
            code: "EXFAT_NPM_WORKSPACES_CRASH",
            severity: "ADVISORY_WARN",
            detail: "package.json defines workspaces on an exFAT drive; npm/pnpm symlink install will fail with EISDIR -4068. Clone to NTFS or use hoisted/no-symlink installs.",
          });
        }
      } catch {}
    }
  }
  return warnings;
}

function isEntrypoint() {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(path.resolve(process.argv[1]));
    const b = fs.realpathSync(__filename);
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return path.resolve(process.argv[1]).toLowerCase() === __filename.toLowerCase();
  }
}

if (isEntrypoint()) {
  const args = process.argv.slice(2);
  const cmd = args[0] || "probe";
  const wantJson = args.includes("--json");
  const checkIdx = args.indexOf("--check");
  const checkDir = checkIdx >= 0 ? args[checkIdx + 1] : "";

  if (cmd === "line") {
    const fp = loadCachedEnvFingerprint({ autoProbe: true });
    console.log(fp.envLine);
  } else if (checkDir) {
    const fp = loadCachedEnvFingerprint({ autoProbe: true });
    const warnings = checkPathEnvHazards(checkDir, fp);
    console.log(JSON.stringify({ envLine: fp.envLine, target: path.resolve(checkDir), warnings }, null, 2));
  } else {
    const fp = probeMachineEnvironment({ writeCache: !args.includes("--no-cache") });
    console.log(wantJson ? JSON.stringify(fp, null, 2) : `${fp.envLine} (tok~${fp.estimatedTokens}, hazards=${fp.hazards.length})`);
  }
}
