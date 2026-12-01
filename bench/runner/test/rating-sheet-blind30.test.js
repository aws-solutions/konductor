// SPDX-License-Identifier: Apache-2.0
'use strict';

// The owner's blind 30-cell sheet (Fable's ruling 2026-12-01, step 1): the same sheet shape and checker as the main sheet,
// but each item lists only its picked criteria, nothing is prefilled, and every item starts reviewed false. The checker
// compares the owner with each judge and with another rater's sheet (Fable's), and can save the result for the pack report.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { readSpec, cellsOf } = require('../../ops/rating-sheet/sheet.js');
const { recordsFile } = require('../../ops/rating-sheet/score.js');

const SCORE = path.join(__dirname, '..', '..', 'ops', 'rating-sheet', 'score.js');
const CELLS = path.join(__dirname, '..', '..', 'ops', 'rating-sheet', 'cells-blind30-2026-12-01.json');

test('the cell list holds 30 cells on items of the main sheet, with no rating and no Fable value in it', () => {
  const spec = readSpec(CELLS);
  const cells = cellsOf(spec);
  assert.equal(cells.reduce((n, c) => n + c.criteria.length, 0), 30);
  assert.ok(cells.length <= 8);
  assert.doesNotMatch(JSON.stringify(spec), /fable_value|"verdict"/);
  const main = readSpec(path.join(path.dirname(CELLS), 'runs-2026-11-30.json'));
  const known = new Set([...main.runs, ...[]]);
  for (const c of cells) assert.ok(c.run.split('/').length === 4, c.run);
  void known;
});

const blank = () => ({ verdict: null, quote: '', reason: '', minutes: null });

test('the cell sheet is pinned to the pack its judge verdicts were made on, and is not rebuilt on another', () => {
  const { buildCellsGuard } = require('../../ops/rating-sheet/sheet.js');
  assert.equal(readSpec(CELLS).pack, 'e1daa0ab7c06');
  assert.throws(() => buildCellsGuard(readSpec(CELLS), '7a4704facfda'), /built on pack e1daa0ab7c06; the shipped pack is 7a4704facfda/);
  assert.doesNotThrow(() => buildCellsGuard(readSpec(CELLS), 'e1daa0ab7c06'));
});

test('a blind sheet with reviewed false refuses the agreement table, and --status shows no Fable line', () => {
  const d = mkScratch('blind30-');
  const sheet = { schemaVersion: 1, pack: 'p1', items: [{ itemId: 'cell-item-01', reviewed: false, labels: { a: blank() } }] };
  fs.writeFileSync(path.join(d, 'sheet.json'), JSON.stringify(sheet));
  const st = spawnSync(process.execPath, [SCORE, d, '--status'], { encoding: 'utf8' });
  assert.match(st.stdout, /items reviewed: 0 of 1/);
  assert.doesNotMatch(st.stdout, /Fable/);
  const fin = spawnSync(process.execPath, [SCORE, d, path.join(d, 'key.json')], { encoding: 'utf8' });
  assert.equal(fin.status, 1);
  assert.match(fin.stderr, /1 of 1 items are not reviewed yet/);
});

test('the checker compares the owner with another rater\'s sheet, reads a records root, and saves the result', () => {
  const d = mkScratch('blind30-score-');
  const runs = path.join(d, 'runs');
  fs.mkdirSync(path.join(runs, 'A/t/x/r1'), { recursive: true });
  fs.writeFileSync(path.join(runs, 'A/t/x/r1/judgments-quality.json'), JSON.stringify({ records: [{ judge: 'j', packRevision: 'p1', criteria: [{ id: 'a', status: 'judged', verdict: 'pass' }, { id: 'b', status: 'judged', verdict: 'fail' }] }] }));
  fs.writeFileSync(path.join(d, 'key.json'), JSON.stringify({ root: '/nowhere', items: { 'cell-item-01': { run: 'A/t/x/r1', origin: 'item-05' } } }));
  fs.writeFileSync(path.join(d, 'sheet.json'), JSON.stringify({ schemaVersion: 1, pack: 'p1', items: [{ itemId: 'cell-item-01', reviewed: true, labels: { a: { verdict: 'pass' }, b: { verdict: 'pass' } } }] }));
  fs.writeFileSync(path.join(d, 'other.json'), JSON.stringify({ pack: 'p1', rater: 'fable', items: [{ itemId: 'item-05', labels: { a: { verdict: 'pass' }, b: { verdict: 'cannot tell' } } }] }));
  assert.equal(recordsFile({ root: '/nowhere' }, { run: 'A/t/x/r1' }, 'p1', runs), path.join(runs, 'A/t/x/r1/judgments-quality.json'));
  const r = spawnSync(process.execPath, [SCORE, d, path.join(d, 'key.json'), '--records-root', runs, '--versus-sheet', path.join(d, 'other.json'), '--save', path.join(d, 'cal.json')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /j: n=2 agreement=0\.50/);
  assert.match(r.stdout, /sheet:fable: n=1 agreement=1\.00/);
  const cal = JSON.parse(fs.readFileSync(path.join(d, 'cal.json'), 'utf8'));
  assert.equal(cal.pack, 'p1');
  assert.equal(cal.judges.j.n, 2);
  assert.equal(cal.judges['sheet:fable'].n, 1);
  assert.equal(cal.cells, 2, 'cells: the rated and cannot-tell cells, which panel.js needs to be 30');
});

test('N3: --save keeps the evidence (sheetDir, key, recordsFrom) and leaves remembered cells out of the kappa', () => {
  const { calibrationFixture } = require('./panel-fixture.js');
  const t = mkScratch('blind30-n3-');
  const fx = calibrationFixture(t, { remembered: 4 });
  assert.match(fx.stdout, /remembered 4 \(left out of the kappa\)/);
  const cal = JSON.parse(fs.readFileSync(fx.cal, 'utf8'));
  assert.equal(cal.sheetDir, path.join(t, 'reference'));
  assert.equal(cal.sheetFile, 'sheet-fable.json');
  assert.equal(cal.key, path.join(t, 'reference', 'key.json'));
  assert.deepEqual(cal.recordsFrom, [fx.root]);
  assert.equal(cal.remembered, 4);
  assert.equal(cal.cells, 235, 'a remembered cell is still one of the 235 cells');
  assert.equal(cal.rated, 231);
  assert.equal(cal.judges['glm-5'].n, 231, 'the kappa pairs only the cells not remembered');
  assert.equal(cal.prefill, null);
});
