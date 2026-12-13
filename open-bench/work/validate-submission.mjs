#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_TASKS_DIR = path.join(__dirname, 'tasks');
const ALLOWED_SCHEMAS = new Set(['open-bench.v0.1', 'open-bench.v0.2']);
const ALLOWED_ADAPTERS = new Set(['ollama', 'opencode', 'codex', 'claude', 'agy']);
const ALLOWED_TIERS = new Set(['public-verified']);

const ROOT_KEYS = new Set(['schema_version', 'run_id', 'task_pack_sha256', 'verification_tier', 'started_at', 'finished_at', 'setup', 'summary', 'tasks']);
const SETUP_KEYS = new Set(['adapter', 'model', 'effort', 'endpoint', 'node_version', 'platform']);
const SUMMARY_KEYS = new Set(['total', 'passed', 'failed', 'pass_rate', 'total_wall_ms', 'median_wall_ms', 'fresh_in_total', 'cached_in_total', 'out_total', 'thinking_total', 'tokens_per_pass']);
const TASK_KEYS = new Set(['task_id', 'category', 'passed', 'checker_type', 'checker_detail', 'wall_ms', 'exit_code', 'timed_out', 'tokens', 'usage_source', 'error']);
const TOKEN_KEYS = new Set(['fresh_in', 'cached_in', 'out', 'thinking']);

const SECRET_OR_PII_PATTERNS = [
  /[A-Za-z]:(?:\\+|\/)/,
  /\/Users\/[^/"\s]+/,
  /\/home\/[^/"\s]+/,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/i,
];

export function computeTaskPackInfo(tasksDir = DEFAULT_TASKS_DIR) {
  const files = fs.readdirSync(tasksDir).filter(f => f.endsWith('.json')).sort();
  const hash = crypto.createHash('sha256');
  const taskIds = [];
  for (const file of files) {
    const raw = fs.readFileSync(path.join(tasksDir, file), 'utf8').replace(/\r\n/g, '\n');
    const obj = JSON.parse(raw);
    taskIds.push(obj.id);
    hash.update(file + '\n' + raw + '\n');
  }
  return { sha256: hash.digest('hex'), taskIds, count: files.length };
}

const isIntOrNull = v => v === null || (Number.isInteger(v) && v >= 0);

function checkAllowedKeys(obj, allowSet, label, errors) {
  for (const k of Object.keys(obj)) {
    if (!allowSet.has(k)) errors.push(`Unexpected extra field in ${label}: ${k}`);
  }
}

function sumNullable(values) {
  if (!values.length || values.some(v => v === null || v === undefined)) return null;
  return values.reduce((a, b) => a + b, 0);
}

function median(nums) {
  if (!nums.length) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export function recomputeSummary(tasks) {
  const total = tasks.length;
  const passed = tasks.filter(r => r.passed).length;
  const failed = total - passed;
  const total_wall_ms = tasks.reduce((a, r) => a + r.wall_ms, 0);
  const median_wall_ms = median(tasks.map(r => r.wall_ms));
  const fresh_in_total = sumNullable(tasks.map(r => r.tokens.fresh_in));
  const cached_in_total = sumNullable(tasks.map(r => r.tokens.cached_in));
  const out_total = sumNullable(tasks.map(r => r.tokens.out));
  const thinking_total = sumNullable(tasks.map(r => r.tokens.thinking));
  const tokens_per_pass = (passed > 0 && fresh_in_total !== null && out_total !== null)
    ? Math.round(((fresh_in_total + out_total) / passed) * 100) / 100
    : null;
  return {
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
  };
}

export function validateSubmissionObject(doc, packInfo) {
  const errors = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, errors: ['Submission root must be a JSON object'] };
  }
  checkAllowedKeys(doc, ROOT_KEYS, 'root', errors);

  if (!ALLOWED_SCHEMAS.has(doc.schema_version)) {
    errors.push(`Unsupported schema_version: ${doc.schema_version}`);
  }
  if (doc.task_pack_sha256 !== packInfo.sha256) {
    errors.push(`task_pack_sha256 mismatch (got ${doc.task_pack_sha256}, expected ${packInfo.sha256})`);
  }
  if (doc.verification_tier !== undefined && !ALLOWED_TIERS.has(doc.verification_tier)) {
    errors.push(`Disallowed verification_tier: ${doc.verification_tier} (community PRs must use 'public-verified')`);
  }
  if (!doc.setup || typeof doc.setup !== 'object' || Array.isArray(doc.setup)) {
    errors.push('setup must be an object');
  } else {
    checkAllowedKeys(doc.setup, SETUP_KEYS, 'setup', errors);
    if (!ALLOWED_ADAPTERS.has(doc.setup.adapter)) {
      errors.push(`Invalid setup.adapter: ${doc.setup.adapter}`);
    }
    if (!doc.setup.model || typeof doc.setup.model !== 'string') {
      errors.push('setup.model must be a non-empty string');
    }
  }
  if (!doc.summary || typeof doc.summary !== 'object' || Array.isArray(doc.summary)) {
    errors.push('summary must be an object');
  } else {
    checkAllowedKeys(doc.summary, SUMMARY_KEYS, 'summary', errors);
  }

  const tasks = Array.isArray(doc.tasks) ? doc.tasks : null;
  if (!tasks || tasks.length !== packInfo.count) {
    errors.push(`Expected ${packInfo.count} tasks, got ${tasks ? tasks.length : 0}`);
  } else {
    const gotIds = tasks.map(t => t?.task_id).sort();
    const expIds = [...packInfo.taskIds].sort();
    if (JSON.stringify(gotIds) !== JSON.stringify(expIds)) {
      errors.push('Task IDs do not match canonical public task pack');
    }
    let tasksValidForSummary = true;
    for (const t of tasks) {
      if (!t || typeof t !== 'object' || Array.isArray(t)) {
        errors.push('Task entry must be an object');
        tasksValidForSummary = false;
        continue;
      }
      checkAllowedKeys(t, TASK_KEYS, `task:${t.task_id}`, errors);
      if (typeof t.passed !== 'boolean') { errors.push(`Task ${t.task_id}: passed must be boolean`); tasksValidForSummary = false; }
      if (!Number.isInteger(t.wall_ms) || t.wall_ms < 0) { errors.push(`Task ${t.task_id}: wall_ms must be non-negative integer`); tasksValidForSummary = false; }
      if (t.timed_out !== undefined && typeof t.timed_out !== 'boolean') { errors.push(`Task ${t.task_id}: timed_out must be boolean`); }
      if (t.exit_code !== undefined && !Number.isInteger(t.exit_code)) { errors.push(`Task ${t.task_id}: exit_code must be integer`); }
      if (t.error !== undefined && t.error !== null && typeof t.error !== 'string') { errors.push(`Task ${t.task_id}: error must be string or null`); }
      if (t.passed === true) {
        if (t.timed_out === true) errors.push(`Task ${t.task_id}: contradictory state (passed=true with timed_out=true)`);
        if (t.exit_code !== undefined && t.exit_code !== 0) errors.push(`Task ${t.task_id}: contradictory state (passed=true with exit_code=${t.exit_code})`);
        if (t.error !== undefined && t.error !== null) errors.push(`Task ${t.task_id}: contradictory state (passed=true with non-null error)`);
      }
      const tok = t.tokens;
      if (!tok || typeof tok !== 'object' || Array.isArray(tok)) {
        errors.push(`Task ${t.task_id}: tokens must be an object`);
        tasksValidForSummary = false;
      } else {
        checkAllowedKeys(tok, TOKEN_KEYS, `task:${t.task_id}.tokens`, errors);
        for (const k of ['fresh_in', 'cached_in', 'out', 'thinking']) {
          if (!isIntOrNull(tok[k])) { errors.push(`Task ${t.task_id}: tokens.${k} must be non-negative int or null`); tasksValidForSummary = false; }
        }
      }
    }
    if (tasksValidForSummary && doc.summary && typeof doc.summary === 'object') {
      const expected = recomputeSummary(tasks);
      for (const [k, expVal] of Object.entries(expected)) {
        const gotVal = doc.summary[k];
        if (typeof gotVal === 'number' && gotVal < 0) {
          errors.push(`summary.${k} cannot be negative (${gotVal})`);
        } else if (gotVal !== expVal) {
          errors.push(`summary.${k} mismatch (got ${gotVal}, recomputed ${expVal})`);
        }
      }
    }
  }

  const serialized = JSON.stringify(doc);
  for (const re of SECRET_OR_PII_PATTERNS) {
    if (re.test(serialized)) {
      errors.push(`Redaction guard failed: matched forbidden path/email/secret pattern ${re}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

export function runSelftest(tasksDir = DEFAULT_TASKS_DIR) {
  const pack = computeTaskPackInfo(tasksDir);
  if (pack.count !== 10) throw new Error(`Expected 10 public tasks, got ${pack.count}`);

  const tasks = pack.taskIds.map(id => ({
    task_id: id,
    passed: true,
    wall_ms: 1000,
    tokens: { fresh_in: 100, cached_in: null, out: 50, thinking: null },
  }));
  const valid = {
    schema_version: 'open-bench.v0.2',
    run_id: 'selftest',
    task_pack_sha256: pack.sha256,
    verification_tier: 'public-verified',
    setup: { adapter: 'ollama', model: 'qwen2.5:7b', effort: null, platform: 'win32', node_version: 'v24.19.0' },
    summary: recomputeSummary(tasks),
    tasks,
  };
  const r1 = validateSubmissionObject(valid, pack);
  if (!r1.ok) throw new Error(`Valid submission failed: ${r1.errors.join('; ')}`);

  if (validateSubmissionObject({ ...valid, task_pack_sha256: '0000' }, pack).ok) throw new Error('Tampered hash accepted');
  if (validateSubmissionObject({ ...valid, verification_tier: 'holdout-verified' }, pack).ok) throw new Error('Self-asserted holdout-verified accepted');
  if (validateSubmissionObject({ ...valid, extra_field: 1 }, pack).ok) throw new Error('Extra root field accepted');
  if (validateSubmissionObject({ ...valid, summary: { ...valid.summary, median_wall_ms: -5 } }, pack).ok) throw new Error('Negative derived metric accepted');
  if (validateSubmissionObject({ ...valid, summary: { ...valid.summary, passed: 9 } }, pack).ok) throw new Error('Mismatched passed count accepted');
  if (validateSubmissionObject({ ...valid, setup: { ...valid.setup, model: 'D:\\secret\\model' } }, pack).ok) throw new Error('Drive path accepted');
  if (validateSubmissionObject({ ...valid, setup: { ...valid.setup, model: 'user@example.com' } }, pack).ok) throw new Error('Email address accepted');
  const badTimeout = { ...valid, tasks: tasks.map((t, i) => (i === 0 ? { ...t, timed_out: true } : t)) };
  if (validateSubmissionObject(badTimeout, pack).ok) throw new Error('Contradictory passed+timed_out accepted');
  const badExit = { ...valid, tasks: tasks.map((t, i) => (i === 0 ? { ...t, exit_code: 1 } : t)) };
  if (validateSubmissionObject(badExit, pack).ok) throw new Error('Contradictory passed+exit_code!=0 accepted');
  const badErr = { ...valid, tasks: tasks.map((t, i) => (i === 0 ? { ...t, error: 'timeout' } : t)) };
  if (validateSubmissionObject(badErr, pack).ok) throw new Error('Contradictory passed+error accepted');

  console.log(`VALIDATE-SUBMISSION SELFTEST PASS: 11/11 checks ok (pack sha256=${pack.sha256.slice(0, 12)}...).`);
  return 0;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--selftest')) {
    process.exitCode = runSelftest();
    return;
  }
  const pack = computeTaskPackInfo();
  if (args.includes('--hash-pack')) {
    console.log(JSON.stringify(pack, null, 2));
    return;
  }
  const files = args.filter(a => !a.startsWith('-'));
  if (!files.length) {
    const subsDir = path.resolve(__dirname, '..', 'submissions');
    if (fs.existsSync(subsDir)) {
      for (const f of fs.readdirSync(subsDir).filter(x => x.endsWith('.json')).sort()) {
        files.push(path.join(subsDir, f));
      }
    }
  }
  if (!files.length) {
    console.log('No submission JSON files to validate.');
    return;
  }
  let failed = 0;
  for (const f of files) {
    const doc = JSON.parse(fs.readFileSync(f, 'utf8'));
    const res = validateSubmissionObject(doc, pack);
    if (res.ok) {
      console.log(`PASS: ${path.basename(f)} (${doc.setup.adapter}/${doc.setup.model} | ${doc.summary.passed}/${doc.summary.total})`);
    } else {
      failed++;
      console.error(`FAIL: ${path.basename(f)}\n  - ${res.errors.join('\n  - ')}`);
    }
  }
  if (failed > 0) process.exit(1);
  console.log(`ALL SUBMISSIONS VALID: ${files.length}/${files.length} passed.`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) main();
