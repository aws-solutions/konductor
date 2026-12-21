// SPDX-License-Identifier: Apache-2.0
'use strict';

// Size lint (FW-25): two limits, each with its own baseline of the functions it tolerates. No non-test bench function over 150
// lines beyond size-lint-baseline.json, and none over 130 beyond size-lint-130-baseline.json; in scripts/bench/, none over 130
// beyond size-lint-skill-bench-130-baseline.json. Each baseline only shrinks: a new
// long function fails, and so does a listed one that is now short or gone (remove it). The scanner (bench/scripts/fn-sizes.js)
// and the baseline rule are checked on small sources first.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { functionSizes, benchFiles, skillBenchFiles, over, againstBaseline } = require('../../scripts/fn-sizes.js');

// scripts/bench/ (the skill benchmark merged 2026-12-04) has its own 130 baseline, empty since D-406 (its 14 long
// functions were split); a function over 150 is also over 130, so one baseline covers both limits there.
const LIMITS = [
  { limit: 150, files: benchFiles, baseline: path.join(__dirname, 'size-lint-baseline.json') },
  { limit: 130, files: benchFiles, baseline: path.join(__dirname, 'size-lint-130-baseline.json') },
  { limit: 130, files: skillBenchFiles, baseline: path.join(__dirname, 'size-lint-skill-bench-130-baseline.json') },
  // Code grade v21 (12-21) counted 14 skill-bench functions over 100 lines for the first time; this ratchet holds them
  // until D-480 splits them (no split while a paid run is live).
  { limit: 100, files: skillBenchFiles, baseline: path.join(__dirname, 'size-lint-skill-bench-100-baseline.json') },
];
const body = (n) => Array.from({ length: n }, (_, i) => `  x += ${i};`).join('\n');

test('fn-sizes: counts head to closing brace for each function form', () => {
  const src = [
    'function a({ x, y } = {}) {', body(3), '}',
    'const b = async (p, { q }) => {', body(2), '};',
    'class C {', '  m(z) {', body(1), '  }', '}',
    'const o = { k: (v) => {', body(1), '} };',
  ].join('\n');
  const got = Object.fromEntries(functionSizes(src).map((s) => [s.name, s.lines]));
  assert.deepEqual(got, { a: 5, b: 4, m: 3, k: 3 });
});

test('fn-sizes: braces in strings, templates, comments and regexes do not count', () => {
  const src = [
    'function f() {',
    "  const s = '}}' + \"{\" + `a ${'}'} b }`; // } comment",
    '  /* { */ const r = /[{}]+\\}/g;',
    '  return s.replace(r, "");',
    '}',
    'function g() { return 1; }',
  ].join('\n');
  assert.deepEqual(functionSizes(src).map((s) => [s.name, s.lines]), [['f', 5], ['g', 1]]);
});

test('fn-sizes: the file list leaves out tests and task content', () => {
  const files = benchFiles();
  assert.ok(files.includes('runner/lib/orchestrate.js'));
  assert.ok(!files.some((f) => /(^|\/)(test|fixtures|hidden|solutions|answers)\//.test(f) || f.endsWith('.test.js')));
});

test('fn-sizes: the skill benchmark file list is scripts/bench/ only, without tests', () => {
  const files = skillBenchFiles();
  assert.ok(files.includes('../scripts/bench/lib/judge-job.js'));
  assert.ok(files.every((f) => f.startsWith('../scripts/bench/') && !f.endsWith('.test.js')));
});

test('the 130 limit on a small source: a 131-line function is over it, a 130-line one is not, and the 150 limit lets both pass', () => {
  const sizes = functionSizes(['function long() {', body(129), '}', 'function edge() {', body(128), '}'].join('\n'));
  assert.deepEqual(sizes.map((s) => [s.name, s.lines]), [['long', 131], ['edge', 130]]);
  assert.deepEqual(sizes.filter((s) => s.lines > 130).map((s) => s.name), ['long']);
  assert.deepEqual(sizes.filter((s) => s.lines > 150), []);
});

test('againstBaseline: a function over the limit not in the baseline is fresh; a listed one now short or gone is stale', () => {
  const now = [{ file: 'a.js', name: 'kept', line: 1, lines: 140 }, { file: 'b.js', name: 'added', line: 9, lines: 131 }];
  const baseline = [{ file: 'a.js', name: 'kept' }, { file: 'c.js', name: 'split' }];
  const r = againstBaseline(now, baseline);
  assert.deepEqual(r.fresh.map((x) => x.name), ['added']);
  assert.deepEqual(r.stale.map((x) => x.name), ['split']);
  assert.deepEqual(againstBaseline(now.slice(0, 1), baseline.slice(0, 1)), { fresh: [], stale: [] });
});

for (const { limit, files, baseline: file } of LIMITS) {
  test(`size lint: no bench function over ${limit} lines beyond ${path.basename(file)}, and that baseline only shrinks`, () => {
    const baseline = JSON.parse(fs.readFileSync(file, 'utf8')).functions;
    const { fresh, stale } = againstBaseline(over(files(), limit), baseline);
    assert.deepEqual(fresh.map((r) => `${r.file}:${r.line} ${r.name} (${r.lines} lines)`), [], 'split these into named steps');
    assert.deepEqual(stale.map((b) => `${b.file} ${b.name}`), [], `these are now under ${limit} lines or gone: remove them from ${path.basename(file)}`);
  });
}
