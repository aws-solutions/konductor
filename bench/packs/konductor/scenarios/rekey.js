#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The free rescore of saved runs on other answer keys (DEBT D-381): grades each saved run's workspace of one task with
// the task's own hidden `tests` check, once per key (a hidden dir of the batch), and prints both readings side by side.
// No model call; the saved run dirs are only read (the check copies the workspace into a scratch dir). Every score
// names its key, so readings on different keys are never pooled (the D-370 rule: a record names its key or bank).
//   node bench/packs/konductor/scenarios/rekey.js --batch t2 --task ID --keys KEY1,KEY2 [--json FILE] TEST_DIR...
// TEST_DIR is a test folder (e.g. /var/tmp/konductor-skillpr-436-final); its runs are found by result.json taskId.

const fs = require('node:fs');
const path = require('node:path');
const { evalCheck } = require('../../../runner/lib/check-matcher.js');

const PACK_DIR = __dirname;

/** The run dirs under `dir` whose result.json is a run of task `id` with a workspace, sorted. */
function savedRuns(dir, id) {
  const out = [];
  const walk = (d, depth) => {
    const rf = path.join(d, 'result.json');
    if (fs.existsSync(rf)) {
      const r = JSON.parse(fs.readFileSync(rf, 'utf8'));
      if (r.taskId === id && fs.existsSync(path.join(d, 'workspace'))) out.push({ dir: d, arm: r.armId, rep: r.replicate, recorded: r.hiddenTests ?? null });
      return;
    }
    if (depth > 8) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory() && e.name !== 'workspace' && e.name !== 'session') walk(path.join(d, e.name), depth + 1);
  };
  walk(dir, 0);
  return out.sort((a, b) => (a.dir < b.dir ? -1 : 1));
}

/**
 * Rescores the saved runs of task `id` in batch `batch` on each hidden dir in `keys`.
 * `testDirs` are test folders; `scratchDir` holds the check's scratch copies. Returns
 * [{ test, arm, rep, recorded, scores: { key: { passed, total } } }].
 */
function rekey({ batch, id, keys, testDirs, scratchDir, packDir = PACK_DIR }) {
  const task = JSON.parse(fs.readFileSync(path.join(packDir, batch, `${id}.json`), 'utf8'));
  const check = task.checks.find((c) => c.type === 'tests');
  if (!check) throw new Error(`${id}: no hidden tests check`);
  const pristineDir = path.join(packDir, batch, 'fixtures', task.fixture ?? id);
  const hiddenDirs = Object.fromEntries(keys.map((k) => [k, path.join(packDir, batch, 'hidden', k)]));
  for (const [k, d] of Object.entries(hiddenDirs)) if (!fs.existsSync(d)) throw new Error(`no hidden dir for key ${k}: ${d}`);
  const rows = [];
  for (const testDir of testDirs) {
    for (const run of savedRuns(testDir, id)) {
      const scores = {};
      for (const [k, hiddenDir] of Object.entries(hiddenDirs)) {
        const { tests } = evalCheck(path.join(run.dir, 'workspace'), check, { hiddenDir, pristineDir, scratchDir });
        scores[k] = { passed: tests.passed, total: tests.total };
      }
      rows.push({ test: path.basename(testDir).replace(/^konductor-/, ''), arm: run.arm, rep: run.rep, recorded: run.recorded, scores });
    }
  }
  return rows;
}

/** Mean hidden share per (test, arm) and key: [{ test, arm, runs, means: { key: share } }]. */
function armMeans(rows, keys) {
  const groups = new Map();
  for (const r of rows) {
    const k = `${r.test}\t${r.arm}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  return [...groups.entries()].map(([k, rs]) => {
    const [test, arm] = k.split('\t');
    const means = Object.fromEntries(keys.map((key) => [key, rs.reduce((s, r) => s + r.scores[key].passed / r.scores[key].total, 0) / rs.length]));
    return { test, arm, runs: rs.length, means };
  });
}

function main(argv) {
  const at = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
  const batch = at('--batch');
  const id = at('--task');
  const keys = (at('--keys') ?? '').split(',').filter(Boolean);
  const json = at('--json');
  const flagged = new Set(['--batch', '--task', '--keys', '--json'].flatMap((f) => [f, at(f)]));
  const testDirs = argv.filter((a) => !flagged.has(a));
  if (!batch || !id || keys.length === 0 || testDirs.length === 0) {
    console.error('usage: rekey.js --batch B --task ID --keys K1,K2 [--json FILE] TEST_DIR...');
    return 2;
  }
  const scratchDir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'kplant-rekey-'));
  try {
    const rows = rekey({ batch, id, keys, testDirs, scratchDir });
    const f = (s) => `${s.passed}/${s.total}`;
    console.log(`| test | arm | rep | recorded | ${keys.join(' | ')} |`);
    console.log(`|---|---|---|---|${keys.map(() => '---').join('|')}|`);
    for (const r of rows) console.log(`| ${r.test} | ${r.arm} | ${r.rep} | ${r.recorded ? f(r.recorded) : '-'} | ${keys.map((k) => f(r.scores[k])).join(' | ')} |`);
    console.log('');
    console.log(`| test | arm | runs | ${keys.map((k) => `mean on ${k}`).join(' | ')} |`);
    console.log(`|---|---|---|${keys.map(() => '---').join('|')}|`);
    for (const m of armMeans(rows, keys)) console.log(`| ${m.test} | ${m.arm} | ${m.runs} | ${keys.map((k) => m.means[k].toFixed(3)).join(' | ')} |`);
    if (json) fs.writeFileSync(json, `${JSON.stringify({ task: id, keys, rows, means: armMeans(rows, keys) }, null, 2)}\n`);
    return 0;
  } finally {
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { savedRuns, rekey, armMeans };
