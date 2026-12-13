#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_RUNS_DIR = path.resolve(__dirname, '..', 'runs');
const DEFAULT_TASKS_DIR = path.join(__dirname, 'tasks');

let validatorMod = null;
const validatorPath = path.join(__dirname, 'validate-submission.mjs');
if (fs.existsSync(validatorPath)) {
  try {
    validatorMod = await import('./validate-submission.mjs');
  } catch {}
}

export function loadRuns(runsDir = DEFAULT_RUNS_DIR, { submissionsDir, tasksDir = DEFAULT_TASKS_DIR } = {}) {
  const results = [];
  const localSignatures = new Set();

  if (fs.existsSync(runsDir)) {
    const entries = fs.readdirSync(runsDir, { withFileTypes: true })
      .filter(e => e.isDirectory() && /^run-/i.test(e.name))
      .map(e => e.name)
      .sort();
    for (const name of entries) {
      const file = path.join(runsDir, name, 'results.json');
      if (!fs.existsSync(file)) continue;
      try {
        const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
        const sig = `${doc.run_id || name}|${doc.setup?.adapter || ''}|${doc.setup?.model || ''}|${doc.setup?.effort ?? ''}`;
        localSignatures.add(sig);
        results.push({ file, doc });
      } catch {}
    }
  }

  // Include validated community/shipped submissions; fail closed if validator/task-pack is unavailable, and include effort in dedupe key.
  const subDir = submissionsDir ?? path.resolve(runsDir, '..', 'submissions');
  if (fs.existsSync(subDir)) {
    const packInfo = (validatorMod && fs.existsSync(tasksDir)) ? validatorMod.computeTaskPackInfo(tasksDir) : null;
    if (validatorMod && packInfo) {
      const files = fs.readdirSync(subDir).filter(f => f.endsWith('.json')).sort();
      for (const name of files) {
        const file = path.join(subDir, name);
        try {
          const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
          const check = validatorMod.validateSubmissionObject(doc, packInfo);
          if (!check.ok) continue;
          const sig = `${doc.run_id || name.replace(/\.json$/i, '')}|${doc.setup?.adapter || ''}|${doc.setup?.model || ''}|${doc.setup?.effort ?? ''}`;
          if (localSignatures.has(sig)) continue;
          results.push({ file: `submissions/${name}`, doc });
        } catch {}
      }
    }
  }
  return results;
}

export function loadBlockedRuns(runsDir = DEFAULT_RUNS_DIR) {
  if (!fs.existsSync(runsDir)) return [];
  const entries = fs.readdirSync(runsDir, { withFileTypes: true })
    .filter(e => e.isDirectory() && /^run-/i.test(e.name))
    .map(e => e.name)
    .sort();
  const blocked = [];
  for (const name of entries) {
    const resFile = path.join(runsDir, name, 'results.json');
    const blkFile = path.join(runsDir, name, 'BLOCKED-QUOTA.md');
    if (!fs.existsSync(resFile) && fs.existsSync(blkFile)) {
      const firstLine = fs.readFileSync(blkFile, 'utf8').split(/\r?\n/).find(Boolean) || name;
      blocked.push({ run_id: name, reason: firstLine.replace(/^#\s*/, '').trim(), note_file: blkFile });
    }
  }
  return blocked;
}

export function buildComparison(runDocs, blockedRuns = []) {
  const setups = runDocs.map(({ file, doc }) => {
    const s = doc.summary || {};
    const setup = doc.setup || {};
    const tasks = Array.isArray(doc.tasks) ? doc.tasks : [];
    const failedTasks = tasks.filter(t => !t.passed).map(t => ({
      task_id: t.task_id,
      detail: t.checker_detail || t.error || 'failed',
    }));
    const errorCount = tasks.filter(t => Boolean(t.error)).length;
    const status = tasks.length !== 10 ? 'incomplete' : (errorCount === 10 ? 'blocked' : (errorCount > 0 ? 'partial_error' : 'complete'));
    return {
      run_id: doc.run_id || path.basename(path.dirname(file)),
      adapter: setup.adapter ?? null,
      model: setup.model ?? null,
      effort: setup.effort ?? null,
      status,
      passed: s.passed ?? 0,
      total: s.total ?? tasks.length,
      pass_rate: s.pass_rate ?? 0,
      pass_pct: Math.round((s.pass_rate ?? 0) * 1000) / 10,
      median_wall_ms: s.median_wall_ms ?? null,
      total_wall_ms: s.total_wall_ms ?? null,
      fresh_in_total: s.fresh_in_total ?? null,
      cached_in_total: s.cached_in_total ?? null,
      out_total: s.out_total ?? null,
      thinking_total: s.thinking_total ?? null,
      tokens_per_pass: s.tokens_per_pass ?? null,
      error_count: errorCount,
      failed_tasks: failedTasks,
      quota_before: setup.quota_before ?? null,
      quota_after: setup.quota_after ?? null,
      started_at: doc.started_at ?? null,
      finished_at: doc.finished_at ?? null,
      source_file: String(file).replace(/\\/g, '/'),
    };
  });

  setups.sort((a, b) => {
    if (b.pass_rate !== a.pass_rate) return b.pass_rate - a.pass_rate;
    const ta = a.tokens_per_pass ?? Number.POSITIVE_INFINITY;
    const tb = b.tokens_per_pass ?? Number.POSITIVE_INFINITY;
    if (ta !== tb) return ta - tb;
    return (a.median_wall_ms ?? Number.POSITIVE_INFINITY) - (b.median_wall_ms ?? Number.POSITIVE_INFINITY);
  });

  const taskIds = [...new Set(runDocs.flatMap(({ doc }) => (doc.tasks || []).map(t => t.task_id)))].sort();
  const task_matrix = taskIds.map(tid => {
    const row = { task_id: tid, results: {} };
    for (const { file, doc } of runDocs) {
      const t = (doc.tasks || []).find(x => x.task_id === tid);
      const colKey = row.results[doc.run_id] === undefined ? doc.run_id : `${doc.run_id}:${path.basename(file)}`;
      row.results[colKey] = t ? Boolean(t.passed) : null;
    }
    return row;
  });

  return {
    schema_version: 'open-bench.comparison.v0.1',
    generated_at: new Date().toISOString(),
    runs_count: setups.length,
    setups,
    blocked_runs: blockedRuns,
    task_matrix,
  };
}

const fmt = v => (v === null || v === undefined ? 'null' : String(v));
const fmtSec = ms => (ms === null || ms === undefined ? 'null' : `${(ms / 1000).toFixed(2)}s`);

export function renderComparisonMarkdown(comp) {
  const lines = [
    '# Open-Bench-2027 Phase 2 Comparison',
    '',
    `Generated: \`${comp.generated_at}\` | Runs compared: **${comp.runs_count}** | Unknown telemetry = \`null\`.`,
    '',
    '## Summary Table',
    '',
    '| Run | Adapter | Model | Pass | Median Wall | Total Wall | Fresh In | Cached In | Out | Thinking | Tok/Pass | Status |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const s of comp.setups) {
    const modelLabel = s.effort ? `${s.model} (${s.effort})` : String(s.model ?? 'null');
    lines.push(
      `| ${s.run_id} | ${fmt(s.adapter)} | \`${modelLabel}\` | **${s.passed}/${s.total}** (${s.pass_pct}%) | ${fmtSec(s.median_wall_ms)} | ${fmtSec(s.total_wall_ms)} | ${fmt(s.fresh_in_total)} | ${fmt(s.cached_in_total)} | ${fmt(s.out_total)} | ${fmt(s.thinking_total)} | ${fmt(s.tokens_per_pass)} | ${s.status} |`,
    );
  }
  lines.push('', '## Failed Tasks by Run', '');
  for (const s of comp.setups) {
    if (!s.failed_tasks.length) {
      lines.push(`- **${s.run_id}** (\`${s.adapter}/${s.model}\`): none (10/10 passed).`);
    } else {
      const list = s.failed_tasks.map(f => `\`${f.task_id}\` (${f.detail})`).join(', ');
      lines.push(`- **${s.run_id}** (\`${s.adapter}/${s.model}\`): ${list}`);
    }
  }
  if (Array.isArray(comp.blocked_runs) && comp.blocked_runs.length) {
    lines.push('', '## Quota-Blocked Runs (Not Fabricated)', '');
    for (const b of comp.blocked_runs) {
      lines.push(`- **${b.run_id}**: ${b.reason} (\`${path.basename(b.note_file)}\`)`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

export function writeComparison(runsDir = DEFAULT_RUNS_DIR, { submissionsDir, tasksDir = DEFAULT_TASKS_DIR } = {}) {
  const docs = loadRuns(runsDir, { submissionsDir, tasksDir });
  const blocked = loadBlockedRuns(runsDir);
  const jsonPath = path.join(runsDir, 'COMPARISON.json');
  const mdPath = path.join(runsDir, 'COMPARISON.md');

  // Guard: never overwrite an existing non-empty COMPARISON.json with an empty rebuild.
  if (docs.length === 0 && fs.existsSync(jsonPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      if (Array.isArray(existing.setups) && existing.setups.length > 0) {
        return { comp: existing, jsonPath, mdPath, preserved: true };
      }
    } catch {}
  }

  const comp = buildComparison(docs, blocked);
  fs.mkdirSync(runsDir, { recursive: true });
  fs.writeFileSync(jsonPath, JSON.stringify(comp, null, 2) + '\n', 'utf8');
  fs.writeFileSync(mdPath, renderComparisonMarkdown(comp), 'utf8');
  return { comp, jsonPath, mdPath, preserved: false };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--selftest')) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'open-bench-cmp-'));
    try {
      const runsDir = path.join(tmp, 'runs');
      const subsDir = path.join(tmp, 'submissions');
      fs.mkdirSync(path.join(runsDir, 'run-001'), { recursive: true });
      fs.mkdirSync(subsDir, { recursive: true });
      const pack = validatorMod ? validatorMod.computeTaskPackInfo(DEFAULT_TASKS_DIR) : { sha256: 'mock', taskIds: Array.from({ length: 10 }, (_, i) => `t${i + 1}`) };
      const makeValidSub = (runId, model, passed, effort = null) => {
        const tasks = pack.taskIds.map((id, i) => ({
          task_id: id,
          passed: i < passed,
          wall_ms: 1500,
          exit_code: 0,
          timed_out: false,
          tokens: { fresh_in: 100, cached_in: null, out: 60, thinking: null },
          error: null,
        }));
        const summary = validatorMod
          ? validatorMod.recomputeSummary(tasks)
          : { total: 10, passed, failed: 10 - passed, pass_rate: passed / 10, median_wall_ms: 1500, total_wall_ms: 15000, fresh_in_total: 1000, cached_in_total: null, out_total: 600, thinking_total: null, tokens_per_pass: 200 };
        return {
          schema_version: 'open-bench.v0.2',
          run_id: runId,
          task_pack_sha256: pack.sha256,
          verification_tier: 'public-verified',
          setup: { adapter: 'ollama', model, effort, platform: 'win32', node_version: 'v24.19.0' },
          summary,
          tasks,
        };
      };
      // 1. Local run-001 (modelA, effort=low) deduplicates matching submission (run-001, modelA, effort=low)
      fs.writeFileSync(path.join(runsDir, 'run-001', 'results.json'), JSON.stringify(makeValidSub('run-001', 'modelA', 8, 'low')), 'utf8');
      fs.writeFileSync(path.join(subsDir, 'sub-dup.json'), JSON.stringify(makeValidSub('run-001', 'modelA', 6, 'low')), 'utf8');
      // 2. Distinct effort (modelA, effort=high) with same run_id MUST be retained
      fs.writeFileSync(path.join(subsDir, 'sub-effort.json'), JSON.stringify(makeValidSub('run-001', 'modelA', 9, 'high')), 'utf8');
      // 3. Distinct model (modelB) sharing run_id='run-001' MUST be retained
      fs.writeFileSync(path.join(subsDir, 'sub-distinct.json'), JSON.stringify(makeValidSub('run-001', 'modelB', 7, null)), 'utf8');
      // 4. Tampered submission (wrong hash) MUST be rejected by validator
      const tampered = makeValidSub('run-999', 'evil', 10, null);
      tampered.task_pack_sha256 = '0000';
      fs.writeFileSync(path.join(subsDir, 'sub-tampered.json'), JSON.stringify(tampered), 'utf8');

      const { comp, mdPath } = writeComparison(runsDir, { submissionsDir: subsDir });
      const md = fs.readFileSync(mdPath, 'utf8');
      if (comp.runs_count !== 3 || comp.setups[0].passed !== 9 || comp.setups[0].effort !== 'high' || comp.setups[0].cached_in_total !== null || md.includes('\u2014')) {
        throw new Error(`compare.mjs selftest failed (runs=${comp.runs_count})`);
      }
      // 5. Fail-closed when tasksDir is missing: submissions MUST NOT be loaded unvalidated
      const missingTasksLoaded = loadRuns(path.join(tmp, 'empty-runs'), { submissionsDir: subsDir, tasksDir: path.join(tmp, 'missing-tasks') });
      if (missingTasksLoaded.length !== 0) {
        throw new Error(`compare.mjs fail-closed missing tasksDir failed (loaded=${missingTasksLoaded.length})`);
      }
      // 6. No-clobber guard
      fs.rmSync(path.join(runsDir, 'run-001'), { recursive: true, force: true });
      fs.rmSync(subsDir, { recursive: true, force: true });
      const second = writeComparison(runsDir, { submissionsDir: subsDir });
      if (!second.preserved || second.comp.runs_count !== 3) {
        throw new Error('compare.mjs no-clobber guard failed');
      }
      console.log('COMPARE SELFTEST PASS: fail-closed validation, effort/model preservation, deduplication, no-clobber, null honesty & zero em-dash verified.');
    } finally {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    }
    return;
  }
  const idx = args.indexOf('--runs');
  const runsDir = idx >= 0 && args[idx + 1] ? path.resolve(args[idx + 1]) : DEFAULT_RUNS_DIR;
  const { comp, jsonPath, mdPath, preserved } = writeComparison(runsDir);
  console.log(`COMPARISON ${preserved ? 'PRESERVED' : 'WRITTEN'}: ${comp.runs_count} runs -> ${jsonPath} & ${mdPath}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) main();
