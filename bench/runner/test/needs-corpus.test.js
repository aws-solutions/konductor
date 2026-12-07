// SPDX-License-Identifier: Apache-2.0
'use strict';

// runner/test/needs-corpus.txt lists the test files that read the konductor corpus; bench/scripts/harness-test.sh skips them
// on a tree without it. A stale or unsorted list would hide a test or skip a missing file.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const BENCH = path.join(__dirname, '..', '..');
const entries = fs.readFileSync(path.join(__dirname, 'needs-corpus.txt'), 'utf8').split('\n')
  .map((l) => l.replace(/\s*#.*$/, '').trim()).filter(Boolean);

test('needs-corpus.txt: every entry is a test file that exists, once, in sorted order', () => {
  assert.deepEqual(entries.filter((e) => !/^(runner|skilleval|agenteval)\/test\/[^/]+\.test\.js$/.test(e)), [], 'only node test files');
  assert.deepEqual(entries.filter((e) => !fs.existsSync(path.join(BENCH, e))), [], 'a listed file no longer exists: take it out');
  assert.deepEqual(entries, [...new Set(entries)].sort(), 'sorted, no repeats');
});
