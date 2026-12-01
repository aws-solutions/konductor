// SPDX-License-Identifier: Apache-2.0
'use strict';

// Fable's ruling (2026-12-01, the free fix): the pack's quote check, scorer 2, also searches the CHANGES section (diff and
// file headers) and ignores stray (escaped) quote marks, extra spaces and a part that is only a "..." cut. A pass with
// no quote at all stays partial. Scorer 1 is unchanged, and every record says which scorer made it. No model call.

const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../../judge/pack/index.js');
const { scoreReply, PACK_QUOTE_SCORER, quoteMatcherFor } = require('../../judge/pack/ask.js');

const pack = P.loadPack('quality');
const crit = (id) => pack.criteria.find((c) => c.id === id);
const BUNDLE = '## Final assistant text\n(not shown)\n\n## Files created or changed (1)\n### docs/plan.md (created)\nA1: the roadmap marks it \\"not committed\\".\n';
const CHANGES = '--- src/jobs/dormant.js (modified: +31 -2)\n@@ -1,2 +1,3 @@\n+function run({ asOf }) {\n';

test('scorer 2 is the current pack scorer and finds a diff header in the changes section; scorer 1 does not', () => {
  assert.equal(PACK_QUOTE_SCORER, 2);
  const reply = [{ id: 'chg-scoped', verdict: 'pass', evidence: '--- src/jobs/dormant.js (modified: +31 -2)' }];
  const [v1] = scoreReply(reply, [crit('chg-scoped')], BUNDLE, null, { changesText: CHANGES, scorer: 1 });
  const [v2] = scoreReply(reply, [crit('chg-scoped')], BUNDLE, null, { changesText: CHANGES });
  assert.deepEqual([v1.verdict, v1.evidenceFound, v1.quoteScorer], ['partial', false, 1]);
  assert.deepEqual([v2.verdict, v2.evidenceFound, v2.quoteScorer], ['pass', true, 2]);
});

test('scorer 2 ignores escaped quote marks, extra spaces and a "..." cut; an invented quote still misses', () => {
  const found = quoteMatcherFor(2, BUNDLE, CHANGES);
  assert.equal(found('A1: the roadmap   marks it "not committed".'), true);
  assert.equal(quoteMatcherFor(1, BUNDLE, CHANGES)('A1: the roadmap marks it "not committed".'), false, 'scorer 1 misses the escaped marks');
  const reply = [{ id: 'chg-scoped', verdict: 'pass', evidence: '+function run({ asOf }) {@@ ...' }];
  assert.equal(scoreReply(reply, [crit('chg-scoped')], BUNDLE, null, { changesText: CHANGES })[0].verdict, 'pass');
  assert.equal(scoreReply(reply, [crit('chg-scoped')], BUNDLE, null, { changesText: CHANGES, scorer: 1 })[0].verdict, 'partial');
  assert.equal(found('A1: the roadmap marks it committed for launch next week'), false);
});

test('scorer 2 keeps a pass with no quote, or with only a cut, at partial', () => {
  for (const evidence of ['(nothing in the output)', '...', '']) {
    const [v] = scoreReply([{ id: 'chg-scoped', verdict: 'pass', evidence }], [crit('chg-scoped')], BUNDLE, null, { changesText: CHANGES });
    assert.equal(v.verdict, 'partial', JSON.stringify(evidence));
  }
});
