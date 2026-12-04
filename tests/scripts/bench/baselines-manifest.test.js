// SPDX-License-Identifier: Apache-2.0
// Test of the baselines committed under bench/baselines/ (the real ones, not the fixture): they match MANIFEST.json
// and hold no credential, home path or account number. It reads only bench/baselines/ (checkBaselineFiles), never
// agents/ or skills/, so a change to an agent prompt or a skill elsewhere, including a removed or renamed skill,
// cannot fail it. It runs in `make bench-check`, which blocks CI. The per-skill format and SKILL.md checks of
// verifyBaselines run in baselines-committed.test.js, which is a warning.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');

const { createLayout } = require('../../../scripts/bench/lib/layout');
const {
  checkBaselineFiles,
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
  const { problems, files, skills: checkedSkills } = checkBaselineFiles(layout);
  assert.deepEqual(problems, []);
  assert.equal(checkedSkills.length, skills.length);
  assert.equal(files.size, skills.length * (1 + 2 * BATCHES_PER_SKILL));
});
