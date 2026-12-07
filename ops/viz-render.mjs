#!/usr/bin/env node
/**
 * Zero-dep Node 24 ESM Mizan Tier-1 Visual Widget Renderer (`ops/viz-render.mjs`).
 * Exports `renderVizHtml(spec)` and provides a CLI (`--input`, `--spec`, stdin, `--out`, `--selftest`).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const VALID_STATUS = new Set(["green", "amber", "red"]);
const VALID_DIR = new Set(["ltr", "rtl"]);

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeStatus(status) {
  const s = String(status || "").toLowerCase();
  return VALID_STATUS.has(s) ? s : "neutral";
}

function safeDir(dir) {
  const d = String(dir || "").toLowerCase();
  return VALID_DIR.has(d) ? d : "ltr";
}

function clampBar(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n * 10) / 10));
}

function renderSparklineSvg(values) {
  if (!Array.isArray(values) || values.length === 0) return "";
  const nums = values.map((v) => Number(v)).filter((n) => Number.isFinite(n));
  if (nums.length === 0) return "";
  const w = 72;
  const h = 18;
  const pad = 2;
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = max - min || 1;
  const pts = nums.map((n, idx) => {
    const x = nums.length === 1 ? w / 2 : pad + (idx / (nums.length - 1)) * (w - pad * 2);
    const y = h - pad - ((n - min) / span) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const last = pts[pts.length - 1].split(",");
  return `<svg class="viz-spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><polyline fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" points="${pts.join(" ")}" /><circle cx="${last[0]}" cy="${last[1]}" r="2" fill="currentColor" /></svg>`;
}

function renderFlowSvg(flow, dir) {
  if (!Array.isArray(flow) || flow.length === 0) return "";
  const nodes = [];
  const nodeIndex = new Map();
  for (const edge of flow) {
    const from = String(edge?.from ?? "").trim();
    const to = String(edge?.to ?? "").trim();
    if (!from || !to) continue;
    for (const label of [from, to]) {
      if (!nodeIndex.has(label)) {
        nodeIndex.set(label, nodes.length);
        nodes.push(label);
      }
    }
  }
  if (nodes.length === 0) return "";

  const boxW = 128;
  const boxH = 34;
  const gap = 46;
  const padX = 12;
  const padY = 14;
  const totalW = Math.max(240, padX * 2 + nodes.length * boxW + (nodes.length - 1) * gap);
  const totalH = boxH + padY * 2 + 18;

  const xFor = (idx) => {
    const pos = dir === "rtl" ? nodes.length - 1 - idx : idx;
    return padX + pos * (boxW + gap);
  };

  const nodeSvgs = nodes
    .map((label, idx) => {
      const x = xFor(idx);
      const y = padY + 12;
      const short = label.length > 16 ? label.slice(0, 15) + "..." : label;
      return `<g><rect x="${x}" y="${y}" width="${boxW}" height="${boxH}" rx="7" class="viz-flow-node" /><text x="${x + boxW / 2}" y="${y + 21}" text-anchor="middle" class="viz-flow-text">${escapeHtml(short)}</text></g>`;
    })
    .join("");

  const edgeSvgs = flow
    .map((edge) => {
      const from = String(edge?.from ?? "").trim();
      const to = String(edge?.to ?? "").trim();
      if (!nodeIndex.has(from) || !nodeIndex.has(to)) return "";
      const x1Center = xFor(nodeIndex.get(from)) + boxW / 2;
      const x2Center = xFor(nodeIndex.get(to)) + boxW / 2;
      const forward = x2Center >= x1Center;
      const startX = forward ? x1Center + boxW / 2 : x1Center - boxW / 2;
      const endX = forward ? x2Center - boxW / 2 : x2Center + boxW / 2;
      const y = padY + 12 + boxH / 2;
      const midX = (startX + endX) / 2;
      const lbl = edge?.label ? `<text x="${midX}" y="${y - 7}" text-anchor="middle" class="viz-flow-edge-lbl">${escapeHtml(String(edge.label).slice(0, 14))}</text>` : "";
      return `<g><line x1="${startX}" y1="${y}" x2="${endX}" y2="${y}" class="viz-flow-line" marker-end="url(#viz-arrow)" />${lbl}</g>`;
    })
    .join("");

  return `<div class="viz-flow-wrap"><svg class="viz-flow" viewBox="0 0 ${totalW} ${totalH}" width="100%" height="${totalH}" role="img" aria-label="Flow diagram"><defs><marker id="viz-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" class="viz-flow-arrow" /></marker></defs>${edgeSvgs}${nodeSvgs}</svg></div>`;
}

export function renderVizHtml(rawSpec) {
  const spec = rawSpec && typeof rawSpec === "object" ? rawSpec : {};
  const dir = safeDir(spec.dir);
  const title = escapeHtml(spec.title || "Mizan Telemetry");
  const subtitle = spec.subtitle ? `<p class="viz-sub">${escapeHtml(spec.subtitle)}</p>` : "";

  const pulseItems = Array.isArray(spec.pulse) ? spec.pulse : [];
  const pulseHtml = pulseItems
    .map((item) => {
      const st = safeStatus(item?.status);
      return `<div class="viz-kpi"><span class="viz-dot ${st}" aria-hidden="true"></span><span class="viz-kpi-label">${escapeHtml(item?.label)}</span><strong class="viz-kpi-val">${escapeHtml(item?.value)}</strong></div>`;
    })
    .join("");

  const rows = Array.isArray(spec.rows) ? spec.rows : [];
  const hasBar = rows.some((r) => clampBar(r?.bar) !== null);
  const hasSpark = rows.some((r) => Array.isArray(r?.spark) && r.spark.length > 0);
  const cols = Array.isArray(spec.columns) ? spec.columns : [];

  const theadHtml = cols.length
    ? `<thead><tr>${cols.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}${hasBar ? "<th>Progress</th>" : ""}${hasSpark ? "<th>Trend</th>" : ""}</tr></thead>`
    : "";

  const tbodyHtml = rows
    .map((row) => {
      const st = safeStatus(row?.status);
      const cells = Array.isArray(row?.cells) ? row.cells : [];
      const cellsHtml = cells
        .map((cell, idx) => {
          const dot = idx === 0 && st !== "neutral" ? `<span class="viz-dot ${st}" aria-hidden="true"></span>` : "";
          return `<td><div class="viz-cell">${dot}<span>${escapeHtml(cell)}</span></div></td>`;
        })
        .join("");
      const barPct = clampBar(row?.bar);
      const barHtml = hasBar
        ? `<td>${barPct !== null ? `<div class="viz-bar-wrap" aria-label="${barPct}%"><div class="viz-bar ${st}" style="--pct:${barPct}%"></div></div>` : ""}</td>`
        : "";
      const sparkHtml = hasSpark ? `<td>${renderSparklineSvg(row?.spark)}</td>` : "";
      return `<tr>${cellsHtml}${barHtml}${sparkHtml}</tr>`;
    })
    .join("");

  const flowHtml = renderFlowSvg(spec.flow, dir);

  return `<!doctype html>
<html lang="${dir === "rtl" ? "ar" : "en"}" dir="${dir}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${title}</title>
<style>
  :root {
    --bg: #f8f4ed;
    --surface: #ffffff;
    --fg: #1b1a17;
    --muted: #645f57;
    --border: #e4ddd2;
    --track: #ebe4d8;
    --green: #16803c;
    --amber: #b45309;
    --red: #dc2626;
    --neutral: #475569;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #121316;
      --surface: #1a1c22;
      --fg: #f3f1ec;
      --muted: #a19c93;
      --border: #2c303a;
      --track: #262933;
      --green: #22c55e;
      --amber: #f59e0b;
      --red: #ef4444;
      --neutral: #94a3b8;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 12px;
    background: var(--bg);
    color: var(--fg);
    font-family: system-ui, -apple-system, "Segoe UI", Tahoma, sans-serif;
    font-size: 13px;
    line-height: 1.4;
  }
  .viz-card {
    max-width: 820px;
    max-height: 450px;
    overflow-y: auto;
    margin-inline: auto;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding-block: 12px;
    padding-inline: 14px;
  }
  .viz-head { margin-block-end: 10px; }
  .viz-title { margin: 0; font-size: 15px; font-weight: 700; text-align: start; }
  .viz-sub { margin: 2px 0 0; font-size: 12px; color: var(--muted); text-align: start; }
  .viz-pulse {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-block-end: 10px;
  }
  .viz-kpi {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding-block: 4px;
    padding-inline: 9px;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--bg);
    font-size: 12px;
  }
  .viz-kpi-label { color: var(--muted); }
  .viz-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--neutral);
  }
  .viz-dot.green { background: var(--green); }
  .viz-dot.amber { background: var(--amber); }
  .viz-dot.red {
    background: var(--red);
    animation: vizPulse 1.4s ease-in-out infinite;
  }
  table.viz-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12.5px;
  }
  .viz-table th, .viz-table td {
    padding-block: 6px;
    padding-inline: 8px;
    border-block-end: 1px solid var(--border);
    text-align: start;
    vertical-align: middle;
  }
  .viz-table th {
    color: var(--muted);
    font-weight: 600;
    font-size: 11.5px;
  }
  .viz-cell {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .viz-bar-wrap {
    width: 96px;
    height: 8px;
    background: var(--track);
    border-radius: 999px;
    overflow: hidden;
  }
  .viz-bar {
    height: 100%;
    width: var(--pct, 0%);
    background: var(--neutral);
    border-radius: 999px;
    transform-origin: inline-start;
    animation: vizBarIn 520ms cubic-bezier(0.22, 1.28, 0.36, 1) both;
  }
  .viz-bar.green { background: var(--green); }
  .viz-bar.amber { background: var(--amber); }
  .viz-bar.red { background: var(--red); }
  .viz-spark { color: var(--green); display: block; }
  .viz-flow-wrap { margin-block-start: 10px; overflow-x: auto; }
  .viz-flow-node { fill: var(--bg); stroke: var(--border); stroke-width: 1.2; }
  .viz-flow-text { fill: var(--fg); font-size: 11px; font-weight: 600; }
  .viz-flow-line { stroke: var(--muted); stroke-width: 1.4; }
  .viz-flow-arrow { fill: var(--muted); }
  .viz-flow-edge-lbl { fill: var(--muted); font-size: 10px; }
  @keyframes vizBarIn {
    from { transform: scaleX(0); }
    to { transform: scaleX(1); }
  }
  @keyframes vizPulse {
    0%, 100% { box-shadow: 0 0 0 0 rgba(220, 38, 38, 0.55); }
    50% { box-shadow: 0 0 0 5px rgba(220, 38, 38, 0); }
  }
  @media (prefers-reduced-motion: reduce) {
    .viz-bar, .viz-dot.red { animation: none; }
  }
</style>
</head>
<body>
  <section class="viz-card">
    <header class="viz-head">
      <h1 class="viz-title">${title}</h1>
      ${subtitle}
    </header>
    ${pulseHtml ? `<div class="viz-pulse">${pulseHtml}</div>` : ""}
    ${rows.length ? `<table class="viz-table">${theadHtml}<tbody>${tbodyHtml}</tbody></table>` : ""}
    ${flowHtml}
  </section>
</body>
</html>`;
}

function runSelftest() {
  const ltrSpec = {
    title: "Mizan Wave-1 Status",
    subtitle: "Zero-token telemetry",
    dir: "ltr",
    pulse: [
      { label: "Pass", value: "4/4", status: "green" },
      { label: "P0 Alerts", value: "1", status: "red" },
    ],
    columns: ["Track", "Owner"],
    rows: [
      { cells: ["Track 2", "agy"], status: "green", bar: 100, spark: [10, 40, 80, 100] },
      { cells: ["<script>alert(1)</script>", "xss"], status: "red", bar: 25, spark: [5, 2, 1] },
    ],
    flow: [{ from: "Preflight", to: "Verify", label: "0-tok" }],
  };
  const ltrHtml = renderVizHtml(ltrSpec);
  assert.match(ltrHtml, /dir="ltr"/);
  assert.match(ltrHtml, /max-height:\s*450px/);
  assert.match(ltrHtml, /prefers-color-scheme:\s*dark/);
  assert.ok(!ltrHtml.includes("<script>alert(1)</script>"), "XSS payload escaped");
  assert.match(ltrHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(ltrHtml, /<polyline /);
  assert.match(ltrHtml, /class="viz-flow"/);

  const rtlHtml = renderVizHtml({
    title: "لوحة ميزان",
    dir: "rtl",
    pulse: [{ label: "الحالة", value: "جاهز", status: "green" }],
    rows: [{ cells: ["الفحص"], status: "amber", bar: 70 }],
  });
  assert.match(rtlHtml, /dir="rtl"/);
  assert.match(rtlHtml, /lang="ar"/);
  assert.match(rtlHtml, /padding-inline/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-viz-"));
  try {
    const outFile = path.join(tmpDir, "widget.html");
    fs.writeFileSync(outFile, ltrHtml, "utf8");
    assert.ok(fs.existsSync(outFile));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log("PASS: ops/viz-render.mjs --selftest (LTR+RTL, XSS escaped, sparkline+flow SVG, <=450px, light/dark vars)");
}

function getArg(args, flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes("--selftest")) {
    runSelftest();
    process.exit(0);
  }
  const inputPath = getArg(args, "--input");
  const specArg = getArg(args, "--spec");
  const outPath = getArg(args, "--out");

  let rawJson = "";
  if (specArg !== null) {
    rawJson = specArg;
  } else if (inputPath !== null) {
    rawJson = fs.readFileSync(path.resolve(inputPath), "utf8").replace(/^\uFEFF/, "");
  } else if (!process.stdin.isTTY) {
    rawJson = fs.readFileSync(0, "utf8").replace(/^\uFEFF/, "");
  } else {
    console.error('Usage: node ops/viz-render.mjs (--input <file> | --spec <json> | stdin) [--out <file>] [--selftest]');
    process.exit(64);
  }

  const html = renderVizHtml(JSON.parse(rawJson));
  if (outPath) {
    const absOut = path.resolve(outPath);
    fs.mkdirSync(path.dirname(absOut), { recursive: true });
    fs.writeFileSync(absOut, html, "utf8");
  } else {
    process.stdout.write(html);
  }
}
