// SPDX-License-Identifier: Apache-2.0
'use strict';

// The strategies 4 and 6 test plan (run-ctx-test.sh --test ctx-s4-s6) and the reused A/A cell of another test (aaFrom).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp } = require('./helpers.js');
const { cells, forecast, after, stopWhy } = require('../../ops/prompt-fixes/ctxtest.js');

const load = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, '../../packs/konductor/suites', `${n}.manifest.json`), 'utf8'));

test('ctx-s4-s6: S4 on t2, t4, t6 x8 and S6 on t6 x8, t12 x6 (38 runs), cap 1450, A/A from the context-fix test, after the three tests before it', () => {
  const m = load('ctx-s4-s6');
  assert.equal(cells(m).length, 38);
  assert.deepEqual(m.cells.map((c) => `${c.arm} ${c.task} ${c.runs}`), ['ctx-s4 t2-dr-rate-limits 8', 'ctx-s4 t4-threat-model-webhooks 8', 'ctx-s4 t6-req-data-export 8', 'ctx-s6 t6-req-data-export 8', 'ctx-s6 t12-parallel-backlog 6']);
  assert.ok(m.arms.find((a) => a.name === 'ctx-s4').draft.startsWith('4ed63e4fe'));
  assert.ok(m.arms.find((a) => a.name === 'ctx-s6').draft.startsWith('6e11b4b7a'));
  assert.equal(m.cap, 1450);
  assert.equal(m.aaFrom, '/var/tmp/konductor-ctx-test/runs');
  assert.ok(!m.cells.some((c) => c.aa), 'no A/A cell of its own: it reuses the context-fix test\'s');
  assert.deepEqual(after(m), ['/var/tmp/konductor-ctx-test', '/var/tmp/konductor-pr427-test', '/var/tmp/konductor-pr446-test']);
  assert.equal(forecast(m).expected, 1256.4);
});

/** A results tree: ROOT/TASK/ARM/rN/x/result.json with the given hidden-test passes out of 10. */
function seed(root, task, arm, passes) {
  passes.forEach((p, i) => {
    const d = path.join(root, task, arm, `r${i + 1}`, 'x');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ hiddenTests: { passed: p, total: 10 } }));
  });
}

test('stopWhy with aaFrom: the other test\'s A/A runs are the range; without them the pass 9 runs are', () => {
  const runs = tmp(); const base = tmp(); const other = tmp();
  seed(path.join(base, 'runs', 'V5Q'), 't6', 'p9', [8, 8, 8, 8, 8]);
  seed(runs, 't6', 'b', [6, 6, 6, 6]);
  const m = { stopAfter: 4, stopPoints: 10, base: { arm: 'p9' }, cells: [{ task: 't6', arm: 'b', runs: 8 }], aaFrom: other };
  // 60% is 20 under 80% and outside the pass 9 range (80 to 80): stops
  assert.match(stopWhy(runs, base, 't6', 'b', m), /outside the pass 9 range 80 to 80/);
  // the other test's A/A ran 50% to 90%: 60% is inside, so it does not stop
  seed(other, 't6', 'p9', [5, 9, 7, 6]);
  assert.equal(stopWhy(runs, base, 't6', 'b', m), '');
});
