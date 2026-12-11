// SPDX-License-Identifier: Apache-2.0
// The nightly grade's test-file count (bench/scripts/count-test-files.js): one rule, so the number compares night to night.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { countTestFiles } = require('../../scripts/count-test-files.js');

const touch = (root, rel) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), '');
};

test('counts *.test.js, test_*.py and test-*.sh at any depth, and skips node_modules and other files', () => {
  const root = mkScratch('count-tests-');
  try {
    for (const f of ['a.test.js', 'x/b.test.js', 'x/fixtures/c.test.js', 'x/test_d.py', 'y/test-e.sh', 'y/run-test.sh', 'y/helper.js', 'y/d.py', 'node_modules/p/f.test.js']) touch(root, f);
    assert.deepEqual(countTestFiles(root), { js: 3, py: 1, sh: 1, total: 5 });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the command prints the total on the first line and the three kinds on the second', () => {
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'count-test-files.js')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const [total, kinds] = r.stdout.trim().split('\n');
  assert.match(total, /^test files: \d+$/);
  assert.match(kinds, /^\*\.test\.js \d+, test_\*\.py \d+, test-\*\.sh \d+$/);
});
