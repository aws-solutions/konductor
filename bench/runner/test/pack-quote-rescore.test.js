// SPDX-License-Identifier: Apache-2.0
'use strict';

// The free re-score of stored pack verdicts with quote scorer 2 (ops/pack-rescore/quote-rescore.js): only the quote check
// runs again, a verdict moves back up to the judge's own raw verdict at most, and arms are labelled blind. No model call.

const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../../judge/pack/index.js');
const { rescoreRecordQuotes, blindArms, splitCounts } = require('../../ops/pack-rescore/quote-rescore.js');

const pack = P.loadPack('quality');
const BUNDLE = '## Files created or changed (1)\n### src/a.js (created)\nconst a = 1;\n';
const CHANGES = '--- src/a.js (created: +1 -0)\n+const a = 1;\n';
const entry = (verdictRaw, evidence, verdict) => ({ id: 'chg-scoped', dimension: 'change-discipline', status: 'judged', verdict, verdictRaw, evidence, evidenceFound: verdict === verdictRaw, ...(verdict !== verdictRaw ? { evidenceDowngraded: true } : {}) });
const rec = (judge, e) => ({ judge, armId: 'x', packRevision: pack.revision, criteria: [e, { id: 'auto-x', dimension: 'change-discipline', status: 'auto', verdict: 'pass' }], dimensions: {} });

test('a quote found in the changes section lifts the verdict back to the raw one; a missing quote, raw fail and auto entries stay', () => {
  const ctx = { pack, bundleText: BUNDLE, changesText: CHANGES };
  const lifted = rescoreRecordQuotes(rec('q', entry('pass', '--- src/a.js (created: +1 -0)', 'partial')), ctx);
  assert.deepEqual([lifted.criteria[0].verdict, lifted.criteria[0].evidenceFound, lifted.criteria[0].quoteScorer, lifted.criteria[0].evidenceDowngraded], ['pass', true, 2, undefined]);
  const none = rescoreRecordQuotes(rec('q', entry('pass', '(nothing in the output)', 'partial')), ctx);
  assert.deepEqual([none.criteria[0].verdict, none.criteria[0].evidenceDowngraded], ['partial', true]);
  const fail = rescoreRecordQuotes(rec('q', entry('fail', 'invented text here', 'fail')), ctx);
  assert.equal(fail.criteria[0].verdict, 'fail');
  assert.deepEqual(lifted.criteria[1], { id: 'auto-x', dimension: 'change-discipline', status: 'auto', verdict: 'pass' });
  assert.ok(lifted.dimensions['change-discipline'], 'dimensions recomputed');
});

test('blindArms labels arms by a hash of the id, never by the id', () => {
  const l = blindArms(['beta', 'alpha', 'beta']);
  assert.deepEqual(Object.values(l).sort(), ['arm A', 'arm B']);
  assert.ok(!Object.values(l).some((v) => /alpha|beta/.test(v)));
  assert.deepEqual(blindArms(['alpha', 'beta']), l, 'order of input does not matter');
});

test('splitCounts counts splits before and after, and the quote-only splits the new scorer clears', () => {
  const before = [rec('a', entry('pass', 'q', 'pass')), rec('b', entry('pass', 'q', 'pass')), rec('c', entry('pass', 'q', 'partial'))];
  const after = [rec('a', entry('pass', 'q', 'pass')), rec('b', entry('pass', 'q', 'pass')), rec('c', entry('pass', 'q', 'pass'))];
  const c = splitCounts([{ before, after }])['chg-scoped'];
  assert.deepEqual(c, { cells: 1, splitBefore: 1, splitAfter: 0, quoteSplitsBefore: 1, quoteSplitsCleared: 1, missesBefore: 1, missesAfter: 0 });
});
