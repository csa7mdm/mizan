#!/usr/bin/env node
/**
 * Generic Cloudflare Tunnel + Tailscale Dual-Access helper for Mizan Action Center.
 * Safe for public OSS graduation: reads hostnames/ports strictly from env or CLI flags.
 *
 * Usage:
 *   node ops/cf-tunnel-setup.mjs --hostname ac.example.com --port 4321
 *   node ops/cf-tunnel-setup.mjs --print-firewall-cmd --port 4321
 */
import os from "node:os";
import { detectLanIpv4, isTailscaleIpv4 } from "./super-view-core.mjs";

function parseArgs(argv) {
  const out = { hostname: process.env.MIZAN_TUNNEL_HOST || "", port: Number(process.env.BRAIN_AC_PORT || 4321), printFirewall: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--hostname" && argv[i + 1]) out.hostname = argv[++i];
    else if (argv[i] === "--port" && argv[i + 1]) out.port = Number(argv[++i]);
    else if (argv[i] === "--print-firewall-cmd") out.printFirewall = true;
  }
  return out;
}

function detectTailscale() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if ((i.family === "IPv4" || i.family === 4) && !i.internal && isTailscaleIpv4(i.address)) return i.address;
    }
  }
  return null;
}

const args = parseArgs(process.argv.slice(2));
const tsIp = detectTailscale();
const lanIp = detectLanIpv4();

if (args.printFirewall) {
  console.log(`New-NetFirewallRule -DisplayName "Mizan Action Center (Tailscale+LAN ${args.port})" -Direction Inbound -Protocol TCP -LocalPort ${args.port} -Action Allow -RemoteAddress 100.64.0.0/10,192.168.0.0/16,10.0.0.0/8`);
  process.exit(0);
}

const host = args.hostname || "ac.your-domain.com";
const summary = {
  detected: {
    localLoopback: `http://127.0.0.1:${args.port}`,
    tailscaleUrl: tsIp ? `http://${tsIp}:${args.port}/super` : null,
    lanWifiUrl: lanIp ? `http://${lanIp}:${args.port}/super` : null,
    tunnelUrl: `https://${host}/super`,
    remoteMcpUrl: `https://${host}/mcp`,
  },
  envVarsForActionCenter: {
    BRAIN_AC_ALLOWED_HOSTS: host,
    MIZAN_TUNNEL_URL: `https://${host}`,
    MIZAN_CF_AI_ENABLED: "0",
  },
  ingressConfig: {
    ingress: [
      { hostname: host, service: `http://127.0.0.1:${args.port}` },
      { service: "http_status:404" },
    ],
  },
  securityChecklist: [
    "Enable Cloudflare Zero Trust (Free tier, <=50 seats, $0/mo) and attach a Google/Gmail Access Policy to the hostname BEFORE starting cloudflared.",
    "For mobile MCP clients, create a Cloudflare Access Service Token (Service Auth policy) on /mcp plus Action Center Bearer token from ops/.ac-token.",
    "Keep Tailscale active as local E2EE fallback.",
  ],
};

console.log(JSON.stringify(summary, null, 2));
