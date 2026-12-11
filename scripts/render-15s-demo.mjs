#!/usr/bin/env node
/**
 * Renders the 15-second Mizan v1.5.0 Viral Launch Demo (MP4 + crisp 12fps GIF)
 * matching docs/VIRAL-LAUNCH-15S-PACK.md using local headless Chromium + ffmpeg.
 *
 * Output:
 *   docs/assets/mizan-15s-demo.mp4 (1280x720, H.264, 15s)
 *   docs/assets/mizan-15s-demo.gif (960w, 12fps palettegen/paletteuse, 15s)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const ASSETS_DIR = path.join(REPO_ROOT, "docs", "assets");
const OUT_MP4 = path.join(ASSETS_DIR, "mizan-15s-demo.mp4");
const OUT_GIF = path.join(ASSETS_DIR, "mizan-15s-demo.gif");

function findChromium() {
  const msPw = path.join(process.env.LOCALAPPDATA || "", "ms-playwright");
  if (fs.existsSync(msPw)) {
    for (const d of fs.readdirSync(msPw).sort().reverse()) {
      for (const rel of [
        "chrome-headless-shell-win64/chrome-headless-shell.exe",
        "chrome-win/chrome.exe",
        "chrome-win64/chrome.exe",
      ]) {
        const p = path.join(msPw, d, rel);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  return undefined;
}

const HTML_TEMPLATE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1280px; height: 720px; overflow: hidden;
    background: radial-gradient(circle at 20% 20%, #141b2d 0%, #090d16 70%);
    color: #e6edf3; font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
    display: flex; flex-direction: column; justify-content: space-between;
    padding: 36px 48px;
  }
  .topbar {
    display: flex; align-items: center; justify-content: space-between;
    border-bottom: 1px solid rgba(255,255,255,0.08); padding-bottom: 14px;
  }
  .brand { font-size: 24px; font-weight: 800; letter-spacing: 0.4px; color: #7ee787; }
  .brand span { color: #8b949e; font-weight: 500; font-size: 16px; margin-left: 10px; }
  .pill {
    background: rgba(56,139,253,0.16); border: 1px solid rgba(56,139,253,0.45);
    color: #79c0ff; padding: 6px 14px; border-radius: 999px; font-size: 14px; font-weight: 600;
  }
  .stage {
    flex: 1; display: flex; align-items: center; justify-content: center; gap: 28px;
    padding: 20px 0;
  }
  .terminal {
    width: 100%; max-width: 1120px; background: #0d1117;
    border: 1px solid #30363d; border-radius: 16px; padding: 26px 30px;
    box-shadow: 0 24px 60px rgba(0,0,0,0.55);
    font-family: "Cascadia Code", "Consolas", monospace; font-size: 20px; line-height: 1.55;
  }
  .dots { display: flex; gap: 8px; margin-bottom: 18px; }
  .dot { width: 12px; height: 12px; border-radius: 50%; }
  .r { background: #ff5f56; } .y { background: #ffbd2e; } .g { background: #27c93f; }
  .cmd { color: #79c0ff; }
  .ok { color: #7ee787; }
  .warn { color: #ffa657; }
  .muted { color: #8b949e; }
  .metric-grid {
    display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; margin-top: 18px;
  }
  .card {
    background: #161b22; border: 1px solid #30363d; border-radius: 12px; padding: 18px;
  }
  .card .k { font-size: 13px; color: #8b949e; text-transform: uppercase; letter-spacing: 0.8px; }
  .card .v { font-size: 34px; font-weight: 800; color: #7ee787; margin-top: 6px; }
  .split { display: grid; grid-template-columns: 1.6fr 0.9fr; gap: 28px; width: 100%; max-width: 1140px; }
  .desktop-box, .phone-box {
    background: #0d1117; border: 1px solid #30363d; border-radius: 18px; padding: 24px;
    box-shadow: 0 20px 50px rgba(0,0,0,0.5);
  }
  .phone-box {
    border-radius: 30px; border: 2px solid #388bfd;
    display: flex; flex-direction: column; justify-content: space-between;
  }
  .agent-row {
    display: flex; justify-content: space-between; align-items: center;
    padding: 12px 14px; margin-top: 10px; border-radius: 10px; background: #161b22;
    font-size: 16px;
  }
  .badge-g { color: #7ee787; font-weight: 700; }
  .badge-y { color: #ffa657; font-weight: 700; }
  .btn-row { display: flex; gap: 12px; margin-top: 16px; }
  .btn-approve {
    flex: 1; background: #238636; color: #fff; text-align: center;
    padding: 14px; border-radius: 12px; font-weight: 800; font-size: 18px;
  }
  .btn-approve.clicked { background: #2ea043; box-shadow: 0 0 24px rgba(46,160,67,0.8); transform: scale(0.98); }
  .btn-reject {
    flex: 1; background: #21262d; color: #f85149; border: 1px solid #f85149;
    text-align: center; padding: 14px; border-radius: 12px; font-weight: 700; font-size: 18px;
  }
  .endcard {
    text-align: center; display: flex; flex-direction: column; align-items: center; gap: 18px;
  }
  .endcard h1 { font-size: 64px; font-weight: 900; color: #7ee787; letter-spacing: -1px; }
  .endcard .url { font-family: "Cascadia Code", monospace; font-size: 30px; color: #79c0ff; }
  .endcard .sub { font-size: 22px; color: #c9d1d9; }
  .caption {
    background: rgba(13,17,23,0.92); border: 1px solid rgba(126,231,135,0.4);
    border-radius: 12px; padding: 14px 24px; text-align: center;
    font-size: 24px; font-weight: 700; color: #ffffff;
  }
  .progress {
    height: 4px; background: #21262d; border-radius: 2px; margin-top: 10px; overflow: hidden;
  }
  .bar { height: 100%; background: linear-gradient(90deg, #2ea043, #58a6ff); }
</style>
</head>
<body>
  <div class="topbar">
    <div class="brand">MIZAN OS <span>v1.5.0 · Local-First Multi-Agent Control Plane</span></div>
    <div class="pill" id="pill">0 Deps · Node 24 + SQLite WAL/FTS5</div>
  </div>
  <div class="stage" id="stage"></div>
  <div>
    <div class="caption" id="caption"></div>
    <div class="progress"><div class="bar" id="bar" style="width:0%"></div></div>
  </div>
<script>
window.renderFrame = function(t) {
  const stage = document.getElementById("stage");
  const caption = document.getElementById("caption");
  const bar = document.getElementById("bar");
  bar.style.width = Math.min(100, (t / 15) * 100).toFixed(2) + "%";

  if (t < 4.0) {
    const fullCmd = "docker run -d -p 4321:4321 -v mizan:/data ghcr.io/csa7mdm/mizan:1.5.0";
    const typed = fullCmd.slice(0, Math.min(fullCmd.length, Math.floor((t / 2.2) * fullCmd.length)));
    const booted = t >= 2.5;
    caption.textContent = "1 command. 0 dependencies. ARM64 + AMD64.";
    stage.innerHTML = \`
      <div class="terminal">
        <div class="dots"><div class="dot r"></div><div class="dot y"></div><div class="dot g"></div></div>
        <div><span class="ok">$</span> <span class="cmd">\${typed}</span>\${t < 2.3 ? "▌" : ""}</div>
        \${booted ? \`
          <div class="muted" style="margin-top:14px">7f9a3e2c8b1d4a09e6c1a2f8d9b4e5a7c3d1f0b2e8a4c6d9</div>
          <div class="ok" style="margin-top:10px">✔ SQLite WAL + FTS5 MCP Hub listening on :4321 (/mcp + stdio)</div>
          <div class="ok">✔ Action Center + /companion PWA ready (offline QR + RFC 6238 TOTP)</div>
          <div class="warn">✔ Multi-arch: linux/amd64 + linux/arm64 · CasaOS · Umbrel · Homebrew</div>
        \` : ""}
      </div>\`;
  } else if (t < 9.0) {
    const dt = t - 4.0;
    const pct = Math.min(94, Math.floor((dt / 2.4) * 94));
    caption.textContent = "94% prefix cut. Verifiable local telemetry.";
    stage.innerHTML = \`
      <div class="terminal">
        <div class="dots"><div class="dot r"></div><div class="dot y"></div><div class="dot g"></div></div>
        <div><span class="ok">$</span> <span class="cmd">npx mizan-os optimize --share</span></div>
        <div class="muted" style="margin-top:10px">Scanning local fleet transcripts (Claude · Codex · Cursor · Antigravity)...</div>
        <div class="metric-grid">
          <div class="card"><div class="k">Prefix Reduction</div><div class="v">-\${pct}%</div></div>
          <div class="card"><div class="k">Runtime Deps</div><div class="v">0 npm</div></div>
          <div class="card"><div class="k">Context Ceiling</div><div class="v">&lt; 15k tok</div></div>
        </div>
        \${dt > 2.2 ? \`<div class="ok" style="margin-top:16px">✔ Shareable proof card exported · 100% local, zero telemetry phoning home.</div>\` : ""}
      </div>\`;
  } else if (t < 13.0) {
    const dt = t - 9.0;
    const approved = dt >= 2.0;
    caption.textContent = "Control Claude, Codex, Cursor & AGY from your phone.";
    stage.innerHTML = \`
      <div class="split">
        <div class="desktop-box">
          <div style="font-size:18px;font-weight:700;color:#79c0ff">Action Center (:4321) · Live Fleet</div>
          <div class="agent-row"><span>Antigravity (Lead + Browser QA)</span><span class="badge-y">YELLOW · Routing</span></div>
          <div class="agent-row"><span>Codex CLI (Review + Tests)</span><span class="badge-g">GREEN · 0% 5h</span></div>
          <div class="agent-row"><span>OpenCode ($0 Offload)</span><span class="badge-g">GREEN · $0</span></div>
          <div class="agent-row" style="border:1px solid \${approved ? '#2ea043' : '#ffa657'}">
            <span>Gate #42: Deploy mizan-cloud</span>
            <span class="\${approved ? 'badge-g' : 'badge-y'}">\${approved ? '✔ APPROVED (TOTP)' : '⏳ PENDING'}</span>
          </div>
        </div>
        <div class="phone-box">
          <div>
            <div style="font-size:14px;color:#79c0ff;font-weight:700">/companion PWA · QR Paired</div>
            <div style="font-size:20px;font-weight:800;margin-top:12px">Approval Gate #42</div>
            <div style="font-size:15px;color:#8b949e;margin-top:8px">Deploy mizan-cloud v1.5.0 with $10/day soft cap?</div>
          </div>
          <div>
            <div class="btn-row">
              <div class="btn-approve \${approved ? 'clicked' : ''}">\${approved ? '✔ Approved' : 'Approve'}</div>
              <div class="btn-reject">Reject</div>
            </div>
            <div style="font-size:12px;color:#7ee787;text-align:center;margin-top:10px">
              \${approved ? 'Signed ACK delivered in 140ms' : 'Offline RFC 6238 TOTP ready'}
            </div>
          </div>
        </div>
      </div>\`;
  } else {
    caption.textContent = "MIT / Apache-2.0 Core. Self-hosted. Local-first.";
    stage.innerHTML = \`
      <div class="endcard">
        <h1>MIZAN v1.5.0</h1>
        <div class="url">github.com/csa7mdm/mizan</div>
        <div class="sub">npx mizan-os start &nbsp;·&nbsp; io.github.csa7mdm/mizan@1.5.0</div>
      </div>\`;
  }
};
</script>
</body>
</html>`;

async function main() {
  const req = createRequire(import.meta.url);
  const pw = req("E:/Brain/personal/mizan-publisher/node_modules/playwright-core");
  const executablePath = findChromium();
  const fps = 12;
  const durationSec = 15;
  const totalFrames = fps * durationSec; // 180 frames
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-15s-"));

  const browser = await pw.chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });

  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await page.setContent(HTML_TEMPLATE, { waitUntil: "load" });

    for (let i = 0; i < totalFrames; i++) {
      const t = i / fps;
      await page.evaluate((sec) => window.renderFrame(sec), t);
      const framePath = path.join(tmpDir, `frame_${String(i).padStart(4, "0")}.png`);
      await page.screenshot({ path: framePath });
    }
  } finally {
    await browser.close();
  }

  fs.mkdirSync(ASSETS_DIR, { recursive: true });

  // 1. Export crisp H.264 MP4
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-framerate",
      String(fps),
      "-i",
      path.join(tmpDir, "frame_%04d.png"),
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      OUT_MP4,
    ],
    { stdio: "pipe" }
  );

  // 2. Export optimized 12fps 960w palette GIF
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-i",
      OUT_MP4,
      "-vf",
      "fps=12,scale=960:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse",
      OUT_GIF,
    ],
    { stdio: "pipe" }
  );

  fs.rmSync(tmpDir, { recursive: true, force: true });

  console.log(
    JSON.stringify({
      ok: true,
      mp4: { path: OUT_MP4, bytes: fs.statSync(OUT_MP4).size },
      gif: { path: OUT_GIF, bytes: fs.statSync(OUT_GIF).size },
    })
  );
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
