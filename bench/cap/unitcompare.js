// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-419: reads a trim record (`cap unit-stage --drop-piece ID`) against the whole-file record of the same unit. The trim
// record alone says "the trimmed unit beats no unit"; this says how far its per-task gaps sit from the whole file's, with
// the tasks that name the dropped piece apart, and, when each arm has a repeat (`--repeat K`), how much two answers of
// one arm differ. Free: it reads record files and the unit baseline, and makes no call.

const path = require('node:path');
const { taskGaps } = require('./unitrecord.js');
const { readJsonFile } = require('./checkedjson.js');

const READINGS = ['A', 'B'];
const DAY_MS = 24 * 60 * 60 * 1000;

const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
const num = (v) => typeof v === 'number';

/** The ids of the baseline tasks that name `piece` (a `piece` field holding one id or an array of ids), in baseline order. */
function pieceTasks(baseline, piece) {
  return baseline.batches.flatMap((b) => b.tasks).filter((t) => [].concat(t.piece ?? []).includes(piece)).map((t) => t.id);
}

/** Per task and reading, the quick-depth gap (with minus without) of one record: Map task -> { A, B }. */
function gapsOf(record) {
  return new Map(taskGaps(record.quick).map((g) => [g.task, { A: g.A, B: g.B }]));
}

/** Throws unless `records` are repeats of one arm: the same unit version, trim and baseline, each repeat once. */
function checkArm(label, records, first) {
  const seen = new Set();
  for (const r of records) {
    if (!r.quick) throw new Error(`a ${label} record has no quick depth block`);
    if (r.kind !== first.kind || r.name !== first.name) throw new Error(`the records are of different units (${first.kind}:${first.name} and ${r.kind}:${r.name})`);
    if (r.unit.sha256 !== first.unit.sha256) throw new Error(`a ${label} record was made from another unit version (${r.unit.sha256.slice(0, 12)}, the first has ${first.unit.sha256.slice(0, 12)})`);
    const n = r.repeat ?? 1;
    if (seen.has(n)) throw new Error(`the ${label} records name the same repeat twice (repeat ${n})`);
    seen.add(n);
  }
}

/** Mean absolute gap difference between the first and each later repeat of one arm, per reading: { pairs, meanAbs: { A, B } }. */
function noiseOf(records) {
  if (records.length < 2) return null;
  const maps = records.map(gapsOf);
  const meanAbs = {};
  let pairs = 0;
  for (const reading of READINGS) {
    const d = [];
    for (const [task, g] of maps[0]) for (const m of maps.slice(1)) if (num(g[reading]) && num(m.get(task)?.[reading])) d.push(Math.abs(g[reading] - m.get(task)[reading]));
    meanAbs[reading] = mean(d);
    if (reading === 'A') pairs = d.length;
  }
  return { pairs, meanAbs };
}

/**
 * Compares the trim arm with the whole-file arm.
 * @param {object} o
 * @param {object[]} o.whole whole-file records of one unit (readUnitRecord); more than one are repeats (`repeat` 2, 3, ...)
 * @param {object[]} o.trim trim records of one piece, the same shape
 * @param {string} o.baselinesDir the unit baselines folder; the unit's baseline both arms were answered against is read from it (its tasks may carry `piece`)
 * @returns {object} { piece, rows, groups, noise, windowDays }: a row per task with the first repeat's gaps whole, trim and
 *   their difference (trim minus whole); groups piece/other/all with the task count and mean difference per reading
 */
function compareUnitRecords({ whole, trim, baselinesDir }) {
  if (!whole?.length || !trim?.length) throw new Error('a comparison needs at least one whole-file record and one trim record');
  const baseline = readJsonFile(path.join(baselinesDir, `${whole[0].kind}-${whole[0].name}`, 'baseline.json'));
  const w = [...whole].sort((a, b) => (a.repeat ?? 1) - (b.repeat ?? 1));
  const t = [...trim].sort((a, b) => (a.repeat ?? 1) - (b.repeat ?? 1));
  for (const r of w) if (r.trim) throw new Error(`a record of ${r.kind}:${r.name} is a trim record; the whole-file arm has none`);
  for (const r of t) if (!r.trim) throw new Error(`a record of ${r.kind}:${r.name} is not a trim record (no --drop-piece)`);
  for (const r of t) if (r.trim.piece !== t[0].trim.piece) throw new Error(`a trim record trims "${r.trim.piece}" but the first trims "${t[0].trim.piece}"`);
  checkArm('whole-file', w, w[0]);
  checkArm('trim', t, w[0]);
  const piece = t[0].trim.piece;
  const named = new Set(pieceTasks(baseline, piece));
  const [wg, tg] = [gapsOf(w[0]), gapsOf(t[0])];
  const rows = [...wg.keys()].filter((id) => tg.has(id)).map((task) => {
    const diff = {};
    for (const r of READINGS) diff[r] = num(wg.get(task)[r]) && num(tg.get(task)[r]) ? tg.get(task)[r] - wg.get(task)[r] : null;
    return { task, onPiece: named.has(task), whole: wg.get(task), trim: tg.get(task), diff };
  });
  const group = (rs) => ({ tasks: rs.length, diff: Object.fromEntries(READINGS.map((r) => [r, mean(rs.map((x) => x.diff[r]).filter(num))])) });
  const days = Math.abs(Date.parse(t[0].createdAt) - Date.parse(w[0].createdAt)) / DAY_MS;
  return {
    unit: `${w[0].kind}:${w[0].name}`, piece, rows,
    groups: { piece: group(rows.filter((x) => x.onPiece)), other: group(rows.filter((x) => !x.onPiece)), all: group(rows) },
    noise: { whole: noiseOf(w), trim: noiseOf(t) },
    windowDays: Number.isFinite(days) ? Math.floor(days) : null,
  };
}

const f = (v) => (num(v) ? v.toFixed(2) : 'n/a');

/** The comparison as a markdown page: the group means first, then the per-task table. Differences are trim minus whole; below 0 the trim does worse. */
function renderComparison(c) {
  const g = (name, label) => `| ${label} | ${c.groups[name].tasks} | ${f(c.groups[name].diff.A)} | ${f(c.groups[name].diff.B)} |`;
  const noise = c.noise.whole || c.noise.trim
    ? ['', 'Noise between repeats (mean absolute difference of one task gap between two answers of the same arm):', '', '| arm | task pairs | reading A | reading B |', '|---|---|---|---|',
      ...['whole', 'trim'].filter((k) => c.noise[k]).map((k) => `| ${k} | ${c.noise[k].pairs} | ${f(c.noise[k].meanAbs.A)} | ${f(c.noise[k].meanAbs.B)} |`)]
    : ['', 'No repeat given: noise is not measured, so a small difference below cannot be told from a second answer.'];
  const window = c.windowDays
    ? [`Warning: the whole-file and trim answers are ${c.windowDays} day(s) apart; the same model id can drift between dates.`, '']
    : [];
  const pieceNote = c.groups.piece.tasks
    ? []
    : ['', `No baseline task names "${c.piece}"; the per-piece reading needs a piece field on its tasks, so only the all-task row is read.`];
  return [
    `# ${c.unit}: trim "${c.piece}" against the whole file`, '',
    'Gap = with arm minus without arm, panel median, quick depth. Difference = trim gap minus whole-file gap: below 0 the trimmed unit helps the answers less than the whole file.', '',
    ...window,
    '| tasks | count | mean difference A | mean difference B |', '|---|---|---|---|',
    g('piece', `tasks that name "${c.piece}" (${c.groups.piece.tasks})`), g('other', 'other tasks'), g('all', 'all tasks'),
    ...pieceNote, ...noise, '',
    '| task | names piece | whole A | trim A | diff A | whole B | trim B | diff B |', '|---|---|---|---|---|---|---|---|',
    ...c.rows.map((r) => `| ${r.task} | ${r.onPiece ? 'yes' : 'no'} | ${f(r.whole.A)} | ${f(r.trim.A)} | ${f(r.diff.A)} | ${f(r.whole.B)} | ${f(r.trim.B)} | ${f(r.diff.B)} |`), '',
  ].join('\n');
}

module.exports = { compareUnitRecords, renderComparison, pieceTasks };
