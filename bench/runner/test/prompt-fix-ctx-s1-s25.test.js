// SPDX-License-Identifier: Apache-2.0
'use strict';

// The context-fix follow-up plan (run-ctx-test.sh --test ctx-s1-s25, Fable's cut 2026-12-02): S1 alone on t2, S2 with S5 on t12 after a
// fresh pass 9 drift cell on t12, cap 1,050; and the drift check over every A/A cell (not only the first).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp } = require('./helpers.js');
const { cells, forecast, after, driftWhy, report } = require('../../ops/prompt-fixes/ctxtest.js');

const load = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, '../../packs/konductor/suites', `${n}.manifest.json`), 'utf8'));

test('ctx-s1-s25: 16 runs, the t12 drift cell before ctx-s25, both arms on the pass 9 tree, cap 1050, after the S4 and S6 test', () => {
  const m = load('ctx-s1-s25');
  assert.equal(cells(m).length, 16);
  assert.deepEqual(m.cells.map((c) => `${c.arm} ${c.task} ${c.runs}${c.aa ? ' aa' : ''}`), [
    'ctx-s1 t2-dr-rate-limits 6', 'konductor-adaptive-v5q t12-parallel-backlog 4 aa', 'ctx-s25 t12-parallel-backlog 6']);
  assert.ok(m.arms.find((a) => a.name === 'ctx-s1').draft.startsWith('b0fb907ac'));
  assert.ok(m.arms.find((a) => a.name === 'ctx-s25').draft.startsWith('4d87146b2'));
  assert.ok(m.arms.every((a) => a.with === 'v5q'));
  assert.equal(after(m).at(-1), '/var/tmp/konductor-ctx-s46-test');
  assert.equal(forecast(m).expected, 853.2);
  assert.equal(m.cap, 1050);
  assert.ok(m.stopAfter <= 4, 'the 4-run drift cell can stop the test before ctx-s25');
  assert.ok(m.cap >= forecast(m).withFactor, 'the cap covers the forecast with its factor');
});

/** A results tree: ROOT/TASK/ARM/rN/x/result.json with the given hidden-test passes out of 10. */
function seed(root, task, arm, passes) {
  passes.forEach((p, i) => {
    const d = path.join(root, task, arm, `r${i + 1}`, 'x');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ hiddenTests: { passed: p, total: 10 } }));
  });
}

test('ctxtest.js timeout: a plan with no timeouts prints "-" (the task file\'s own limit stays), not a crash', () => {
  const { spawnSync } = require('node:child_process');
  const r = spawnSync(process.execPath, [path.join(__dirname, '../../ops/prompt-fixes/ctxtest.js'), 'timeout', 't6-req-data-export'],
    { encoding: 'utf8', env: { ...process.env, CTX_PLAN: path.join(__dirname, '../../packs/konductor/suites/ctx-s1-s25.manifest.json') } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '-');
});

test('report: a plan with no scopeTests (ctx-s1-s25) writes its report, not a crash (2026-12-04 19:35 "STOP: the report failed")', () => {
  const m = load('ctx-s1-s25');
  assert.equal('scopeTests' in m, false, 'the plan the live test ran has no scopeTests');
  const runs = tmp();
  const d = path.join(runs, 't2-dr-rate-limits', 'ctx-s1', 'r1', 'x');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ credits: 20, hiddenTests: { passed: 9, total: 10 } }));
  const r = report(runs, tmp(), tmp(), m);
  assert.match(r, /\| t2-dr-rate-limits \| ctx-s1 \| 1 \| 90 \|/);
  assert.doesNotMatch(r, /the scope tests/);
});

test('driftWhy checks every A/A cell: the second task\'s drift stops the test too', () => {
  const runs = tmp(); const base = tmp();
  const m = { stopAfter: 4, driftPoints: 10, base: { arm: 'p9' }, cells: [{ task: 't2', arm: 'p9', runs: 5, aa: true }, { task: 't12', arm: 'p9', runs: 6, aa: true }] };
  seed(path.join(base, 'runs', 'V5Q'), 't2', 'p9', [6, 6, 6, 6, 6]);
  seed(path.join(base, 'runs', 'V5Q'), 't12', 'p9', [8, 8, 8, 8, 8]);
  seed(runs, 't2', 'p9', [6, 6, 6, 6]);
  assert.equal(driftWhy(runs, base, m), '');
  seed(runs, 't12', 'p9', [5, 5, 5, 5]);
  assert.match(driftWhy(runs, base, m), /pass 9 again on t12\) .* 30 points off/);
});
