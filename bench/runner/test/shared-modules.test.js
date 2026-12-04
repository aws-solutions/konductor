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
  // [his module, the one implementation]
  ['scripts/bench/lib/gap-stats.js', 'bench/cap/gapstats.js'],
  ['scripts/bench/lib/sanitize.js', 'bench/cap/sanitize.js'],
  ['scripts/bench/lib/formats.js', 'bench/cap/baselineformats.js'],
];

for (const [his, ours] of PAIRS) {
  test(`${his} is the one implementation ${ours}`, () => {
    assert.equal(require(path.join(ROOT, his)), require(path.join(ROOT, ours)));
    const lines = fs.readFileSync(path.join(ROOT, his), 'utf8').split('\n').filter((l) => l.trim() && !l.trim().startsWith('//'));
    assert.equal(lines.length, 2, `${his} is a re-export: 'use strict' and one require`);
  });
}
