// SPDX-License-Identifier: Apache-2.0
'use strict';

// One baseline store: bench/baselines/ (the path the skill-benchmark runner uses too). The old folder
// bench/cap/baselines/ must not come back, so two stores cannot drift apart.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { BASELINES_DIR } = require('../../cap/frozen.js');

const BENCH = path.join(__dirname, '..', '..');

test('the baseline store is bench/baselines', () => {
  assert.equal(BASELINES_DIR, path.join(BENCH, 'baselines'));
  assert.ok(fs.existsSync(path.join(BASELINES_DIR, 'MANIFEST.json')), 'MANIFEST.json is in the store');
});

test('the old store bench/cap/baselines is gone', () => {
  assert.equal(fs.existsSync(path.join(BENCH, 'cap', 'baselines')), false);
});

test('split-check reads the same store by default', () => {
  const src = fs.readFileSync(path.join(BENCH, 'scripts', 'split-check.js'), 'utf8');
  assert.doesNotMatch(src, /'cap', 'baselines'/);
});

test('the manifest check passes on the store, and one changed byte fails it', () => {
  const { verifyBaselines } = require('../../cap/baselineverify.js');
  const { tmp } = require('./helpers.js');
  const skillsDir = path.join(BENCH, '..', 'skills');
  assert.deepEqual(verifyBaselines({ dir: BASELINES_DIR, skillsDir }).problems, []);
  const copy = path.join(tmp(), 'b');
  fs.cpSync(BASELINES_DIR, copy, { recursive: true });
  const file = path.join(copy, 'threat-modeling', 'rules.json');
  fs.appendFileSync(file, ' ');
  assert.ok(verifyBaselines({ dir: copy, skillsDir }).problems.some((p) => /threat-modeling\/rules\.json: hash differs/.test(p)));
});
