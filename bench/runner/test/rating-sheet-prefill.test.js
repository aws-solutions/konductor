// SPDX-License-Identifier: Apache-2.0
'use strict';

// The owner's rating sheet prefilled from Fable's blind ratings (owner decision 2026-12-01: he reviews them rather than rating
// from blank). Each item carries prefilled_from and reviewed, each rating Fable's own value, so the review shows what he changed;
// the agreement refuses to run until every item is reviewed and then reports the number of changes beside it. No run on disk.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { prefillSheet, reviewStatus, scoreSheet } = require('../../ops/rating-sheet/score.js');

const SCORE = path.join(__dirname, '..', '..', 'ops', 'rating-sheet', 'score.js');
const blank = () => ({ verdict: null, quote: '', reason: '', minutes: null });
const EMPTY = { schemaVersion: 1, pack: 'p1', verdictChoices: ['pass', 'partial', 'fail', 'cannot tell'], items: [
  { itemId: 'item-01', labels: { a: blank(), b: blank() } }, { itemId: 'item-02', labels: { c: blank() } }] };
const FABLE = { ...EMPTY, rater: 'fable (AI, not a person)', notes: {}, items: [
  { itemId: 'item-01', labels: { a: { verdict: 'pass', quote: 'q1', reason: 'r1', minutes: 3 }, b: { verdict: 'fail', quote: 'q2', reason: 'r2', minutes: 2 } } },
  { itemId: 'item-02', labels: { c: { verdict: 'cannot tell', quote: '', reason: 'r3', minutes: 1 } } }] };

test('prefillSheet copies Fable\'s ratings with her value beside each, prefilled_from and reviewed per item, and the rater note', () => {
  const s = prefillSheet(EMPTY, FABLE);
  assert.equal(s.rater, 'prefilled from an AI (Fable), reviewed by the owner');
  assert.equal(s.pack, 'p1');
  assert.deepEqual(s.items.map((i) => [i.itemId, i.prefilled_from, i.reviewed]), [['item-01', 'fable', false], ['item-02', 'fable', false]]);
  assert.deepEqual(s.items[0].labels.a, { verdict: 'pass', quote: 'q1', reason: 'r1', minutes: null, fable_value: { verdict: 'pass', quote: 'q1', reason: 'r1', minutes: 3 } });
  assert.equal(FABLE.items[0].labels.a.minutes, 3, 'the Fable sheet is not changed');
  assert.throws(() => prefillSheet(EMPTY, { ...FABLE, pack: 'p2' }), /pack p2, not the sheet's p1/);
  assert.throws(() => prefillSheet(EMPTY, { ...FABLE, items: [FABLE.items[0]] }), /item-02 is not rated in the Fable sheet/);
  const extra = structuredClone(FABLE);
  extra.items[1].labels.z = blank();
  assert.throws(() => prefillSheet(EMPTY, extra), /item-02: criteria differ/);
  const filled = structuredClone(EMPTY);
  filled.items[0].labels.a.verdict = 'pass';
  assert.throws(() => prefillSheet(filled, FABLE), /sheet.json already holds ratings/);
});

test('reviewStatus counts reviewed items and the ratings changed from Fable\'s, by criterion', () => {
  const s = prefillSheet(EMPTY, FABLE);
  s.items[0].reviewed = true;
  s.items[0].labels.b.verdict = 'partial';
  const r = reviewStatus(s);
  assert.deepEqual([r.reviewed, r.total, r.unreviewed], [1, 2, ['item-02']]);
  assert.deepEqual(r.changed, [{ itemId: 'item-01', criterion: 'b', fable: 'fail', owner: 'partial' }]);
  assert.equal(r.ratings, 3);
});

test('the checker prints the review state, and the agreement refuses until all items are reviewed, then names the changes', () => {
  const d = mkScratch('sheet-prefill-');
  fs.writeFileSync(path.join(d, 'sheet.json'), `${JSON.stringify(EMPTY)}\n`);
  fs.writeFileSync(path.join(d, 'fable.json'), `${JSON.stringify(FABLE)}\n`);
  const p = spawnSync(process.execPath, [SCORE, d, '--prefill', path.join(d, 'fable.json')], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d, 'sheet.empty.json'), 'utf8')), EMPTY);
  assert.equal(spawnSync(process.execPath, [SCORE, d, '--prefill', path.join(d, 'fable.json')], { encoding: 'utf8' }).status, 1, 'a second prefill is refused');
  const st = spawnSync(process.execPath, [SCORE, d, '--status'], { encoding: 'utf8' });
  assert.equal(st.status, 0, st.stderr);
  assert.match(st.stdout, /items reviewed: 0 of 2/);
  assert.match(st.stdout, /ratings changed from Fable's: 0 of 3/);
  assert.match(st.stdout, /still unreviewed: item-01, item-02/);
  const fin = spawnSync(process.execPath, [SCORE, d], { encoding: 'utf8' });
  assert.equal(fin.status, 1);
  assert.match(fin.stderr, /2 of 2 items are not reviewed yet \(item-01, item-02\): no agreement table until every item has "reviewed": true/);
  const s = JSON.parse(fs.readFileSync(path.join(d, 'sheet.json'), 'utf8'));
  for (const it of s.items) it.reviewed = true;
  s.items[1].labels.c.verdict = 'fail';
  fs.writeFileSync(path.join(d, 'sheet.json'), JSON.stringify(s));
  const st2 = spawnSync(process.execPath, [SCORE, d, '--status'], { encoding: 'utf8' });
  assert.match(st2.stdout, /ratings changed from Fable's: 1 of 3\n  item-02 c: cannot tell -> fail/);
  assert.match(st2.stdout, /still unreviewed: none/);
});

test('the sheet doc carries the run list\'s how-to for the prefilled review, right under the title', () => {
  const P = require('../../judge/pack/index.js');
  const { sheetMarkdown, readSpec } = require('../../ops/rating-sheet/sheet.js');
  const spec = readSpec(path.join(__dirname, '..', '..', 'ops', 'rating-sheet', 'runs-2026-11-30.json'));
  assert.equal(spec.howTo.lines.length, 6);
  const md = sheetMarkdown({ pack: P.loadPack('quality'), items: [], howTo: spec.howTo.lines });
  const head = md.slice(0, md.indexOf('Rate each listed criterion'));
  assert.match(head, /## How to review \(the sheet is prefilled from Fable's ratings\)\n\n1\. /);
  for (const w of ['sheet.json', '"reviewed": true', 'score.js', '--status', 'cannot tell', 'your own view']) assert.ok(head.includes(w), w);
});

test('the sheet builder never overwrites a sheet.json that holds ratings or a prefill', () => {
  const { assertNoRatings } = require('../../ops/rating-sheet/sheet.js');
  const d = mkScratch('sheet-guard-');
  assertNoRatings(d);
  fs.writeFileSync(path.join(d, 'sheet.json'), JSON.stringify(EMPTY));
  assertNoRatings(d);
  fs.writeFileSync(path.join(d, 'sheet.json'), JSON.stringify(prefillSheet(EMPTY, FABLE)));
  assert.throws(() => assertNoRatings(d), /holds ratings; nothing written/);
});

test('the agreement reads the pack rejudge\'s copy of a run (followup/pack-<rev>/runs, as run-pack-rejudge.sh writes it) before the key\'s blind root', () => {
  const { recordsFile } = require('../../ops/rating-sheet/score.js');
  const d = mkScratch('sheet-records-');
  const blind = path.join(d, 'followup', 'blind', 'runs');
  const rejudged = path.join(d, 'followup', 'pack-p1', 'runs');
  const q = (rev) => JSON.stringify({ records: [{ judge: 'j', packRevision: rev, criteria: [] }] });
  for (const [root, rev] of [[blind, 'p0'], [rejudged, 'p1']]) {
    fs.mkdirSync(path.join(root, 'A', 't', 'vanilla', 'r1'), { recursive: true });
    fs.writeFileSync(path.join(root, 'A', 't', 'vanilla', 'r1', 'judgments-quality.json'), q(rev));
  }
  const key = { root: blind, items: { 'item-01': { run: 'A/t/vanilla/r1' } } };
  assert.equal(recordsFile(key, key.items['item-01'], 'p1'), path.join(rejudged, 'A/t/vanilla/r1', 'judgments-quality.json'));
  assert.equal(recordsFile(key, key.items['item-01'], 'p0'), path.join(blind, 'A/t/vanilla/r1', 'judgments-quality.json'), 'no rejudge on that pack: the key root');
});

test('the agreement result carries the number of ratings the owner changed from Fable\'s', () => {
  const s = prefillSheet(EMPTY, FABLE);
  for (const it of s.items) it.reviewed = true;
  s.items[0].labels.b.verdict = 'pass';
  const records = { 'item-01': [{ judge: 'j', criteria: [{ id: 'a', status: 'judged', verdict: 'pass' }, { id: 'b', status: 'judged', verdict: 'pass' }] }] };
  const out = scoreSheet({ sheet: s, records });
  assert.deepEqual(out.prefill, { from: 'fable', changed: 1, ratings: 3 });
  assert.equal(out.judges.j.agreement, 1);
  assert.equal(scoreSheet({ sheet: EMPTY, records: {} }).prefill, null);
});
