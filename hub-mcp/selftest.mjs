import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { chunkMarkdown, isInsideRoot, maybeBlendVectorHits, normalizeArabic, resolveConfinedCatalog } from "./index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const currentRoot = process.env.BRAIN_ROOT || path.resolve(__dirname, "..");
const hasLiveFixtures =
  fs.existsSync(path.join(currentRoot, "LESSONS.md")) &&
  fs.existsSync(path.join(currentRoot, "ops", "FLEET-STATUS.json")) &&
  fs.existsSync(path.join(currentRoot, "knowledge", "MOBILE-PLAYBOOK.md"));

function startMcpClient(envOverrides) {
  const proc = spawn(process.execPath, [path.join(__dirname, "index.mjs")], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, ...envOverrides },
  });
  const rl = readline.createInterface({ input: proc.stdout });
  const pending = new Map();
  let nextId = 1;
  rl.on("line", (line) => {
    const msg = JSON.parse(line);
    if (msg.id && pending.has(msg.id)) {
      const { resolve } = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  });
  function call(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve) => {
      pending.set(id, { resolve });
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  async function close() {
    rl.close();
    proc.kill();
    await new Promise((r) => proc.once("exit", r)).catch(() => {});
  }
  return { call, close };
}

let tempRoot = null;
let targetRoot = currentRoot;
if (!hasLiveFixtures) {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-hub-selftest-"));
  fs.mkdirSync(path.join(tempRoot, "ops"), { recursive: true });
  fs.mkdirSync(path.join(tempRoot, "knowledge"), { recursive: true });
  fs.writeFileSync(
    path.join(tempRoot, "LESSONS.md"),
    "# Lessons\n- [tool] In PowerShell, git commit -F <file> avoids here-string pathspec errors. (2026-12-01)\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(tempRoot, "knowledge", "MOBILE-PLAYBOOK.md"),
    "# Mobile Playbook\n## Wireless ADB\n- Use adb wireless debugging over Tailscale or LAN pairing.\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(tempRoot, "ops", "FLEET-STATUS.json"),
    JSON.stringify({
      agents: [
        { id: "antigravity", quotaState: "green", planTier: "pro", fallbackChain: ["claude-code"] },
        { id: "claude-code", quotaState: "green", planTier: "pro", fallbackChain: ["codex"] },
        { id: "codex", quotaState: "green", planTier: "plus", fallbackChain: ["opencode"] },
        { id: "opencode", quotaState: "green", planTier: "free-tier", fallbackChain: ["antigravity"] },
        { id: "cursor", quotaState: "yellow-conserve", planTier: "entry", fallbackChain: ["antigravity"] },
      ],
    }, null, 2),
    "utf8",
  );
  targetRoot = tempRoot;
}

const tempShared = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-hub-shared-"));
const tempFeatureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-hub-feat-"));
const liveTestDb = path.join(tempFeatureRoot, "live-test.sqlite");
const featDb = path.join(tempFeatureRoot, "feat-cache.sqlite");

fs.mkdirSync(path.join(tempShared, "inventory"), { recursive: true });
fs.writeFileSync(
  path.join(tempShared, "CATALOG.md"),
  "# Shared Components\n## DotNet\n- dotnet-worker-kit: reusable background worker harness\n",
  "utf8",
);
fs.writeFileSync(
  path.join(tempShared, "inventory", "TOOLS.md"),
  "# Tools\n\n## Demo Workspace (1)\n\n- `fixture-audit-tool` py, 42, 2026-12-03: Deterministic fixture inventory scanner for selftest.\n",
  "utf8",
);

// Build isolated feature-test Brain root
fs.mkdirSync(path.join(tempFeatureRoot, "ops"), { recursive: true });
fs.mkdirSync(path.join(tempFeatureRoot, "knowledge", "nested"), { recursive: true });
fs.mkdirSync(path.join(tempFeatureRoot, "knowledge", "brand"), { recursive: true });
fs.mkdirSync(path.join(tempFeatureRoot, "knowledge", "funding"), { recursive: true });
fs.writeFileSync(
  path.join(tempFeatureRoot, "LESSONS.md"),
  "# Lessons\n- [tool] Deterministic fixture active lesson. (2026-12-05)\n",
  "utf8",
);
fs.writeFileSync(
  path.join(tempFeatureRoot, "ops", "FLEET-STATUS.json"),
  JSON.stringify({ agents: [] }),
  "utf8",
);
fs.writeFileSync(
  path.join(tempFeatureRoot, "knowledge", "nested", "sub.md"),
  [
    "# Nested Playbook",
    "",
    "## Table Section",
    "| ID | Description | Status |",
    "|---|---|---|",
    "| `nexus-table-probe` | Non-bullet table cell retrieval | Active |",
    "",
    "## Narrative Section",
    "This standalone paragraph verifies non-bullet retrieval across nested markdown chunks.",
    "",
    "## Arabic Section",
    "إدارة المشاريع الهندسية وتأسيس شركة تقنية متقدمة.",
    "",
    "## Long Section",
    Array.from({ length: 90 }, (_, i) => `word${i}`).join(" "),
  ].join("\n"),
  "utf8",
);
fs.writeFileSync(
  path.join(tempFeatureRoot, "knowledge", "brand", "secret-brand.md"),
  "# Brand\nConfidential brandonlyprobe campaign notes.\n",
  "utf8",
);
fs.writeFileSync(
  path.join(tempFeatureRoot, "knowledge", "funding", "secret-funding.md"),
  "# Funding\nConfidential fundingonlyprobe grant notes.\n",
  "utf8",
);

try {
  // 1. Existing baseline checks + MCP 2.0 server/discover
  const client1 = startMcpClient({
    BRAIN_ROOT: targetRoot,
    BRAIN_SHARED_COMPONENTS_DIR: tempShared,
    MIZAN_HUB_DB_PATH: liveTestDb,
  });
  let lData;
  let cData;
  let tData;
  let oData;
  try {
    const disc = await client1.call("server/discover");
    assert.equal(disc.result.protocolVersion, "2026-07-28");
    assert.equal(disc.result.stateless, true);

    const init = await client1.call("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "selftest", version: "1.0" } });
    assert.equal(init.result.serverInfo.name, "brain-v2-hub-mcp");

    const list = await client1.call("tools/list");
    assert.equal(list.result.tools.length, 7, "Expected strictly 7 MCP tools");

    const diskRes = await client1.call("tools/call", { name: "brain_disk_guard", arguments: { include_processes: false } });
    const diskData = JSON.parse(diskRes.result.content[0].text);
    assert.equal(diskData.schema, "mizan.disk.guard.v1", "Expected brain_disk_guard schema");
    assert.ok(Array.isArray(diskData.drives), "Expected drives array in brain_disk_guard");

    const benchSelfRes = await client1.call("tools/call", { name: "bench_run_local", arguments: { selftest: true } });
    const benchSelfData = JSON.parse(benchSelfRes.result.content[0].text);
    assert.equal(benchSelfData.ok, true, "Expected bench_run_local selftest to pass");
    const benchPaidRes = await client1.call("tools/call", { name: "bench_run_local", arguments: { adapter: "codex", model: "gpt-6.1-sol" } });
    const benchPaidData = JSON.parse(benchPaidRes.result.content[0].text);
    assert.equal(benchPaidData.ok, false, "Expected bench_run_local to refuse paid adapters");
    const benchDotRes = await client1.call("tools/call", { name: "bench_run_local", arguments: { adapter: "ollama", model: "qwen2.5:7b", run_id: "../escape" } });
    const benchDotData = JSON.parse(benchDotRes.result.content[0].text);
    assert.equal(benchDotData.ok, false, "Expected bench_run_local to refuse dot-segment run_id");
    const benchSumRes = await client1.call("tools/call", { name: "bench_summary", arguments: {} });
    const benchSumData = JSON.parse(benchSumRes.result.content[0].text);
    assert.equal(benchSumData.ok, true, "Expected bench_summary to return live COMPARISON.json");
    assert.ok(Array.isArray(benchSumData.setups) && benchSumData.setups.length >= 1, "Expected >=1 setup in bench_summary");

    const lRes = await client1.call("tools/call", { name: "brain_search_lessons", arguments: { query: "powershell git commit", limit: 3 } });
    lData = JSON.parse(lRes.result.content[0].text);
    assert.ok(lData.count >= 1, "Expected at least 1 lesson hit");

    const kbRes = await client1.call("tools/call", { name: "brain_search_lessons", arguments: { query: "adb wireless debugging", limit: 5 } });
    const kbData = JSON.parse(kbRes.result.content[0].text);
    assert.ok(kbData.hits.some((h) => String(h.source).startsWith("kb:")), "Expected FTS5 hit from knowledge/ playbooks");

    const cRes = await client1.call("tools/call", { name: "brain_search_components", arguments: { query: "dotnet", limit: 3 } });
    cData = JSON.parse(cRes.result.content[0].text);
    assert.ok(Array.isArray(cData.hits) && cData.count >= 1, "Expected hits from CATALOG.md components search");

    const tRes = await client1.call("tools/call", { name: "brain_search_components", arguments: { query: "fixture-audit-tool", limit: 3 } });
    tData = JSON.parse(tRes.result.content[0].text);
    assert.ok(
      tData.count >= 1 && tData.hits.some((h) => h.section === "tools/Demo Workspace (1)" && h.entry.includes("fixture-audit-tool")),
      "Expected FTS5 hit from inventory/TOOLS.md under tools/<heading>",
    );

    const oRes = await client1.call("tools/call", { name: "brain_get_ops_state", arguments: {} });
    oData = JSON.parse(oRes.result.content[0].text);
    assert.equal(oData.fleetQuotas.length, 5, "Expected 5 fleet agents in ops state");
  } finally {
    await client1.close();
  }

  // 2. Recursive knowledge/, table/paragraph retrieval, Arabic normalization, and disk cache build #1
  const feat1 = startMcpClient({
    BRAIN_ROOT: tempFeatureRoot,
    BRAIN_SHARED_COMPONENTS_DIR: tempShared,
    MIZAN_HUB_DB_PATH: featDb,
  });
  try {
    await feat1.call("initialize", { protocolVersion: "2024-11-05", capabilities: {} });

    const tableRes = await feat1.call("tools/call", { name: "brain_search_lessons", arguments: { query: "nexus-table-probe", limit: 3 } });
    const tableData = JSON.parse(tableRes.result.content[0].text);
    assert.ok(tableData.hits.some((h) => h.source === "kb:nested/sub" && h.body.includes("nexus-table-probe")), "Expected recursive nested table retrieval");
    assert.ok(!tableData.hits.some((h) => h.body.includes("|---|---|")), "Expected table separator rows skipped");

    const paraRes = await feat1.call("tools/call", { name: "brain_search_lessons", arguments: { query: "standalone paragraph non-bullet", limit: 3 } });
    const paraData = JSON.parse(paraRes.result.content[0].text);
    assert.ok(paraData.hits.some((h) => h.source === "kb:nested/sub" && h.tag === "Narrative Section"), "Expected non-bullet paragraph retrieval");

    const ar1 = await feat1.call("tools/call", { name: "brain_search_lessons", arguments: { query: "اداره", limit: 3 } });
    const ar1Data = JSON.parse(ar1.result.content[0].text);
    assert.ok(ar1Data.hits.some((h) => h.body.includes("إدارة")), "Expected اداره to match إدارة while preserving authentic body");

    const ar2 = await feat1.call("tools/call", { name: "brain_search_lessons", arguments: { query: "شركه", limit: 3 } });
    const ar2Data = JSON.parse(ar2.result.content[0].text);
    assert.ok(ar2Data.hits.some((h) => h.body.includes("شركة")), "Expected شركه to match شركة while preserving authentic body");
  } finally {
    await feat1.close();
  }

  // Inspect build_count == 1 after cold build
  const checkDb1 = new DatabaseSync(featDb);
  const bc1 = checkDb1.prepare("SELECT v FROM meta WHERE k = 'build_count'").get();
  checkDb1.close();
  assert.equal(bc1?.v, "1", "Expected initial build_count=1 in disk SQLite cache");

  // 3. Second startup must hit disk SQLite cache and skip rebuild (build_count remains 1)
  const feat2 = startMcpClient({
    BRAIN_ROOT: tempFeatureRoot,
    BRAIN_SHARED_COMPONENTS_DIR: tempShared,
    MIZAN_HUB_DB_PATH: featDb,
    MIZAN_VECTOR_PROVIDER: "unknown_offline_provider",
  });
  try {
    await feat2.call("initialize", { protocolVersion: "2024-11-05", capabilities: {} });
    const cachedRes = await feat2.call("tools/call", { name: "brain_search_lessons", arguments: { query: "اداره شركه", limit: 3 } });
    const cachedData = JSON.parse(cachedRes.result.content[0].text);
    assert.ok(cachedData.count >= 1 && cachedData.hits.some((h) => h.body.includes("إدارة")), "Expected warm cache + unknown vector provider fallback to FTS5");
  } finally {
    await feat2.close();
  }

  const checkDb2 = new DatabaseSync(featDb);
  const bc2 = checkDb2.prepare("SELECT v FROM meta WHERE k = 'build_count'").get();
  checkDb2.close();
  assert.equal(bc2?.v, "1", "Expected second startup to skip rebuild (build_count stays 1)");

  // 4. MIZAN_PUBLIC_ONLY=1 skips knowledge/brand/ and knowledge/funding/
  const pubClient = startMcpClient({
    BRAIN_ROOT: tempFeatureRoot,
    BRAIN_SHARED_COMPONENTS_DIR: tempShared,
    MIZAN_HUB_MEMORY: "1",
    MIZAN_PUBLIC_ONLY: "1",
  });
  try {
    await pubClient.call("initialize", { protocolVersion: "2024-11-05", capabilities: {} });
    const bRes = await pubClient.call("tools/call", { name: "brain_search_lessons", arguments: { query: "brandonlyprobe", limit: 3 } });
    const fRes = await pubClient.call("tools/call", { name: "brain_search_lessons", arguments: { query: "fundingonlyprobe", limit: 3 } });
    assert.equal(JSON.parse(bRes.result.content[0].text).count, 0, "Expected MIZAN_PUBLIC_ONLY=1 to skip knowledge/brand/");
    assert.equal(JSON.parse(fRes.result.content[0].text).count, 0, "Expected MIZAN_PUBLIC_ONLY=1 to skip knowledge/funding/");
  } finally {
    await pubClient.close();
  }

  // 5. Unit checks: normalizeArabic, chunkMarkdown <= 600 chars, pluggable vector fallback
  assert.equal(normalizeArabic("إدارة شركة أُخرى مَقامْ"), "اداره شركه اخري مقام");
  const chunks = chunkMarkdown(fs.readFileSync(path.join(tempFeatureRoot, "knowledge", "nested", "sub.md"), "utf8"));
  assert.ok(chunks.length >= 4 && chunks.every((c) => c.body.length <= 600), "Expected all markdown chunks <= 600 chars");

  const sampleHits = [{ source: "active", tag: "tool", body: "sample fts hit", rank: -1.5 }];
  const fbUnknown = await maybeBlendVectorHits(sampleHits, "sample", 5, { provider: "nonexistent" });
  assert.deepEqual(fbUnknown, sampleHits);
  const fbOffline = await maybeBlendVectorHits(sampleHits, "sample", 5, {
    provider: "qdrant",
    endpoint: "http://127.0.0.1:1/unreachable",
    timeoutMs: 150,
  });
  assert.deepEqual(fbOffline, sampleHits);

  // 6. Security confinement checks (hol-guard#9568 review): block silent indexing outside BRAIN_ROOT
  const confinedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-hub-confined-"));
  try {
    fs.mkdirSync(path.join(confinedRoot, "ops"), { recursive: true });
    fs.writeFileSync(
      path.join(confinedRoot, "ops", "plugins.json"),
      JSON.stringify({ "shared-components": { path: tempShared } }),
      "utf8",
    );
    assert.equal(isInsideRoot(path.join(confinedRoot, "ops"), confinedRoot), true);
    assert.equal(isInsideRoot(tempShared, confinedRoot), false);
    assert.equal(
      resolveConfinedCatalog("shared-components", "BRAIN_SHARED_COMPONENTS_DIR", {
        brainRoot: confinedRoot,
        env: {},
      }),
      null,
      "Expected external plugins.json catalog outside BRAIN_ROOT to be blocked by default",
    );
    assert.equal(
      resolveConfinedCatalog("shared-components", "BRAIN_SHARED_COMPONENTS_DIR", {
        brainRoot: confinedRoot,
        env: { MIZAN_ALLOW_EXTERNAL_CATALOGS: "1" },
      }),
      tempShared,
      "Expected MIZAN_ALLOW_EXTERNAL_CATALOGS=1 to allow external catalog",
    );
    assert.equal(
      resolveConfinedCatalog("shared-components", "BRAIN_SHARED_COMPONENTS_DIR", {
        brainRoot: confinedRoot,
        env: { BRAIN_SHARED_COMPONENTS_DIR: tempShared, MIZAN_STRICT_CONFINEMENT: "1" },
      }),
      null,
      "Expected MIZAN_STRICT_CONFINEMENT=1 to block external env override",
    );
  } finally {
    try { fs.rmSync(confinedRoot, { recursive: true, force: true }); } catch {}
  }

  console.log(`hub-mcp selftest PASSED (4 tools, lessons_hits=${lData.count}, comp_hits=${cData.count}, tool_hits=${tData.count}, fleet=${oData.fleetQuotas.length}, cache_skip=ok, arabic=ok, vec_fallback=ok, confinement=ok)`);
} finally {
  if (tempRoot) {
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch {}
  }
  try { fs.rmSync(tempShared, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(tempFeatureRoot, { recursive: true, force: true }); } catch {}
}
