// SPDX-License-Identifier: Apache-2.0
'use strict';

// compare's comparability key is the per-task input hashes of the tasks both runs used (run-config taskInputHashes). The whole
// contentHash and the pack hash do not gate it: a pack that moved on for an unrelated task still compares. A pack hash
// difference is a warning. Runs from before taskInputHashes fall back to the old contentHash check.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, makeBench, makeRun } = require('./helpers.js');
const { compareRuns, formatCompare } = require('../../report/compare.js');

const reps = (arm) => Array.from({ length: 3 }, (_, i) => ({ arm, rep: i + 1, credits: 1 }));
const inputs = (o) => Object.fromEntries(Object.entries(o).map(([id, h]) => [id, { fixture: h, hidden: null }]));

function pair(baseCfg, headCfg) {
  const root = tmp();
  const bench = makeBench(path.join(root, 'bench'));
  const base = makeRun(path.join(root, 'base'), bench, reps('x'), baseCfg);
  const head = makeRun(path.join(root, 'head'), bench, reps('x'), headCfg);
  return { root, base, head, bench };
}
const run = (p) => compareRuns({ baseDir: p.base, headDir: p.head, benchDir: p.bench });
const done = (p) => fs.rmSync(p.root, { recursive: true, force: true });

test('equal inputs for the shared tasks compare even when the whole contentHash and the pack hash differ; the pack hash is a warning', () => {
  const p = pair(
    { contentHash: 'h1', packName: 'konductor', packVersion: '1.0.0', packSha256: 'p1', taskInputHashes: inputs({ a: 'f1', b: 'f2' }) },
    { contentHash: 'h2', packName: 'konductor', packVersion: '1.1.0', packSha256: 'p2', taskInputHashes: inputs({ a: 'f1', c: 'f9' }) },
  );
  try {
    const r = run(p);
    assert.deepEqual(r.refusals, []);
    assert.equal(r.warnings.length, 1);
    assert.match(r.warnings[0], /pack hash differs.*konductor 1\.0\.0.*konductor 1\.1\.0/);
    assert.match(formatCompare(r), /pack hash differs/);
  } finally { done(p); }
});

test('a shared task whose input hash differs refuses and names the task', () => {
  const p = pair({ taskInputHashes: inputs({ a: 'f1', b: 'f2' }) }, { taskInputHashes: inputs({ a: 'f1', b: 'CHANGED' }) });
  try {
    const r = run(p);
    assert.equal(r.exitCode, 2);
    assert.match(r.refusals.join('\n'), /task inputs differ for b/);
  } finally { done(p); }
});

test('a run without taskInputHashes falls back to the contentHash check', () => {
  const p = pair({ contentHash: 'h1' }, { contentHash: 'h2', taskInputHashes: inputs({ a: 'f1' }) });
  try { assert.match(run(p).refusals.join('\n'), /content hash differs/); } finally { done(p); }
});

test('runs with no pack fields give no pack warning', () => {
  const p = pair({ contentHash: 'h1' }, { contentHash: 'h1' });
  try { assert.deepEqual(run(p).warnings ?? [], []); } finally { done(p); }
});
