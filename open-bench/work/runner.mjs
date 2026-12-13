#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_TASKS_DIR = path.join(__dirname, 'tasks');
const SCHEMA_VERSION = 'open-bench.v0.2';
const ALLOWED_ADAPTERS = new Set(['ollama', 'opencode', 'codex', 'claude', 'agy']);
const OPENCODE_FREE_RE = /^opencode\/[a-z0-9._-]+-free$/i;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const REPO_METER = path.resolve(__dirname, '..', '..', 'ops', 'quota-meter.mjs');
const BRAIN_METER = process.env.BRAIN_ROOT
  ? path.join(path.resolve(process.env.BRAIN_ROOT), 'ops', 'quota-meter.mjs')
  : (fs.existsSync(REPO_METER) ? REPO_METER : path.join(os.homedir(), '.claude', 'brain', 'ops', 'quota-meter.mjs'));
const DEFAULT_CODEX_WAIVER = path.resolve(__dirname, '..', '..', 'ops', 'CODEX-FLOOR-WAIVER.json');

export function estimateTokens(text) {
  return Math.ceil(String(text ?? '').length / 4);
}

const numOrNull = x => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null);
const diffOrNull = (a, b) => (a !== null && b !== null && a >= b ? a - b : null);

export function sumNullable(values) {
  if (!values.length || values.some(v => v === null || v === undefined)) return null;
  return values.reduce((a, b) => a + b, 0);
}

export function median(nums) {
  if (!nums.length) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export function assertLoopbackUrl(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid Ollama URL: ${rawUrl}`);
  }
  if (!['http:', 'https:'].includes(u.protocol) || !LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) {
    throw new Error(`Ollama endpoint must be loopback-only (got ${rawUrl})`);
  }
  return u.toString().replace(/\/+$/, '');
}

export function assertOpenCodeFreeModel(model) {
  const m = String(model ?? '').trim();
  if (!m) throw new Error('opencode adapter requires explicit --model opencode/<id>-free');
  if (!OPENCODE_FREE_RE.test(m)) {
    throw new Error(`opencode adapter allows only free models (opencode/<id>-free); blocked: ${m}`);
  }
  return m;
}

export function assertAllowedAdapter(adapter) {
  if (!ALLOWED_ADAPTERS.has(adapter)) {
    throw new Error(`Unsupported adapter: ${adapter} (allowed: ${[...ALLOWED_ADAPTERS].join(', ')})`);
  }
}

export function readCodexFloor(waiverFile = DEFAULT_CODEX_WAIVER, nowMs = Date.now()) {
  try {
    const w = JSON.parse(fs.readFileSync(waiverFile, 'utf8'));
    if (Number.isFinite(w.floor) && Date.parse(w.expires_at) > nowMs) {
      return { floor: w.floor, waived: true, expires_at: w.expires_at };
    }
  } catch {}
  return { floor: 25, waived: false, expires_at: null };
}

export async function readLiveQuotaSnapshot(meterPath = BRAIN_METER) {
  if (!fs.existsSync(meterPath)) {
    return { quota: null, source: `${meterPath} (missing)`, error: 'quota-meter.mjs not found' };
  }
  try {
    const mod = await import(pathToFileURL(meterPath).href);
    if (typeof mod.computeZeroTokenQuotaReport !== 'function') {
      return { quota: null, source: meterPath, error: 'computeZeroTokenQuotaReport export missing' };
    }
    const quota = mod.computeZeroTokenQuotaReport({ persistStats: false });
    return { quota, source: `${meterPath}#computeZeroTokenQuotaReport(persistStats:false)`, error: null };
  } catch (err) {
    return { quota: null, source: meterPath, error: err?.message ?? String(err) };
  }
}

export function summarizeAgentQuota(snapshot, adapter) {
  const map = { agy: 'antigravity', claude: 'claude-code', codex: 'codex', opencode: 'opencode' };
  const id = map[adapter];
  if (!id) return null;
  const a = snapshot?.quota?.agents?.[id];
  if (!a) return null;
  return {
    agent_id: id,
    state: a.state ?? null,
    fresh: Boolean(a.fresh),
    confidence: a.confidence ?? null,
    cap_source: a.capSource ?? null,
    remaining_pct_5h: numOrNull(a.remainingPct5h),
    remaining_pct_7d: numOrNull(a.remainingPct7d),
    checked_at: snapshot?.quota?.generatedAt ?? null,
  };
}

export function assertQuotaFloor(adapter, snapshot, { codexWaiverFile = DEFAULT_CODEX_WAIVER, nowMs = Date.now() } = {}) {
  if (adapter === 'ollama' || adapter === 'opencode') {
    return { ok: true, quota: summarizeAgentQuota(snapshot, adapter), detail: 'local/free unmetered' };
  }
  const q = summarizeAgentQuota(snapshot, adapter);
  if (adapter === 'codex') {
    const { floor, waived } = readCodexFloor(codexWaiverFile, nowMs);
    if (!q || q.remaining_pct_7d === null) {
      throw new Error(`Quota floor guard: codex weekly quota unavailable (floor ${floor}%)`);
    }
    if (q.remaining_pct_7d < floor) {
      throw new Error(`Quota floor hit: codex weekly remaining ${q.remaining_pct_7d}% < ${floor}%`);
    }
    if ((q.remaining_pct_5h !== null && q.remaining_pct_5h <= 5) || q.state === 'red-exhausted') {
      throw new Error(`Quota floor hit: codex 5h window exhausted (remaining_5h=${q.remaining_pct_5h}%, state=${q.state})`);
    }
    return { ok: true, quota: q, detail: `codex weekly ${q.remaining_pct_7d}% >= ${floor}%${waived ? ' (waived)' : ''}` };
  }
  if (adapter === 'agy') {
    if (!q || q.remaining_pct_5h === null) {
      throw new Error('Quota floor guard: agy 5h quota unavailable (floor 30%)');
    }
    if (q.remaining_pct_5h < 30) {
      throw new Error(`Quota floor hit: agy 5h remaining ${q.remaining_pct_5h}% < 30%`);
    }
    return { ok: true, quota: q, detail: `agy 5h ${q.remaining_pct_5h}% >= 30%` };
  }
  if (adapter === 'claude') {
    const honestQuota = q && q.fresh ? q : {
      agent_id: 'claude-code',
      state: q?.state ?? null,
      fresh: false,
      confidence: q?.confidence ?? 'unavailable',
      cap_source: q?.cap_source ?? null,
      remaining_pct_5h: null,
      remaining_pct_7d: null,
      checked_at: q?.checked_at ?? null,
    };
    return { ok: true, quota: honestQuota, detail: honestQuota.fresh ? 'claude quota fresh' : 'claude quota unavailable/stale (recorded null)' };
  }
  return { ok: true, quota: q, detail: 'ok' };
}

export function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object') {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    if (!deepEqual(ka, kb)) return false;
    for (const k of ka) {
      if (!deepEqual(a[k], b[k])) return false;
    }
    return true;
  }
  return false;
}

export function extractFencedBlock(raw) {
  const text = String(raw ?? '').trim();
  const match = text.match(/```(?:json|javascript|js|ts|diff)?\s*\r?\n([\s\S]*?)```/i);
  return match ? match[1].trim() : text;
}

export function extractJsonValue(raw) {
  const candidates = [extractFencedBlock(raw), String(raw ?? '').trim()];
  for (const c of candidates) {
    try {
      return { ok: true, value: JSON.parse(c) };
    } catch {}
  }
  const s = String(raw ?? '');
  const firstObj = s.indexOf('{');
  const firstArr = s.indexOf('[');
  let start = -1;
  let end = -1;
  if (firstArr >= 0 && (firstObj < 0 || firstArr < firstObj)) {
    start = firstArr;
    end = s.lastIndexOf(']');
  } else if (firstObj >= 0) {
    start = firstObj;
    end = s.lastIndexOf('}');
  }
  if (start >= 0 && end > start) {
    try {
      return { ok: true, value: JSON.parse(s.slice(start, end + 1)) };
    } catch {}
  }
  return { ok: false, value: null };
}

export function runDeterministicChecker(task, rawOutput) {
  const checker = task.checker;
  if (!checker || !checker.type) {
    return { passed: false, detail: 'missing checker' };
  }
  if (checker.type === 'exact') {
    const actual = extractFencedBlock(rawOutput).trim();
    const ok = actual === String(checker.expected).trim();
    return { passed: ok, detail: ok ? 'exact match' : 'output mismatch' };
  }
  if (checker.type === 'json_equal') {
    const parsed = extractJsonValue(rawOutput);
    if (!parsed.ok) return { passed: false, detail: 'invalid JSON in output' };
    const ok = deepEqual(parsed.value, checker.expected);
    return { passed: ok, detail: ok ? 'json deep equal' : 'json mismatch' };
  }
  if (checker.type === 'js_function') {
    let code = extractFencedBlock(rawOutput);
    code = code.replace(/^\s*export\s+default\s+/gm, '').replace(/^\s*export\s+/gm, '');
    const fnName = checker.function_name;
    const sandbox = Object.create(null);
    const ctx = vm.createContext(sandbox);
    try {
      vm.runInContext(`${code}\n;this.__fn = (typeof ${fnName} === 'function') ? ${fnName} : null;`, ctx, {
        timeout: 1000,
      });
    } catch (err) {
      return { passed: false, detail: `compile/load error: ${err.message}` };
    }
    if (typeof sandbox.__fn !== 'function') {
      return { passed: false, detail: `function ${fnName} not found` };
    }
    for (let i = 0; i < checker.cases.length; i++) {
      const tc = checker.cases[i];
      const argsClone = structuredClone(tc.args);
      const before = checker.check_no_mutation ? structuredClone(tc.args) : null;
      let actual;
      try {
        sandbox.__args = argsClone;
        actual = vm.runInContext('this.__fn(...this.__args)', ctx, { timeout: 1000 });
      } catch (err) {
        return { passed: false, detail: `case ${i + 1} threw: ${err.message}` };
      }
      if (checker.check_no_mutation && !deepEqual(argsClone, before)) {
        return { passed: false, detail: `case ${i + 1} mutated input` };
      }
      const plainActual = actual === undefined ? undefined : JSON.parse(JSON.stringify(actual));
      if (!deepEqual(plainActual, tc.expected)) {
        return { passed: false, detail: `case ${i + 1} failed` };
      }
    }
    return { passed: true, detail: `${checker.cases.length}/${checker.cases.length} cases passed` };
  }
  return { passed: false, detail: `unsupported checker type: ${checker.type}` };
}

export function loadTasks(tasksDir = DEFAULT_TASKS_DIR) {
  const files = fs.readdirSync(tasksDir)
    .filter(f => f.endsWith('.json'))
    .sort();
  const tasks = [];
  for (const file of files) {
    const fullPath = path.join(tasksDir, file);
    const task = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    if (!task.id || !task.prompt || !task.checker) {
      throw new Error(`Invalid task schema in ${file}`);
    }
    const maxTok = Number(task.max_input_tokens ?? 2000);
    const estTok = estimateTokens(task.prompt);
    if (maxTok > 2000 || estTok > maxTok) {
      throw new Error(`Task ${task.id} exceeds input token budget (${estTok} > ${maxTok})`);
    }
    tasks.push({ ...task, _file: file, _est_input_tokens: estTok });
  }
  return tasks;
}

export function parseOllamaTelemetry(data) {
  const fresh_in = numOrNull(data?.prompt_eval_count);
  const out = numOrNull(data?.eval_count);
  const cached_in = null;
  const thinking = null;
  const usage_source = (fresh_in !== null || out !== null) ? 'ollama_api' : 'none';
  return { tokens: { fresh_in, cached_in, out, thinking }, usage_source };
}

export async function runOllamaTask({ model, endpoint, prompt, timeoutSec }) {
  const base = assertLoopbackUrl(endpoint || 'http://127.0.0.1:11434');
  const t0 = Date.now();
  try {
    const res = await fetch(`${base}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt,
        stream: false,
        options: { temperature: 0 },
      }),
      signal: AbortSignal.timeout(timeoutSec * 1000),
    });
    const wall_ms = Date.now() - t0;
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return {
        output: '',
        wall_ms,
        exit_code: 1,
        timed_out: false,
        tokens: { fresh_in: null, cached_in: null, out: null, thinking: null },
        usage_source: 'none',
        error: `HTTP ${res.status}: ${errText.slice(0, 200)}`,
      };
    }
    const data = await res.json();
    const { tokens, usage_source } = parseOllamaTelemetry(data);
    return {
      output: String(data.response ?? ''),
      wall_ms,
      exit_code: 0,
      timed_out: false,
      tokens,
      usage_source,
      error: null,
    };
  } catch (err) {
    const wall_ms = Date.now() - t0;
    const timed_out = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return {
      output: '',
      wall_ms,
      exit_code: timed_out ? 124 : 1,
      timed_out,
      tokens: { fresh_in: null, cached_in: null, out: null, thinking: null },
      usage_source: 'none',
      error: err?.message ?? String(err),
    };
  }
}

export function resolveExecutable(cmd) {
  const dirs = cmd.includes('/') || cmd.includes('\\') ? [''] : (process.env.PATH ?? '').split(path.delimiter);
  if (process.platform === 'win32') {
    // Prefer native executables (.exe/.com) across all PATH dirs before falling back to script shims.
    for (const ext of ['.exe', '.com']) {
      for (const dir of dirs) {
        const candidate = dir ? path.join(dir, cmd + ext) : path.resolve(cmd + ext);
        try { if (fs.statSync(candidate).isFile()) return candidate; } catch {}
      }
    }
    for (const ext of ['.ps1', '.cmd', '.bat', '']) {
      for (const dir of dirs) {
        const candidate = dir ? path.join(dir, cmd + ext) : path.resolve(cmd + ext);
        try { if (fs.statSync(candidate).isFile()) return candidate; } catch {}
      }
    }
  } else {
    for (const dir of dirs) {
      const candidate = dir ? path.join(dir, cmd) : path.resolve(cmd);
      try { if (fs.statSync(candidate).isFile()) return candidate; } catch {}
    }
  }
  throw new Error(`Executable not found: ${cmd}`);
}

export function unwrapWindowsNpmShim(executable, args) {
  if (process.platform !== 'win32' || !/\.(ps1|cmd|bat)$/i.test(executable)) return null;
  const baseDir = path.dirname(executable);
  const ps1Path = executable.replace(/\.(cmd|bat)$/i, '.ps1');
  if (!fs.existsSync(ps1Path)) return null;
  const text = fs.readFileSync(ps1Path, 'utf8');
  // Case 1: npm shim pointing directly to a native .exe inside node_modules
  const exeMatch = text.match(/& "\$basedir\/(node_modules\/[^"\r\n]+\.exe)"/i);
  if (exeMatch) {
    const target = path.resolve(baseDir, exeMatch[1]);
    if (fs.existsSync(target)) return { cmd: target, args };
  }
  // Case 2: npm shim invoking node.exe on a .js/.mjs/.cjs CLI entrypoint
  const jsMatch = text.match(/"\$basedir\/(node_modules\/[^"\r\n]+\.(?:m|c)?js)"/i);
  if (jsMatch) {
    const target = path.resolve(baseDir, jsMatch[1]);
    if (fs.existsSync(target)) return { cmd: process.execPath, args: [target, ...args] };
  }
  return null;
}

export function buildSpawnSpec(cmd, args) {
  const executable = resolveExecutable(cmd);
  if (process.platform !== 'win32' || !/\.(ps1|cmd|bat)$/i.test(executable)) {
    return { cmd: executable, args };
  }
  // Unwrap Windows npm shims directly to native .exe or node.exe so cmd.exe/pwsh never truncate multiline prompts.
  const unwrapped = unwrapWindowsNpmShim(executable, args);
  if (unwrapped) return unwrapped;
  const literal = s => "'" + String(s).replace(/'/g, "''") + "'";
  const script = `$ErrorActionPreference='Stop'; & ${[executable, ...args].map(literal).join(' ')}; if ($null -eq $LASTEXITCODE) { exit 0 }; exit $LASTEXITCODE`;
  return {
    cmd: resolveExecutable('pwsh'),
    args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
  };
}

export function killOwnedTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) {
    throw new Error(`Refusing to kill invalid PID: ${pid}`);
  }
  if (process.platform === 'win32') {
    const r = spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    });
    return { ok: r.status === 0 || /not found/i.test(r.stderr || ''), exit_code: r.status };
  }
  try {
    process.kill(-pid, 'SIGKILL');
    return { ok: true, exit_code: 0 };
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
      return { ok: true, exit_code: 0 };
    } catch {
      return { ok: false, exit_code: 1 };
    }
  }
}

export function spawnWithEmptyStdinAndTimeout(cmd, args, timeoutSec, { cwd = process.cwd(), stdinText = '' } = {}) {
  return new Promise(resolve => {
    const token = crypto.randomBytes(6).toString('hex');
    const tmpIn = path.join(os.tmpdir(), `open-bench-in-${token}.txt`);
    const tmpOut = path.join(os.tmpdir(), `open-bench-out-${token}.txt`);
    const tmpErr = path.join(os.tmpdir(), `open-bench-err-${token}.txt`);
    fs.writeFileSync(tmpIn, String(stdinText ?? ''), 'utf8');
    const stdinFd = fs.openSync(tmpIn, 'r');
    const stdoutFd = fs.openSync(tmpOut, 'w');
    const stderrFd = fs.openSync(tmpErr, 'w');
    const t0 = Date.now();

    const closeFds = () => {
      for (const fd of [stdinFd, stdoutFd, stderrFd]) {
        try { fs.closeSync(fd); } catch {}
      }
    };
    const readAndRemove = p => {
      let txt = '';
      try { if (fs.existsSync(p)) txt = fs.readFileSync(p, 'utf8'); } catch {}
      try { fs.unlinkSync(p); } catch {}
      return txt;
    };

    let spec;
    try {
      spec = buildSpawnSpec(cmd, args);
    } catch (err) {
      closeFds();
      readAndRemove(tmpIn); readAndRemove(tmpOut); readAndRemove(tmpErr);
      resolve({ stdout: '', stderr: err.message, exit_code: 1, timed_out: false, wall_ms: Date.now() - t0, pid: null, kill_ok: null });
      return;
    }

    const child = spawn(spec.cmd, spec.args, {
      cwd,
      stdio: [stdinFd, stdoutFd, stderrFd],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    // Close parent copies immediately so only the child holds the file descriptors.
    closeFds();

    const ownedPid = child.pid ?? null;
    let timed_out = false;
    let kill_ok = null;
    let settled = false;
    let graceTimer = null;

    const finish = (code, extraErr = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      readAndRemove(tmpIn);
      const stdout = readAndRemove(tmpOut);
      const stderr = readAndRemove(tmpErr) + extraErr;
      resolve({
        stdout,
        stderr,
        exit_code: timed_out ? 124 : (code ?? 1),
        timed_out,
        wall_ms: Date.now() - t0,
        pid: ownedPid,
        kill_ok,
      });
    };

    const timer = setTimeout(() => {
      timed_out = true;
      if (ownedPid) {
        const k = killOwnedTree(ownedPid);
        kill_ok = k.ok;
      }
      // Hard bound: settle independently of child/pipe closure even if a grandchild holds an inherited handle.
      graceTimer = setTimeout(() => finish(124), 2000);
      graceTimer.unref?.();
    }, timeoutSec * 1000);

    child.on('error', err => finish(1, err.message));
    child.on('exit', code => finish(code));
  });
}

function parseJsonObjects(raw) {
  const out = [];
  const text = String(raw ?? '').trim();
  if (!text) return out;
  try {
    const whole = JSON.parse(text);
    if (whole && typeof whole === 'object') out.push(whole);
    return out;
  } catch {}
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object') out.push(obj);
    } catch {}
  }
  return out;
}

export function parseOpenCodeOutput(stdout) {
  const events = parseJsonObjects(stdout);
  const textParts = [];
  const freshSteps = [];
  const cachedSteps = [];
  const outSteps = [];
  const thinkSteps = [];
  let sawUsage = false;

  for (const evt of events) {
    if (typeof evt?.part?.text === 'string') textParts.push(evt.part.text);
    else if (typeof evt?.text === 'string') textParts.push(evt.text);
    else if (typeof evt?.content === 'string') textParts.push(evt.content);
    const u = evt?.tokens || evt?.usage || evt?.part?.tokens;
    if (u && typeof u === 'object') {
      sawUsage = true;
      const inp = numOrNull(u.input);
      const cw = numOrNull(u.cache?.write);
      freshSteps.push(inp === null ? null : inp + (cw ?? 0));
      cachedSteps.push(numOrNull(u.cache?.read));
      outSteps.push(numOrNull(u.output));
      thinkSteps.push(numOrNull(u.reasoning));
    }
  }
  const output = textParts.length ? textParts.join('\n') : String(stdout ?? '').trim();
  return {
    output,
    tokens: {
      fresh_in: sawUsage ? sumNullable(freshSteps) : null,
      cached_in: sawUsage ? sumNullable(cachedSteps) : null,
      out: sawUsage ? sumNullable(outSteps) : null,
      thinking: sawUsage ? sumNullable(thinkSteps) : null,
    },
    usage_source: sawUsage ? 'opencode_json' : 'none',
  };
}

export function parseCodexOutput(stdout, fileOutput = '') {
  const events = parseJsonObjects(stdout);
  const textParts = [];
  const freshSteps = [];
  const cachedSteps = [];
  const outSteps = [];
  const thinkSteps = [];
  let sawUsage = false;
  let errorMsg = null;

  for (const evt of events) {
    if (evt.type === 'item.completed' && evt.item?.type === 'agent_message' && typeof evt.item?.text === 'string') {
      textParts.push(evt.item.text);
    }
    if (evt.type === 'error' && typeof evt.message === 'string') {
      errorMsg = evt.message;
    }
    if (evt.type === 'turn.failed' && typeof evt.error?.message === 'string') {
      errorMsg = evt.error.message;
    }
    const u = evt.usage || evt.turn?.usage;
    if (u && typeof u === 'object') {
      sawUsage = true;
      const totalIn = numOrNull(u.input_tokens);
      const cached = numOrNull(u.cached_input_tokens);
      const outTok = numOrNull(u.output_tokens);
      const reason = numOrNull(u.reasoning_output_tokens);
      // Preserve null for fresh_in unless cached_input_tokens is explicitly reported.
      freshSteps.push(cached !== null ? diffOrNull(totalIn, cached) : null);
      cachedSteps.push(cached);
      outSteps.push(outTok);
      thinkSteps.push(reason);
    }
  }
  const output = String(fileOutput || '').trim() || textParts.join('\n').trim();
  return {
    output,
    tokens: {
      fresh_in: sawUsage ? sumNullable(freshSteps) : null,
      cached_in: sawUsage ? sumNullable(cachedSteps) : null,
      out: sawUsage ? sumNullable(outSteps) : null,
      thinking: sawUsage ? sumNullable(thinkSteps) : null,
    },
    usage_source: sawUsage ? 'codex_json' : 'none',
    error: errorMsg,
  };
}

export function parseClaudeOutput(stdout) {
  const events = parseJsonObjects(stdout);
  const report = events.findLast(x => x.usage || typeof x.result === 'string' || x.is_error) ?? null;
  if (!report) {
    return {
      output: String(stdout ?? '').trim(),
      tokens: { fresh_in: null, cached_in: null, out: null, thinking: null },
      usage_source: 'none',
      error: null,
    };
  }
  const u = report.usage;
  let fresh_in = null;
  let cached_in = null;
  let out = null;
  let thinking = null;
  let usage_source = 'none';
  if (u && typeof u === 'object') {
    const inp = numOrNull(u.input_tokens);
    const creation = numOrNull(u.cache_creation_input_tokens);
    fresh_in = inp === null ? null : (creation === null ? inp : inp + creation);
    cached_in = numOrNull(u.cache_read_input_tokens);
    out = numOrNull(u.output_tokens);
    thinking = numOrNull(u.thinking_tokens);
    usage_source = 'claude_json';
  }
  const output = typeof report.result === 'string' ? report.result : '';
  const error = report.is_error ? (output.slice(0, 200) || 'claude returned is_error=true') : null;
  return { output, tokens: { fresh_in, cached_in, out, thinking }, usage_source, error };
}

export function parseAgyOutput(stdout) {
  const events = parseJsonObjects(stdout);
  const report = events.findLast(x => x.usage || typeof x.response === 'string' || x.status) ?? null;
  if (!report) {
    return {
      output: String(stdout ?? '').trim(),
      tokens: { fresh_in: null, cached_in: null, out: null, thinking: null },
      usage_source: 'none',
      error: null,
    };
  }
  const u = report.usage;
  let fresh_in = null;
  let cached_in = null;
  let out = null;
  let thinking = null;
  let usage_source = 'none';
  if (u && typeof u === 'object') {
    const totalIn = numOrNull(u.input_tokens ?? u.input ?? u.promptTokenCount);
    cached_in = numOrNull(u.cache_read_tokens ?? u.cache_read_input_tokens ?? u.cachedContentTokenCount);
    // Preserve null for fresh_in unless cached_in is explicitly reported.
    fresh_in = cached_in !== null ? diffOrNull(totalIn, cached_in) : null;
    out = numOrNull(u.output_tokens ?? u.output ?? u.candidatesTokenCount);
    thinking = numOrNull(u.thinking_tokens ?? u.thinking ?? u.thoughtsTokenCount);
    usage_source = 'agy_json';
  }
  const output = typeof report.response === 'string' ? report.response : '';
  const error = report.status && report.status !== 'SUCCESS'
    ? (report.error || `agy status=${report.status}`)
    : null;
  return { output, tokens: { fresh_in, cached_in, out, thinking }, usage_source, error };
}

export async function runOpenCodeTask({ model, prompt, timeoutSec }) {
  const safeModel = assertOpenCodeFreeModel(model);
  const res = await spawnWithEmptyStdinAndTimeout('opencode', ['run', '-m', safeModel, '--format', 'json', prompt], timeoutSec);
  const parsed = parseOpenCodeOutput(res.stdout);
  return {
    output: parsed.output,
    wall_ms: res.wall_ms,
    exit_code: res.exit_code,
    timed_out: res.timed_out,
    tokens: parsed.tokens,
    usage_source: parsed.usage_source,
    error: res.exit_code === 0 ? null : (res.timed_out ? 'timeout' : (res.stderr.slice(0, 200) || `exit ${res.exit_code}`)),
  };
}

export async function runCodexTask({ model, effort = 'low', prompt, timeoutSec }) {
  const tmpOut = path.join(os.tmpdir(), `open-bench-codex-${crypto.randomBytes(6).toString('hex')}.txt`);
  const args = ['exec', '--skip-git-repo-check', '--json', '-s', 'read-only', '-o', tmpOut];
  if (model && model !== 'default') args.push('-m', model);
  if (effort) args.push('-c', `model_reasoning_effort=${effort}`);
  // Read prompt verbatim from stdin ('-') so multiline/quoted prompts never touch shell argv parsing.
  args.push('-');
  const res = await spawnWithEmptyStdinAndTimeout('codex', args, timeoutSec, { stdinText: prompt });
  let fileOut = '';
  try {
    if (fs.existsSync(tmpOut)) fileOut = fs.readFileSync(tmpOut, 'utf8');
  } catch {} finally {
    try { fs.unlinkSync(tmpOut); } catch {}
  }
  const parsed = parseCodexOutput(res.stdout, fileOut);
  const err = parsed.error || (res.exit_code === 0 ? null : (res.timed_out ? 'timeout' : (res.stderr.slice(0, 200) || `exit ${res.exit_code}`)));
  return {
    output: parsed.output,
    wall_ms: res.wall_ms,
    exit_code: res.exit_code,
    timed_out: res.timed_out,
    tokens: parsed.tokens,
    usage_source: parsed.usage_source,
    error: err,
  };
}

export async function runClaudeTask({ model, effort = 'low', prompt, timeoutSec }) {
  const args = [
    '-p',
    '--output-format', 'json',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--setting-sources', '',
    '--system-prompt', 'Return only the requested answer in the exact format specified.',
    '--tools', '',
  ];
  if (model && model !== 'default') args.push('--model', model);
  if (effort) args.push('--effort', effort);
  args.push(prompt);
  const res = await spawnWithEmptyStdinAndTimeout('claude', args, timeoutSec);
  const parsed = parseClaudeOutput(res.stdout);
  const err = parsed.error || (res.exit_code === 0 ? null : (res.timed_out ? 'timeout' : (res.stderr.slice(0, 200) || `exit ${res.exit_code}`)));
  return {
    output: parsed.output,
    wall_ms: res.wall_ms,
    exit_code: res.exit_code,
    timed_out: res.timed_out,
    tokens: parsed.tokens,
    usage_source: parsed.usage_source,
    error: err,
  };
}

export async function runAgyTask({ model, effort = 'medium', prompt, timeoutSec }) {
  const args = ['--output-format', 'json', '--effort', effort, '--print-timeout', `${timeoutSec}s`, '--disable-slash-commands'];
  if (model && model !== 'default' && model !== 'gemini-4-neon-medium') {
    args.push('--model', model);
  }
  args.push('-p', prompt);
  const res = await spawnWithEmptyStdinAndTimeout('agy', args, timeoutSec);
  const parsed = parseAgyOutput(res.stdout);
  const err = parsed.error || (res.exit_code === 0 ? null : (res.timed_out ? 'timeout' : (res.stderr.slice(0, 200) || `exit ${res.exit_code}`)));
  return {
    output: parsed.output,
    wall_ms: res.wall_ms,
    exit_code: res.exit_code,
    timed_out: res.timed_out,
    tokens: parsed.tokens,
    usage_source: parsed.usage_source,
    error: err,
  };
}

export function buildResultsDocument({ runId, startedAt, finishedAt, setup, rows }) {
  const total = rows.length;
  const passed = rows.filter(r => r.passed).length;
  const failed = total - passed;
  const total_wall_ms = rows.reduce((a, r) => a + r.wall_ms, 0);
  const median_wall_ms = median(rows.map(r => r.wall_ms));
  const fresh_in_total = sumNullable(rows.map(r => r.tokens.fresh_in));
  const cached_in_total = sumNullable(rows.map(r => r.tokens.cached_in));
  const out_total = sumNullable(rows.map(r => r.tokens.out));
  const thinking_total = sumNullable(rows.map(r => r.tokens.thinking));
  const tokens_per_pass = (passed > 0 && fresh_in_total !== null && out_total !== null)
    ? Math.round(((fresh_in_total + out_total) / passed) * 100) / 100
    : null;

  return {
    schema_version: SCHEMA_VERSION,
    run_id: runId,
    started_at: startedAt,
    finished_at: finishedAt,
    setup,
    summary: {
      total,
      passed,
      failed,
      pass_rate: total ? Math.round((passed / total) * 10000) / 10000 : 0,
      total_wall_ms,
      median_wall_ms,
      fresh_in_total,
      cached_in_total,
      out_total,
      thinking_total,
      tokens_per_pass,
    },
    tasks: rows,
  };
}

export async function runSelftest(tasksDir = DEFAULT_TASKS_DIR) {
  const checks = [];
  const ok = (name, cond, detail = '') => {
    checks.push({ name, passed: Boolean(cond), detail });
    if (!cond) throw new Error(`SELFTEST FAIL [${name}]: ${detail}`);
  };

  // 1. Task pack integrity
  const tasks = loadTasks(tasksDir);
  ok('task_count', tasks.length === 10, `expected 10, got ${tasks.length}`);

  // 2. Deterministic checkers (valid passes, invalid fails)
  for (const t of tasks) {
    const passRes = runDeterministicChecker(t, t.selftest.valid_output);
    ok(`checker_pass_${t.id}`, passRes.passed, passRes.detail);
    const failRes = runDeterministicChecker(t, t.selftest.invalid_output);
    ok(`checker_fail_${t.id}`, !failRes.passed, `expected fail, got pass (${failRes.detail})`);
  }

  // 3. Ollama loopback guard + telemetry null honesty
  ok('ollama_loopback_ok', assertLoopbackUrl('http://127.0.0.1:11434') === 'http://127.0.0.1:11434');
  let blockedRemote = false;
  try { assertLoopbackUrl('https://api.example.com'); } catch { blockedRemote = true; }
  ok('ollama_remote_blocked', blockedRemote);
  const tel = parseOllamaTelemetry({ prompt_eval_count: 42, eval_count: 17 });
  ok('ollama_telemetry_nulls', tel.tokens.fresh_in === 42 && tel.tokens.out === 17 && tel.tokens.cached_in === null && tel.tokens.thinking === null);

  // 4. OpenCode free-only guard + Phase 2 adapter allowlist
  ok('opencode_free_ok', assertOpenCodeFreeModel('opencode/deepseek-v4.1-flash-free') === 'opencode/deepseek-v4.1-flash-free');
  let blockedPaidModel = false;
  try { assertOpenCodeFreeModel('openai/gpt-5'); } catch { blockedPaidModel = true; }
  ok('opencode_paid_blocked', blockedPaidModel);
  for (const a of ['ollama', 'opencode', 'codex', 'claude', 'agy']) {
    assertAllowedAdapter(a);
  }
  let blockedUnknown = false;
  try { assertAllowedAdapter('unknown-adapter'); } catch { blockedUnknown = true; }
  ok('unknown_adapter_blocked', blockedUnknown);

  // 5. Phase 2 quota-floor guards (synthetic snapshots, zero live calls)
  const lowCodex = { quota: { generatedAt: '2026-12-13T00:00:00Z', agents: { codex: { remainingPct7d: 24, state: 'red' } } } };
  let blockedCodex = false;
  try { assertQuotaFloor('codex', lowCodex, { codexWaiverFile: path.join(os.tmpdir(), 'no-waiver.json') }); } catch { blockedCodex = true; }
  ok('codex_floor_blocks_below_25', blockedCodex);
  const okCodex = { quota: { generatedAt: '2026-12-13T00:00:00Z', agents: { codex: { remainingPct7d: 25, remainingPct5h: 50, state: 'green' } } } };
  ok('codex_floor_allows_25', assertQuotaFloor('codex', okCodex, { codexWaiverFile: path.join(os.tmpdir(), 'no-waiver.json') }).ok);

  const lowAgy = { quota: { generatedAt: '2026-12-13T00:00:00Z', agents: { antigravity: { remainingPct5h: 29, state: 'yellow' } } } };
  let blockedAgy = false;
  try { assertQuotaFloor('agy', lowAgy); } catch { blockedAgy = true; }
  ok('agy_floor_blocks_below_30', blockedAgy);
  const okAgy = { quota: { generatedAt: '2026-12-13T00:00:00Z', agents: { antigravity: { remainingPct5h: 84, state: 'green' } } } };
  ok('agy_floor_allows_84', assertQuotaFloor('agy', okAgy).ok);

  // 6. Phase 2 output parsers with strict null honesty & no partial aggregates
  const cx = parseCodexOutput(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20 } }), '{"ok":true}');
  ok('parse_codex', cx.output === '{"ok":true}' && cx.tokens.fresh_in === 60 && cx.tokens.cached_in === 40 && cx.tokens.out === 20 && cx.tokens.thinking === null);
  const cxUnknownCache = parseCodexOutput(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 20 } }), 'x');
  ok('parse_codex_unknown_cache_null', cxUnknownCache.tokens.fresh_in === null && cxUnknownCache.tokens.cached_in === null && cxUnknownCache.tokens.out === 20);
  const cxPartialMulti = parseCodexOutput(
    JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 50, cached_input_tokens: 10, output_tokens: 5 } }) + '\n' +
    JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 50, output_tokens: 5 } }),
    'y',
  );
  ok('parse_codex_partial_multi_null', cxPartialMulti.tokens.fresh_in === null && cxPartialMulti.tokens.cached_in === null && cxPartialMulti.tokens.out === 10);
  const cl = parseClaudeOutput(JSON.stringify({ result: 'hello', is_error: false, usage: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 20, output_tokens: 8 } }));
  ok('parse_claude', cl.output === 'hello' && cl.tokens.fresh_in === 15 && cl.tokens.cached_in === 20 && cl.tokens.out === 8 && cl.tokens.thinking === null);
  const ag = parseAgyOutput(JSON.stringify({ status: 'SUCCESS', response: 'world', usage: { input_tokens: 28215, cache_read_tokens: 0, output_tokens: 104, thinking_tokens: 96 } }));
  ok('parse_agy', ag.output === 'world' && ag.tokens.fresh_in === 28215 && ag.tokens.cached_in === 0 && ag.tokens.out === 104 && ag.tokens.thinking === 96);
  const agUnknownCache = parseAgyOutput(JSON.stringify({ status: 'SUCCESS', response: 'w', usage: { input_tokens: 100, output_tokens: 10 } }));
  ok('parse_agy_unknown_cache_null', agUnknownCache.tokens.fresh_in === null && agUnknownCache.tokens.cached_in === null);

  // 7. Multiline + quotes round-trip test (argv and stdin)
  const tricky = 'line1\n"double quoted" and \'single quoted\'\nline3: {a:1, b:"x\\ny"}';
  const rtArgv = await spawnWithEmptyStdinAndTimeout(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', tricky], 5);
  ok('multiline_quotes_argv_roundtrip', rtArgv.exit_code === 0 && rtArgv.stdout === tricky, `got=${JSON.stringify(rtArgv.stdout)}`);
  const rtStdin = await spawnWithEmptyStdinAndTimeout(process.execPath, ['-e', 'const fs=require("fs"); process.stdout.write(fs.readFileSync(0,"utf8"))'], 5, { stdinText: tricky });
  ok('multiline_quotes_stdin_roundtrip', rtStdin.exit_code === 0 && rtStdin.stdout === tricky, `got=${JSON.stringify(rtStdin.stdout)}`);

  // 8. File-backed stdio + hard timeout + owned process-tree kill (bounded wait)
  const killTest = await spawnWithEmptyStdinAndTimeout(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], 1);
  ok('process_timeout_kill', killTest.timed_out === true && killTest.exit_code === 124 && killTest.wall_ms < 5000, `exit=${killTest.exit_code} wall=${killTest.wall_ms}`);

  // 9. Schema builder with null honesty
  const doc = buildResultsDocument({
    runId: 'selftest',
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    setup: { adapter: 'ollama', model: 'mock', endpoint: 'http://127.0.0.1:11434', node_version: process.version, platform: process.platform },
    rows: tasks.map(t => ({
      task_id: t.id,
      category: t.category,
      passed: true,
      checker_type: t.checker.type,
      checker_detail: 'ok',
      wall_ms: 10,
      exit_code: 0,
      timed_out: false,
      tokens: { fresh_in: 50, cached_in: null, out: 20, thinking: null },
      usage_source: 'ollama_api',
      error: null,
    })),
  });
  ok('schema_summary', doc.summary.total === 10 && doc.summary.passed === 10 && doc.summary.cached_in_total === null && doc.summary.thinking_total === null);

  console.log(`SELFTEST PASS: ${checks.length}/${checks.length} checks ok (10 tasks + 5 adapters + multiline round-trip + null honesty verified, zero model calls).`);
  return 0;
}

function parseCli(argv) {
  const opts = {
    selftest: false,
    adapter: 'ollama',
    model: '',
    effort: '',
    endpoint: 'http://127.0.0.1:11434',
    tasks: DEFAULT_TASKS_DIR,
    out: '',
    runId: 'run-001',
    timeout: 90,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--selftest') opts.selftest = true;
    else if (a === '--adapter') opts.adapter = argv[++i];
    else if (a === '--model') opts.model = argv[++i];
    else if (a === '--effort') opts.effort = argv[++i];
    else if (a === '--endpoint') opts.endpoint = argv[++i];
    else if (a === '--tasks') opts.tasks = path.resolve(argv[++i]);
    else if (a === '--out') opts.out = path.resolve(argv[++i]);
    else if (a === '--run-id') opts.runId = argv[++i];
    else if (a === '--timeout') opts.timeout = Number(argv[++i]);
    else throw new Error(`Unknown argument: ${a}`);
  }
  return opts;
}

async function runAdapterTask(opts, task) {
  switch (opts.adapter) {
    case 'ollama':
      return runOllamaTask({ model: opts.model, endpoint: opts.endpoint, prompt: task.prompt, timeoutSec: opts.timeout });
    case 'opencode':
      return runOpenCodeTask({ model: opts.model, prompt: task.prompt, timeoutSec: opts.timeout });
    case 'codex':
      return runCodexTask({ model: opts.model, effort: opts.effort || 'low', prompt: task.prompt, timeoutSec: opts.timeout });
    case 'claude':
      return runClaudeTask({ model: opts.model, effort: opts.effort || 'low', prompt: task.prompt, timeoutSec: opts.timeout });
    case 'agy':
      return runAgyTask({ model: opts.model, effort: opts.effort || 'medium', prompt: task.prompt, timeoutSec: opts.timeout });
    default:
      throw new Error(`Unsupported adapter: ${opts.adapter}`);
  }
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
  if (opts.selftest) {
    process.exitCode = await runSelftest(opts.tasks);
    return;
  }
  assertAllowedAdapter(opts.adapter);
  if (!opts.model) throw new Error('--model is required');
  if (!opts.out) throw new Error('--out <dir> is required');
  if (opts.adapter === 'opencode') assertOpenCodeFreeModel(opts.model);
  if (opts.adapter === 'ollama') assertLoopbackUrl(opts.endpoint);

  let quotaBefore = null;
  let quotaSource = null;
  if (['codex', 'claude', 'agy'].includes(opts.adapter)) {
    const snap = await readLiveQuotaSnapshot();
    quotaSource = snap.source;
    const guard = assertQuotaFloor(opts.adapter, snap);
    quotaBefore = guard.quota;
  }

  const tasks = loadTasks(opts.tasks);
  fs.mkdirSync(opts.out, { recursive: true });
  const logPath = path.join(opts.out, 'run.log');
  const resultsPath = path.join(opts.out, 'results.json');
  const logLines = [];
  const log = line => {
    const entry = `[${new Date().toISOString()}] ${line}`;
    logLines.push(entry);
  };

  const startedAt = new Date().toISOString();
  log(`START run_id=${opts.runId} adapter=${opts.adapter} model=${opts.model} effort=${opts.effort || 'default'} tasks=${tasks.length} timeout=${opts.timeout}s`);
  const rows = [];

  for (const task of tasks) {
    log(`TASK ${task.id} start (est_in=${task._est_input_tokens})`);
    const res = await runAdapterTask(opts, task);

    const check = res.error
      ? { passed: false, detail: `adapter error: ${res.error}` }
      : runDeterministicChecker(task, res.output);

    log(`TASK ${task.id} passed=${check.passed} wall_ms=${res.wall_ms} fresh_in=${res.tokens.fresh_in} cached_in=${res.tokens.cached_in} out=${res.tokens.out} thinking=${res.tokens.thinking} detail=${check.detail}`);
    log(`TASK ${task.id} raw_output=${JSON.stringify(res.output)}`);

    rows.push({
      task_id: task.id,
      category: task.category,
      passed: check.passed,
      checker_type: task.checker.type,
      checker_detail: check.detail,
      wall_ms: res.wall_ms,
      exit_code: res.exit_code,
      timed_out: res.timed_out,
      tokens: res.tokens,
      usage_source: res.usage_source,
      error: res.error,
    });
  }

  let quotaAfter = null;
  if (['codex', 'claude', 'agy'].includes(opts.adapter)) {
    const snapAfter = await readLiveQuotaSnapshot();
    quotaAfter = summarizeAgentQuota(snapAfter, opts.adapter);
    if (opts.adapter === 'claude' && quotaAfter && !quotaAfter.fresh) {
      quotaAfter.remaining_pct_5h = null;
      quotaAfter.remaining_pct_7d = null;
    }
  }

  const finishedAt = new Date().toISOString();
  const doc = buildResultsDocument({
    runId: opts.runId,
    startedAt,
    finishedAt,
    setup: {
      adapter: opts.adapter,
      model: opts.model,
      effort: opts.effort || null,
      endpoint: opts.adapter === 'ollama' ? assertLoopbackUrl(opts.endpoint) : null,
      quota_source: quotaSource,
      quota_before: quotaBefore,
      quota_after: quotaAfter,
      node_version: process.version,
      platform: process.platform,
    },
    rows,
  });

  log(`FINISH passed=${doc.summary.passed}/${doc.summary.total} total_wall_ms=${doc.summary.total_wall_ms} fresh_in=${doc.summary.fresh_in_total} out=${doc.summary.out_total}`);
  fs.writeFileSync(logPath, logLines.join('\n') + '\n', 'utf8');
  fs.writeFileSync(resultsPath, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  console.log(`RUN COMPLETE: ${doc.summary.passed}/${doc.summary.total} passed | wall=${doc.summary.total_wall_ms}ms | out=${resultsPath}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  main().catch(err => {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  });
}
