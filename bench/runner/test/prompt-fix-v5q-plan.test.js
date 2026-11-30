// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { cells, forecast, remaining, freeze, check, TASKS, VANILLA, V5 } = require('../../ops/prompt-fixes/v5q-plan.js');

test('cells: 25 runs an arm, 50 in all, per task and rep vanilla then v5q, so a stop leaves whole pairs', () => {
  const c = cells();
  assert.equal(c.length, 50);
  assert.equal(c.filter((x) => x[1] === VANILLA).length, 25);
  assert.deepEqual(c.slice(0, 4), [['t12-parallel-backlog', VANILLA, 1], ['t12-parallel-backlog', V5, 1], ['t12-parallel-backlog', VANILLA, 2], ['t12-parallel-backlog', V5, 2]]);
  for (let i = 0; i < c.length; i += 2) assert.deepEqual([c[i][0], c[i][2]], [c[i + 1][0], c[i + 1][2]]);
  assert.deepEqual(TASKS.map((t) => [t.id, t.reps, t.timeoutSec]), [['t12-parallel-backlog', 6, undefined], ['t2-dr-rate-limits', 5, undefined], ['t6-req-data-export', 5, 1200], ['t4-threat-model-webhooks', 3, undefined], ['t1-bug-date-range', 3, undefined], ['probe-e2e-explicit-yes', 3, undefined]]);
});

test('forecast: the v4 means times the reps, with 20% on v5q for the longer reviews', () => {
  assert.deepEqual(forecast(), { vanilla: 177.9, v5q: 695.3, v5qReviews: 834.4, total: 873.2, totalReviews: 1012.3 });
});

test('remaining: every run is open at first, a done run leaves the forecast, and it falls to 0 when all are done', () => {
  const d = mkScratch('v5qrem-');
  assert.equal(remaining(d), 1012.3);
  const touch = (t, arm, rep) => { fs.mkdirSync(path.join(d, 'V5Q', t, arm), { recursive: true }); fs.writeFileSync(path.join(d, 'V5Q', t, arm, `r${rep}.done`), ''); };
  touch('t1-bug-date-range', VANILLA, 1);
  touch('t1-bug-date-range', V5, 1);
  assert.equal(remaining(d), 1007.1);
  for (const [t, arm, rep] of cells()) touch(t, arm, rep);
  assert.equal(remaining(d), 0);
});

test('freeze and check: an intact tree passes, a changed or missing one names the reason', () => {
  const d = mkScratch('v5plan-');
  const tree = path.join(d, 'tree');
  fs.mkdirSync(path.join(tree, 'context'), { recursive: true });
  fs.writeFileSync(path.join(tree, 'context', 'a.md'), 'one');
  assert.match(check(path.join(d, 'plan')), /no frozen v5 plan/);
  const plan = freeze(path.join(d, 'plan'), `konductor-adaptive-v5=dir:${tree}`, 'hash', 'bench1', 'k1');
  assert.equal(plan.benchSha, 'bench1');
  assert.equal(check(path.join(d, 'plan')), '');
  fs.writeFileSync(path.join(tree, 'context', 'a.md'), 'two');
  assert.match(check(path.join(d, 'plan')), /changed after it was frozen/);
  fs.rmSync(tree, { recursive: true });
  assert.match(check(path.join(d, 'plan')), /is missing/);
});
