// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-443: the judge pool (bundle-pool.js bundleState) and the pack run (packrun.js) decide with one helper whether a judge's record is a valid score.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { isValidScore } = require('../../judge/valid-score.js');
const { bundleState } = require('../../judge/bundle-pool.js');

const rec = (extra = {}) => ({ judge: 'a', judgeError: null, dimensions: { x: 1 }, packRevision: 'r1', ...extra });

test('isValidScore: needs no judgeError and dimensions; a revision, when given, must match', () => {
  assert.equal(isValidScore(rec()), true);
  assert.equal(isValidScore(rec({ judgeError: 'boom' })), false);
  assert.equal(isValidScore(rec({ dimensions: undefined })), false);
  assert.equal(isValidScore(rec(), 'r1'), true);
  assert.equal(isValidScore(rec(), 'r2'), false);
  assert.equal(isValidScore(rec({ packRevision: undefined }), 'r1'), false);
});

test('bundleState counts a bundle complete exactly when isValidScore holds for every judge', () => {
  const dir = mkScratch('kbench-valid-score-');
  try {
    const records = [rec({ judge: 'a' }), rec({ judge: 'b', packRevision: 'r0' }), rec({ judge: 'c', judgeError: 'x' })];
    fs.writeFileSync(path.join(dir, 'judgments-quality.json'), JSON.stringify({ records, notJudged: [] }));
    for (const revision of [null, 'r1', 'r0']) {
      const want = ['a', 'b', 'c'].filter((j) => !isValidScore(records.find((r) => r.judge === j), revision));
      assert.deepStrictEqual(bundleState(dir, ['a', 'b', 'c'], revision).missing, want, `revision ${revision}`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
