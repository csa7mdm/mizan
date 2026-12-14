#!/usr/bin/env node
/**
 * Mizan Cross-Agent / Cross-Session Idempotency & Action-Hash Gate
 * Zero dependencies (Node 24 built-in node:sqlite, node:crypto).
 * 3-Tier Policy: HARD_BLOCK (exit 2) | ADVISORY_WARN (exit 0) | BYPASS (exit 0).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_DB = process.env.MIZAN_ACTION_LEDGER_DB
  || path.join(os.homedir(), '.mizan', 'action-ledger.db');

const DOMAIN_DEFAULT_POLICY = {
  email: 'HARD_BLOCK',
  social: 'HARD_BLOCK',
  form: 'HARD_BLOCK',
  pr: 'HARD_BLOCK',
  payment: 'HARD_BLOCK',
  publish: 'HARD_BLOCK',
  code: 'ADVISORY_WARN',
  task: 'ADVISORY_WARN',
  draft: 'ADVISORY_WARN',
  ci: 'ADVISORY_WARN',
  sync: 'ADVISORY_WARN',
  index: 'ADVISORY_WARN',
  read: 'BYPASS',
  search: 'BYPASS',
  audit: 'BYPASS',
};

function norm(v) {
  let s = String(v ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  while (s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

export function computeActionKey({ domain, target, action, window = '' }) {
  const canonical = [norm(domain), norm(target), norm(action), norm(window)].join('|');
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function resolvePolicy(domain, explicitPolicy) {
  if (explicitPolicy) {
    const p = explicitPolicy.toUpperCase();
    if (p === 'HARD' || p === 'HARD_BLOCK') return 'HARD_BLOCK';
    if (p === 'WARN' || p === 'ADVISORY_WARN') return 'ADVISORY_WARN';
    if (p === 'BYPASS' || p === 'NONE') return 'BYPASS';
  }
  return DOMAIN_DEFAULT_POLICY[norm(domain)] || 'ADVISORY_WARN';
}

export function openLedger(dbPath = DEFAULT_DB) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action_key TEXT UNIQUE NOT NULL,
      domain TEXT NOT NULL,
      target TEXT NOT NULL,
      action TEXT NOT NULL,
      time_window TEXT NOT NULL DEFAULT '',
      policy TEXT NOT NULL,
      status TEXT NOT NULL,
      agent TEXT NOT NULL DEFAULT 'unknown',
      session_id TEXT NOT NULL DEFAULT '',
      evidence TEXT NOT NULL DEFAULT '',
      attempts INTEGER NOT NULL DEFAULT 1,
      forced INTEGER NOT NULL DEFAULT 0,
      lease_expires_at INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS actions_fts USING fts5(
      domain, target, action, evidence,
      content='actions', content_rowid='id', tokenize='unicode61'
    );

    CREATE TRIGGER IF NOT EXISTS actions_ai AFTER INSERT ON actions BEGIN
      INSERT INTO actions_fts(rowid, domain, target, action, evidence)
      VALUES (new.id, new.domain, new.target, new.action, new.evidence);
    END;

    CREATE TRIGGER IF NOT EXISTS actions_au AFTER UPDATE ON actions BEGIN
      INSERT INTO actions_fts(actions_fts, rowid, domain, target, action, evidence)
      VALUES ('delete', old.id, old.domain, old.target, old.action, old.evidence);
      INSERT INTO actions_fts(rowid, domain, target, action, evidence)
      VALUES (new.id, new.domain, new.target, new.action, new.evidence);
    END;
  `);
  return db;
}

function nowIso() {
  return new Date().toISOString();
}

function nowEpochSec() {
  return Math.floor(Date.now() / 1000);
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const key = tok.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i += 1;
      }
    } else {
      args._.push(tok);
    }
  }
  return args;
}

function expireStaleClaim(db, row) {
  if (row && row.status === 'CLAIMED' && row.lease_expires_at && row.lease_expires_at <= nowEpochSec()) {
    db.prepare(`UPDATE actions SET status = 'EXPIRED', updated_at = ? WHERE action_key = ?`)
      .run(nowIso(), row.action_key);
    return { ...row, status: 'EXPIRED' };
  }
  return row;
}

function getKeyFromArgs(args) {
  if (args.key) return String(args.key);
  if (args.domain && args.target && args.action) {
    return computeActionKey({
      domain: args.domain,
      target: args.target,
      action: args.action,
      window: args.window || '',
    });
  }
  return null;
}

function runCli() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (!cmd) {
    console.error('Usage: action-guard.mjs <claim|stage|complete|fail|check|radar|list> [options]');
    process.exit(1);
  }

  const dbPath = args.db || DEFAULT_DB;
  const db = openLedger(dbPath);

  try {
    if (cmd === 'claim') {
      const domain = args.domain;
      const target = args.target;
      const action = args.action;
      const timeWindow = args.window || '';
      if (!domain || !target || !action) {
        console.error(JSON.stringify({ ok: false, error: 'Missing --domain, --target, or --action' }));
        process.exit(1);
      }

      const policy = resolvePolicy(domain, args.policy);
      const actionKey = computeActionKey({ domain, target, action, window: timeWindow });

      if (policy === 'BYPASS') {
        console.log(JSON.stringify({ ok: true, policy, decision: 'BYPASS', action_key: actionKey }));
        process.exit(0);
      }

      const agent = args.agent || process.env.MIZAN_AGENT || 'unknown';
      const sessionId = args.session || process.env.MIZAN_SESSION_ID || '';
      const evidence = args.evidence || '';
      const ttl = Number(args.ttl ?? 1800);
      const leaseExp = nowEpochSec() + (Number.isFinite(ttl) && ttl > 0 ? ttl : 1800);
      const force = Boolean(args.force);
      const ts = nowIso();

      const insertStmt = db.prepare(`
        INSERT OR IGNORE INTO actions
          (action_key, domain, target, action, time_window, policy, status, agent, session_id, evidence, attempts, forced, lease_expires_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'CLAIMED', ?, ?, ?, 1, 0, ?, ?, ?)
      `);
      const res = insertStmt.run(actionKey, norm(domain), target, action, timeWindow, policy, agent, sessionId, evidence, leaseExp, ts, ts);

      if (res.changes === 1) {
        console.log(JSON.stringify({
          ok: true,
          decision: 'CLAIMED',
          policy,
          action_key: actionKey,
          lease_expires_at: leaseExp,
        }));
        process.exit(0);
      }

      let existing = db.prepare(`SELECT * FROM actions WHERE action_key = ?`).get(actionKey);
      existing = expireStaleClaim(db, existing);

      if (existing.status === 'FAILED' || existing.status === 'EXPIRED' || force) {
        db.prepare(`
          UPDATE actions
          SET status = 'CLAIMED', agent = ?, session_id = ?, evidence = CASE WHEN ? != '' THEN ? ELSE evidence END,
              attempts = attempts + 1, forced = CASE WHEN ? THEN 1 ELSE forced END,
              lease_expires_at = ?, updated_at = ?
          WHERE action_key = ?
        `).run(agent, sessionId, evidence, evidence, force ? 1 : 0, leaseExp, ts, actionKey);

        console.log(JSON.stringify({
          ok: true,
          decision: force ? 'FORCED_RECLAIM' : 'RECLAIMED',
          prior_status: existing.status,
          policy,
          action_key: actionKey,
          attempts: existing.attempts + 1,
        }));
        process.exit(0);
      }

      if (policy === 'ADVISORY_WARN') {
        db.prepare(`
          UPDATE actions
          SET attempts = attempts + 1, updated_at = ?
          WHERE action_key = ?
        `).run(ts, actionKey);
        console.log(JSON.stringify({
          ok: true,
          decision: 'ADVISORY_WARN',
          policy,
          action_key: actionKey,
          prior: {
            status: existing.status,
            agent: existing.agent,
            updated_at: existing.updated_at,
            evidence: existing.evidence,
          },
        }));
        process.exit(0);
      }

      // HARD_BLOCK
      console.log(JSON.stringify({
        ok: false,
        decision: 'HARD_BLOCK',
        policy,
        action_key: actionKey,
        prior: {
          status: existing.status,
          agent: existing.agent,
          session_id: existing.session_id,
          updated_at: existing.updated_at,
          evidence: existing.evidence,
        },
      }));
      process.exit(2);
    }

    if (cmd === 'stage' || cmd === 'complete' || cmd === 'fail') {
      const actionKey = getKeyFromArgs(args);
      if (!actionKey) {
        console.error(JSON.stringify({ ok: false, error: 'Provide --key or (--domain, --target, --action)' }));
        process.exit(1);
      }
      const nextStatus = cmd === 'stage' ? 'STAGED' : cmd === 'complete' ? 'EXECUTED' : 'FAILED';
      const ts = nowIso();
      const evidence = args.evidence ?? '';
      const info = db.prepare(`
        UPDATE actions
        SET status = ?,
            evidence = CASE WHEN ? != '' THEN ? ELSE evidence END,
            lease_expires_at = NULL,
            updated_at = ?
        WHERE action_key = ?
      `).run(nextStatus, evidence, evidence, ts, actionKey);
      if (info.changes === 0) {
        console.error(JSON.stringify({ ok: false, error: 'action_key not found', action_key: actionKey }));
        process.exit(1);
      }
      console.log(JSON.stringify({ ok: true, status: nextStatus, action_key: actionKey }));
      process.exit(0);
    }

    if (cmd === 'check') {
      const actionKey = getKeyFromArgs(args);
      if (!actionKey) {
        console.error(JSON.stringify({ ok: false, error: 'Provide --key or (--domain, --target, --action)' }));
        process.exit(1);
      }
      let row = db.prepare(`SELECT * FROM actions WHERE action_key = ?`).get(actionKey);
      row = expireStaleClaim(db, row);
      console.log(JSON.stringify({ ok: true, found: Boolean(row), action_key: actionKey, record: row || null }));
      process.exit(0);
    }

    if (cmd === 'radar') {
      const query = args._[1] || args.query;
      if (!query) {
        console.error(JSON.stringify({ ok: false, error: 'Missing query' }));
        process.exit(1);
      }
      const days = Number(args.days ?? 14);
      const limit = Number(args.limit ?? 10);
      const cutoff = new Date(Date.now() - days * 86400 * 1000).toISOString();
      const rows = db.prepare(`
        SELECT a.action_key, a.domain, a.target, a.action, a.status, a.policy, a.agent, a.updated_at, a.evidence
        FROM actions_fts
        JOIN actions a ON a.id = actions_fts.rowid
        WHERE actions_fts MATCH ? AND a.updated_at >= ?
        ORDER BY a.updated_at DESC
        LIMIT ?
      `).all(query, cutoff, limit);
      console.log(JSON.stringify({ ok: true, query, hits: rows.length, records: rows }));
      process.exit(0);
    }

    if (cmd === 'list') {
      const limit = Number(args.limit ?? 20);
      const rows = db.prepare(`
        SELECT action_key, domain, target, action, time_window, policy, status, agent, updated_at, evidence
        FROM actions
        ORDER BY updated_at DESC
        LIMIT ?
      `).all(limit);
      console.log(JSON.stringify({ ok: true, count: rows.length, records: rows }));
      process.exit(0);
    }

    console.error(JSON.stringify({ ok: false, error: `Unknown command: ${cmd}` }));
    process.exit(1);
  } finally {
    db.close();
  }
}

runCli();
