#!/usr/bin/env node
/**
 * Read-only Disaster-Recovery Backup Audit (zero-dep, Node 24).
 *
 * Audits:
 *   1. Every repo in ops/dependencies.json group "4 repos" (entries with a `repo` key)
 *   2. Every top-level folder in the workspace root
 *   3. External git dirs (<workspace>/*.git, e.g. brain-vault.git, e-comm.git, crossover.git) via core.worktree
 *   4. Age of secrets/secrets.tgz.gpg (warns if > 30 days old or missing)
 *
 * Usage:
 *   node ops/backup-audit.mjs [--summary] [--json] [--registry FILE]
 *   node ops/backup-audit.mjs selftest
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultBrainRoot, expandHome, readRegistry } from "./paths.mjs";

const __filename = fileURLToPath(import.meta.url);

function normKey(p) {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function expandEnvVars(str) {
  return String(str || "").replace(/%([^%]+)%/g, (_, k) => process.env[k] || `%${k}%`);
}

export function expandDepPath(rawPath, reg) {
  const ws = expandHome(process.env.MIZAN_WORKSPACE || reg?.workspace?.path || "") || path.join(os.homedir(), "workspace");
  let p = String(rawPath || "");
  p = p.replace(/\{repo:([^{}]+)\}/g, (_, name) => {
    const fromReg = reg?.[name]?.path;
    return fromReg ? String(fromReg) : path.join(ws, name);
  });
  p = p.replace(/\{workspace\}/g, ws);
  p = expandEnvVars(p);
  p = expandHome(p);
  return path.resolve(p);
}

function runGit(args, cwd) {
  try {
    return execFileSync("git", args, {
      cwd: cwd || undefined,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      timeout: 8000,
    }).trim();
  } catch {
    return null;
  }
}

function discoverExternalGitDirs(wsRoot) {
  // Maps normalized worktree path -> external gitDir path
  const map = new Map();
  if (!wsRoot || !fs.existsSync(wsRoot)) return map;
  let entries = [];
  try {
    entries = fs.readdirSync(wsRoot, { withFileTypes: true });
  } catch {
    return map;
  }
  for (const ent of entries) {
    if (!ent.isDirectory() || !ent.name.endsWith(".git")) continue;
    const gitDir = path.join(wsRoot, ent.name);
    if (!fs.existsSync(path.join(gitDir, "HEAD"))) continue;
    const wt = runGit(["--git-dir", gitDir, "config", "--get", "core.worktree"]);
    if (wt) {
      const resolvedWt = path.isAbsolute(wt) ? path.resolve(wt) : path.resolve(gitDir, wt);
      map.set(normKey(resolvedWt), gitDir);
    }
  }
  return map;
}

function auditRepoDir(label, repoPath, externalGitMap, expectedRepo = null) {
  const exists = fs.existsSync(repoPath);
  if (!exists) {
    return { label, path: repoPath, expectedRepo, status: "MISSING", dirty: 0, unpushed: 0, externalGitDir: null };
  }
  const extGitDir = externalGitMap.get(normKey(repoPath)) || null;
  const hasLocalGit = fs.existsSync(path.join(repoPath, ".git"));
  if (!hasLocalGit && !extGitDir) {
    return { label, path: repoPath, expectedRepo, status: "NO-GIT", dirty: 0, unpushed: 0, externalGitDir: null };
  }

  const baseArgs = extGitDir ? ["--git-dir", extGitDir, "--work-tree", repoPath] : ["-C", repoPath];
  const remotes = runGit([...baseArgs, "remote"]);
  const hasRemote = Boolean(remotes && remotes.split(/\r?\n/).filter(Boolean).length > 0);
  const st = runGit([...baseArgs, "status", "--porcelain"]);
  const dirty = st ? st.split(/\r?\n/).filter(Boolean).length : 0;
  const unpushedOut = runGit([...baseArgs, "log", "--branches", "--not", "--remotes", "--oneline"]);
  const unpushed = unpushedOut ? unpushedOut.split(/\r?\n/).filter(Boolean).length : 0;

  let status = "OK";
  if (!hasRemote) status = "NO-REMOTE";
  else if (unpushed > 0 || dirty > 0) status = "DIRTY/UNPUSHED";

  return { label, path: repoPath, expectedRepo, status, dirty, unpushed, externalGitDir: extGitDir };
}

export function runBackupAudit({ brainRoot = defaultBrainRoot(), registryPath = null } = {}) {
  let reg = {};
  if (registryPath) {
    try {
      reg = JSON.parse(fs.readFileSync(registryPath, "utf8").replace(/^\uFEFF/, ""));
    } catch {
      reg = {};
    }
  } else {
    reg = readRegistry(brainRoot);
  }

  const wsRoot = path.resolve(
    expandHome(process.env.MIZAN_WORKSPACE || reg?.workspace?.path || "") || path.join(os.homedir(), "workspace"),
  );
  const externalGitMap = discoverExternalGitDirs(wsRoot);

  let deps = { checks: [] };
  try {
    deps = JSON.parse(fs.readFileSync(path.join(brainRoot, "ops", "dependencies.json"), "utf8").replace(/^\uFEFF/, ""));
  } catch {}

  const results = [];
  const seen = new Set();

  // 1. Manifest repos (group "4 repos", entries with `repo` key)
  for (const c of deps.checks || []) {
    if (c.group !== "4 repos" || !c.repo || !c.path) continue;
    const expanded = expandDepPath(c.path, reg);
    const repoDir = path.basename(expanded).toLowerCase() === ".git" ? path.dirname(expanded) : expanded;
    const key = normKey(repoDir);
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(auditRepoDir(c.id || c.repo, repoDir, externalGitMap, c.repo));
  }

  // 2. Top-level folders in workspace root
  if (fs.existsSync(wsRoot)) {
    let entries = [];
    try {
      entries = fs.readdirSync(wsRoot, { withFileTypes: true });
    } catch {}
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith(".") || ent.name.endsWith(".git")) continue;
      const folder = path.join(wsRoot, ent.name);
      const key = normKey(folder);
      if (seen.has(key)) continue;
      seen.add(key);
      results.push(auditRepoDir(`ws/${ent.name}`, folder, externalGitMap, null));
    }
  }

  // 3. Secrets bundle age warning (> 30 days)
  const secretsPath = path.join(brainRoot, "secrets", "secrets.tgz.gpg");
  let secretsWarning = null;
  let secretsAgeDays = null;
  if (!fs.existsSync(secretsPath)) {
    secretsWarning = "secrets/secrets.tgz.gpg missing (run ops/secrets-backup.ps1)";
  } else {
    const stat = fs.statSync(secretsPath);
    secretsAgeDays = Math.floor((Date.now() - stat.mtimeMs) / (1000 * 60 * 60 * 24));
    if (secretsAgeDays > 30) {
      secretsWarning = `secrets/secrets.tgz.gpg is ${secretsAgeDays} days old (> 30d; rerun ops/secrets-backup.ps1)`;
    }
  }

  const noGit = results.filter((r) => r.status === "NO-GIT");
  const noRemote = results.filter((r) => r.status === "NO-REMOTE");
  const missing = results.filter((r) => r.status === "MISSING");
  const dirtyCount = results.filter((r) => r.dirty > 0).length;
  const unpushedCount = results.filter((r) => r.unpushed > 0).length;

  return {
    workspaceRoot: wsRoot,
    externalGitDirs: externalGitMap.size,
    results,
    counts: {
      total: results.length,
      noGit: noGit.length,
      noRemote: noRemote.length,
      missing: missing.length,
      dirtyRepos: dirtyCount,
      unpushedRepos: unpushedCount,
    },
    secretsAgeDays,
    secretsWarning,
  };
}

function formatSummaryLine(report) {
  const c = report.counts;
  const parts = [
    `${c.total} checked`,
    `${c.noGit} NO-GIT`,
    `${c.noRemote} NO-REMOTE`,
    `${c.dirtyRepos} dirty`,
    `${c.unpushedRepos} unpushed`,
  ];
  if (c.missing > 0) parts.push(`${c.missing} missing`);
  if (report.secretsWarning) parts.push(`WARN: ${report.secretsWarning}`);
  return parts.join(" | ");
}

function runSelftest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-backup-audit-test-"));
  const origWs = process.env.MIZAN_WORKSPACE;
  try {
    const fakeBrain = path.join(tmp, "brain");
    const ws = path.join(tmp, "ws");
    const vaultWork = path.join(tmp, "Vault");
    const vaultGit = path.join(ws, "brain-vault.git");
    const repoNoRemote = path.join(ws, "local-only");
    const folderNoGit = path.join(ws, "scratch-folder");

    fs.mkdirSync(path.join(fakeBrain, "ops"), { recursive: true });
    fs.mkdirSync(path.join(fakeBrain, "secrets"), { recursive: true });
    fs.mkdirSync(vaultWork, { recursive: true });
    fs.mkdirSync(repoNoRemote, { recursive: true });
    fs.mkdirSync(folderNoGit, { recursive: true });

    // Stale secrets bundle (40 days old)
    const secFile = path.join(fakeBrain, "secrets", "secrets.tgz.gpg");
    fs.writeFileSync(secFile, "stub", "utf8");
    const oldTime = new Date(Date.now() - 40 * 86400 * 1000);
    fs.utimesSync(secFile, oldTime, oldTime);

    // Local-only git repo (NO-REMOTE + 1 unpushed commit + 1 dirty file)
    runGit(["init"], repoNoRemote);
    runGit(["config", "user.email", "test@example.com"], repoNoRemote);
    runGit(["config", "user.name", "Test"], repoNoRemote);
    fs.writeFileSync(path.join(repoNoRemote, "a.txt"), "hi\n", "utf8");
    runGit(["add", "a.txt"], repoNoRemote);
    runGit(["commit", "-m", "init"], repoNoRemote);
    fs.writeFileSync(path.join(repoNoRemote, "dirty.txt"), "x\n", "utf8");

    // External git dir vault repo with core.worktree pointing to vaultWork
    runGit(["init", "--bare", vaultGit]);
    runGit(["--git-dir", vaultGit, "config", "core.bare", "false"]);
    runGit(["--git-dir", vaultGit, "config", "core.worktree", vaultWork]);
    runGit(["--git-dir", vaultGit, "remote", "add", "origin", "https://example.invalid/vault.git"]);
    fs.writeFileSync(path.join(vaultWork, "note.md"), "# note\n", "utf8");

    fs.writeFileSync(
      path.join(fakeBrain, "ops", "plugins.json"),
      JSON.stringify({ workspace: { path: ws }, "brain-vault": { path: vaultWork } }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(fakeBrain, "ops", "dependencies.json"),
      JSON.stringify({
        checks: [
          { group: "4 repos", id: "brain-vault", type: "path", path: "{repo:brain-vault}/.git", repo: "csa7mdm/brain-vault" },
          { group: "4 repos", id: "local-only", type: "path", path: "{repo:local-only}/.git", repo: "csa7mdm/local-only" },
        ],
      }),
      "utf8",
    );

    delete process.env.MIZAN_WORKSPACE;
    const report = runBackupAudit({ brainRoot: fakeBrain });

    const vaultRes = report.results.find((r) => r.label === "brain-vault");
    const localRes = report.results.find((r) => r.label === "local-only");
    const noGitRes = report.results.find((r) => r.label === "ws/scratch-folder");

    assert.ok(vaultRes && vaultRes.externalGitDir, "Expected external git dir detected for brain-vault");
    assert.equal(vaultRes.dirty, 1, "Expected 1 dirty file in vault worktree");
    assert.equal(localRes.status, "NO-REMOTE", "Expected NO-REMOTE for local-only repo");
    assert.equal(localRes.unpushed, 1, "Expected 1 unpushed commit");
    assert.equal(localRes.dirty, 1, "Expected 1 dirty file");
    assert.equal(noGitRes.status, "NO-GIT", "Expected NO-GIT for scratch-folder");
    assert.ok(report.secretsWarning && report.secretsAgeDays >= 39, "Expected stale secrets warning (>30d)");

    console.log(`PASS: ops/backup-audit.mjs selftest (${formatSummaryLine(report)})`);
  } finally {
    if (origWs !== undefined) process.env.MIZAN_WORKSPACE = origWs;
    else delete process.env.MIZAN_WORKSPACE;
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  const args = process.argv.slice(2);
  if (args[0] === "selftest") {
    runSelftest();
    process.exit(0);
  }
  const regIdx = args.indexOf("--registry");
  const registryPath = regIdx >= 0 && args[regIdx + 1] ? args[regIdx + 1] : null;
  const report = runBackupAudit({ registryPath });
  if (args.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
  } else if (args.includes("--summary")) {
    console.log(formatSummaryLine(report));
  } else {
    console.log(`Backup Audit | Workspace: ${report.workspaceRoot} | External git dirs: ${report.externalGitDirs}`);
    for (const r of report.results) {
      const meta = r.status === "NO-GIT" || r.status === "MISSING"
        ? r.path
        : `dirty=${r.dirty} unpushed=${r.unpushed}${r.externalGitDir ? " [ext-git]" : ""} (${r.path})`;
      console.log(`  ${r.status.padEnd(14)} ${r.label.padEnd(28)} ${meta}`);
    }
    if (report.secretsWarning) {
      console.log(`  WARN           secrets/secrets.tgz.gpg      ${report.secretsWarning}`);
    }
    console.log(`\nSummary: ${formatSummaryLine(report)}`);
  }
}
