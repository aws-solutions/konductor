// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-468 (12-16): a stub test must never open a real run folder or lock under /var/tmp/konductor-*; it makes its own
// temp dir and passes it in. test-run-study-t.sh ran a whole --plan with no test OWN_LOCK and so opened
// /var/tmp/konductor-prompt-fix.lock while a paid row could have been waiting on it. This ratchet counts, per test file,
// the lines that name such a path; the count may only drop (real-tmp-baseline.json). The lines it still counts name the
// real path to replace it (sed 's#/var/tmp/konductor-x#$T/x#') or to check a script's default, never to run against it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..', '..');
const BASELINE = path.join(__dirname, 'real-tmp-baseline.json');
const REAL_TMP = /\/var\/tmp\/konductor-/;
const IS_TEST = (f) => /(^|\/)test-[^/]*\.sh$/.test(f) || /\.test\.js$/.test(f);

/** Per test file under bench/ and tests/scripts/bench/, the number of lines that name a real /var/tmp/konductor-* path. */
function countLines() {
  const files = execFileSync('git', ['-C', ROOT, 'ls-files', 'bench', 'tests/scripts/bench'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\n').filter((f) => f && IS_TEST(f) && f !== 'bench/runner/test/real-tmp-lint.test.js');
  const counts = {};
  for (const f of files) {
    const n = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').filter((line) => REAL_TMP.test(line)).length;
    if (n) counts[f] = n;
  }
  return counts;
}

test('no test file names more real /var/tmp/konductor-* paths than its baseline (D-468); a new one uses its own temp dir', () => {
  const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')).files;
  const over = Object.entries(countLines()).filter(([f, n]) => n > (baseline[f] ?? 0)).map(([f, n]) => `${f}: ${n} lines (baseline ${baseline[f] ?? 0})`);
  assert.deepEqual(over, [], 'make the test pass its own temp dir (mktemp -d, mkScratch) for every lock and run folder; never run a script against its real default');
});

test('test-run-study-t.sh starts run-study-t.sh only with a test OWN_LOCK, or where the guard must refuse it first (exit 2) (D-468)', () => {
  const text = fs.readFileSync(path.join(ROOT, 'bench/ops/workspace/test-run-study-t.sh'), 'utf8').replace(/\\\n/g, ' ');
  const unsafe = text.split('\n').filter((line) => /bash "\$SUT"/.test(line) && !/OWN_LOCK=\$T\//.test(line) && !/\[ \$\? = 2 \]/.test(line));
  assert.deepEqual(unsafe, []);
});
