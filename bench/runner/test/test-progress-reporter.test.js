// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/scripts/test-progress-reporter.js (DEBT D-449): a node test reporter that writes one line when each test starts, with the
// time, the file and the test name. CI uploads it, so a runner lost in the middle of a run still leaves the last test it was in.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const progress = require('../../scripts/test-progress-reporter.js');

async function* events(list) { for (const e of list) yield e; }
async function collect(list) { let out = ''; for await (const chunk of progress(events(list))) out += chunk; return out; }

const start = (file, name, nesting = 0) => ({ type: 'test:start', data: { file, name, nesting } });

test('one line per started test: an ISO time, the file relative to the repo, and the name', async () => {
  const file = path.join(process.cwd(), 'bench', 'runner', 'test', 'a.test.js');
  const text = await collect([start(file, 'a.test.js'), start(file, 'first case', 1)]);
  const lines = text.trimEnd().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z bench\/runner\/test\/a\.test\.js :: a\.test\.js$/);
  assert.match(lines[1], /^\S+ bench\/runner\/test\/a\.test\.js :: first case$/);
});

test('only test starts are logged, and a test nested deeper than the file\'s own cases is left out', async () => {
  const file = path.join(process.cwd(), 'x.test.js');
  const text = await collect([
    { type: 'test:enqueue', data: { file, name: 'q', nesting: 1 } },
    start(file, 'top', 1),
    start(file, 'inner step', 3),
    { type: 'test:pass', data: { file, name: 'top', nesting: 1 } },
  ]);
  assert.equal(text.trimEnd().split('\n').length, 1);
  assert.match(text, /:: top\n$/);
});

test('an event with no file or no name is skipped rather than breaking the run', async () => {
  const text = await collect([{ type: 'test:start', data: { nesting: 1 } }, { type: 'test:start', data: { file: 'f.js', nesting: 1 } }, start('f.js', 'ok', 1)]);
  assert.equal(text.trimEnd().split('\n').length, 1);
});
