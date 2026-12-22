#!/usr/bin/env node
/**
 * Mizan Agent Pack Installer (`ops/install-pack.mjs`)
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Installs a modular agent pack (e.g., `product-vibe-engineer`) from
 * `06-VENTURE-OS/packs/<packId>` into any target product repository with zero setup friction:
 *   - Copies immutable `ops/verify.mjs`, `ops/verify.d/*`, and `ops/verify.config.json` (preserves existing config unless --force)
 *   - Copies `docs/SPEC.md` template if absent
 *   - Copies pack skills into `<repo>/.claude/skills/`
 *   - Wires `PreToolUse` (verify-lock) and `Stop` (opt-in RALPH loop) hooks into `<repo>/.claude/settings.local.json`
 *   - Appends pack contract pointer to `<repo>/AGENTS.md` (idempotent, never overwrites existing rules)
 *
 * Usage:
 *   node ops/install-pack.mjs <repoPath> [product-vibe-engineer] [--force]
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readJsonForUpdate, resolveComponent } from "./paths.mjs";
import { detectDomains } from "./prepare-workspace.mjs";

function sha256File(p) {
  return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BRAIN_ROOT = process.env.BRAIN_ROOT ? path.resolve(process.env.BRAIN_ROOT) : path.resolve(__dirname, "..");

function copyRecursive(src, dst, { overwrite = true } = {}) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) {
      copyRecursive(s, d, { overwrite });
    } else if (overwrite || !fs.existsSync(d)) {
      fs.copyFileSync(s, d);
    }
  }
}

function readJsonSafe(p, fb) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return fb;
  }
}

function ensureGitExclude(repoRoot, entry = ".mizan/") {
  const gitDir = path.join(repoRoot, ".git");
  if (!fs.existsSync(gitDir) || !fs.statSync(gitDir).isDirectory()) return;
  const excludePath = path.join(gitDir, "info", "exclude");
  fs.mkdirSync(path.dirname(excludePath), { recursive: true });
  const cur = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, "utf8") : "";
  if (!cur.split(/\r?\n/).some((l) => l.trim() === entry)) {
    fs.appendFileSync(excludePath, (cur && !cur.endsWith("\n") ? "\n" : "") + entry + "\n", "utf8");
  }
}

function addHookIfMissing(settings, eventName, command, { matcher = null, timeout = 15 } = {}) {
  settings.hooks = settings.hooks || {};
  settings.hooks[eventName] = settings.hooks[eventName] || [];
  const list = settings.hooks[eventName];
  const exists = list.some((entry) =>
    Array.isArray(entry.hooks) && entry.hooks.some((h) => h.command === command)
  );
  if (exists) return;
  const hookObj = { type: "command", command, timeout };
  if (matcher) {
    list.push({ matcher, hooks: [hookObj] });
  } else {
    list.push({ hooks: [hookObj] });
  }
}

function resolvePackDir(packId, brainRoot) {
  const agentsDir = resolveComponent("agents", { envVar: "BRAIN_AGENTS_DIR", brainRoot });
  const candidates = [];
  if (agentsDir) {
    candidates.push(
      path.join(agentsDir, "extended", "packs", packId),
      path.join(agentsDir, "basic", "packs", packId),
      path.join(agentsDir, "private", "packs", packId)
    );
  }
  candidates.push(path.join(brainRoot, "06-VENTURE-OS", "packs", packId));
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, "agent.json"))) return c;
  }
  return null;
}

export function listAgentsPool({ brainRoot = DEFAULT_BRAIN_ROOT } = {}) {
  const agentsDir = resolveComponent("agents", { envVar: "BRAIN_AGENTS_DIR", brainRoot });
  if (!agentsDir) return { ok: false, error: "agents repo not registered in ops/plugins.json" };
  const reg = readJsonSafe(path.join(agentsDir, "REGISTRY.json"), { packs: [], agents: [] });
  return { ok: true, agentsDir, ...reg };
}

export function recommendForRepo(repoPath, { brainRoot = DEFAULT_BRAIN_ROOT } = {}) {
  const pool = listAgentsPool({ brainRoot });
  if (!pool.ok) return pool;
  const { domains, detectedPackages } = detectDomains(path.resolve(repoPath));
  const packs = (pool.packs || []).filter((p) => (p.domains || []).some((d) => d === "*" || domains.includes(d)));
  const agents = (pool.agents || []).filter((a) => (a.domains || []).some((d) => d === "*" || domains.includes(d)));
  return { ok: true, repoPath: path.resolve(repoPath), domains, detectedPackages, packs, agents };
}

export function installPack({
  repoPath,
  packId = "product-vibe-engineer",
  brainRoot = DEFAULT_BRAIN_ROOT,
  force = false,
} = {}) {
  if (!repoPath) throw new Error("repoPath is required");
  const absRepo = path.resolve(repoPath);
  const absBrain = path.resolve(brainRoot);
  const packDir = resolvePackDir(packId, absBrain);
  if (!packDir) {
    throw new Error(`Pack '${packId}' not found in agents pool or 06-VENTURE-OS/packs`);
  }

  const settingsPath = path.join(absRepo, ".claude", "settings.json");
  const settings = readJsonForUpdate(settingsPath); // before any copy, so a refusal leaves the project as it was

  fs.mkdirSync(absRepo, { recursive: true });
  const installed = [];

  // 1. Verification harness
  const harnessSrc = path.join(packDir, "verify-harness");
  if (fs.existsSync(harnessSrc)) {
    const opsDst = path.join(absRepo, "ops");
    fs.mkdirSync(opsDst, { recursive: true });
    fs.copyFileSync(path.join(harnessSrc, "verify.mjs"), path.join(opsDst, "verify.mjs"));
    const cfgDst = path.join(opsDst, "verify.config.json");
    if (force || !fs.existsSync(cfgDst)) {
      fs.copyFileSync(path.join(harnessSrc, "verify.config.json"), cfgDst);
    }
    copyRecursive(path.join(harnessSrc, "verify.d"), path.join(opsDst, "verify.d"), { overwrite: true });
    installed.push("ops/verify.mjs", "ops/verify.d/*", "ops/verify.config.json");
  }

  // 2. Templates (docs/SPEC.md if absent)
  const specSrc = path.join(packDir, "templates", "SPEC.md");
  const specDst = path.join(absRepo, "docs", "SPEC.md");
  if (fs.existsSync(specSrc) && (force || !fs.existsSync(specDst))) {
    fs.mkdirSync(path.dirname(specDst), { recursive: true });
    fs.copyFileSync(specSrc, specDst);
    installed.push("docs/SPEC.md");
  }

  // 3. Skills into <repo>/.claude/skills/
  const skillsSrc = path.join(packDir, "skills");
  if (fs.existsSync(skillsSrc)) {
    copyRecursive(skillsSrc, path.join(absRepo, ".claude", "skills"), { overwrite: true });
    installed.push(".claude/skills/*");
  }

  // 4. Copy hooks into portable <repo>/.claude/hooks/ and wire relative paths in committed <repo>/.claude/settings.json
  const hooksDst = path.join(absRepo, ".claude", "hooks");
  fs.mkdirSync(hooksDst, { recursive: true });
  const lockSrc = path.join(packDir, "hooks", "verify-lock-hook.mjs");
  const ralphSrc = path.join(packDir, "hooks", "ralph-stop-hook.mjs");
  const pinnedFiles = [];

  if (fs.existsSync(lockSrc)) {
    fs.copyFileSync(lockSrc, path.join(hooksDst, "verify-lock-hook.mjs"));
    addHookIfMissing(settings, "PreToolUse", "node .claude/hooks/verify-lock-hook.mjs", { matcher: "*", timeout: 10 });
    pinnedFiles.push(".claude/hooks/verify-lock-hook.mjs");
  }
  if (fs.existsSync(ralphSrc)) {
    fs.copyFileSync(ralphSrc, path.join(hooksDst, "ralph-stop-hook.mjs"));
    addHookIfMissing(settings, "Stop", "node .claude/hooks/ralph-stop-hook.mjs", { timeout: 150 });
    pinnedFiles.push(".claude/hooks/ralph-stop-hook.mjs");
  }
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n", "utf8");
  installed.push(".claude/hooks/*", ".claude/settings.json");

  // 4b. Write SHA-256 integrity manifest (ops/verify.manifest.json) pinning harness + hooks
  const verifyDir = path.join(absRepo, "ops", "verify.d");
  if (fs.existsSync(path.join(absRepo, "ops", "verify.mjs"))) {
    const filesMap = {};
    for (const rel of ["ops/verify.mjs", "ops/verify.config.json", ...pinnedFiles]) {
      const full = path.join(absRepo, rel);
      if (fs.existsSync(full)) filesMap[rel] = sha256File(full);
    }
    if (fs.existsSync(verifyDir)) {
      for (const f of fs.readdirSync(verifyDir).filter((x) => x.endsWith(".mjs")).sort()) {
        filesMap[`ops/verify.d/${f}`] = sha256File(path.join(verifyDir, f));
      }
    }
    const manifest = {
      schema: "mizan-verify-manifest-v1",
      packId,
      generatedAt: new Date().toISOString(),
      files: filesMap,
    };
    fs.writeFileSync(path.join(absRepo, "ops", "verify.manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
    installed.push("ops/verify.manifest.json");
  }

  // 5. Append pack contract to <repo>/AGENTS.md (idempotent)
  const packMdSrc = path.join(packDir, "AGENTS-PACK.md");
  if (fs.existsSync(packMdSrc)) {
    const agentsPath = path.join(absRepo, "AGENTS.md");
    const markerStart = `<!-- mizan-pack:${packId}:start -->`;
    const markerEnd = `<!-- mizan-pack:${packId}:end -->`;
    const packBody = fs.readFileSync(packMdSrc, "utf8").trim();
    const block = `${markerStart}\n${packBody}\n${markerEnd}\n`;
    const cur = fs.existsSync(agentsPath) ? fs.readFileSync(agentsPath, "utf8") : "";
    if (!cur.includes(markerStart)) {
      const sep = cur && !cur.endsWith("\n\n") ? (cur.endsWith("\n") ? "\n" : "\n\n") : "";
      fs.writeFileSync(agentsPath, cur + sep + block, "utf8");
      installed.push("AGENTS.md (pack block)");
    }
  }

  ensureGitExclude(absRepo, ".mizan/");
  return { ok: true, packId, repoPath: absRepo, installed };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv[0] === "list" || argv.includes("--list")) {
    console.log(JSON.stringify(listAgentsPool(), null, 2));
    process.exit(0);
  }
  if (argv[0] === "recommend" || argv.includes("--recommend")) {
    const target = argv[0] === "recommend" ? argv[1] || process.cwd() : argv[argv.indexOf("--recommend") + 1] || process.cwd();
    console.log(JSON.stringify(recommendForRepo(target), null, 2));
    process.exit(0);
  }
  const force = argv.includes("--force");
  const pos = argv.filter((a) => !a.startsWith("-"));
  if (argv.includes("--help") || argv.includes("-h") || pos.length === 0) {
    console.log(
      "Mizan Agent Pool & Pack Installer\n" +
        "Usage:\n" +
        "  node ops/install-pack.mjs list\n" +
        "  node ops/install-pack.mjs recommend <repoPath>\n" +
        "  node ops/install-pack.mjs <repoPath> [product-vibe-engineer] [--force]"
    );
    process.exit(0);
  }
  try {
    const res = installPack({ repoPath: pos[0], packId: pos[1] || "product-vibe-engineer", force });
    console.log(JSON.stringify(res, null, 2));
    process.exit(0);
  } catch (err) {
    console.error(`[install-pack] ERROR: ${err.message}`);
    process.exit(1);
  }
}
