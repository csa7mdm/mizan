#!/usr/bin/env node
/**
 * Self-test for ~/.mizan/action-guard.mjs on an isolated temporary SQLite WAL DB.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GUARD = path.join(__dirname, 'action-guard.mjs');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mizan-guard-test-'));
const dbPath = path.join(tmpDir, 'test-ledger.db');

function run(...args) {
  const r = spawnSync(process.execPath, [GUARD, ...args, '--db', dbPath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}

try {
  // 1. HARD_BLOCK domain (email): first claim succeeds, second returns exit 2
  const r1 = run('claim', '--domain', 'email', '--target', 'support@mercor.com', '--action', 'followup', '--window', '2026-W50', '--agent', 'agy');
  assert.equal(r1.code, 0, r1.err);
  const j1 = JSON.parse(r1.out);
  assert.equal(j1.decision, 'CLAIMED');

  const r2 = run('claim', '--domain', 'email', '--target', 'support@mercor.com', '--action', 'followup', '--window', '2026-W50', '--agent', 'claude');
  assert.equal(r2.code, 2, 'Expected HARD_BLOCK exit 2');
  const j2 = JSON.parse(r2.out);
  assert.equal(j2.decision, 'HARD_BLOCK');
  assert.equal(j2.prior.agent, 'agy');

  // 2. Time-window separation allows next week
  const r3 = run('claim', '--domain', 'email', '--target', 'support@mercor.com', '--action', 'followup', '--window', '2026-W51', '--agent', 'claude');
  assert.equal(r3.code, 0);

  // 3. --force overrides HARD_BLOCK
  const r4 = run('claim', '--domain', 'email', '--target', 'support@mercor.com', '--action', 'followup', '--window', '2026-W50', '--agent', 'codex', '--force');
  assert.equal(r4.code, 0);
  assert.equal(JSON.parse(r4.out).decision, 'FORCED_RECLAIM');

  // 4. FAILED allows automatic retry without --force
  const rFail = run('fail', '--key', j1.action_key, '--evidence', 'network timeout');
  assert.equal(rFail.code, 0);
  const rRetry = run('claim', '--domain', 'email', '--target', 'support@mercor.com', '--action', 'followup', '--window', '2026-W50', '--agent', 'agy');
  assert.equal(rRetry.code, 0);
  assert.equal(JSON.parse(rRetry.out).decision, 'RECLAIMED');

  // 5. ADVISORY_WARN domain (code): second claim returns exit 0 with ADVISORY_WARN
  const c1 = run('claim', '--domain', 'code', '--target', 'csa7mdm/mizan', '--action', 'refactor-cli', '--agent', 'claude');
  assert.equal(c1.code, 0);
  const c2 = run('claim', '--domain', 'code', '--target', 'csa7mdm/mizan', '--action', 'refactor-cli', '--agent', 'codex');
  assert.equal(c2.code, 0);
  assert.equal(JSON.parse(c2.out).decision, 'ADVISORY_WARN');

  // 6. BYPASS domain (read): returns exit 0 and BYPASS
  const b1 = run('claim', '--domain', 'read', '--target', 'csa7mdm/mizan', '--action', 'inspect');
  assert.equal(b1.code, 0);
  assert.equal(JSON.parse(b1.out).decision, 'BYPASS');

  // 7. FTS5 Radar finds mercor across sessions
  const rad = run('radar', 'mercor');
  assert.equal(rad.code, 0);
  assert.ok(JSON.parse(rad.out).hits >= 1, 'Expected FTS5 radar hit for mercor');

  console.log('SELFTEST PASS: 7/7 checks green (HARD_BLOCK, time-bucket, --force, FAILED retry, ADVISORY_WARN, BYPASS, FTS5 radar)');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
