// SPDX-License-Identifier: Apache-2.0
'use strict';

// Fable's ruling (2026-12-01): pack numbers are provisional while two of the three judges pass almost every cell, and the
// report shows each judge's own score and its kappa against the owner's ratings beside the median. No model call.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { provisionalMark, qualityBlocks, readCalibration } = require('../../report/quality.js');
const { toMarkdown: renderBlocks } = require('../../report/doc.js');
const { mkScratch } = require('./scratch.js');

test('provisionalMark names how many judges pass most cells, and is null when at most one does or the panel is under three', () => {
  assert.equal(provisionalMark({ 'gpt-5.6-luna': 0.63, 'deepseek-3.2': 0.869, 'qwen3-coder-next': 0.876 }), 'provisional: two of three judges pass about 87% of cells');
  assert.equal(provisionalMark({ a: 0.9, b: 0.95, c: 0.81 }), 'provisional: three of three judges pass about 88% of cells');
  assert.equal(provisionalMark({ a: 0.63, b: 0.7, c: 0.85 }), null);
  assert.equal(provisionalMark({ a: 0.9, b: 0.95 }), null);
});

const summary = (extra = {}) => ({
  pack: { id: 'quality', revision: 'p1' }, disagreeScore: 0.25, judges: ['a', 'b', 'c'], note: 'n', staleBy: {}, stale: 0, errors: 0, usable: 2, spend: { usd: 1, credits: 0 },
  dimensions: [{ id: 'modularity', label: 'Modularity' }],
  groups: [{ id: 'x', label: 'arm A', dimensions: { modularity: { score: 90, n: 2, na: 0, noData: 0, disagree: false, byJudge: { a: 70, b: 95, c: 99 }, naReasons: [] } } }],
  process: [],
  ...extra,
});

test('the pack section carries the provisional mark in its heading, a note and the table caption', () => {
  const md = renderBlocks(qualityBlocks(summary({ provisional: 'provisional: two of three judges pass about 87% of cells' })));
  assert.match(md, /## Quality dimensions \(indicative, not in the quality score; provisional: two of three judges pass about 87% of cells\)/);
  assert.match(md, /PROVISIONAL: two of three judges pass about 87% of cells/);
  assert.match(md, /\*\*quality pack quotes: strict; provisional: two of three judges pass about 87% of cells\*\*/);
  assert.doesNotMatch(renderBlocks(qualityBlocks(summary())), /provisional/i);
});

test('each judge\'s own score sits beside its kappa against the owner, and a judge table gives pass share and kappa', () => {
  const calibration = { source: 'owner sheet', pack: 'p1', judges: { a: { n: 235, agreement: 0.63, kappa: 0.44 }, b: { n: 235, agreement: 0.42, kappa: 0.1 } } };
  const md = renderBlocks(qualityBlocks(summary({ calibration, passShare: { a: 0.63, b: 0.87, c: 0.88 } })));
  assert.match(md, /a 70\.0 \(kappa 0\.44\)<br>b 95\.0 \(kappa 0\.10\)<br>c 99\.0 \(kappa n\/a\)/);
  assert.match(md, /\| a \| 63% \| 0\.63 \| 0\.44 \| 235 \|/);
  assert.match(md, /\| c \| 88% \| n\/a \| n\/a \| 0 \|/);
});

test('readCalibration refuses a calibration made on another pack revision', () => {
  const d = mkScratch('calib-');
  const f = path.join(d, 'c.json');
  fs.writeFileSync(f, JSON.stringify({ pack: 'p0', judges: {} }));
  assert.throws(() => readCalibration(f, 'p1'), /calibration is on pack p0, not p1/);
  fs.writeFileSync(f, JSON.stringify({ pack: 'p1', judges: { a: { kappa: 0.4 } } }));
  assert.equal(readCalibration(f, 'p1').judges.a.kappa, 0.4);
});
