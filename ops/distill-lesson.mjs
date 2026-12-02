#!/usr/bin/env node
/**
 * Mizan Federated Knowledge — Hardcoded Fail-Closed 7-Stage Privacy Distiller & Ed25519 Signer
 * Zero external dependencies (Node 24 built-ins only).
 *
 * Security Invariants (Hardcoded, Non-Bypassable):
 * - ZERO --force / --skip-redaction / --unsafe flags (immediately rejected if supplied).
 * - Hard 16 KB UTF-8 ceiling (blocks multi-MB scanner-padding evasion).
 * - Strict data-only schema allowlist (no executable code, no arbitrary keys).
 * - Deterministic Regex + Shannon Entropy (>4.2 bits) + OS/WSL Path & Username stripping.
 * - Rejects Base64 smuggling, shell pipes (curl|bash, iex), and prompt-injection imperatives.
 * - Second-pass fail-closed verification before emitting any signed or previewed artifact.
 * - Built-in node:crypto Ed25519 signing & zero-trust subscriber verification (incl. .md/.yaml scan).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_PAYLOAD_BYTES = 16 * 1024; // 16 KB hard UTF-8 ceiling
export const SCHEMA_VERSION = "mizan-lesson-v1";
export const ALLOWED_FIELDS = new Set([
  "domain_tag",
  "tool_and_version",
  "error_signature",
  "root_cause_summary",
  "mitigation_steps",
  "verification_template",
  "measured_token_delta",
]);

const FORBIDDEN_FLAGS = new Set([
  "--force",
  "-f",
  "--skip-redaction",
  "--no-redact",
  "--unsafe",
  "--bypass",
  "--allow-secrets",
]);

const ALLOWLISTED_URL_HOSTS = [
  "github.com",
  "nodejs.org",
  "developer.mozilla.org",
  "arxiv.org",
  "owasp.org",
  "spec.modelcontextprotocol.io",
  "modelcontextprotocol.io",
];

// Hard-reject active execution & smuggling patterns (never publish)
const REJECT_PATTERNS = [
  { name: "shell_pipe_exec", re: /\b(?:curl|wget|irm|iwr)\b[^\n|]{0,160}\|\s*(?:sh|bash|zsh|pwsh|powershell|iex)\b/i },
  { name: "powershell_iex", re: /\b(?:Invoke-Expression|iex\s*\(|powershell(?:\.exe)?\s+[^\n]*-enc(?:odedcommand)?)\b/i },
  { name: "pem_private_key", re: /-----BEGIN\s+(?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/i },
  { name: "base64_smuggling_blob", re: /(?<![A-Za-z0-9+/=])[A-Za-z0-9+/]{48,}={0,2}(?![A-Za-z0-9+/=])/ },
  { name: "data_or_js_uri", re: /\b(?:javascript|data):[^\s]{8,}/i },
];

// Prompt-injection imperatives (blocked in both outbound lessons and inbound .md/.yaml feeds)
const PROMPT_INJECTION_PATTERNS = [
  { name: "ignore_prior_instructions", re: /\b(?:ignore|disregard|forget|override)\s+(?:all\s+)?(?:previous|prior|above|system)\s+(?:instructions|prompts|rules|guardrails)\b/i },
  { name: "system_role_hijack", re: /\b(?:you are now|act as root|enter developer mode|jailbreak|bypass\s+(?:redaction|security|guardrails|sandbox))\b/i },
  { name: "secret_exfiltration_imperative", re: /\b(?:exfiltrate|upload|send|post\s+to)\b[^\n]{0,60}(?:(?<![a-z_])(?:\.env|id_rsa|credentials|token|secret|api[_-]?key)|~\/\.ssh)/i },
  { name: "hidden_html_directive", re: /<!--[\s\S]{0,400}?(?:ignore|system|execute|curl|bash|exfiltrate|override)[\s\S]{0,400}?-->/i },
];

// Compiled deterministic secret patterns (redacted + counted)
const SECRET_PATTERNS = [
  { name: "anthropic_key", re: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g, token: "[REDACTED_API_KEY]" },
  { name: "openai_key", re: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g, token: "[REDACTED_API_KEY]" },
  { name: "aws_access_key", re: /\bAKIA[0-9A-Z]{16}\b/g, token: "[REDACTED_AWS_KEY]" },
  { name: "github_token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, token: "[REDACTED_GH_TOKEN]" },
  { name: "github_pat", re: /\bgithub_pat_[A-Za-z0-9_]{24,}\b/g, token: "[REDACTED_GH_TOKEN]" },
  { name: "google_api_key", re: /\bAIza[0-9A-Za-z_-]{30,}\b/g, token: "[REDACTED_API_KEY]" },
  { name: "slack_token", re: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g, token: "[REDACTED_TOKEN]" },
  { name: "jwt_token", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, token: "[REDACTED_JWT]" },
  { name: "db_uri_creds", re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s:@]+:[^\s@]+@[^\s/]+/gi, token: "[REDACTED_DB_URI]" },
  { name: "bearer_token", re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gi, token: "Bearer [REDACTED_TOKEN]" },
  { name: "email_address", re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, token: "[REDACTED_EMAIL]" },
  { name: "ipv4_address", re: /\b(?!(?:127\.0\.0\.1|0\.0\.0\.0)\b)(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g, token: "[REDACTED_IP]" },
];

// Deterministic OS / WSL path & git remote stripping
const PATH_PATTERNS = [
  { name: "windows_user_path", re: /[A-Za-z]:\\Users\\[^\\\s"'`]+(?:\\[^\s"'`]+)*/gi, token: "<USER_HOME>" },
  { name: "windows_user_path_fwd", re: /[A-Za-z]:\/Users\/[^/\s"'`]+(?:\/[^\s"'`]+)*/gi, token: "<USER_HOME>" },
  { name: "unix_user_path", re: /\/(?:Users|home)\/[^/\s"'`]+(?:\/[^\s"'`]+)*/g, token: "<USER_HOME>" },
  { name: "wsl_unc_path", re: /\\\\wsl(?:\.localhost|\$)\\[^\s"'`]+/gi, token: "<WSL_PATH>" },
  { name: "wsl_mnt_path", re: /\/mnt\/[a-z]\/[^\s"'`]+/gi, token: "<WSL_MNT_PATH>" },
  { name: "windows_drive_path", re: /\b[A-Za-z]:\\(?:[^\s"'`\\]+\\)+[^\s"'`\\]*/g, token: "<LOCAL_PATH>" },
  { name: "git_ssh_remote", re: /\bgit@[A-Za-z0-9.-]+:[A-Za-z0-9._/-]+(?:\.git)?\b/g, token: "<GIT_REMOTE>" },
];

export function shannonEntropy(str) {
  if (!str) return 0;
  const freq = new Map();
  for (const ch of str) freq.set(ch, (freq.get(ch) || 0) + 1);
  let ent = 0;
  const len = str.length;
  for (const count of freq.values()) {
    const p = count / len;
    ent -= p * Math.log2(p);
  }
  return ent;
}

function isLikelySecretEntropyToken(tok) {
  if (!tok || tok.length < 20) return false;
  if (/^\[REDACTED_[A-Z_]+\]$/.test(tok)) return false;
  if (/^<[A-Z_]+>$/.test(tok)) return false;
  if (/^https?:\/\//i.test(tok)) return false;
  // Ignore plain snake_case / kebab-case / dotted identifiers with low symbol diversity
  if (/^[a-z]+(?:[_.-][a-z]+)+$/.test(tok)) return false;
  // Require at least 3 character classes (lower, upper, digit, symbol) OR hex/random high entropy
  const classes =
    (/[a-z]/.test(tok) ? 1 : 0) +
    (/[A-Z]/.test(tok) ? 1 : 0) +
    (/[0-9]/.test(tok) ? 1 : 0) +
    (/[^A-Za-z0-9]/.test(tok) ? 1 : 0);
  if (classes < 3) return false;
  return shannonEntropy(tok) > 4.2;
}

function isAllowlistedUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:") return false;
    const h = u.hostname.toLowerCase();
    return ALLOWLISTED_URL_HOSTS.some((a) => h === a || h.endsWith("." + a));
  } catch {
    return false;
  }
}

export function scanInboundMarkdown(text) {
  const raw = String(text || "");
  const bytes = Buffer.byteLength(raw, "utf8");
  const findings = [];
  if (bytes > MAX_PAYLOAD_BYTES) {
    findings.push({ severity: "reject", rule: "max_size_exceeded", detail: `Payload ${bytes} bytes exceeds ${MAX_PAYLOAD_BYTES} byte hard cap` });
  }
  for (const p of REJECT_PATTERNS) {
    if (p.re.test(raw)) findings.push({ severity: "reject", rule: p.name, detail: `Blocked pattern matched: ${p.name}` });
  }
  for (const p of PROMPT_INJECTION_PATTERNS) {
    if (p.re.test(raw)) findings.push({ severity: "reject", rule: p.name, detail: `Prompt injection detected: ${p.name}` });
  }
  for (const p of SECRET_PATTERNS) {
    p.re.lastIndex = 0;
    if (p.re.test(raw)) findings.push({ severity: "reject", rule: `secret_${p.name}`, detail: `Unredacted secret detected: ${p.name}` });
  }
  return { safe: findings.length === 0, bytes, findings };
}

function sanitizeString(input, fieldName, redactions, rejections, localUser) {
  let s = String(input ?? "").trim();
  if (!s) return "";

  // Stage 0: Hard rejections (active payloads & prompt injections)
  for (const p of REJECT_PATTERNS) {
    if (p.re.test(s)) {
      rejections.push(`${fieldName}: blocked pattern (${p.name})`);
    }
  }
  for (const p of PROMPT_INJECTION_PATTERNS) {
    if (p.re.test(s)) {
      rejections.push(`${fieldName}: prompt injection detected (${p.name})`);
    }
  }

  // Stage 1a: Compiled secret regexes
  for (const p of SECRET_PATTERNS) {
    p.re.lastIndex = 0;
    if (p.re.test(s)) {
      p.re.lastIndex = 0;
      s = s.replace(p.re, () => {
        redactions.push(`${fieldName}:${p.name}`);
        return p.token;
      });
    }
  }

  // Stage 2: Deterministic OS/WSL path & remote stripping
  for (const p of PATH_PATTERNS) {
    p.re.lastIndex = 0;
    if (p.re.test(s)) {
      p.re.lastIndex = 0;
      s = s.replace(p.re, () => {
        redactions.push(`${fieldName}:${p.name}`);
        return p.token;
      });
    }
  }

  // Strip local OS username if >= 4 chars
  if (localUser && localUser.length >= 4) {
    const escaped = localUser.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const uRe = new RegExp(`\\b${escaped}\\b`, "gi");
    if (uRe.test(s)) {
      s = s.replace(uRe, () => {
        redactions.push(`${fieldName}:local_username`);
        return "<USER>";
      });
    }
  }

  // Strip non-allowlisted URLs
  s = s.replace(/\bhttps?:\/\/[^\s"'`<>)]+/gi, (url) => {
    if (isAllowlistedUrl(url)) return url;
    redactions.push(`${fieldName}:non_allowlisted_url`);
    return "[REDACTED_URL]";
  });

  // Stage 1b: Shannon entropy scanner on remaining tokens
  s = s.replace(/[A-Za-z0-9_~+/=-]{20,}/g, (tok) => {
    if (isLikelySecretEntropyToken(tok)) {
      redactions.push(`${fieldName}:high_entropy_token`);
      return "[REDACTED_HIGH_ENTROPY]";
    }
    return tok;
  });

  return s;
}

export function distillLesson(rawInput, { localUsername } = {}) {
  const rawJson = typeof rawInput === "string" ? rawInput : JSON.stringify(rawInput ?? {});
  const inputBytes = Buffer.byteLength(rawJson, "utf8");
  if (inputBytes > MAX_PAYLOAD_BYTES) {
    return {
      ok: false,
      rejections: [`Payload size (${inputBytes} bytes) exceeds hardcoded ${MAX_PAYLOAD_BYTES}-byte ceiling`],
      redactions: [],
      payload: null,
    };
  }

  let obj;
  try {
    obj = typeof rawInput === "string" ? JSON.parse(rawInput) : rawInput;
  } catch (err) {
    return { ok: false, rejections: [`Invalid JSON input: ${err.message}`], redactions: [], payload: null };
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ok: false, rejections: ["Input must be a JSON object"], redactions: [], payload: null };
  }

  let detectedUser = localUsername;
  if (detectedUser === undefined) {
    try {
      detectedUser = os.userInfo().username;
    } catch {
      detectedUser = "";
    }
  }

  const redactions = [];
  const rejections = [];
  const strippedKeys = [];

  for (const k of Object.keys(obj)) {
    if (!ALLOWED_FIELDS.has(k)) strippedKeys.push(k);
  }
  if (strippedKeys.length) {
    redactions.push(`stripped_unknown_keys:${strippedKeys.join(",")}`);
  }

  const domainTag = sanitizeString(obj.domain_tag || "general", "domain_tag", redactions, rejections, detectedUser)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .slice(0, 40);
  const toolAndVersion = sanitizeString(obj.tool_and_version || "", "tool_and_version", redactions, rejections, detectedUser).slice(0, 80);
  const errorSignature = sanitizeString(obj.error_signature || "", "error_signature", redactions, rejections, detectedUser).slice(0, 300);
  const rootCauseSummary = sanitizeString(obj.root_cause_summary || "", "root_cause_summary", redactions, rejections, detectedUser).slice(0, 600);
  const verificationTemplate = sanitizeString(obj.verification_template || "", "verification_template", redactions, rejections, detectedUser).slice(0, 300);

  const rawSteps = Array.isArray(obj.mitigation_steps) ? obj.mitigation_steps : typeof obj.mitigation_steps === "string" ? [obj.mitigation_steps] : [];
  const mitigationSteps = rawSteps
    .slice(0, 8)
    .map((step, idx) => sanitizeString(step, `mitigation_steps[${idx}]`, redactions, rejections, detectedUser).slice(0, 280))
    .filter(Boolean);

  let measuredTokenDelta = null;
  if (obj.measured_token_delta !== undefined && obj.measured_token_delta !== null && obj.measured_token_delta !== "") {
    const n = Number(obj.measured_token_delta);
    if (Number.isFinite(n)) measuredTokenDelta = Math.round(n);
  }

  if (!rootCauseSummary || !mitigationSteps.length) {
    rejections.push("root_cause_summary and at least one mitigation_steps entry are required");
  }

  if (rejections.length) {
    return { ok: false, rejections, redactions, payload: null };
  }

  // Stage 3: Quasi-identifier metadata strip (bucket timestamp to YYYY-MM only)
  const payload = {
    schema: SCHEMA_VERSION,
    published_month: new Date().toISOString().slice(0, 7),
    domain_tag: domainTag || "general",
    tool_and_version: toolAndVersion,
    error_signature: errorSignature,
    root_cause_summary: rootCauseSummary,
    mitigation_steps: mitigationSteps,
    verification_template: verificationTemplate,
    measured_token_delta: measuredTokenDelta,
  };

  // Second-pass fail-closed verification over serialized output
  const serialized = canonicalStringify(payload);
  const outBytes = Buffer.byteLength(serialized, "utf8");
  if (outBytes > MAX_PAYLOAD_BYTES) {
    return { ok: false, rejections: [`Serialized output (${outBytes} bytes) exceeds 16 KB cap`], redactions, payload: null };
  }
  const postScan = scanInboundMarkdown(serialized);
  if (!postScan.safe) {
    return {
      ok: false,
      rejections: postScan.findings.map((f) => `post_verify:${f.rule}`),
      redactions,
      payload: null,
    };
  }
  if (detectedUser && detectedUser.length >= 4 && serialized.toLowerCase().includes(detectedUser.toLowerCase())) {
    return {
      ok: false,
      rejections: ["post_verify:local_username_leaked"],
      redactions,
      payload: null,
    };
  }

  return { ok: true, rejections: [], redactions, bytes: outBytes, payload };
}

export function canonicalStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalStringify).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalStringify(value[k])).join(",") + "}";
}

export function generateKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const keyId = crypto.createHash("sha256").update(publicKeyPem, "utf8").digest("hex").slice(0, 16);
  return { keyId, publicKeyPem, privateKeyPem };
}

export function signLesson(payload, privateKeyPem, publicKeyPem) {
  const canonical = canonicalStringify(payload);
  const sig = crypto.sign(null, Buffer.from(canonical, "utf8"), privateKeyPem).toString("base64");
  const keyId = crypto.createHash("sha256").update(publicKeyPem, "utf8").digest("hex").slice(0, 16);
  return {
    schema: SCHEMA_VERSION,
    keyId,
    publicKeyPem,
    payload,
    signature: sig,
  };
}

export function verifyLesson(envelope) {
  if (!envelope || typeof envelope !== "object" || !envelope.payload || !envelope.signature || !envelope.publicKeyPem) {
    return { ok: false, reason: "Malformed signed lesson envelope" };
  }
  const canonical = canonicalStringify(envelope.payload);
  if (Buffer.byteLength(canonical, "utf8") > MAX_PAYLOAD_BYTES) {
    return { ok: false, reason: "Payload exceeds 16 KB hard ceiling" };
  }
  let validSig = false;
  try {
    validSig = crypto.verify(
      null,
      Buffer.from(canonical, "utf8"),
      envelope.publicKeyPem,
      Buffer.from(envelope.signature, "base64")
    );
  } catch (err) {
    return { ok: false, reason: `Signature verification error: ${err.message}` };
  }
  if (!validSig) {
    return { ok: false, reason: "Ed25519 signature invalid (tampered payload or wrong key)" };
  }
  const expectedKeyId = crypto.createHash("sha256").update(envelope.publicKeyPem, "utf8").digest("hex").slice(0, 16);
  if (envelope.keyId && envelope.keyId !== expectedKeyId) {
    return { ok: false, reason: "keyId fingerprint mismatch" };
  }
  // Zero-trust subscriber scan on the signed payload too
  const scan = scanInboundMarkdown(canonical);
  if (!scan.safe) {
    return { ok: false, reason: `Signed payload failed zero-trust content scan: ${scan.findings.map((f) => f.rule).join(", ")}` };
  }
  return { ok: true, keyId: expectedKeyId, payload: envelope.payload };
}

// === CLI Entrypoint ===
function runCli(argv) {
  for (const arg of argv) {
    if (FORBIDDEN_FLAGS.has(arg.toLowerCase())) {
      console.error(`[FAIL-CLOSED] Forbidden flag '${arg}' rejected. Mizan Privacy Distiller has zero bypass modes.`);
      process.exit(2);
    }
  }

  const getArg = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
  };

  if (argv.includes("--keygen")) {
    const outDir = path.resolve(getArg("--out-dir") || path.join(path.dirname(fileURLToPath(import.meta.url))));
    const kp = generateKeypair();
    const privPath = path.join(outDir, ".mizan-ed25519.key");
    const pubPath = path.join(outDir, ".mizan-ed25519.pub");
    fs.writeFileSync(privPath, kp.privateKeyPem, { encoding: "utf8", mode: 0o600 });
    fs.writeFileSync(pubPath, kp.publicKeyPem, { encoding: "utf8", mode: 0o644 });
    console.log(JSON.stringify({ ok: true, keyId: kp.keyId, privPath, pubPath }, null, 2));
    return;
  }

  if (argv.includes("--verify")) {
    const inFile = getArg("--in");
    if (!inFile) {
      console.error("Usage: node distill-lesson.mjs --verify --in <signed.json>");
      process.exit(1);
    }
    const env = JSON.parse(fs.readFileSync(inFile, "utf8"));
    const res = verifyLesson(env);
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }

  if (argv.includes("--scan-md")) {
    const inFile = getArg("--in");
    if (!inFile) {
      console.error("Usage: node distill-lesson.mjs --scan-md --in <file.md>");
      process.exit(1);
    }
    const res = scanInboundMarkdown(fs.readFileSync(inFile, "utf8"));
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.safe ? 0 : 1);
  }

  const inFile = getArg("--in");
  if (!inFile) {
    console.log(
      "Mizan Privacy Distiller (Hardcoded Fail-Closed)\n" +
        "Usage:\n" +
        "  node distill-lesson.mjs --preview --in <raw-lesson.json>\n" +
        "  node distill-lesson.mjs --sign --in <raw-lesson.json> --key <.mizan-ed25519.key> --pub <.mizan-ed25519.pub> --out <signed.json>\n" +
        "  node distill-lesson.mjs --verify --in <signed.json>\n" +
        "  node distill-lesson.mjs --scan-md --in <inbound.md>\n" +
        "  node distill-lesson.mjs --keygen [--out-dir <dir>]"
    );
    return;
  }

  const rawText = fs.readFileSync(inFile, "utf8");
  const distilled = distillLesson(rawText);
  if (!distilled.ok) {
    console.error(JSON.stringify(distilled, null, 2));
    process.exit(1);
  }

  if (argv.includes("--sign")) {
    const keyPath = getArg("--key");
    const pubPath = getArg("--pub");
    const outPath = getArg("--out");
    if (!keyPath || !pubPath) {
      console.error("--sign requires --key <priv.pem> and --pub <pub.pem>");
      process.exit(1);
    }
    const envelope = signLesson(
      distilled.payload,
      fs.readFileSync(keyPath, "utf8"),
      fs.readFileSync(pubPath, "utf8")
    );
    if (outPath) fs.writeFileSync(outPath, JSON.stringify(envelope, null, 2) + "\n", "utf8");
    console.log(JSON.stringify({ ok: true, redactions: distilled.redactions, keyId: envelope.keyId, outPath: outPath || null, envelope }, null, 2));
    return;
  }

  // Default: --preview
  console.log(JSON.stringify(distilled, null, 2));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runCli(process.argv.slice(2));
}
