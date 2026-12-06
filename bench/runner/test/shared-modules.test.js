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

// Pairs that stay two modules on purpose (Fable and the owner, 2026-12-05). Each is recorded in DEBT D-369 with what
// would have to be decided to unify it, so a second copy is a decision on a list and not an accident.
const KEPT_TWO = [
  // [cap module, his module, why they stay two]
  ['bench/cap/labels.js', 'scripts/bench/lib/labels.js', 'dated rules, not unified'],
  ['bench/cap/passrules.js', 'scripts/bench/lib/readings-report.js', 'dated rules, not unified'],
  ['bench/cap/judgeinput.js', 'scripts/bench/lib/judge-input.js', 'redactors differ, unify at a new judging round'],
  ['bench/judge/redact.js', 'scripts/bench/lib/redact.js', 'redactors differ, unify at a new judging round'],
  ['bench/cap/baselineverify.js', 'scripts/bench/lib/baseline-manifest.js', 'two verifiers behind one validator'],
  ['bench/cap/stubprovider.js', 'scripts/bench/lib/stub-provider.js', 'stub providers share 4 names and nothing else'],
  // Kept two 2026-12-06 (mate, code review v6 fix 2; Fable to rule): the spend ledger and the two paid-call clients.
  ['bench/runner/lib/credit-ledger.js', 'scripts/bench/lib/ledger.js', 'a line after each call against a reservation before it'],
  ['bench/plugins/opencode/judge.js', 'scripts/bench/lib/opencode.js', 'two opencode judge clients, unify at a new judging round'],
  ['bench/plugins/claude-code/harness.js', 'scripts/bench/lib/claude-run.js', 'two Claude Code runners, unify after the ledger'],
];

for (const [cap, his, why] of KEPT_TWO) {
  test(`${cap} and ${his} stay two modules (${why}) and D-369 says so`, () => {
    assert.notEqual(require(path.join(ROOT, cap)), require(path.join(ROOT, his)));
    const debt = fs.readFileSync(path.join(ROOT, 'bench', 'DEBT.md'), 'utf8').split('\n').find((line) => line.startsWith('| D-369 |'));
    assert.ok(debt.includes(path.basename(cap)), `D-369 names ${path.basename(cap)}`);
    assert.ok(debt.includes(why), `D-369 gives the reason "${why}"`);
  });
}

test('the shared validator is the only format code: both verifiers read files through bench/cap/baselineformats.js', () => {
  const formats = require(path.join(ROOT, 'bench/cap/baselineformats.js'));
  assert.equal(require(path.join(ROOT, 'scripts/bench/lib/formats.js')), formats);
  for (const file of ['bench/cap/baselineverify.js', 'scripts/bench/lib/baseline.js']) {
    assert.match(fs.readFileSync(path.join(ROOT, file), 'utf8'), /baselineformats|\.\/formats/, file);
  }
});
