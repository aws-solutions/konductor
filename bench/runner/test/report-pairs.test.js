// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { dropUnpaired, pairsNote, pairsBlocks } = require('../../report/pairs.js');

// A merged-run entry as loadRuns makes it: sourceDir is the run folder <step>/<batch>/<task>/<arm>/rN.
const e = (arm, task, rep, extra = {}) => ({
  armId: arm, taskId: task, replicate: rep, sourceDir: `/s/lite/${extra.batch ?? 't1'}/${task}/${arm}/r${rep}`, result: { taskId: task, status: extra.status ?? 'ok' },
});
const runOf = (...runs) => ({ runs, judgments: { rubric: runs.map((x) => ({ armId: x.armId, taskId: x.taskId, replicate: x.replicate })) } });

test('dropUnpaired keeps only the (task, replicate) cells every arm finished', () => {
  const run = runOf(e('vanilla', 'a', 1), e('k', 'a', 1), e('vanilla', 'a', 2), e('vanilla', 'b', 1), e('k', 'c', 1));
  const info = dropUnpaired(run);
  assert.deepEqual(run.runs.map((x) => `${x.armId}/${x.taskId}/${x.replicate}`), ['vanilla/a/1', 'k/a/1']);
  assert.deepEqual(info.pairs, [{ task: 'a', batch: 't1', rep: 'r1' }]);
  assert.deepEqual(info.unpaired.map((u) => `${u.task} ${u.rep} have=${u.have} missing=${u.missing}`), ['a r2 have=vanilla missing=k', 'b r1 have=vanilla missing=k', 'c r1 have=k missing=vanilla']);
  assert.equal(run.judgments.rubric.length, 2, 'the judgments of dropped runs leave too');
});

test('dropUnpaired counts a budget_skipped run as not finished', () => {
  const run = runOf(e('vanilla', 'a', 1), e('k', 'a', 1, { status: 'budget_skipped' }));
  const info = dropUnpaired(run);
  assert.equal(run.runs.length, 0);
  assert.equal(info.unpaired[0].missing[0], 'k');
});

test('dropUnpaired on a single run folder reads the replicate from the run itself', () => {
  const run = { runs: [{ armId: 'v', taskId: 'a', replicate: 1, result: { status: 'ok' } }, { armId: 'k', taskId: 'a', replicate: 1, result: { status: 'ok' } }] };
  const info = dropUnpaired(run);
  assert.equal(info.pairs.length, 1);
  assert.equal(info.pairs[0].batch, null);
});

test('pairsNote is null when every run is paired', () => {
  assert.equal(pairsNote({ pairs: [{}], unpaired: [] }), null);
  assert.match(pairsNote({ pairs: [{}], unpaired: [{ task: 'a' }] }), /1 pair.*1 unpaired/);
});

test('pairsBlocks renders the per-batch table and the unpaired list', () => {
  const info = { pairs: [{ task: 'a', batch: 't1', rep: 'r1' }, { task: 'b', batch: 't1', rep: 'r1' }, { task: 'c', batch: 't2', rep: 'r1' }, { task: 'd', batch: 't2', rep: 'r1' }], unpaired: [{ task: 'z', batch: 't2', rep: 'r3', have: ['vanilla'], missing: ['k'] }] };
  const row = (arm, task, hidden, credits) => ({ arm, task, hidden, credits, outcome: 'ok' });
  const rows = [row('vanilla', 'a', 0.8, 2), row('k', 'a', 0.9, 6), row('vanilla', 'b', 0.6, 2), row('k', 'b', 0.8, 8), row('vanilla', 'c', 1, 3), row('k', 'c', 1, 9), row('vanilla', 'd', 0.5, 3), row('k', 'd', 0.6, 7)];
  const blocks = pairsBlocks(info, rows, { baseline: 'vanilla', weights: { hidden: 1 }, unit: 'credits' });
  const tables = blocks.filter((b) => b.t === 'table');
  assert.equal(tables.length, 2);
  const [byBatch, unpaired] = tables;
  assert.deepEqual(byBatch.rows.map((r) => r.slice(0, 3)), [['k', 't1', '2'], ['k', 't2', '2'], ['k', 'all', '4']]);
  assert.match(byBatch.rows[0][5], /^\+15\.0 \[/, 'the t1 delta is +15 points with an interval');
  assert.equal(byBatch.rows[0][3], '2.00 vs 7.00');
  assert.deepEqual(unpaired.rows, [['z', 't2', 'r3', 'vanilla', 'k']]);
});
