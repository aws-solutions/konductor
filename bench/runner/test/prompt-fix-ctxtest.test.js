// SPDX-License-Identifier: Apache-2.0
'use strict';

// ops/prompt-fixes/ctxtest.js: the context-fix test's plan and the read counter of its report (the paid path is in test-run-ctx-test.sh).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { cells, forecast, readsOf } = require('../../ops/prompt-fixes/ctxtest.js');

test('the context-fixes manifest: 43 runs in Fable\'s order, about 1,410 credits at the v5q means, cap 1,600 and hard limit 80', () => {
  const m = require('../../suites/context-fixes.manifest.json');
  const c = cells(m);
  assert.equal(c.length, 43);
  assert.deepEqual(c[0], ['t6-req-data-export', 'ctx-s1b', 1]);
  assert.deepEqual(c[8], ['t6-req-data-export', 'konductor-adaptive-v5q', 1]);
  assert.deepEqual(c[42], ['t12-parallel-backlog', 'ctx-s125', 6]);
  assert.equal(forecast(m).expected, 1409.4);
  assert.equal(m.cap, 1600);
  assert.equal(m.runLimit, 80);
  assert.ok(m.cap <= 1600, 'the owner approved 1,600 credits');
});

// S3 is out of this test (Fable, 2026-12-02): the pass 9 skills server cannot read a moved references/ file through get_skill, so no arm may
// carry one. Checked on each draft commit this clone has.
test('no arm of the context-fix test carries a references/ file (S3 is out until an arm uses a server that reads them)', () => {
  const m = require('../../suites/context-fixes.manifest.json');
  const repo = path.resolve(__dirname, '../../..');
  assert.deepEqual(m.arms.map((a) => a.name), ['ctx-s1b', 'ctx-s125']);
  for (const a of m.arms) {
    assert.ok(!/S3/.test(a.fixes), a.name);
    const d = spawnSync('git', ['-C', repo, 'diff', '--name-only', 'cec646c56463d75c9125b723da6eb5a32a530a7c', a.draft, '--', 'skills'], { encoding: 'utf8' });
    if (d.status !== 0) continue;
    assert.ok(!d.stdout.includes('/references/'), `${a.name} changes ${d.stdout.trim()}`);
  }
});

test('readsOf: read_file paths and the files named after cat, sed -n, head, tail and wc -l, by base name', () => {
  assert.deepEqual(readsOf({ toolName: 'read_file', args: { path: '/w/docs/a.md', limit: 10 } }), ['a.md']);
  assert.deepEqual(readsOf({ toolName: 'execute_bash', args: { command: 'cd /w && cat README.md; head -40 docs/b.csv | x; wc -l data/c.csv; sed -n 1,20p docs/d.md' } }), ['README.md', 'b.csv', 'c.csv', 'd.md']);
  assert.deepEqual(readsOf({ toolName: 'execute_bash', args: { command: 'for f in docs/*.md; do cat $f; done' } }), [], 'a variable is not a file name');
  assert.deepEqual(readsOf({ toolName: 'fs_write', args: { path: '/w/x.md' } }), []);
});
