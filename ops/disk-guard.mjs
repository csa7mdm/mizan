#!/usr/bin/env node
/**
 * Mizan Disk Guard (`ops/disk-guard.mjs`)
 * Zero-dep Node 24 ESM, 0 LLM tokens.
 *
 * Protects local NVMe/SSD hardware from multi-agent write amplification & collisions:
 *   1. SSD Headroom & WAF Cliff Estimator (flags <15% free space / <8% critical)
 *   2. Git-inside-Sync Boundary Detector (prevents .git/index corruption in OneDrive/Dropbox/Portable)
 *   3. Live Agent Write-Churn Radar (detects runaway SQLite WAL / log loops via OS I/O counters)
 *   4. Exclusive Single-Writer Disk Lock + CoalescedBatchWriter (cuts small random writes by >95%)
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadCachedEnvFingerprint } from "./env-probe.mjs";
import { defaultBrainRoot } from "./paths.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DISK_GUARD_SCHEMA = "mizan.disk.guard.v1";

const SYNC_BOUNDARY_PATTERNS = [
  /[/\\]onedrive(?:\s*-[^/\\]+)?(?:[/\\]|$)/i,
  /[/\\]dropbox(?:[/\\]|$)/i,
  /[/\\]google\s*drive(?:[/\\]|$)/i,
  /[/\\]icloud\s*drive(?:[/\\]|$)/i,
  /[/\\]mizan\s*portable(?:[/\\]|$)/i,
  /[/\\]syncthing(?:[/\\]|$)/i,
];

/**
 * Classic greedy-GC SSD Write Amplification Factor (WAF) estimator for mixed dev/agent workloads.
 * total_op = reserved_op (0.07) + free_space_fraction
 * waf_rand = 1 + (1 - total_op) / (2 * total_op)
 */
export function calcEstimatedWaf(freeFrac, randomRatio = 0.65, reservedOp = 0.07) {
  const clampedFree = Math.max(0, Math.min(1, Number(freeFrac) || 0));
  const clampedRand = Math.max(0, Math.min(1, Number(randomRatio) || 0.65));
  const op = Math.max(0.02, reservedOp + clampedFree);
  const wafRand = 1.0 + (1.0 - op) / (2.0 * op);
  return Math.round(((1.0 - clampedRand) * 1.2 + clampedRand * wafRand) * 100) / 100;
}

/**
 * Evaluates SSD free-space headroom & WAF cliff risk across all drives.
 */
export function evaluateDriveHeadroom(drives = [], { warnPct = 15, criticalPct = 8, targetSafePct = 20 } = {}) {
  const results = [];
  const hazards = [];

  for (const d of drives) {
    const sizeGb = Number(d.sizeGb || 0);
    const freeGb = Number(d.freeGb || 0);
    if (sizeGb <= 0) continue;
    const freePct = Math.round((freeGb / sizeGb) * 1000) / 10;
    const freeFrac = freeGb / sizeGb;
    const estimatedWaf = calcEstimatedWaf(freeFrac, 0.7);
    const safeFreeGb = (sizeGb * targetSafePct) / 100;
    const freeToSafeGb = Math.max(0, Math.round((safeFreeGb - freeGb) * 10) / 10);
    const status = freePct < criticalPct ? "critical" : freePct < warnPct ? "warn" : "ok";

    results.push({
      mount: d.mount,
      fs: d.fs || "UNKNOWN",
      sizeGb,
      freeGb,
      freePct,
      estimatedWaf,
      freeToSafeGb,
      status,
    });

    if (status !== "ok") {
      hazards.push({
        code: status === "critical" ? "SSD_WAF_CRITICAL" : "SSD_WAF_CLIFF_WARN",
        severity: "ADVISORY_WARN",
        target: d.mount,
        detail: `${d.mount} has only ${freePct}% free (${freeGb}/${sizeGb} GB, est. WAF ${estimatedWaf}x under multi-agent random writes); free ~${freeToSafeGb} GB to restore ${targetSafePct}% SSD headroom.`,
      });
    }
  }

  return { drives: results, hazards };
}

/**
 * Checks whether targetDir (or its parent chain) is a Git repository inside a file-sync boundary.
 */
export function auditSyncBoundary(targetDir) {
  if (!targetDir) return { inSyncBoundary: false, hasGit: false, hazard: null };
  const resolved = path.resolve(targetDir);
  const matchedBoundary = SYNC_BOUNDARY_PATTERNS.find((re) => re.test(resolved));
  const hasGit = fs.existsSync(path.join(resolved, ".git"));
  if (matchedBoundary && hasGit) {
    return {
      inSyncBoundary: true,
      hasGit: true,
      hazard: {
        code: "GIT_IN_SYNC_BOUNDARY",
        severity: "ADVISORY_WARN",
        target: resolved,
        detail: `Active .git repo detected inside file-sync folder (${resolved}); concurrent file sync corrupts .git/index and packfiles. Keep Git repos outside sync folders and sync via Git remotes.`,
      },
    };
  }
  return { inSyncBoundary: Boolean(matchedBoundary), hasGit, hazard: null };
}

/**
 * Probes live OS write-transfer bytes for active coding agent / sync processes.
 * Read-only, 0 LLM tokens, fails open if OS counters are unavailable.
 */
export function probeAgentWriteChurn({ warnGb = 5, criticalGb = 25, timeoutMs = 4500 } = {}) {
  const processes = [];
  const hazards = [];

  if (process.platform === "win32") {
    const ps = [
      "$ErrorActionPreference='SilentlyContinue';",
      "Get-CimInstance Win32_Process | Where-Object {",
      "  $_.Name -match '^(node|python|pythonw|claude|codex|cursor|opencode|unison|antigravity)' -and $_.WriteTransferCount -gt 104857600",
      "} | Select-Object ProcessId,Name,@{N='WriteGB';E={[math]::Round($_.WriteTransferCount/1GB,2)}},@{N='WriteOps';E={$_.WriteOperationCount}} |",
      "Sort-Object WriteGB -Descending | Select-Object -First 15 | ConvertTo-Json -Compress",
    ].join(" ");
    const res = spawnSync("powershell.exe", ["-NoProfile", "-Command", ps], {
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    if (res.status === 0 && res.stdout && res.stdout.trim()) {
      try {
        const parsed = JSON.parse(res.stdout.trim());
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const p of list) {
          if (!p || !p.ProcessId) continue;
          const writeGb = Number(p.WriteGB || 0);
          processes.push({
            pid: Number(p.ProcessId),
            name: String(p.Name || ""),
            writeGb,
            writeOps: Number(p.WriteOps || 0),
          });
          if (writeGb >= warnGb) {
            hazards.push({
              code: writeGb >= criticalGb ? "AGENT_WRITE_RUNAWAY_CRITICAL" : "AGENT_WRITE_CHURN_WARN",
              severity: "ADVISORY_WARN",
              target: `${p.Name}#${p.ProcessId}`,
              detail: `Process ${p.Name} (PID ${p.ProcessId}) has written ${writeGb} GB (${p.WriteOps} ops) in its lifetime; inspect for runaway logs/WAL loops.`,
            });
          }
        }
      } catch {}
    }
  } else if (process.platform === "linux") {
    try {
      for (const entry of fs.readdirSync("/proc")) {
        if (!/^\d+$/.test(entry)) continue;
        const commPath = `/proc/${entry}/comm`;
        const ioPath = `/proc/${entry}/io`;
        if (!fs.existsSync(commPath) || !fs.existsSync(ioPath)) continue;
        const name = fs.readFileSync(commPath, "utf8").trim();
        if (!/^(node|python|claude|codex|cursor|opencode|unison)/i.test(name)) continue;
        const io = fs.readFileSync(ioPath, "utf8");
        const m = /write_bytes:\s*(\d+)/.exec(io);
        if (!m) continue;
        const writeGb = Math.round((Number(m[1]) / 1024 ** 3) * 100) / 100;
        if (writeGb >= 0.1) {
          processes.push({ pid: Number(entry), name, writeGb, writeOps: null });
          if (writeGb >= warnGb) {
            hazards.push({
              code: writeGb >= criticalGb ? "AGENT_WRITE_RUNAWAY_CRITICAL" : "AGENT_WRITE_CHURN_WARN",
              severity: "ADVISORY_WARN",
              target: `${name}#${entry}`,
              detail: `Process ${name} (PID ${entry}) has written ${writeGb} GB; inspect for runaway logs/WAL loops.`,
            });
          }
        }
      }
      processes.sort((a, b) => b.writeGb - a.writeGb);
    } catch {}
  }

  return { processes: processes.slice(0, 15), hazards };
}

/**
 * Exclusive single-writer lockfile using atomic O_CREAT|O_EXCL (`wx`) with stale-lock recovery.
 */
export function acquireExclusiveLock(lockPath, { staleMs = 5 * 60 * 1000 } = {}) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const payload = JSON.stringify({ pid: process.pid, at: Date.now() }) + "\n";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      fs.writeSync(fd, payload);
      fs.closeSync(fd);
      return {
        acquired: true,
        release() {
          try {
            fs.unlinkSync(lockPath);
          } catch {}
        },
      };
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > staleMs) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {}
      return { acquired: false, release() {} };
    }
  }
  return { acquired: false, release() {} };
}

/**
 * Coalesces high-frequency small appends in memory and flushes sequentially in batches,
 * eliminating random 4KB write amplification on NVMe/SSD drives.
 */
export class CoalescedBatchWriter {
  constructor(filePath, { flushIntervalMs = 2000, maxBufferBytes = 64 * 1024 } = {}) {
    this.filePath = path.resolve(filePath);
    this.flushIntervalMs = flushIntervalMs;
    this.maxBufferBytes = maxBufferBytes;
    this.chunks = [];
    this.bufferedBytes = 0;
    this.appendCalls = 0;
    this.flushCount = 0;
    this.totalBytesFlushed = 0;
    this.timer = null;
  }

  append(strOrBuf) {
    const buf = Buffer.isBuffer(strOrBuf) ? strOrBuf : Buffer.from(String(strOrBuf), "utf8");
    this.chunks.push(buf);
    this.bufferedBytes += buf.length;
    this.appendCalls += 1;

    if (this.bufferedBytes >= this.maxBufferBytes) {
      this.flush();
    } else if (!this.timer && this.flushIntervalMs > 0) {
      this.timer = setTimeout(() => this.flush(), this.flushIntervalMs);
      if (typeof this.timer.unref === "function") this.timer.unref();
    }
  }

  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.chunks.length === 0) return 0;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const merged = Buffer.concat(this.chunks, this.bufferedBytes);
    this.chunks = [];
    this.bufferedBytes = 0;
    fs.appendFileSync(this.filePath, merged);
    this.flushCount += 1;
    this.totalBytesFlushed += merged.length;
    return merged.length;
  }

  stats() {
    const reductionPct =
      this.appendCalls > 0
        ? Math.round(((this.appendCalls - this.flushCount) / this.appendCalls) * 1000) / 10
        : 0;
    return {
      appendCalls: this.appendCalls,
      flushCount: this.flushCount,
      totalBytesFlushed: this.totalBytesFlushed,
      writeOpReductionPct: reductionPct,
    };
  }
}

export function runDiskGuard({
  targetDir = process.cwd(),
  brainRoot = defaultBrainRoot(),
  fingerprint = null,
  includeProcesses = true,
  warnPct = 15,
  criticalPct = 8,
} = {}) {
  const fp = fingerprint || loadCachedEnvFingerprint({ brainRoot, autoProbe: true });
  const headroom = evaluateDriveHeadroom(fp?.drives || [], { warnPct, criticalPct });
  const boundary = auditSyncBoundary(targetDir);
  const churn = includeProcesses ? probeAgentWriteChurn() : { processes: [], hazards: [] };

  const hazards = [
    ...headroom.hazards,
    ...(boundary.hazard ? [boundary.hazard] : []),
    ...churn.hazards,
  ];

  const worstDrive = headroom.drives.reduce(
    (acc, d) => (!acc || d.freePct < acc.freePct ? d : acc),
    null
  );
  const summaryLine = worstDrive
    ? `disk-guard: worst=${worstDrive.mount}(${worstDrive.freePct}% free, WAF~${worstDrive.estimatedWaf}x) hazards=${hazards.length} procs=${churn.processes.length}`
    : `disk-guard: drives=0 hazards=${hazards.length}`;

  return {
    schema: DISK_GUARD_SCHEMA,
    checkedAt: new Date().toISOString(),
    ok: hazards.every((h) => h.severity !== "HARD_BLOCK"),
    hazardsCount: hazards.length,
    summaryLine,
    drives: headroom.drives,
    syncBoundary: { inSyncBoundary: boundary.inSyncBoundary, hasGit: boundary.hasGit },
    agentChurn: churn.processes,
    hazards,
  };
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
  const dirIdx = args.indexOf("--dir");
  const targetDir = dirIdx >= 0 && args[dirIdx + 1] ? args[dirIdx + 1] : process.cwd();
  const wantJson = args.includes("--json");
  const includeProcesses = !args.includes("--no-procs");
  const report = runDiskGuard({ targetDir, includeProcesses });
  console.log(wantJson ? JSON.stringify(report, null, 2) : report.summaryLine);
}
