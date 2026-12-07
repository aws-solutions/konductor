// SPDX-License-Identifier: Apache-2.0
'use strict';

// B-035 step 3: the scenario tools sit in bench/authoring/ (pack authoring) and bench/core/stats/ (statistics and run
// rules); each old path under bench/scenarios/ is a short stub that returns the same module, so no caller changed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const BENCH = path.join(__dirname, '..', '..');
const AUTHORING = ['content-lock', 'ready', 'lint', 'lint-files', 'files', 'emit', 'pack-suite', 'dates', 'cli',
  'lib/config', 'lib/dry-run', 'lib/score', 'lib/stage', 'lib/workspace', 'lib/answers', 'lib/git-answers', 'lib/prompt'];
// The statistics files that import runner/, report/ or cap/ (prereg, coverage, bootstrap, wave-retry) sit in authoring/: bench/core/ may
// require only core (import-layers.test.js). The pure ones (protocol, split, load-cuts) are in core/stats/.
const AUTHORING_STATS = ['prereg', 'coverage', 'bootstrap', 'wave-retry'];
const STATS = ['protocol', 'split', 'load-cuts'];
const PAIRS = [...[...AUTHORING, ...AUTHORING_STATS].map((f) => [`scenarios/${f}.js`, `authoring/${f}.js`]), ...STATS.map((f) => [`scenarios/${f}.js`, `core/stats/${f}.js`])];
const at = (rel) => path.join(BENCH, rel);

test('each old scenarios/ path is a stub of at most 6 lines that exports the new module itself', () => {
  for (const [oldRel, newRel] of PAIRS) {
    const lines = fs.readFileSync(at(oldRel), 'utf8').trimEnd().split('\n');
    assert.ok(lines.length <= 6, `${oldRel} has ${lines.length} lines`);
    assert.match(lines[0], /SPDX-License-Identifier: Apache-2.0/, oldRel);
    assert.ok(fs.existsSync(at(newRel)), `${newRel} is missing`);
    assert.equal(require(at(oldRel)), require(at(newRel)), `${oldRel} is not the module ${newRel}`);
  }
});

test('the new modules do not reach back into scenarios/ except for the konductor-specific tools that stay there', () => {
  const stay = /require\('(?:\.\.\/)+scenarios\/(?:pilot-table|spot-review|konductor\/levels)\.js'\)/;
  for (const [, newRel] of PAIRS) {
    const bad = fs.readFileSync(at(newRel), 'utf8').split('\n').filter((l) => /require\(.*scenarios\//.test(l) && !stay.test(l));
    assert.deepEqual(bad, [], newRel);
  }
});

// A JSON file cannot be a stub. The harness reads core/stats/load-fairness.json; the old copy stays until step 5 (git rm) so
// no pinned tree or doc link breaks, and the two cannot differ meanwhile.
test('scenarios/load-fairness.json and core/stats/load-fairness.json are the same file until step 5 removes the old one', () => {
  const old = at('scenarios/load-fairness.json');
  if (!fs.existsSync(old)) return;
  assert.equal(fs.readFileSync(old, 'utf8'), fs.readFileSync(at('core/stats/load-fairness.json'), 'utf8'));
});

test('node bench/scenarios/content-lock.js still runs as a command through its stub', () => {
  const r = spawnSync(process.execPath, [at('scenarios/content-lock.js')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^ok: \d+ task\(s\) match content-lock\.json/m);
});

test('node bench/scenarios/wave-retry.js prints its usage and exits 64 without arguments, through its stub', () => {
  const r = spawnSync(process.execPath, [at('scenarios/wave-retry.js')], { encoding: 'utf8' });
  assert.equal(r.status, 64);
  assert.match(r.stderr, /usage: node wave-retry\.js/);
});
