#!/usr/bin/env node
/**
 * Mizan Security: Zero-Dep QR Code SVG Generator, Offline TOTP 2FA (RFC 6238),
 * Short-Lived Pairing Codes, and Feature Flags (`ops/qr-totp.mjs`).
 * Zero external dependencies (Node 24 built-ins only). Works 100% offline (local + live).
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_OPS_DIR = path.join(process.env.BRAIN_ROOT ? path.resolve(process.env.BRAIN_ROOT) : path.resolve(__dirname, ".."), "ops");

// --- 1. Feature Flags (BOM-free atomic JSON) ---
export const DEFAULT_SECURITY_FLAGS = {
  enableQrPair: true,
  requireTotpLocal: false,
  requireTotpRemote: false,
};

function writeJsonAtomic(filePath, obj, mode = 0o600) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", { encoding: "utf8", mode });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
    throw err;
  }
}

export function loadSecurityFlags(opsDir = DEFAULT_OPS_DIR) {
  const filePath = path.join(opsDir, "security-flags.json");
  if (!fs.existsSync(filePath)) {
    return { ...DEFAULT_SECURITY_FLAGS, corrupt: false };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { enableQrPair: false, requireTotpLocal: true, requireTotpRemote: true, corrupt: true };
    }
    return {
      enableQrPair: raw.enableQrPair !== false,
      requireTotpLocal: Boolean(raw.requireTotpLocal),
      requireTotpRemote: Boolean(raw.requireTotpRemote),
      corrupt: false,
    };
  } catch {
    // Fail closed when security-flags.json exists but is corrupt/unreadable
    return { enableQrPair: false, requireTotpLocal: true, requireTotpRemote: true, corrupt: true };
  }
}

export function saveSecurityFlags(flags, opsDir = DEFAULT_OPS_DIR) {
  const merged = {
    enableQrPair: flags.enableQrPair !== false,
    requireTotpLocal: Boolean(flags.requireTotpLocal),
    requireTotpRemote: Boolean(flags.requireTotpRemote),
  };
  writeJsonAtomic(path.join(opsDir, "security-flags.json"), merged, 0o644);
  return merged;
}

// --- 2. Offline RFC 6238 TOTP (HMAC-SHA1, Base32, 30s step, 6 digits) ---
const B32_ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf) {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32_ALPHA[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32_ALPHA[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const clean = String(str || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = B32_ALPHA.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(bytes = 20) {
  return base32Encode(crypto.randomBytes(bytes));
}

export function loadTotpSecret(opsDir = DEFAULT_OPS_DIR) {
  const p = path.join(opsDir, ".totp-secret");
  try {
    const s = fs.readFileSync(p, "utf8").trim();
    return /^[A-Z2-7]{16,64}$/.test(s) ? s : null;
  } catch {
    return null;
  }
}

export function saveTotpSecret(secret, opsDir = DEFAULT_OPS_DIR) {
  const p = path.join(opsDir, ".totp-secret");
  fs.mkdirSync(opsDir, { recursive: true });
  fs.writeFileSync(p, String(secret).trim() + "\n", { encoding: "utf8", mode: 0o600 });
  return p;
}

export function totpCode(secretBase32, timeMs = Date.now(), stepSec = 30, digits = 6) {
  const key = base32Decode(secretBase32);
  const counter = BigInt(Math.floor(timeMs / 1000 / stepSec));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(counter, 0);
  const hmac = crypto.createHmac("sha1", key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  const mod = 10 ** digits;
  return String(bin % mod).padStart(digits, "0");
}

export function verifyTotp(secretBase32, inputCode, { timeMs = Date.now(), window = 1, stepSec = 30, digits = 6 } = {}) {
  const clean = String(inputCode || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean) || !secretBase32) return false;
  const targetBuf = Buffer.from(clean, "utf8");
  for (let delta = -window; delta <= window; delta++) {
    const expected = totpCode(secretBase32, timeMs + delta * stepSec * 1000, stepSec, digits);
    const expBuf = Buffer.from(expected, "utf8");
    if (expBuf.length === targetBuf.length && crypto.timingSafeEqual(expBuf, targetBuf)) {
      return true;
    }
  }
  return false;
}

export function buildOtpAuthUri({ secret, account = "Founder", issuer = "Mizan" }) {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// --- 3. Short-Lived One-Time Pairing Codes (60s TTL, never embeds raw bearer token in QR URL) ---
export function createPairingStore({ ttlMs = 60_000, maxCodes = 10 } = {}) {
  const codes = new Map(); // code -> { expiresAtMs }

  function prune(nowMs = Date.now()) {
    for (const [k, v] of codes.entries()) {
      if (v.expiresAtMs <= nowMs) codes.delete(k);
    }
  }

  return {
    issue(nowMs = Date.now()) {
      prune(nowMs);
      if (codes.size >= maxCodes) {
        const oldestKey = codes.keys().next().value;
        if (oldestKey) codes.delete(oldestKey);
      }
      const code = crypto.randomBytes(18).toString("base64url");
      const expiresAtMs = nowMs + ttlMs;
      codes.set(code, { expiresAtMs });
      return { code, expiresAtMs, ttlSec: Math.round(ttlMs / 1000) };
    },
    consume(inputCode, nowMs = Date.now()) {
      prune(nowMs);
      const raw = String(inputCode || "").trim();
      if (!raw || raw.length > 64) return false;
      const rawBuf = Buffer.from(raw, "utf8");
      for (const [stored, meta] of codes.entries()) {
        const storedBuf = Buffer.from(stored, "utf8");
        if (storedBuf.length === rawBuf.length && crypto.timingSafeEqual(storedBuf, rawBuf)) {
          codes.delete(stored);
          return meta.expiresAtMs > nowMs;
        }
      }
      return false;
    },
    size(nowMs = Date.now()) {
      prune(nowMs);
      return codes.size;
    },
  };
}

// --- 4. Zero-Dep Pure-JS QR Code Encoder (ISO 18004 Byte Mode, EC Level L, Versions 1..10) ---
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(ecLen) {
  let poly = [1];
  for (let i = 0; i < ecLen; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (const b of data) {
    const factor = b ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    for (let j = 0; j < ecLen; j++) {
      rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return Array.from(rem);
}

// Version table for EC Level L (ver: [totalCodewords, ecPerBlock, numBlocks, alignCenters])
const QR_VER_L = [
  null,
  { total: 26, ecPer: 7, blocks: [1], dataPer: [19], align: [] },
  { total: 44, ecPer: 10, blocks: [1], dataPer: [34], align: [6, 18] },
  { total: 70, ecPer: 15, blocks: [1], dataPer: [55], align: [6, 22] },
  { total: 100, ecPer: 20, blocks: [1], dataPer: [80], align: [6, 26] },
  { total: 134, ecPer: 26, blocks: [1], dataPer: [108], align: [6, 30] },
  { total: 172, ecPer: 18, blocks: [2], dataPer: [68], align: [6, 34] },
  { total: 196, ecPer: 20, blocks: [2], dataPer: [78], align: [6, 22, 38] },
  { total: 242, ecPer: 24, blocks: [2], dataPer: [97], align: [6, 24, 42] },
  { total: 292, ecPer: 30, blocks: [2], dataPer: [116], align: [6, 26, 46] },
  { total: 346, ecPer: 18, blocks: [2, 2], dataPer: [68, 69], align: [6, 28, 50] },
];

// Format strings for EC Level L (01) and masks 0..7 (15-bit BCH(15,5) XOR 0x5412)
const FORMAT_BITS_L = [0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976];
// Version info 18-bit BCH(18,6) for versions 7..10
const VERSION_BITS = { 7: 0x07c94, 8: 0x085bc, 9: 0x09a99, 10: 0x0a4d3 };

export function encodeQrMatrix(text) {
  const bytes = Buffer.from(String(text || ""), "utf8");
  let ver = 0;
  for (let v = 1; v < QR_VER_L.length; v++) {
    const cfg = QR_VER_L[v];
    const dataCap = cfg.blocks.reduce((sum, cnt, idx) => sum + cnt * cfg.dataPer[idx], 0);
    const lenBits = v >= 10 ? 16 : 8;
    const overheadBytes = Math.ceil((4 + lenBits) / 8);
    if (bytes.length + overheadBytes <= dataCap) {
      ver = v;
      break;
    }
  }
  if (!ver) throw new Error(`QR payload too long (${bytes.length} bytes, max ~271 bytes)`);

  const cfg = QR_VER_L[ver];
  const dataCap = cfg.blocks.reduce((sum, cnt, idx) => sum + cnt * cfg.dataPer[idx], 0);

  // Build bit stream: Byte mode (0100) + char count + payload + terminator + pad
  const bits = [];
  const pushBits = (val, count) => {
    for (let i = count - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, ver >= 10 ? 16 : 8);
  for (const b of bytes) pushBits(b, 8);
  const capBits = dataCap * 8;
  for (let i = 0; i < 4 && bits.length < capBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    dataBytes.push(b);
  }
  const padCycle = [0xec, 0x11];
  let pi = 0;
  while (dataBytes.length < dataCap) dataBytes.push(padCycle[pi++ % 2]);

  // Split into blocks & interleave data + EC codewords
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let g = 0; g < cfg.blocks.length; g++) {
    for (let b = 0; b < cfg.blocks[g]; b++) {
      const len = cfg.dataPer[g];
      const slice = dataBytes.slice(offset, offset + len);
      offset += len;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeEc(slice, cfg.ecPer));
    }
  }

  const codewords = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) if (i < blk.length) codewords.push(blk[i]);
  }
  for (let i = 0; i < cfg.ecPer; i++) {
    for (const blk of ecBlocks) codewords.push(blk[i]);
  }

  // Initialize matrix
  const dim = ver * 4 + 17;
  const mat = Array.from({ length: dim }, () => new Uint8Array(dim));
  const isFunc = Array.from({ length: dim }, () => new Uint8Array(dim));

  const setFunc = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= dim || c >= dim) return;
    mat[r][c] = dark ? 1 : 0;
    isFunc[r][c] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || c < 0 || r >= dim || c >= dim) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark = inOuter && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFunc(r, c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, dim - 7);
  drawFinder(dim - 7, 0);

  // Timing patterns
  for (let i = 8; i < dim - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const centers = cfg.align;
  for (const r of centers) {
    for (const c of centers) {
      if ((r === 6 && c === 6) || (r === 6 && c === dim - 7) || (r === dim - 7 && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFunc(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, dim - 1 - i, false);
    setFunc(dim - 1 - i, 8, false);
  }
  setFunc(dim - 8, 8, true);

  // Version info for v >= 7
  if (ver >= 7 && VERSION_BITS[ver]) {
    const vb = VERSION_BITS[ver];
    for (let i = 0; i < 18; i++) {
      const bit = ((vb >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = dim - 11 + (i % 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // Place data bits (zigzag) + apply mask 0 ((r + c) % 2 === 0)
  const maskId = 0;
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = dim - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((dim - 1 - right) >> 1) % 2 === 0;
    for (let step = 0; step < dim; step++) {
      const r = upward ? dim - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunc[r][c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          dark = ((codewords[bitIdx >> 3] >>> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx++;
        }
        if ((r + c) % 2 === 0) dark = !dark;
        mat[r][c] = dark ? 1 : 0;
      }
    }
  }

  // Write format info (mask 0, EC L)
  const fmt = FORMAT_BITS_L[maskId];
  const fCoords1 = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  const fCoords2 = [
    [dim - 1, 8], [dim - 2, 8], [dim - 3, 8], [dim - 4, 8], [dim - 5, 8], [dim - 6, 8], [dim - 7, 8],
    [8, dim - 8], [8, dim - 7], [8, dim - 6], [8, dim - 5], [8, dim - 4], [8, dim - 3], [8, dim - 2], [8, dim - 1],
  ];
  for (let i = 0; i < 15; i++) {
    const bit = ((fmt >>> (14 - i)) & 1) === 1 ? 1 : 0;
    const [r1, c1] = fCoords1[i];
    const [r2, c2] = fCoords2[i];
    mat[r1][c1] = bit;
    mat[r2][c2] = bit;
  }

  return { version: ver, size: dim, matrix: mat };
}

export function renderQrSvg(text, { pixelSize = 180, quietZone = 4, darkColor = "#0f172a", lightColor = "#ffffff" } = {}) {
  const { size, matrix } = encodeQrMatrix(text);
  const full = size + quietZone * 2;
  const rects = [];
  for (let r = 0; r < size; r++) {
    let runStart = -1;
    for (let c = 0; c <= size; c++) {
      const dark = c < size && matrix[r][c] === 1;
      if (dark && runStart < 0) runStart = c;
      else if (!dark && runStart >= 0) {
        rects.push(`M${runStart + quietZone},${r + quietZone}h${c - runStart}v1h-${c - runStart}z`);
        runStart = -1;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" width="${pixelSize}" height="${pixelSize}" shape-rendering="crispEdges" role="img" aria-label="Mizan QR Code"><rect width="100%" height="100%" fill="${lightColor}"/><path d="${rects.join("")}" fill="${darkColor}"/></svg>`;
}

// --- 5. Isolated Selftest ---
function runSelftest() {
  // 1. RFC 6238 SHA-1 Test Vector: secret = ASCII "12345678901234567890" at T=59s -> 94287082 (6-digit: 287082)
  const rfcSecret = base32Encode(Buffer.from("12345678901234567890", "ascii"));
  assert.equal(totpCode(rfcSecret, 59_000, 30, 6), "287082", "RFC 6238 T=59s 6-digit vector failed");
  assert.equal(verifyTotp(rfcSecret, "287082", { timeMs: 59_000 }), true);
  assert.equal(verifyTotp(rfcSecret, "287082", { timeMs: 89_000, window: 1 }), true, "window=1 drift should pass");
  assert.equal(verifyTotp(rfcSecret, "000000", { timeMs: 59_000 }), false);

  // 2. Generated secret + otpauth URI + QR SVG
  const sec = generateTotpSecret();
  assert.match(sec, /^[A-Z2-7]{32}$/);
  const uri = buildOtpAuthUri({ secret: sec, account: "Founder", issuer: "Mizan" });
  assert.ok(uri.startsWith("otpauth://totp/Mizan:Founder?secret="));
  const svg1 = renderQrSvg("http://127.0.0.1:4321/#pair=abc123XYZ");
  const svg2 = renderQrSvg(uri);
  assert.ok(svg1.startsWith("<svg") && svg1.includes("<path d="));
  assert.ok(svg2.startsWith("<svg") && svg2.includes("viewBox="));

  // Verify finder corner is dark (0,0) and (2,2) in matrix
  const qr = encodeQrMatrix(uri);
  assert.equal(qr.matrix[0][0], 1);
  assert.equal(qr.matrix[2][2], 1);
  assert.equal(qr.matrix[1][1], 0);

  // 3. Pairing store: single-use + TTL expiry
  const store = createPairingStore({ ttlMs: 1000, maxCodes: 3 });
  const issued = store.issue(10_000);
  assert.equal(store.consume(issued.code, 10_500), true, "valid code should consume once");
  assert.equal(store.consume(issued.code, 10_500), false, "replayed code must fail closed");
  const exp = store.issue(10_000);
  assert.equal(store.consume(exp.code, 12_000), false, "expired code must fail closed");

  // 4. Feature flags BOM-free roundtrip
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mizan-qr-totp-"));
  try {
    saveSecurityFlags({ enableQrPair: true, requireTotpLocal: false, requireTotpRemote: true }, tmp);
    const raw = fs.readFileSync(path.join(tmp, "security-flags.json"));
    assert.notEqual(raw[0], 0xef, "security-flags.json must be BOM-free");
    const loaded = loadSecurityFlags(tmp);
    assert.equal(loaded.requireTotpRemote, true);
    assert.equal(loaded.requireTotpLocal, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  console.log("PASS: ops/qr-totp.mjs --selftest (RFC 6238 vector 287082, QR v1..10 SVG, 60s one-time pairing, BOM-free flags)");
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === __filename.toLowerCase()) {
  if (process.argv.includes("--selftest")) {
    runSelftest();
  } else {
    console.log("Usage: node ops/qr-totp.mjs --selftest");
  }
}
