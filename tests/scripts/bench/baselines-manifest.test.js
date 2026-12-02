// SPDX-License-Identifier: Apache-2.0
// Test of the baselines committed under bench/baselines/ (the real ones, not the fixture): they match MANIFEST.json
// and hold no credential, home path or account number. It reads only bench/baselines/, never agents/ or skills/, so a
// change to an agent prompt or a skill elsewhere cannot fail it, and it runs in `make bench-check`, which blocks CI.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

const { createLayout } = require('../../../scripts/bench/lib/layout');
const {
  verifyBaselines,
} = require('../../../scripts/bench/lib/baseline-manifest');

const layout = createLayout();
const skills = fs
  .readdirSync(layout.baselinesDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

/** Each skill has a rules file and two batches, each with a task file and a buckets file. */
const BATCHES_PER_SKILL = 2;

test('the committed baselines match MANIFEST.json and hold no credential, home path or account number', () => {
  const { problems, fileCount, skillCount } = verifyBaselines(layout);
  assert.deepEqual(problems, []);
  assert.equal(skillCount, skills.length);
  assert.equal(fileCount, skills.length * (1 + 2 * BATCHES_PER_SKILL));
});
