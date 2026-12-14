// SPDX-License-Identifier: Apache-2.0
// D-454: the Bench tests workflow must run on every path the bench's code and tests reach. The bench requires modules
// of scripts/bench/ (the skill bench), so a push that changes only scripts/bench/ changes bench code; with a filter of
// bench/** alone it got no run (675eabfe8). This test reads every relative require in bench/**/*.js, keeps the targets
// outside bench/, and checks that the push and pull_request filters both cover them, and that the workflow also runs
// the skill bench's own tests (make bench-check) with their folder in the filter. No model call.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..', '..');
const WORKFLOW = path.join(ROOT, '.github', 'workflows', 'bench-tests.yml');

/** The `paths:` lists of the workflow, in file order (push, then pull_request). */
function pathFilters(text) {
  return [...text.matchAll(/^\s*paths:\s*\[(.*)\]\s*$/gm)].map((m) => [...m[1].matchAll(/'([^']+)'/g)].map((q) => q[1]));
}

/** Every path outside bench/ (such as `scripts/bench/lib/ledger.js`) that a bench JS file requires by a relative path. */
function requiredOutside() {
  const files = execFileSync('git', ['-C', ROOT, 'ls-files', 'bench'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\n').filter((f) => f.endsWith('.js'));
  const out = new Set();
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch { continue; }
    for (const m of text.matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
      const abs = path.resolve(ROOT, path.dirname(f), m[1]);
      // A require string inside a fixture (code a test writes to a scratch folder) names no file of the repo.
      if (![abs, `${abs}.js`, path.join(abs, 'index.js')].some((p) => fs.existsSync(p))) continue;
      const rel = path.relative(ROOT, abs);
      if (!rel.startsWith('..') && !rel.startsWith(`bench${path.sep}`)) out.add(rel.split(path.sep).join('/'));
    }
  }
  return [...out].sort();
}

/** True when a glob of `filter` matches `target`: the same path, or a `<folder>/**` glob that holds it. */
const covers = (filter, target) =>
  filter.some((glob) => glob === target || glob === `${target}/**` || (glob.endsWith('/**') && target.startsWith(glob.slice(0, -2))));

test('the Bench tests filters cover every folder outside bench/ that the bench requires', () => {
  const text = fs.readFileSync(WORKFLOW, 'utf8');
  const filters = pathFilters(text);
  assert.equal(filters.length, 2, 'one paths list for push and one for pull_request');
  assert.deepEqual(filters[0], filters[1], 'push and pull_request watch the same paths');
  const needed = requiredOutside();
  assert.ok(needed.some((file) => file.startsWith('scripts/bench/')), `the bench requires scripts/bench (found: ${needed.join(', ')})`);
  const missing = needed.filter((file) => !covers(filters[0], file));
  assert.deepEqual(missing, [], 'add these paths (or a folder glob that holds them) to both paths lists of bench-tests.yml');
});

test('the workflow runs the skill bench tests, and their folder is in the filters', () => {
  const text = fs.readFileSync(WORKFLOW, 'utf8');
  assert.match(text, /^\s*run: make bench-check\s*$/m, 'bench-tests.yml runs make bench-check (tests/scripts/bench)');
  const [push] = pathFilters(text);
  assert.ok(covers(push, 'tests/scripts/bench'), 'tests/scripts/bench/** is in the filters');
  assert.match(fs.readFileSync(path.join(ROOT, 'Makefile'), 'utf8'), /^bench-check:\n\tnode --test tests\/scripts\/bench\/\*\.test\.js$/m);
});

test('pathFilters and covers read the list form the workflow uses', () => {
  assert.deepEqual(pathFilters("on:\n  push:\n    paths: ['bench/**', 'x.yml']\n"), [['bench/**', 'x.yml']]);
  assert.equal(covers(['scripts/bench/**'], 'scripts/bench/lib/ledger.js'), true);
  assert.equal(covers(['scripts/bench/**'], 'tests/scripts/bench'), false);
  assert.equal(covers(['tests/scripts/stats.js'], 'tests/scripts/stats.js'), true);
  assert.equal(covers(['bench/**'], 'scripts/bench/bench.js'), false);
  assert.equal(covers(['scripts/bench/**'], 'scripts/benchmark.js'), false);
});
