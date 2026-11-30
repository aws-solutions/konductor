// SPDX-License-Identifier: Apache-2.0
'use strict';

// Test strength (report/test-strength.js) and the measures report (report/measures.js), on a tiny node project.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, write } = require('./helpers.js');
const ts = require('../../report/test-strength.js');
const { cmdMeasuresReport } = require('../../report/measures.js');

test('parseCounts reads node --test and unittest summaries', () => {
  assert.deepEqual(ts.parseCounts('ℹ tests 5\nℹ pass 3\nℹ fail 2\n', 'node'), { total: 5, failed: 2 });
  assert.deepEqual(ts.parseCounts('Ran 12 tests in 0.1s\n\nFAILED (failures=2, errors=1)\n', 'python'), { total: 12, failed: 3 });
  assert.deepEqual(ts.parseCounts('Ran 4 tests in 0.1s\n\nOK\n', 'python'), { total: 4, failed: 0 });
  assert.equal(ts.parseCounts('nothing', 'node'), null);
});

test('isTestPath keeps the agent tests and replaces the code', () => {
  for (const p of ['test/a.test.js', 'tests/test_x.py', 'src/__tests__/a.js', 'src/a.test.mjs', 'pkg/test_y.py']) assert.equal(ts.isTestPath(p), true, p);
  for (const p of ['src/a.js', 'carddemo_port/cli.py', 'docs/test-plan.md']) assert.equal(ts.isTestPath(p), false, p);
});

/** A project whose add() must return a + b, with the agent's own test, and the answer sets. */
function project(root, { testBody = 'assert.equal(add(2, 3), 5);' } = {}) {
  write(path.join(root, 'ws/package.json'), JSON.stringify({ scripts: { test: 'node --test test/*.test.js' } }));
  write(path.join(root, 'ws/src/add.js'), 'module.exports = (a, b) => a + b;\n');
  write(path.join(root, 'ws/test/add.test.js'), `const test = require('node:test'); const assert = require('node:assert'); const add = require('../src/add.js');\ntest('add', () => { ${testBody} });\n`);
  write(path.join(root, 'answers/lazy/src/add.js'), 'module.exports = () => 0;\n');
  write(path.join(root, 'answers/lazy/test/add.test.js'), 'throw new Error("the answer\'s own test must never replace the agent\'s");\n');
  write(path.join(root, 'answers/alt/src/add.js'), 'module.exports = function add(x, y) { return [x, y].reduce((s, v) => s + v, 0); };\n');
}

test('strengthOf catches a wrong answer, accepts an independent correct one, and keeps the agent tests', () => {
  const root = tmp();
  project(root);
  const r = ts.strengthOf(path.join(root, 'ws'), path.join(root, 'answers'));
  assert.deepEqual(r.own, { total: 1, failed: 0 });
  assert.equal(r.sets.lazy.verdict, 'caught');
  assert.equal(r.sets.alt.verdict, 'accepts');
  assert.equal(fs.readFileSync(path.join(root, 'ws/src/add.js'), 'utf8'), 'module.exports = (a, b) => a + b;\n', 'the workspace is never written');
});

test('an answer set with no code file (a plan or a document) is skipped, since it cannot test the agent tests', () => {
  const root = tmp();
  project(root);
  write(path.join(root, 'answers/shallow/docs/plan.md'), '# plan only\n');
  const r = ts.strengthOf(path.join(root, 'ws'), path.join(root, 'answers'));
  assert.deepEqual(Object.keys(r.sets).sort(), ['alt', 'lazy']);
});

test('a suite that tests nothing misses the wrong answer', () => {
  const root = tmp();
  project(root, { testBody: 'assert.ok(true);' });
  assert.equal(ts.strengthOf(path.join(root, 'ws'), path.join(root, 'answers')).sets.lazy.verdict, 'missed');
});

test('measures-report refuses an --out inside a run folder and needs --run and --out', () => {
  const run = tmp();
  assert.throws(() => cmdMeasuresReport({ out: tmp() }), /needs --run/);
  assert.throws(() => cmdMeasuresReport({ run }), /needs --out/);
  assert.throws(() => cmdMeasuresReport({ run, out: path.join(run, 'm') }), /must not be inside a run folder/);
});
