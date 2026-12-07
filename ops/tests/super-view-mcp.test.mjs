import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  analyzePromptSensitivity,
  buildFleetTree,
  buildMizanTakeoverPayload,
  detectLanIpv4,
  pickRecommendedFleetFallback,
  resolveQrBaseOrigin,
  routeCommandWithGuard,
  scrubTreeForWorkersAi,
} from "../super-view-core.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");

const SAMPLE_FLEET = {
  agents: [
    { id: "antigravity", name: "Antigravity", quotaState: "green", quotaNote: "Lead" },
    { id: "claude-code", name: "Claude Code", quotaState: "yellow-conserve", quotaNote: "86% weekly" },
    { id: "codex", name: "Codex", quotaState: "green", quotaNote: "60% weekly left" },
    { id: "opencode", name: "OpenCode", quotaState: "green", quotaNote: "$0 free" },
    { id: "cursor", name: "Cursor", quotaState: "yellow-conserve", quotaNote: "Tight entry" },
  ],
};

const SAMPLE_PORTFOLIO = {
  cards: [
    { project: "Mizan Brain", lane: "agents", state: "15/15 PASS", branch: "lab/rnd", next: "Super-View V2" },
    { project: "Mizan Demo", lane: "owner", state: "Slice 6", branch: "main", next: "B2B Pilot" },
  ],
};

test("resolveQrBaseOrigin prefers tunnel > tailscale > LAN and avoids dead 127.0.0.1 when LAN exists", () => {
  const lan = resolveQrBaseOrigin({ boundPort: 4321, tailscaleIp: null, lanIp: "192.168.1.13", prefer: "lan" });
  assert.equal(lan.baseOrigin, "http://192.168.1.13:4321");
  assert.equal(lan.localOnlyWarning, false);

  const tun = resolveQrBaseOrigin({ boundPort: 4321, tailscaleIp: "100.85.175.25", lanIp: "192.168.1.13", tunnelUrl: "https://ac.maqam.dev/", prefer: "tunnel" });
  assert.equal(tun.baseOrigin, "https://ac.maqam.dev");
  assert.equal(tun.mode, "cloudflare-tunnel");

  const ts = resolveQrBaseOrigin({ boundPort: 4321, tailscaleIp: "100.85.175.25", lanIp: "192.168.1.13", prefer: "tailscale" });
  assert.equal(ts.baseOrigin, "http://100.85.175.25:4321");
  assert.equal(ts.mode, "tailscale");
});

test("detectLanIpv4 skips Tailscale 100.64/10 and virtual adapters when physical Wi-Fi exists", () => {
  const ip = detectLanIpv4({
    Tailscale: [{ family: "IPv4", internal: false, address: "100.85.175.25" }],
    "vEthernet (WSL)": [{ family: "IPv4", internal: false, address: "172.20.10.1" }],
    "Wi-Fi": [{ family: "IPv4", internal: false, address: "192.168.1.13" }],
  });
  assert.equal(ip, "192.168.1.13");
});

test("buildFleetTree defaults collapsed and respects depth progressive disclosure", () => {
  const d1 = buildFleetTree({ fleet: SAMPLE_FLEET, portfolio: SAMPLE_PORTFOLIO, depth: 1 });
  assert.equal(d1.defaultCollapsed, true);
  assert.equal(d1.instances[0].projects, undefined);

  const d3 = buildFleetTree({ fleet: SAMPLE_FLEET, portfolio: SAMPLE_PORTFOLIO, depth: 3 });
  assert.equal(d3.instances[0].projects.length, 2);
  assert.ok(d3.instances[0].projects[0].agents.length > 0);
  assert.equal(d3.root.healthyAgents, 3);
  assert.equal(d3.root.conservedAgents, 2);
});

test("Zero-PII sensitivity guard blocks code/secrets from Cloudflare AI and recommends healthy codex (not conserved claude)", async () => {
  const tree = buildFleetTree({ fleet: SAMPLE_FLEET, portfolio: SAMPLE_PORTFOLIO, depth: 3 });
  const sens = analyzePromptSensitivity("راجع كود server.mjs وعدل ملف .env");
  assert.equal(sens.safeForCloudflareAi, false);
  assert.ok(sens.signals.includes("secret_or_credential"));
  assert.ok(sens.signals.includes("code_or_filepath"));

  let fetchCalled = false;
  const res = await routeCommandWithGuard({
    prompt: "راجع كود server.mjs وعدل ملف .env",
    tree,
    fleet: SAMPLE_FLEET,
    cfAiConfig: { enabled: true, accountId: "acc", apiToken: "tok" },
    fetchImpl: async () => { fetchCalled = true; throw new Error("Must never call CF AI on sensitive prompts"); },
  });
  assert.equal(fetchCalled, false);
  assert.equal(res.needsHandover, true);
  assert.equal(res.cloudflareCalled, false);
  assert.equal(res.recommendedFallback.id, "codex");
});

test("scrubTreeForWorkersAi strips paths, IPs, emails, and hostnames", () => {
  const tree = buildFleetTree({
    fleet: SAMPLE_FLEET,
    portfolio: SAMPLE_PORTFOLIO,
    hostMeta: { name: "DESKTOP-SECRET", tailscaleIp: "100.85.175.25", lanIp: "192.168.1.13", tunnelUrl: "https://ac.maqam.dev" },
  });
  const scrubbed = JSON.stringify(scrubTreeForWorkersAi(tree));
  assert.ok(!scrubbed.includes("DESKTOP-SECRET"));
  assert.ok(!scrubbed.includes("100.85.175.25"));
  assert.ok(!scrubbed.includes("192.168.1.13"));
  assert.ok(!scrubbed.includes("maqam.dev"));
});

test("pickRecommendedFleetFallback skips yellow-conserve Claude and Cursor", () => {
  const fb = pickRecommendedFleetFallback(SAMPLE_FLEET);
  assert.equal(fb.recommended.id, "codex");
});

test("buildMizanTakeoverPayload includes concise Arabic persona, quota guard, and 5 MCP tools", () => {
  const tree = buildFleetTree({ fleet: SAMPLE_FLEET, portfolio: SAMPLE_PORTFOLIO, depth: 2 });
  const payload = buildMizanTakeoverPayload({ tree, fleet: SAMPLE_FLEET, lang: "ar" });
  assert.equal(payload.takeoverActive, true);
  assert.ok(payload.personaContract.includes("Mizan Persona Takeover"));
  assert.ok(payload.liveSnapshot.conservedAgents.some((s) => s.includes("claude-code")));
  assert.equal(payload.availableTools.length, 5);
});

function httpReq({ port, method = "GET", pathname = "/", headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, method, path: pathname, headers }, (res) => {
      let raw = "";
      res.on("data", (c) => (raw += c));
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(raw); } catch {}
        resolve({ status: res.statusCode, raw, json });
      });
    });
    req.on("error", reject);
    if (body !== null) req.write(typeof body === "string" ? body : JSON.stringify(body));
    req.end();
  });
}

test("Live Action Center HTTP integration: /super, /api/super-view, /api/super-view/command guard, /api/super-view/escalate, and /mcp mizan_takeover", async () => {
  const tmpBrain = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-superview-it-"));
  fs.mkdirSync(path.join(tmpBrain, "ops"), { recursive: true });
  fs.writeFileSync(path.join(tmpBrain, "ops", "FLEET-STATUS.json"), JSON.stringify(SAMPLE_FLEET, null, 2));
  fs.writeFileSync(path.join(tmpBrain, "ops", "PORTFOLIO.json"), JSON.stringify(SAMPLE_PORTFOLIO, null, 2));
  fs.writeFileSync(path.join(tmpBrain, "ops", "DECISION-QUEUE.json"), JSON.stringify({ items: [] }));
  fs.writeFileSync(path.join(tmpBrain, "ops", "DIRECTIVES.json"), JSON.stringify({ activeBroadcast: null, items: [] }));
  fs.writeFileSync(path.join(tmpBrain, "ops", "LIVE-SESSIONS.json"), JSON.stringify({ sessions: [] }));
  fs.writeFileSync(path.join(tmpBrain, "ops", ".ac-token"), "test-superview-token-0123456789abcdef\n");

  const port = 4395;
  const proc = spawn(process.execPath, [path.join(REPO_ROOT, "action-center", "server.mjs")], {
    env: {
      ...process.env,
      BRAIN_ROOT: tmpBrain,
      BRAIN_AC_PORT: String(port),
      BRAIN_AC_HOST: "127.0.0.1",
      MIZAN_TUNNEL_URL: "https://ac.example.test",
      BRAIN_AC_ALLOWED_HOSTS: "ac.example.test",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    // Wait for server health
    let healthy = false;
    for (let i = 0; i < 40; i++) {
      try {
        const h = await httpReq({ port, pathname: "/api/health" });
        if (h.status === 200) { healthy = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(healthy, true, "Action Center test server failed to start");

    const authHeaders = {
      Authorization: "Bearer test-superview-token-0123456789abcdef",
      "Content-Type": "application/json",
    };

    // 1. GET /super HTML page
    const page = await httpReq({ port, pathname: "/super" });
    assert.equal(page.status, 200);
    assert.ok(page.raw.includes("Mizan Super-View"));

    // 2. GET /api/super-view (with simulated Cloudflare Access Gmail SSO header)
    const sv = await httpReq({
      port,
      pathname: "/api/super-view",
      headers: { ...authHeaders, "cf-access-authenticated-user-email": "founder@example.com" },
    });
    assert.equal(sv.status, 200);
    assert.equal(sv.json.tree.defaultCollapsed, true);
    assert.equal(sv.json.meta.authenticatedUser, "founder@example.com");
    assert.equal(sv.json.meta.tunnelUrl, "https://ac.example.test");

    // 3. POST /api/super-view/command (sensitive prompt -> blocked with handover)
    const guarded = await httpReq({
      port,
      method: "POST",
      pathname: "/api/super-view/command",
      headers: authHeaders,
      body: { prompt: "debug server.mjs and inspect .env secret", mode: "single" },
    });
    assert.equal(guarded.status, 200);
    assert.equal(guarded.json.needsHandover, true);
    assert.equal(guarded.json.recommendedFallback.id, "codex");

    // 4. POST /api/super-view/escalate -> writes directive cleanly
    const esc = await httpReq({
      port,
      method: "POST",
      pathname: "/api/super-view/escalate",
      headers: authHeaders,
      body: { agentId: "codex", prompt: "debug server.mjs locally" },
    });
    assert.equal(esc.status, 200);
    assert.equal(esc.json.escalatedTo, "codex");
    assert.equal(esc.json.cloudflareCalled, false);

    // 5. Remote MCP: prompts/list + prompts/get(mizan_takeover) + tools/call(mizan_takeover & mizan_fleet_tree)
    const pList = await httpReq({
      port,
      method: "POST",
      pathname: "/mcp",
      headers: authHeaders,
      body: { jsonrpc: "2.0", id: 1, method: "prompts/list" },
    });
    assert.equal(pList.status, 200);
    assert.ok(pList.json.result.prompts.some((p) => p.name === "mizan_takeover"));

    const pGet = await httpReq({
      port,
      method: "POST",
      pathname: "/mcp",
      headers: authHeaders,
      body: { jsonrpc: "2.0", id: 2, method: "prompts/get", params: { name: "mizan_takeover", arguments: { lang: "ar" } } },
    });
    assert.equal(pGet.status, 200);
    assert.ok(pGet.json.result.messages[0].content.text.includes("Mizan Persona Takeover"));

    const tCall = await httpReq({
      port,
      method: "POST",
      pathname: "/mcp",
      headers: authHeaders,
      body: { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "mizan_fleet_tree", arguments: { depth: 2 } } },
    });
    assert.equal(tCall.status, 200);
    const parsedTree = JSON.parse(tCall.json.result.content[0].text);
    assert.equal(parsedTree.version, "super-view.v2");
    assert.equal(parsedTree.depth, 2);
  } finally {
    proc.kill();
    await new Promise((r) => proc.once("exit", r)).catch(() => {});
    fs.rmSync(tmpBrain, { recursive: true, force: true });
  }
});
