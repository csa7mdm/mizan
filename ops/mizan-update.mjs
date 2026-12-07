#!/usr/bin/env node
/**
 * Mizan Fail-Closed Updater & Blue-Green State Orchestrator (`ops/mizan-update.mjs`)
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Flags:
 *   --channel stable|lab              Release channel (default: stable)
 *   --check                           Read-only ETag check against GitHub Releases API
 *   --backup-state                    Copy user state files to _scratch/state-backup-<stamp>/ (never .ac-token)
 *   --verify-sha256 <file> <hex>      Fail-closed SHA-256 verification
 *   --json                            Structured JSON output
 *   --telemetry                       Emit mizan.event.v1 row to benchmarks/update-telemetry.jsonl
 *   --selftest                        Run offline isolated selftest suite
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { emitMizanEvent } from "./usage-core.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_BRAIN_ROOT = process.env.MIZAN_BRAIN_ROOT || process.env.BRAIN_ROOT || path.resolve(__dirname, "..");

const USER_STATE_ALLOWLIST = [
  "LESSONS.md",
  "ops/security-flags.json",
  "ops/FLEET-STATUS.json",
  "ops/DECISION-QUEUE.json",
];

const FORBIDDEN_BACKUP_RE = /(?:^|[\\/])(?:\.ac-token|\.env(?:\..*)?|secrets(?:[\\/]|$))|\.(?:pem|key|p12)$/i;

const CHANNEL_URLS = {
  stable: "https://api.github.com/repos/csa7mdm/mizan/releases/latest",
  lab: "https://api.github.com/repos/csa7mdm/mizan/releases",
};

function stripBom(text) {
  return String(text || "").replace(/^\uFEFF/, "");
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = stripBom(fs.readFileSync(filePath, "utf8"));
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

function readPackageVersion(brainRoot) {
  const pkg = readJsonSafe(path.join(brainRoot, "package.json"), {});
  return typeof pkg?.version === "string" && pkg.version ? pkg.version : "0.0.0";
}

export function parseSemver(input) {
  const cleaned = String(input || "").trim().replace(/^v/i, "").split("+")[0];
  const dashIdx = cleaned.indexOf("-");
  const corePart = dashIdx >= 0 ? cleaned.slice(0, dashIdx) : cleaned;
  const prePart = dashIdx >= 0 ? cleaned.slice(dashIdx + 1) : "";
  const m = corePart.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) {
    throw new Error(`Invalid semver string: ${input}`);
  }
  const prerelease = prePart
    ? prePart.split(".").filter((s) => s.length > 0).map((id) => (/^\d+$/.test(id) ? Number(id) : id))
    : [];
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease,
  };
}

export function compareSemver(a, b) {
  const pa = typeof a === "string" ? parseSemver(a) : a;
  const pb = typeof b === "string" ? parseSemver(b) : b;
  for (const k of ["major", "minor", "patch"]) {
    if (pa[k] !== pb[k]) return pa[k] < pb[k] ? -1 : 1;
  }
  const aPre = pa.prerelease || [];
  const bPre = pb.prerelease || [];
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;
  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const x = aPre[i];
    const y = bPre[i];
    if (x === y) continue;
    const xNum = typeof x === "number";
    const yNum = typeof y === "number";
    if (xNum && yNum) return x < y ? -1 : 1;
    if (xNum !== yNum) return xNum ? -1 : 1;
    return String(x) < String(y) ? -1 : 1;
  }
  return 0;
}

export function verifySha256File(filePath, expectedHex) {
  const resolved = filePath ? path.resolve(String(filePath)) : "";
  const expected = String(expectedHex || "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expected)) {
    return {
      ok: false,
      file: resolved,
      expected,
      actual: null,
      reason: "Invalid SHA-256 hex digest (must be 64 lowercase/uppercase hex chars)",
    };
  }
  if (!resolved || !fs.existsSync(resolved)) {
    return {
      ok: false,
      file: resolved,
      expected,
      actual: null,
      reason: `Target file not found: ${resolved}`,
    };
  }
  const st = fs.statSync(resolved);
  if (!st.isFile()) {
    return {
      ok: false,
      file: resolved,
      expected,
      actual: null,
      reason: `Target is not a regular file: ${resolved}`,
    };
  }
  const bytes = fs.readFileSync(resolved);
  const actual = crypto.createHash("sha256").update(bytes).digest("hex");
  const match = crypto.timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected, "hex"));
  return {
    ok: match,
    file: resolved,
    expected,
    actual,
    bytes: bytes.length,
    reason: match ? "SHA-256 verified" : "SHA-256 checksum mismatch",
  };
}

export function backupUserState({
  brainRoot = DEFAULT_BRAIN_ROOT,
  files = USER_STATE_ALLOWLIST,
  stamp = new Date().toISOString().replace(/[:.]/g, "-"),
} = {}) {
  const root = path.resolve(brainRoot);
  const backupDir = path.join(root, "_scratch", `state-backup-${stamp}`);
  fs.mkdirSync(backupDir, { recursive: true });

  const copied = [];
  const skipped = [];
  const blocked = [];

  for (const relRaw of files) {
    const rel = String(relRaw || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!rel || rel.includes("..") || path.isAbsolute(relRaw)) {
      blocked.push({ file: relRaw, reason: "Unsafe relative path" });
      continue;
    }
    if (FORBIDDEN_BACKUP_RE.test(rel)) {
      blocked.push({ file: rel, reason: "Secret/token file excluded from backup" });
      continue;
    }
    const src = path.join(root, rel);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
      skipped.push(rel);
      continue;
    }
    const dest = path.join(backupDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    const sha256 = crypto.createHash("sha256").update(fs.readFileSync(dest)).digest("hex");
    copied.push({ file: rel, sha256 });
  }

  writeJsonAtomic(path.join(backupDir, "manifest.json"), {
    schema: "mizan.state-backup.v1",
    createdAt: new Date().toISOString(),
    copied,
    skipped,
    blocked,
  });

  return {
    ok: true,
    backupDir,
    copied: copied.map((c) => c.file),
    skipped,
    blocked,
  };
}

export async function checkForUpdate({
  brainRoot = DEFAULT_BRAIN_ROOT,
  channel = "stable",
  fetchFn = globalThis.fetch,
} = {}) {
  const normChannel = String(channel || "stable").trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(CHANNEL_URLS, normChannel)) {
    return {
      ok: false,
      channel: normChannel,
      error: `Invalid channel '${channel}' (expected 'stable' or 'lab')`,
    };
  }
  if (typeof fetchFn !== "function") {
    return { ok: false, channel: normChannel, error: "Fetch API unavailable" };
  }

  const root = path.resolve(brainRoot);
  const currentVersion = readPackageVersion(root);
  const url = CHANNEL_URLS[normChannel];
  const etagPath = path.join(root, "ops", ".update-etag.json");
  const cache = readJsonSafe(etagPath, {}) || {};
  const channelCache = cache.channels?.[normChannel] || (cache.channel === normChannel ? cache : null);
  const cachedEtag = typeof channelCache?.etag === "string" ? channelCache.etag : "";

  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": `mizan-os/${currentVersion}`,
  };
  if (cachedEtag) {
    headers["If-None-Match"] = cachedEtag;
  }

  let res;
  try {
    res = await fetchFn(url, { method: "GET", headers });
  } catch (err) {
    return {
      ok: false,
      status: 0,
      channel: normChannel,
      url,
      currentVersion,
      error: err?.message || String(err),
    };
  }

  if (res.status === 304) {
    const latestVersion = channelCache?.latestVersion || null;
    let updateAvailable = false;
    if (latestVersion) {
      try {
        updateAvailable = compareSemver(currentVersion, latestVersion) < 0;
      } catch {}
    }
    return {
      ok: true,
      status: 304,
      notModified: true,
      channel: normChannel,
      url,
      etag: cachedEtag,
      currentVersion,
      latestTag: channelCache?.latestTag || null,
      latestVersion,
      updateAvailable,
      htmlUrl: channelCache?.htmlUrl || null,
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      channel: normChannel,
      url,
      currentVersion,
      error: `GitHub API returned HTTP ${res.status}`,
    };
  }

  let payload;
  try {
    payload = await res.json();
  } catch (err) {
    return {
      ok: false,
      status: res.status,
      channel: normChannel,
      url,
      currentVersion,
      error: `Invalid JSON response: ${err?.message || err}`,
    };
  }

  const release = Array.isArray(payload) ? payload[0] : payload;
  if (!release || typeof release !== "object") {
    return {
      ok: false,
      status: res.status,
      channel: normChannel,
      url,
      currentVersion,
      error: "No release metadata returned",
    };
  }

  const latestTag = String(release.tag_name || "");
  const latestVersion = latestTag.replace(/^v/i, "");
  let updateAvailable = false;
  try {
    if (latestVersion) updateAvailable = compareSemver(currentVersion, latestVersion) < 0;
  } catch {}

  const nextEtag = (typeof res.headers?.get === "function" ? res.headers.get("etag") : res.headers?.etag) || "";
  const entry = {
    etag: nextEtag,
    channel: normChannel,
    url,
    latestTag,
    latestVersion,
    prerelease: Boolean(release.prerelease),
    publishedAt: release.published_at || null,
    htmlUrl: release.html_url || null,
    checkedAt: new Date().toISOString(),
  };

  const nextCache = {
    ...entry,
    channels: {
      ...(cache.channels && typeof cache.channels === "object" ? cache.channels : {}),
      [normChannel]: entry,
    },
  };
  writeJsonAtomic(etagPath, nextCache);

  const assets = Array.isArray(release.assets)
    ? release.assets.map((a) => ({
        name: a.name,
        size: Number(a.size || 0),
        url: a.browser_download_url || "",
      }))
    : [];

  return {
    ok: true,
    status: res.status,
    notModified: false,
    channel: normChannel,
    url,
    etag: nextEtag,
    currentVersion,
    latestTag,
    latestVersion,
    updateAvailable,
    htmlUrl: entry.htmlUrl,
    assets,
  };
}

export function orchestrateBlueGreenFlip({
  brainRoot = DEFAULT_BRAIN_ROOT,
  artifactPath = "",
  expectedSha256 = "",
  stagingDir = "",
  activeDir = "",
  dryRun = true,
  targetVersion = "",
} = {}) {
  const root = path.resolve(brainRoot);
  let verified = null;

  if (!dryRun && (!artifactPath || !expectedSha256)) {
    return {
      ok: false,
      stage: "verify",
      error: "Fail-closed: live Blue-Green flip requires both artifactPath and expectedSha256 verification",
    };
  }
  if (artifactPath || expectedSha256) {
    if (!artifactPath || !expectedSha256) {
      return {
        ok: false,
        stage: "verify",
        error: "Fail-closed: both artifactPath and expectedSha256 are required when verifying an artifact",
      };
    }
    verified = verifySha256File(artifactPath, expectedSha256);
    if (!verified.ok) {
      return {
        ok: false,
        stage: "verify",
        verified,
        error: verified.reason,
      };
    }
  }

  const backup = backupUserState({ brainRoot: root });
  const steps = [
    verified ? "verify-sha256:pass" : "verify-sha256:skipped-no-artifact",
    `backup-state:${backup.copied.length}-files`,
  ];

  if (dryRun) {
    steps.push("stage-green:dry-run", "atomic-flip:dry-run", "healthcheck:dry-run");
    return {
      ok: true,
      dryRun: true,
      stage: "planned",
      targetVersion: targetVersion || readPackageVersion(root),
      verified,
      backup,
      steps,
    };
  }

  const absStage = stagingDir ? path.resolve(stagingDir) : "";
  const absActive = activeDir ? path.resolve(activeDir) : "";
  if (!absStage || !fs.existsSync(absStage) || !absActive || !fs.existsSync(absActive)) {
    return {
      ok: false,
      dryRun: false,
      stage: "preflight",
      verified,
      backup,
      error: "Live blue-green flip requires existing stagingDir and activeDir",
    };
  }

  const rollbackDir = `${absActive}.blue-prev-${Date.now()}`;
  try {
    fs.renameSync(absActive, rollbackDir);
    fs.renameSync(absStage, absActive);
    steps.push("atomic-flip:done");
    return {
      ok: true,
      dryRun: false,
      stage: "flipped",
      targetVersion: targetVersion || null,
      verified,
      backup,
      activeDir: absActive,
      rollbackDir,
      steps,
    };
  } catch (err) {
    if (fs.existsSync(rollbackDir) && !fs.existsSync(absActive)) {
      try {
        fs.renameSync(rollbackDir, absActive);
      } catch {}
    }
    return {
      ok: false,
      dryRun: false,
      stage: "flip-rollback",
      verified,
      backup,
      error: err?.message || String(err),
    };
  }
}

async function runSelftest() {
  const started = Date.now();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-update-selftest-"));
  try {
    // 1. Semver comparison tests
    assert.equal(compareSemver("1.3.4", "1.4.0"), -1, "1.3.4 must be < 1.4.0");
    assert.equal(compareSemver("1.4.0-lab.1", "1.4.0"), -1, "1.4.0-lab.1 must be < 1.4.0");
    assert.equal(compareSemver("1.4.0-alpha.1", "1.4.0-lab.1"), -1, "1.4.0-alpha.1 < 1.4.0-lab.1");
    assert.equal(compareSemver("v1.4.0", "1.4.0"), 0, "v1.4.0 == 1.4.0");
    assert.equal(compareSemver("1.5.0", "1.4.0"), 1, "1.5.0 > 1.4.0");

    // 2. SHA-256 verification (pass + tampered rejection + invalid hex)
    const sampleFile = path.join(tmpRoot, "artifact.tgz");
    fs.writeFileSync(sampleFile, "mizan-release-payload-v1.4.0", "utf8");
    const expectedHash = crypto.createHash("sha256").update(fs.readFileSync(sampleFile)).digest("hex");
    const passSha = verifySha256File(sampleFile, expectedHash);
    assert.equal(passSha.ok, true, "Valid SHA-256 must pass");

    fs.writeFileSync(sampleFile, "tampered-payload", "utf8");
    const failSha = verifySha256File(sampleFile, expectedHash);
    assert.equal(failSha.ok, false, "Tampered file must fail closed");

    const badHex = verifySha256File(sampleFile, "not-a-sha256");
    assert.equal(badHex.ok, false, "Malformed SHA-256 hex must fail closed");

    // 3. State backup isolation (preserve user files, skip ops/.ac-token)
    const fakeBrain = path.join(tmpRoot, "brain");
    fs.mkdirSync(path.join(fakeBrain, "ops"), { recursive: true });
    fs.writeFileSync(path.join(fakeBrain, "package.json"), JSON.stringify({ version: "1.3.4" }), "utf8");
    fs.writeFileSync(path.join(fakeBrain, "LESSONS.md"), "# Lessons\n- [process] Keep calm.\n", "utf8");
    fs.writeFileSync(path.join(fakeBrain, "ops", "security-flags.json"), "{\"strict\":true}\n", "utf8");
    fs.writeFileSync(path.join(fakeBrain, "ops", "FLEET-STATUS.json"), "{\"agents\":{}}\n", "utf8");
    fs.writeFileSync(path.join(fakeBrain, "ops", "DECISION-QUEUE.json"), "{\"items\":[]}\n", "utf8");
    fs.writeFileSync(path.join(fakeBrain, "ops", ".ac-token"), "super-secret-token-never-copy\n", "utf8");

    const backup = backupUserState({ brainRoot: fakeBrain, stamp: "test-1" });
    assert.equal(backup.ok, true);
    assert.equal(backup.copied.length, 4, "All 4 user state files must be backed up");
    assert.equal(fs.existsSync(path.join(backup.backupDir, "LESSONS.md")), true);
    assert.equal(fs.existsSync(path.join(backup.backupDir, "ops", "FLEET-STATUS.json")), true);
    assert.equal(fs.existsSync(path.join(backup.backupDir, "ops", ".ac-token")), false, ".ac-token must NEVER be copied");

    // Also test explicit attempt to pass ops/.ac-token in custom list
    const blockedBackup = backupUserState({
      brainRoot: fakeBrain,
      files: ["LESSONS.md", "ops/.ac-token"],
      stamp: "test-2",
    });
    assert.equal(blockedBackup.blocked.length, 1, "Explicit .ac-token backup must be blocked");
    assert.equal(fs.existsSync(path.join(blockedBackup.backupDir, "ops", ".ac-token")), false);

    // 4. ETag cache write (BOM-free) + 304 check with zero network calls
    let callCount = 0;
    const mockFetch = async (_url, init) => {
      callCount += 1;
      if (callCount === 1) {
        return {
          ok: true,
          status: 200,
          headers: new Map([["etag", 'W/"mizan-1.4.0"']]),
          json: async () => ({
            tag_name: "v1.4.0",
            prerelease: false,
            html_url: "https://github.com/csa7mdm/mizan/releases/tag/v1.4.0",
            published_at: "2026-12-07T12:00:00Z",
            assets: [],
          }),
        };
      }
      assert.equal(init.headers["If-None-Match"], 'W/"mizan-1.4.0"', "Second check must send cached ETag");
      return {
        ok: false,
        status: 304,
        headers: new Map(),
      };
    };

    const firstCheck = await checkForUpdate({ brainRoot: fakeBrain, channel: "stable", fetchFn: mockFetch });
    assert.equal(firstCheck.ok, true);
    assert.equal(firstCheck.status, 200);
    assert.equal(firstCheck.updateAvailable, true);

    const etagRaw = fs.readFileSync(path.join(fakeBrain, "ops", ".update-etag.json"));
    assert.equal(etagRaw[0] === 0xef && etagRaw[1] === 0xbb && etagRaw[2] === 0xbf, false, "ETag JSON must be BOM-free");
    const parsedEtag = JSON.parse(etagRaw.toString("utf8"));
    assert.equal(parsedEtag.etag, 'W/"mizan-1.4.0"');

    const secondCheck = await checkForUpdate({ brainRoot: fakeBrain, channel: "stable", fetchFn: mockFetch });
    assert.equal(secondCheck.ok, true);
    assert.equal(secondCheck.status, 304);
    assert.equal(secondCheck.notModified, true);
    assert.equal(secondCheck.updateAvailable, true);

    // 5. Blue-green flip fail-closed on tampered artifact + live flip test
    const badFlip = orchestrateBlueGreenFlip({
      brainRoot: fakeBrain,
      artifactPath: sampleFile,
      expectedSha256: expectedHash,
      dryRun: true,
    });
    assert.equal(badFlip.ok, false, "Tampered artifact must block blue-green flip");

    const activeSlot = path.join(tmpRoot, "slot-active");
    const greenSlot = path.join(tmpRoot, "slot-green");
    fs.mkdirSync(activeSlot, { recursive: true });
    fs.mkdirSync(greenSlot, { recursive: true });
    fs.writeFileSync(path.join(activeSlot, "ver.txt"), "1.3.4", "utf8");
    fs.writeFileSync(path.join(greenSlot, "ver.txt"), "1.4.0", "utf8");

    // Fail-closed: live flip without artifactPath + expectedSha256 must be rejected
    const unverifiedLiveFlip = orchestrateBlueGreenFlip({
      brainRoot: fakeBrain,
      stagingDir: greenSlot,
      activeDir: activeSlot,
      dryRun: false,
      targetVersion: "1.4.0",
    });
    assert.equal(unverifiedLiveFlip.ok, false, "Unverified live flip must fail closed");

    const goodArtifact = path.join(tmpRoot, "mizan-1.4.0.tgz");
    fs.writeFileSync(goodArtifact, "verified-release-bytes-1.4.0\n", "utf8");
    const goodHash = crypto.createHash("sha256").update(fs.readFileSync(goodArtifact)).digest("hex");

    const liveFlip = orchestrateBlueGreenFlip({
      brainRoot: fakeBrain,
      artifactPath: goodArtifact,
      expectedSha256: goodHash,
      stagingDir: greenSlot,
      activeDir: activeSlot,
      dryRun: false,
      targetVersion: "1.4.0",
    });
    assert.equal(liveFlip.ok, true);
    assert.equal(fs.readFileSync(path.join(activeSlot, "ver.txt"), "utf8"), "1.4.0");
    assert.equal(fs.existsSync(liveFlip.rollbackDir), true);

    return {
      ok: true,
      checks: 5,
      latencyMs: Date.now() - started,
    };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  const out = {
    channel: "stable",
    check: false,
    backupState: false,
    verifySha256: null,
    json: false,
    telemetry: false,
    selftest: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === "--channel" && argv[i + 1]) {
      out.channel = argv[++i];
    } else if (tok.startsWith("--channel=")) {
      out.channel = tok.slice("--channel=".length);
    } else if (tok === "--check") {
      out.check = true;
    } else if (tok === "--backup-state") {
      out.backupState = true;
    } else if (tok === "--verify-sha256") {
      if (!argv[i + 1] || !argv[i + 2] || argv[i + 1].startsWith("--") || argv[i + 2].startsWith("--")) {
        throw new Error("--verify-sha256 requires <file> <expectedSha256> (fail closed)");
      }
      out.verifySha256 = { file: argv[++i], expectedHex: argv[++i] };
    } else if (tok === "--json") {
      out.json = true;
    } else if (tok === "--telemetry") {
      out.telemetry = true;
    } else if (tok === "--selftest") {
      out.selftest = true;
    }
  }
  return out;
}

async function main() {
  const started = Date.now();
  const opts = parseCliArgs(process.argv.slice(2));
  const brainRoot = path.resolve(DEFAULT_BRAIN_ROOT);
  const telemetryOut = path.join(brainRoot, "benchmarks", "update-telemetry.jsonl");

  const emitIfRequested = (event, ok, meta = {}) => {
    if (!opts.telemetry) return;
    try {
      emitMizanEvent(
        {
          tool: "mizan-update",
          event,
          latencyMs: Date.now() - started,
          ok,
          meta,
        },
        telemetryOut
      );
    } catch {}
  };

  if (opts.selftest) {
    const res = await runSelftest();
    emitIfRequested("selftest", res.ok, { checks: res.checks });
    if (opts.json) process.stdout.write(JSON.stringify(res, null, 2) + "\n");
    else console.log(`[mizan-update] selftest PASS (${res.checks} checks in ${res.latencyMs}ms)`);
    process.exit(res.ok ? 0 : 1);
  }

  if (opts.verifySha256) {
    const res = verifySha256File(opts.verifySha256.file, opts.verifySha256.expectedHex);
    emitIfRequested("verify_sha256", res.ok, { file: path.basename(res.file || "") });
    if (opts.json) process.stdout.write(JSON.stringify(res, null, 2) + "\n");
    else console.log(`[mizan-update] ${res.ok ? "PASS" : "FAIL"}: ${res.reason}`);
    process.exit(res.ok ? 0 : 1);
  }

  if (opts.backupState) {
    const res = backupUserState({ brainRoot });
    emitIfRequested("backup_state", res.ok, { copied: res.copied.length, skipped: res.skipped.length });
    if (opts.json) process.stdout.write(JSON.stringify(res, null, 2) + "\n");
    else console.log(`[mizan-update] Backed up ${res.copied.length} state files to ${res.backupDir}`);
    process.exit(res.ok ? 0 : 1);
  }

  if (opts.check) {
    const res = await checkForUpdate({ brainRoot, channel: opts.channel });
    emitIfRequested("check", res.ok, {
      channel: opts.channel,
      status: res.status || 0,
      updateAvailable: Boolean(res.updateAvailable),
    });
    if (opts.json) {
      process.stdout.write(JSON.stringify(res, null, 2) + "\n");
    } else if (!res.ok) {
      console.error(`[mizan-update] Check failed (${res.channel}): ${res.error}`);
    } else if (res.notModified) {
      console.log(`[mizan-update] 304 Not Modified (${res.channel}) | current=${res.currentVersion} | latest=${res.latestVersion || "cached"}`);
    } else {
      console.log(
        `[mizan-update] channel=${res.channel} | current=${res.currentVersion} | latest=${res.latestVersion} | updateAvailable=${res.updateAvailable}`
      );
    }
    process.exit(res.ok ? 0 : 1);
  }

  const help = {
    usage: "node ops/mizan-update.mjs [--channel stable|lab] [--check] [--backup-state] [--verify-sha256 <file> <hex>] [--json] [--telemetry] [--selftest]",
    currentVersion: readPackageVersion(brainRoot),
  };
  if (opts.json) process.stdout.write(JSON.stringify(help, null, 2) + "\n");
  else console.log(`${help.usage}\nCurrent version: ${help.currentVersion}`);
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === __filename.toLowerCase()) {
  main().catch((err) => {
    console.error(`[mizan-update] Fatal: ${err?.message || err}`);
    process.exit(1);
  });
}
