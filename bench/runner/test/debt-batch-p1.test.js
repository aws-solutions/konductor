// SPDX-License-Identifier: Apache-2.0
'use strict';

// P1 of the signed debt batches: the reference runs D-141 judges (each task's fixture plus its reference solution, as one
// judgeable run) and the 2-file read probe of D-277 (one file over 2,000 lines). Free: builds run folders, no model call.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { loadRun } = require('../../report/load.js');
const R = require('../../ops/workspace/debt-batch/ref-runs.js');

const BENCH = path.join(__dirname, '..', '..');

test('the D-141 task list: the key-reconciled tasks whose references no judge has read yet (the three T3 ones were judged)', () => {
  assert.equal(R.D141_TASKS.length, 9);
  assert.ok(!R.D141_TASKS.some((t) => t.startsWith('t3-')));
  for (const t of R.D141_TASKS) assert.ok(fs.existsSync(path.join(BENCH, 'packs', 'konductor', 'scenarios', t.split('-')[0], 'solutions', t)), `${t} has a reference solution`);
});

test('refs: one judgeable reference run per task, the fixture plus the solution, loadable by the report reader', () => {
  const out = path.join(mkScratch('p1-refs-'), 'run');
  R.buildRefs(out, ['t7-release-gate', 't12-spec-rate-limits']);
  const run = loadRun(out);
  assert.deepEqual(run.runs.map((r) => [r.armId, r.taskId, r.replicate]).sort(), [['reference', 't12-spec-rate-limits', 1], ['reference', 't7-release-gate', 1]]);
  for (const r of run.runs) {
    assert.equal(r.result.status, 'success');
    assert.equal(r.result.credits, 0);
    assert.ok(fs.existsSync(path.join(r.dir, 'workspace')));
    assert.match(fs.readFileSync(path.join(r.dir, 'stream.jsonl'), 'utf8'), /runFinished/);
  }
  const sol = path.join(BENCH, 'packs', 'konductor', 'scenarios', 't7', 'solutions', 't7-release-gate');
  const one = fs.readdirSync(sol, { recursive: true }).find((f) => fs.statSync(path.join(sol, f)).isFile());
  assert.equal(fs.readFileSync(path.join(out, 'reference', 't7-release-gate', '1', 'workspace', one), 'utf8'), fs.readFileSync(path.join(sol, one), 'utf8'));
  assert.throws(() => R.buildRefs(out, ['t7-release-gate']), /exists/);
});

test('readprobe: a reference run with a second changed file of more than 2,000 lines', () => {
  const out = path.join(mkScratch('p1-read-'), 'run');
  R.buildReadProbe(out);
  const run = loadRun(out);
  assert.equal(run.runs.length, 1);
  const big = path.join(run.runs[0].dir, 'workspace', R.BIG_FILE);
  assert.ok(fs.readFileSync(big, 'utf8').split('\n').length > 2000);
});
