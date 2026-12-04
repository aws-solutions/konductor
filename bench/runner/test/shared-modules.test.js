// SPDX-License-Identifier: Apache-2.0
'use strict';

// One implementation for each module that both benches had a copy of (the skill benchmark's scripts/bench/lib and
// cap). The implementation lives in bench/; his path is a one-line re-export of it until his callers move. A pair is
// listed here in the commit that unifies it, so a second copy cannot come back.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..', '..');
const PAIRS = [
  // [the path that re-exports, the one implementation]; the implementation sits where the superset's other code is
  ['scripts/bench/lib/gap-stats.js', 'bench/cap/gapstats.js'],
  ['scripts/bench/lib/sanitize.js', 'bench/cap/sanitize.js'],
  ['scripts/bench/lib/formats.js', 'bench/cap/baselineformats.js'],
  ['bench/cap/doseladder.js', 'scripts/bench/lib/dose-ladder.js'],
  ['bench/cap/gaptext.js', 'scripts/bench/lib/report-text.js'],
  ['bench/cap/checkedjson.js', 'scripts/bench/lib/read-file.js'],
];

for (const [shim, impl] of PAIRS) {
  test(`${shim} is the one implementation ${impl}`, () => {
    assert.equal(require(path.join(ROOT, shim)), require(path.join(ROOT, impl)));
    const lines = fs.readFileSync(path.join(ROOT, shim), 'utf8').split('\n').filter((l) => l.trim() && !l.trim().startsWith('//'));
    assert.equal(lines.length, 2, `${shim} is a re-export: 'use strict' and one require`);
  });
}
