'use strict';
// SPDX-License-Identifier: Apache-2.0
// bench/ops/pack-rescore/rescore.js on one synthetic judged run (DEBT D-338): the per-run counts and the table cell text.
// Free: no model call, no file read.
const test = require('node:test');
const assert = require('node:assert');
const { rescoreOpened, formatTable } = require('../../ops/pack-rescore/rescore.js');
const { dimensionTable } = require('../../judge/pack/rescore.js');

const crit = (id, dimension, question) => ({ id, dimension, question, levels: ['pass', 'partial', 'fail'], weight: 1 });
// c1 is unchanged and still asked, c2 is unchanged but the newer gate makes it n/a, c3's question changed.
const oldPack = { criteria: [crit('c1', 'd1', 'q1'), crit('c2', 'd1', 'q2'), crit('c3', 'd2', 'q3 old')] };
const newPack = {
  revision: 'new',
  criteria: [crit('c1', 'd1', 'q1'), crit('c2', 'd1', 'q2'), crit('c3', 'd2', 'q3 new')],
  dimensions: [{ id: 'd1', label: 'One' }, { id: 'd2', label: 'Two' }],
};
const [c1, c2, c3] = newPack.criteria;

function opened(verdicts) {
  const entry = (id, dimension, verdict) => ({ id, dimension, status: 'judged', verdict });
  const records = Object.entries(verdicts).map(([judge, v]) => ({ judge, packRevision: 'old', criteria: [entry('c1', 'd1', v), entry('c2', 'd1', 'pass'), entry('c3', 'd2', 'pass')] }));
  records.push({ judge: 'broken', judgeError: 'timeout', packRevision: 'old', criteria: [] });
  const app = { declared: [], criteria: [{ criterion: c1, status: 'judged' }, { criterion: c2, status: 'na' }, { criterion: c3, status: 'judged' }] };
  return { quality: { records }, plan: { run: { armId: 'vanilla', taskId: 't1' }, app } };
}

test('rescoreOpened keeps the unchanged criterion, drops the n/a one, and counts the changed one as waiting (D-338)', () => {
  const r = rescoreOpened(opened({ a: 'pass', b: 'partial' }), () => oldPack, newPack);
  assert.deepStrictEqual(r.counts, { kept: 2, dropped: 2, needsCall: 2 });
  assert.deepStrictEqual(r.waiting, { d2: 1 });
  assert.deepStrictEqual(r.judges, { a: { d1: { got: 1, total: 1 } }, b: { d1: { got: 0.5, total: 1 } } });
  assert.deepStrictEqual([r.arm, r.task], ['vanilla', 't1']);
});

test('formatTable shows a scored cell with n and judge spread, a waiting-only cell as n/a, and hides empty rows (D-338)', () => {
  const run = rescoreOpened(opened({ a: 'pass', b: 'partial', c: 'pass' }), () => oldPack, newPack);
  const table = formatTable(dimensionTable([run], ['vanilla', 'konductor-adaptive'], newPack.dimensions));
  assert.deepStrictEqual(table.split('\n'), [
    '| dimension | vanilla | konductor-adaptive |',
    '|---|---|---|',
    '| One | 100.0 (n=1) JUDGES DIFFER | n/a |',
    '| Two | n/a (1 wait) | n/a |',
  ]);
});
