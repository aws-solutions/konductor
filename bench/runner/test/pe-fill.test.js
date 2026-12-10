// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { collect, fill } = require('../../ops/workspace/pe-fill.js');

// A report.json cut down to the fields the fill reads: per arm and scope, hidden tests, judge means, credits.
const arm = (n, hidden, rubric, credits, extra = {}) => ({
  n, hidden: { runs: n, meanFraction: hidden }, rubric: { byJudge: Object.fromEntries(Object.entries(rubric).map(([j, mean]) => [j, { n, mean }])) }, credits: { total: credits }, ...extra,
});
const report = (o) => ({
  baseline: 'vanilla', run: { model: 'claude-sonnet-5.5' }, aaNoise: { available: false, floorPts: 5 },
  arms: { vanilla: { overall: arm(100, 0.8, { luna: 0.7 }, 700), design: arm(40, 0.7, { luna: 0.6 }, 300) }, k7: { overall: arm(100, 0.9, { luna: 0.71 }, 2100), design: arm(40, 0.9, { luna: 0.8 }, 1000) } },
  completePairs: { pairs: [{}, {}], unpaired: [{ task: 'tX', batch: 't1', rep: 'r3', have: ['vanilla'], missing: ['k7'] }] }, ...o,
});
const DRAFT = [
  '# T', '', 'Status: shell only.', '', '## 1. Answer', '', 'TBD. One paragraph.', 'Fill in this order: x', '', '## 2. What', '',
  '| Agent | Kiro CLI 3.7.0, model TBD (confirm) |', '| Cost | Credits per run. Actual: TBD. |', '',
  '## 3. Results (all TBD)', '', '| Measure | Plain Claude | konductor v2.1 | Gap | Noise (A/A) | Reading |', '|---|---|---|---|---|---|',
  '| Hidden-test pass rate, LITE | TBD | TBD | TBD | TBD | TBD |', '| Hidden-test pass rate, STANDARD | TBD | TBD | TBD | TBD | TBD |',
  '| Judged quality (Luna) | TBD | TBD | TBD | TBD | TBD |', '| Judged quality (Ergo) | TBD | TBD | TBD | TBD | TBD |', '| Credits per run | TBD | TBD | TBD | TBD | TBD |', '',
  'By type of work:', '', '| Task type | Tasks | Pass rate gap | Quality gap | Cost gap |', '|---|---|---|---|---|', '| TBD | TBD | TBD | TBD | TBD |', '',
  '## 4. Each', '', '| #446 | x | TBD: confirm | TBD |', '', '## 5. Limits', '', '- one', '- TBD: cap hit or partial run, skipped.', '',
].join('\n');

test('collect reads the arms, pooled judged quality and credits per run from two reports', () => {
  const d = collect({ lite: report(), standard: report(), ergo: null, judgeIds: { luna: 'luna', ergo: 'ergo' } });
  assert.equal(d.head, 'k7');
  assert.equal(d.model, 'claude-sonnet-5.5');
  assert.deepEqual([d.hidden.lite.base, d.hidden.lite.head], [80, 90]);
  assert.deepEqual([d.quality.luna.base, d.quality.luna.head], [70, 71]);
  assert.equal(d.quality.ergo, null);
  assert.deepEqual([d.credits.base, d.credits.head], [7, 21]);
  assert.equal(d.spent, 5600);
  assert.equal(d.unpaired.length, 2);
});

test('fill replaces every slot it has data for, leaves the rest as TBD, and a second fill gives the same text', () => {
  const d = collect({ lite: report(), standard: report(), ergo: null, judgeIds: { luna: 'luna', ergo: 'ergo' } });
  const out = fill(DRAFT, d);
  assert.match(out, /\| Hidden-test pass rate, LITE \| 80\.0 \| 90\.0 \| \+10\.0 \| none \(rule: 5\) \| above the 5-point rule \|/);
  assert.match(out, /\| Judged quality \(Luna\) \| 70\.0 \| 71\.0 \| \+1\.0 \| none \(rule: 5\) \| inside the 5-point rule: not a result \|/);
  assert.match(out, /\| Judged quality \(Ergo\) \| TBD \|/);
  assert.match(out, /\| Credits per run \| 7\.00 \| 21\.00 \| 3\.00x \|/);
  assert.match(out, /model claude-sonnet-5\.5/);
  assert.match(out, /Actual: 5,600 credits\./);
  assert.match(out, /\| design \| 80 runs \| \+20\.0 \| \+20\.0 \| 3\.33x \|/, 'a type row: hidden gap, quality gap, cost ratio');
  assert.match(out, /^- Run record: 2 unpaired cell\(s\) left out/m);
  assert.match(out, /## 3\. Results\n/);
  assert.match(out, /## 1\. Answer\n\nKonductor v2\.1 passed 90\.0% of the hidden tests against 80\.0%/);
  assert.ok(!/^Fill in this order/m.test(out), 'the old answer instructions are gone');
  assert.match(out, /#446 \| x \| TBD: confirm \| TBD/, 'a slot with no data is left alone');
  assert.equal(fill(out, d), out);
});

// A quality-pack study: report.json has no rubric scores (rubric null), the judged numbers come from summarizeStudy over the run folders.
const noRubric = (r) => ({ ...r, arms: Object.fromEntries(Object.entries(r.arms).map(([a, scopes]) => [a, Object.fromEntries(Object.entries(scopes).map(([s, c]) => [s, { ...c, rubric: null }]))])) });
const block = (baseMean, headMean, pairs, extra = {}) => ({ pairs, baseMean, headMean, gap: headMean - baseMean, ciLow: -0.4, ciHigh: 2.2, wins: 0, losses: 0, ties: pairs, ...extra });
const STUDY = {
  ...block(46.7, 47.6, 227, { wins: 44, losses: 35, ties: 148 }),
  byClass: { design: block(45.2, 48.0, 79) },
  agreement: { points: 4054, all3: 2266, pairwise: {} }, leftOut: ['a', 'b', 'c', 'd'], byPackRevision: { '8f23b0b7ba9a': 112, '7a4704facfda': 342 },
};

test('a quality-pack study fills the judged-quality row, the per-type quality gap, and the pair and agreement sentence from the run folders', () => {
  const d = collect({ lite: noRubric(report()), standard: noRubric(report()), ergo: null, study: STUDY });
  const out = fill(DRAFT, d);
  assert.match(out, /\| Judged quality, three judges \(227 pairs\) \| 46\.7 \| 47\.6 \| \+0\.9 \| none \(rule: 5\) \| inside the 5-point rule: not a result \|/);
  assert.ok(!/Judged quality \((Luna|Ergo)\)/.test(out), 'the one-judge rows are replaced');
  assert.match(out, /\| design \| 80 runs \| \+20\.0 \| \+2\.8 \| 3\.33x \|/);
  assert.match(out, /44 wins, 35 losses and 148 ties over 227 matched pairs/);
  assert.match(out, /all three judges gave the same mark on 55\.9% of 4,054 graded points/);
  assert.match(out, /4 runs have no score from three judges and are left out/);
  assert.match(out, /112 runs were judged on pack 8f23b0b7ba9a and 342 on pack 7a4704facfda/);
  assert.equal(fill(out, d), out);
});

// The review-cost summary the review-cost CLI writes: per arm, overall cell.
const cell = (o) => ({ runs: 10, credits: 100, byTime: 5, byCalls: 20, byText: 10, reviewSpawns: 8, runsWithReview: 4, reviewRoundsPerRun: 0.8, fixSpawnsPerRun: 0.2, requests: 50, allCalls: 120, ...o });
const COST = { overall: { arms: { vanilla: { all: cell({ credits: 40, byTime: 0, byCalls: 0, byText: 0, reviewSpawns: 0, runsWithReview: 0, reviewRoundsPerRun: 0 }) }, k7: { all: cell({}) } } } };

test('fillReviewCost writes the review section before section 4, once, and a second fill gives the same text', () => {
  const { fillReviewCost } = require('../../ops/workspace/pe-fill.js');
  const out = fillReviewCost(DRAFT, COST);
  assert.match(out, /## 3a\. Review \(maker-checker\) cost\n/);
  assert.match(out, /\| k7 \| 10 \| 10\.0 \| 0\.5 to 2\.0 \| 5\.0% to 20\.0% \| 0\.8 \| 4 of 10 \|/);
  assert.match(out, /\| vanilla \| 10 \| 4\.0 \| 0\.0 to 0\.0 \| 0\.0% to 0\.0% \| 0\.0 \| 0 of 10 \|/);
  assert.ok(out.indexOf('## 3a.') < out.indexOf('## 4.'), 'the section sits before section 4');
  assert.equal(fillReviewCost(out, COST), out);
});
