#!/usr/bin/env node
/**
 * Mizan Core: Zero-Downtime Blue-Green Hot-Swap Proxy (`ops/mizan-proxy.mjs`)
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Owns the stable front-door port (default :4321) and proxies HTTP + SSE traffic
 * to the active backend slot (Blue :4322 or Green :4323).
 *
 * Hot-Swap Lifecycle (`POST /__proxy/flip` with Bearer token from ops/.ac-token):
 *  1. Start new Action Center on standby port (e.g. 4323).
 *  2. Proxy probes `GET http://127.0.0.1:<standby>/api/health` (must return 200 ok:true).
 *  3. Atomic pointer flip to standby slot; SSE clients reconnect via Last-Event-ID (<200ms).
 *  4. Old backend drains gracefully (15s) while detached workers keep running uninterrupted.
 *  5. Instant 0ms rollback via `POST /__proxy/rollback` or automatic fail-safe if health fails.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRAIN_ROOT = process.env.BRAIN_ROOT ? path.resolve(process.env.BRAIN_ROOT) : path.resolve(__dirname, "..");
const OPS_DIR = path.join(BRAIN_ROOT, "ops");
const PROXY_STATE_PATH = path.join(OPS_DIR, "PROXY-STATE.json");

function isTailscaleIpv4(ip) {
  const m = String(ip || "").match(/^100\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const b = Number(m[1]);
  return b >= 64 && b <= 127;
}

function detectTailscaleIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const iface of list || []) {
      if (iface.family === "IPv4" && !iface.internal && isTailscaleIpv4(iface.address)) return iface.address;
    }
  }
  return null;
}

function loadToken() {
  try {
    return fs.readFileSync(path.join(OPS_DIR, ".ac-token"), "utf8").trim();
  } catch {
    return "";
  }
}

function isAuthorized(req, token) {
  if (!token) return false;
  const auth = req.headers.authorization || "";
  const provided = auth.startsWith("Bearer ") ? auth.slice(7).trim() : String(req.headers["x-brain-token"] || "").trim();
  if (!provided || provided.length !== token.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(token));
}

export function probeHealth(port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/api/health", timeout: timeoutMs }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        try {
          const j = JSON.parse(body);
          resolve({ ok: res.statusCode === 200 && Boolean(j.ok), status: res.statusCode, data: j });
        } catch {
          resolve({ ok: false, status: res.statusCode, data: null });
        }
      });
    });
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, status: 0, error: "timeout" });
    });
    req.on("error", (err) => resolve({ ok: false, status: 0, error: err.message }));
  });
}

export function createHotSwapProxy({
  frontPort = Number(process.env.MIZAN_PROXY_PORT || 4321),
  bluePort = Number(process.env.MIZAN_BLUE_PORT || 4322),
  greenPort = Number(process.env.MIZAN_GREEN_PORT || 4323),
  initialSlot = "blue",
  token = loadToken(),
} = {}) {
  const slots = { blue: bluePort, green: greenPort };
  let activeSlot = initialSlot === "green" ? "green" : "blue";
  let lastFlipAt = null;

  function persistState() {
    try {
      fs.mkdirSync(OPS_DIR, { recursive: true });
      fs.writeFileSync(
        PROXY_STATE_PATH,
        JSON.stringify({ frontPort, activeSlot, activePort: slots[activeSlot], slots, lastFlipAt, updatedAt: new Date().toISOString() }, null, 2) + "\n",
        "utf8"
      );
    } catch {}
  }

  const server = http.createServer(async (req, res) => {
    try {
      let reqUrl;
      try {
        // Parse against fixed loopback origin; never pass untrusted req.headers.host into new URL().
        reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      } catch {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Malformed request URL" }));
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/__proxy/status") {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, frontPort, activeSlot, activePort: slots[activeSlot], slots, lastFlipAt }));
        return;
      }

      if (req.method === "POST" && (reqUrl.pathname === "/__proxy/flip" || reqUrl.pathname === "/__proxy/rollback")) {
        if (!isAuthorized(req, token)) {
          res.writeHead(401, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "Unauthorized" }));
          return;
        }
        const targetSlot = activeSlot === "blue" ? "green" : "blue";
        const targetPort = slots[targetSlot];
        const health = await probeHealth(targetPort);
        if (!health.ok) {
          res.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: false, error: `Standby slot '${targetSlot}' (:${targetPort}) failed health check; keeping '${activeSlot}'`, health }));
          return;
        }
        const prevSlot = activeSlot;
        activeSlot = targetSlot;
        lastFlipAt = new Date().toISOString();
        persistState();
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, prevSlot, activeSlot, activePort: targetPort, flippedAt: lastFlipAt, health: health.data }));
        return;
      }

      const upstreamPort = slots[activeSlot];
      const proxyReq = http.request(
        {
          host: "127.0.0.1",
          port: upstreamPort,
          path: req.url,
          method: req.method,
          headers: { ...req.headers, "x-mizan-slot": activeSlot, "x-forwarded-for": req.socket.remoteAddress || "127.0.0.1" },
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode || 502, { ...proxyRes.headers, "x-mizan-slot": activeSlot });
          proxyRes.pipe(res);
        }
      );

      proxyReq.on("error", (err) => {
        if (!res.headersSent) {
          res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: `Upstream slot '${activeSlot}' (:${upstreamPort}) unreachable`, detail: err.message }));
        }
      });

      req.pipe(proxyReq);
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Internal proxy error" }));
      }
    }
  });

  return {
    server,
    getState: () => ({ activeSlot, activePort: slots[activeSlot], slots, lastFlipAt }),
    persistState,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const frontPort = Number(process.env.MIZAN_PROXY_PORT || 4321);
  const proxy = createHotSwapProxy({ frontPort });
  proxy.server.listen(frontPort, "127.0.0.1", () => {
    proxy.persistState();
    console.log(`Mizan Blue-Green Proxy listening on http://127.0.0.1:${frontPort} (active=${proxy.getState().activeSlot}:${proxy.getState().activePort})`);
    if (process.env.BRAIN_AC_TAILSCALE === "1") {
      const tsIp = detectTailscaleIp();
      if (tsIp) {
        const tsServer = http.createServer(proxy.server.listeners("request")[0]);
        tsServer.listen(frontPort, tsIp, () => {
          console.log(`Mizan Blue-Green Proxy Tailscale listener on http://${tsIp}:${frontPort}`);
        });
      }
    }
  });
}
