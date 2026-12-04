// SPDX-License-Identifier: Apache-2.0
'use strict';

// checkRunResults (real/validate-real.js): the verdict on an entry's four test runs, checked without fetching a repository.

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkRunResults } = require('../../real/validate-real.js');

const entry = { failToPass: ['t1'], passToPass: ['t2'] };
const run = (results, extra = {}) => ({ results: new Map(Object.entries(results)), seconds: 1, timedOut: false, tail: '', ...extra });
const FIXED = { t1: 'pass', t2: 'pass' };
const BASE = { t1: 'fail', t2: 'pass' };

function check(runs) {
  const reasons = [];
  const info = {};
  checkRunResults({ entry, passToPass: ['t2'], runs, probeProblems: new Set(), probed: ['x'], info, fail: (m) => reasons.push(m) });
  return { reasons, info };
}

test('checkRunResults: a repeatable fix run that passes and a base run that fails FAIL_TO_PASS give no reason', () => {
  const { reasons, info } = check({ fix: [run(FIXED), run(FIXED)], base: [run(BASE), run(BASE)] });
  assert.deepEqual(reasons, []);
  assert.deepEqual(info.loadedFrom, ['x']);
});

test('checkRunResults: a base run that passes FAIL_TO_PASS, a timeout and an unrepeatable run are each a reason', () => {
  const { reasons } = check({ fix: [run(FIXED, { timedOut: true }), run({ t1: 'pass', t2: 'fail' })], base: [run(FIXED), run(FIXED)] });
  assert.ok(reasons.some((r) => /fix run 1 timed out/.test(r)));
  assert.ok(reasons.some((r) => /fix runs differ between repetitions/.test(r)));
  assert.ok(reasons.some((r) => /at base FAIL_TO_PASS passes 1\/1, expected 0/.test(r)));
});
