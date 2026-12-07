#!/usr/bin/env node
/**
 * Mizan Workspace Preparer (`mizan prepare`) - Zero-Token Dynamic Context & MCP Selector.
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Inspects a project directory (+ optional first prompt + optional cross-session signal)
 * and writes a compact `.mizan/toolbox.json` so any agent starts with a thin global prefix
 * while keeping the exact domain knowledge, skills, CLI tools, shared components, and
 * per-project MCP recommendations immediately at reach.
 *
 * Usage:
 *   node ops/prepare-workspace.mjs <projectPath> [--prompt "<text>"] [--signal <mcp1,mcp2>]
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveComponent } from "./paths.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRAIN_ROOT = path.resolve(__dirname, "..");
const KNOWLEDGE_DIR = path.join(BRAIN_ROOT, "knowledge");
const SKILLS_DIR = path.join(BRAIN_ROOT, "03-PERSONALIZED-SKILLS");
const SHARED_DIR = resolveComponent("shared-components", { envVar: "BRAIN_SHARED_COMPONENTS_DIR", brainRoot: BRAIN_ROOT });
const AGENTS_DIR = resolveComponent("agents", { envVar: "BRAIN_AGENTS_DIR", brainRoot: BRAIN_ROOT });

function exists(p) {
  try { return fs.existsSync(p); } catch { return false; }
}

function readJsonSafe(p) {
  try { return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "")); } catch { return null; }
}

function writeJsonAtomic(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
}

function ensureGitExclude(projectRoot, entry = ".mizan/") {
  const gitDir = path.join(projectRoot, ".git");
  if (!exists(gitDir) || !fs.statSync(gitDir).isDirectory()) return false;
  const excludePath = path.join(gitDir, "info", "exclude");
  fs.mkdirSync(path.dirname(excludePath), { recursive: true });
  const current = exists(excludePath) ? fs.readFileSync(excludePath, "utf8") : "";
  if (current.split(/\r?\n/).some((l) => l.trim() === entry)) return false;
  fs.appendFileSync(excludePath, (current.endsWith("\n") || !current ? "" : "\n") + entry + "\n", "utf8");
  return true;
}

const TRUSTED_EXFAT_ROOTS = [/^e:\\workspace\\[^\\]+$/i, /^e:\\brain\\personal\\[^\\]+$/i];

export function ensureExfatSafeDirectory(projectRoot, { trustExfat = false } = {}) {
  const resolved = path.resolve(projectRoot);
  if (!/^e:\\/i.test(resolved)) return false;
  if (!trustExfat && !TRUSTED_EXFAT_ROOTS.some((re) => re.test(resolved))) return false;
  if (!exists(path.join(resolved, ".git"))) return false;
  const normalized = resolved.replace(/\\/g, "/").replace(/^e:/i, (m) => m.toUpperCase());
  if (!normalized || normalized === "*") return false;
  let existing = [];
  try {
    const out = execFileSync("git", ["config", "--global", "--get-all", "safe.directory"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 2000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    existing = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  } catch {}
  const targetLower = normalized.toLowerCase();
  if (existing.some((entry) => entry.replace(/\\/g, "/").toLowerCase() === targetLower)) {
    return false;
  }
  execFileSync("git", ["config", "--global", "--add", "safe.directory", normalized], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 2000,
    stdio: ["ignore", "pipe", "ignore"],
  });
  return true;
}

export function detectDomains(projectRoot, promptText = "") {
  const domains = new Set();
  const detectedPackages = [];
  const name = path.basename(projectRoot).toLowerCase();
  const entries = exists(projectRoot) ? fs.readdirSync(projectRoot) : [];
  const lowerEntries = entries.map((e) => e.toLowerCase());
  const text = `${name} ${promptText}`.toLowerCase();

  // Deep package.json dependency sniffing (0 LLM tokens)
  const pkg = readJsonSafe(path.join(projectRoot, "package.json"));
  const allDeps = pkg ? { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) } : {};
  const depNames = Object.keys(allDeps).map((d) => d.toLowerCase());
  const hasDep = (re) => depNames.some((d) => re.test(d));
  if (pkg) {
    domains.add("node");
    if (hasDep(/^react$|^next$/)) { domains.add("frontend"); detectedPackages.push("react/next"); }
    if (hasDep(/^@supabase\/|supabase/)) { domains.add("supabase"); detectedPackages.push("supabase"); }
    if (hasDep(/^@playwright\/|^playwright$/)) { domains.add("playwright"); detectedPackages.push("playwright"); }
    if (hasDep(/^wrangler$|^@cloudflare\//)) { domains.add("cloudflare"); detectedPackages.push("cloudflare"); }
    if (hasDep(/^@capacitor\//)) { domains.add("android"); detectedPackages.push("capacitor"); }
    if (hasDep(/^prisma$|^@prisma\/|^drizzle-orm$/)) { domains.add("database"); detectedPackages.push("orm"); }
    if (hasDep(/^stripe$/)) { domains.add("payments"); detectedPackages.push("stripe"); }
    if (hasDep(/^@sentry\//)) { domains.add("observability"); detectedPackages.push("sentry"); }
    if (hasDep(/^remotion$|^@remotion\//)) { domains.add("video"); detectedPackages.push("remotion"); }
  }

  if (lowerEntries.some((e) => e.endsWith(".sln") || e.endsWith(".csproj")) || /\b(dotnet|c#|csharp|roslyn|xunit)\b/.test(text)) domains.add("dotnet");
  if (lowerEntries.includes("pyproject.toml") || lowerEntries.includes("requirements.txt") || /\b(python|pytest)\b/.test(text)) domains.add("python");
  if (lowerEntries.includes("supabase") || /\b(supabase|postgres|rls|postgrest)\b/.test(text)) domains.add("supabase");
  if (lowerEntries.some((e) => e.startsWith("playwright.config")) || /\b(playwright|e2e|browser)\b/.test(text)) domains.add("playwright");
  if (lowerEntries.some((e) => e.startsWith("wrangler.")) || /\b(cloudflare|worker|wrangler|d1|r2)\b/.test(text)) domains.add("cloudflare");
  if (lowerEntries.includes("android") || lowerEntries.some((e) => e.startsWith("capacitor.config")) || /\b(android|adb|apk|gradle|mobile)\b/.test(text)) domains.add("android");
  if (name.includes("safy") || /\bsafy\b/.test(text)) domains.add("safy");
  if (/\b(social|publish|linkedin|medium|dev\.to|youtube|x thread|analytics|content)\b/.test(text)) domains.add("social");
  if (/\b(figma|canva|mobbin|design|mockup|ui redesign)\b/.test(text)) domains.add("design");
  if (/\b(graph|call graph|dead code|cyclomatic|architecture map)\b/.test(text)) domains.add("codegraph");
  if (/\b(storage|disk|space|cleanup|exfat|ntfs|duplicate|reclaim|workstation)\b/.test(text)) domains.add("storage");

  return { domains: [...domains].sort(), detectedPackages: [...new Set(detectedPackages)] };
}

export function recordNextSessionSignal(projectRoot, mcps = []) {
  const clean = [...new Set(mcps.map((m) => String(m).trim()).filter(Boolean))];
  const signalPath = path.join(projectRoot, ".mizan", "next-session-mcps.json");
  const prev = readJsonSafe(signalPath);
  const merged = [...new Set([...(prev?.mcps || []), ...clean])];
  const payload = { updatedAt: new Date().toISOString(), mcps: merged };
  writeJsonAtomic(signalPath, payload);
  ensureGitExclude(projectRoot, ".mizan/");
  return { signalPath, mcps: merged };
}

function pickCatalogMatches(domains) {
  if (!SHARED_DIR) return [];
  const catalogPath = path.join(SHARED_DIR, "CATALOG.md");
  if (!exists(catalogPath)) return [];
  const lines = fs.readFileSync(catalogPath, "utf8").split(/\r?\n/);
  const keywords = new Set(domains);
  if (domains.includes("node")) { keywords.add("llm-client"); keywords.add("guards"); keywords.add("safe-json"); keywords.add("ci-node"); }
  if (domains.includes("dotnet")) { keywords.add("ci-dotnet"); keywords.add("shared.observability"); }
  const matches = [];
  for (const line of lines) {
    if (!line.startsWith("| ") || line.startsWith("| Name") || line.startsWith("|---")) continue;
    const lower = line.toLowerCase();
    for (const kw of keywords) {
      if (lower.includes(kw)) {
        const cols = line.split("|").map((c) => c.trim()).filter(Boolean);
        if (cols[0]) matches.push({ name: cols[0], stack: cols[1] || "", where: cols[4] || "" });
        break;
      }
    }
  }
  return matches.slice(0, 8);
}

export function prepareWorkspace(projectPath, { prompt = "", brainRoot = BRAIN_ROOT, writeToolbox = true } = {}) {
  const root = path.resolve(projectPath);
  if (!exists(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`Project directory not found: ${root}`);
  }
  const { domains, detectedPackages } = detectDomains(root, prompt);
  const signalPath = path.join(root, ".mizan", "next-session-mcps.json");
  const signalData = readJsonSafe(signalPath);
  const signaledMcps = Array.isArray(signalData?.mcps) ? signalData.mcps : [];

  const knowledgeMap = {
    android: ["android.md", "MOBILE-PLAYBOOK.md"],
    safy: ["safy.md"],
    social: ["social-publishing.md"],
    supabase: ["supabase.md"],
    playwright: ["BROWSER-PLAYBOOK.md"],
  };
  const knowledgeFiles = [];
  for (const d of domains) {
    for (const f of knowledgeMap[d] || []) {
      const full = path.join(brainRoot, "knowledge", f);
      if (exists(full) && !knowledgeFiles.includes(full)) knowledgeFiles.push(full);
    }
  }

  const skillMap = {
    dotnet: ["dotnet"],
    safy: ["optimize"],
    social: ["my-voice"],
    playwright: ["browser-lean"],
    design: ["archify"],
  };
  const domainSkills = [];
  for (const d of domains) {
    for (const s of skillMap[d] || []) {
      const full = path.join(brainRoot, "03-PERSONALIZED-SKILLS", s, "SKILL.md");
      if (exists(full) && !domainSkills.includes(full)) domainSkills.push(full);
    }
  }

  const cliTools = [
    { name: "system-optimizer", cmd: `node "${path.join(brainRoot, "ops", "system-optimizer.mjs")}" inspect --project "${root}"` },
  ];
  if (domains.includes("social")) {
    cliTools.push({ name: "mizan-publisher", cmd: "node E:\\Brain\\personal\\mizan-publisher\\cli.mjs preflight <id> | analytics" });
  }
  if (domains.includes("supabase")) cliTools.push({ name: "supabase-cli", cmd: "supabase status | db diff" });
  if (domains.includes("cloudflare")) cliTools.push({ name: "cf-wrangler", cmd: "wrangler dev | cf deploy" });
  if (domains.includes("storage")) cliTools.push({ name: "mizan-storage", cmd: `node "${path.join(brainRoot, "bin", "mizan.mjs")}" storage audit "${root}" --json` });

  const recommendedMcps = new Set(["mizan-brain-hub", "ai-os"]);
  if (domains.includes("supabase")) recommendedMcps.add("supabase_mcp");
  if (domains.includes("cloudflare")) recommendedMcps.add("cloudflare");
  if (domains.includes("playwright")) recommendedMcps.add("playwright");
  if (domains.includes("design")) { recommendedMcps.add("figma"); recommendedMcps.add("mobbin"); }
  if (domains.includes("codegraph")) recommendedMcps.add("CodeGraphContext");
  for (const m of signaledMcps) recommendedMcps.add(m);

  // Auto-match specialized packs & agents from the registered `agents` pool (0 LLM tokens)
  const recommendedPacks = [];
  const recommendedAgents = [];
  if (AGENTS_DIR) {
    const reg = readJsonSafe(path.join(AGENTS_DIR, "REGISTRY.json"));
    if (reg) {
      for (const p of reg.packs || []) {
        if ((p.domains || []).some((d) => d === "*" || domains.includes(d))) {
          recommendedPacks.push({
            id: p.id,
            tier: p.tier,
            installCmd: `node "${path.join(brainRoot, "bin", "mizan.mjs")}" install-pack "${root}" ${p.id}`,
            description: p.description,
          });
        }
      }
      for (const a of reg.agents || []) {
        if ((a.domains || []).some((d) => d === "*" || domains.includes(d))) {
          recommendedAgents.push({ id: a.id, tier: a.tier, path: path.join(AGENTS_DIR, a.path) });
        }
      }
    }
  }

  const toolbox = {
    schema: "mizan.toolbox.v1",
    preparedAt: new Date().toISOString(),
    project: path.basename(root),
    domains,
    detectedPackages,
    globalMcps: ["mizan-brain-hub", "ai-os"],
    projectOnDemandMcps: [...recommendedMcps].filter((m) => m !== "mizan-brain-hub" && m !== "ai-os"),
    signaledFromPreviousSession: signaledMcps,
    knowledgeFiles,
    domainSkills,
    cliTools,
    sharedComponents: pickCatalogMatches(domains),
    recommendedPacks,
    recommendedAgents,
    handoffProfiles: {
      lead: { maxWords: 150, style: "pointers-only", rule: "STATUS/VERDICT first + file:line + numbers only" },
      worker: { maxWords: 250, style: "scope-lock", rule: "Scope Lock file list + acceptance criteria + verify cmd" },
      mechanical: { maxWords: 350, style: "explicit-recipe", rule: "Exact numbered steps + excerpts + I/O; zero ambiguity" },
    },
    note: "Generated at 0 LLM tokens. Read only the listed files you need; do not mount unused global MCPs.",
  };

  let toolboxPath = null;
  let gitExcluded = false;
  let safeDirectoryAdded = false;
  if (writeToolbox) {
    toolboxPath = path.join(root, ".mizan", "toolbox.json");
    writeJsonAtomic(toolboxPath, toolbox);
    gitExcluded = ensureGitExclude(root, ".mizan/");
    safeDirectoryAdded = ensureExfatSafeDirectory(root);
  }

  return { toolbox, toolboxPath, gitExcluded, safeDirectoryAdded };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const projectPath = args.find((a) => !a.startsWith("--"));
  if (!projectPath) {
    console.error('Usage: node ops/prepare-workspace.mjs <projectPath> [--prompt "<text>"] [--signal <mcp1,mcp2>]');
    process.exit(64);
  }
  const pIdx = args.indexOf("--prompt");
  const prompt = pIdx >= 0 ? args[pIdx + 1] || "" : "";
  const sIdx = args.indexOf("--signal");
  if (sIdx >= 0 && args[sIdx + 1]) {
    const sig = recordNextSessionSignal(path.resolve(projectPath), args[sIdx + 1].split(","));
    console.log(JSON.stringify({ status: "SIGNAL_RECORDED", ...sig }, null, 2));
  }
  const res = prepareWorkspace(projectPath, { prompt });
  console.log(JSON.stringify(res, null, 2));
}
