#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The free re-score of the blind v4 quality-pack verdicts against the shipped pack (DEBT D-329 to D-331): no model call.
// Each run is read with the shipped pack's gate; a stored verdict stands where its criterion is unchanged and still asked,
// a criterion now n/a is dropped, and a changed or new judged criterion waits for the paid rejudge (judge/pack/rescore.js).
//   node rescore.js ROOT [--extra DIR] [--json FILE]
// ROOT holds BATCH/TASK/ARM/rN run directories with judgments-quality.json; they are only read. --extra adds a task directory
// (the CardDemo copy). Prints the per-dimension table, vanilla against konductor-adaptive; --json writes the numbers.

const fs = require('node:fs');
const path = require('node:path');
const P = require('../../judge/pack/index.js');
const { rescoreRecord, dimensionSums, dimensionTable } = require('../../judge/pack/rescore.js');
const { openRun } = require('./open-run.js');

const ARMS = ['vanilla', 'konductor-adaptive'];

/** The run directories under `root` that hold a judgments-quality.json, sorted. */
function judgedRuns(root) {
  const out = [];
  const walk = (d, depth) => {
    if (fs.existsSync(path.join(d, 'judgments-quality.json'))) { out.push(d); return; }
    if (depth > 4) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory() && e.name !== 'judge') walk(path.join(d, e.name), depth + 1);
  };
  walk(root, 0);
  return out.sort();
}

/** The re-score of the run in `dir`, read with openRun; see rescoreOpened. */
function rescoreRun(dir, oldPacks, newPack, opts) {
  return rescoreOpened(openRun(dir, newPack, opts), oldPacks, newPack);
}

/**
 * The re-score of one opened run (`{ quality, plan }` as openRun returns it), with no file read. `oldPacks(revision)` gives
 * the pack a stored record was judged with. Returns per judge the dimension sums of what stands, per dimension the most
 * criteria any one judge waits on for a call, and the kept, dropped and needs-call counts over all judges.
 */
function rescoreOpened({ quality, plan }, oldPacks, newPack) {
  const items = plan.app.criteria;
  const fresh = new Map([...P.autoCriteria(newPack, items), ...P.absentCriteria(items)].map((c) => [c.id, c]));
  const judges = {};
  const waiting = {};
  const counts = { kept: 0, dropped: 0, needsCall: 0 };
  const dimOf = new Map(newPack.criteria.map((c) => [c.id, c.dimension]));
  for (const rec of quality.records.filter((r) => !r.judgeError)) {
    const oldPack = oldPacks(rec.packRevision);
    const r = rescoreRecord({ oldPack, newPack, app: plan.app, record: rec, fresh });
    judges[rec.judge] = dimensionSums(newPack, r.kept);
    counts.kept += r.kept.length; counts.dropped += r.dropped.length; counts.needsCall += r.needsCall.length;
    const mine = {};
    for (const id of r.needsCall) { const d = dimOf.get(id); mine[d] = (mine[d] ?? 0) + 1; }
    for (const [d, n] of Object.entries(mine)) waiting[d] = Math.max(waiting[d] ?? 0, n);
  }
  return { arm: plan.run.armId, task: plan.run.taskId, judges, waiting, counts, declared: plan.app.declared };
}

function formatTable(rows) {
  const cell = (c) => (c.score === null ? `n/a${c.waitingRuns ? ` (${c.waitingRuns} wait)` : ''}` : `${c.score.toFixed(1)} (n=${c.n}${c.waitingRuns ? `, ${c.waitingRuns} wait` : ''})${c.spread > 0.2 ? ' JUDGES DIFFER' : ''}`);
  return ['| dimension | vanilla | konductor-adaptive |', '|---|---|---|', ...rows.filter((r) => ARMS.some((a) => r.cells[a].n || r.cells[a].waitingRuns)).map((r) => `| ${r.label} | ${cell(r.cells.vanilla)} | ${cell(r.cells['konductor-adaptive'])} |`)].join('\n');
}

function main(argv) {
  const root = argv[0];
  const flag = (name) => { const i = argv.indexOf(name); return i < 0 ? null : argv[i + 1]; };
  const extraDirs = flag('--extra') ? [flag('--extra')] : [];
  const newPack = P.loadPack('quality');
  const kept = new Map();
  const oldPacks = (rev) => { if (!kept.has(rev)) kept.set(rev, P.loadPackRevision('quality', rev)); return kept.get(rev); };
  const runs = judgedRuns(root).map((d) => rescoreRun(d, oldPacks, newPack, { extraDirs }));
  const rows = dimensionTable(runs, ARMS, newPack.dimensions);
  const counts = runs.reduce((a, r) => ({ kept: a.kept + r.counts.kept, dropped: a.dropped + r.counts.dropped, needsCall: a.needsCall + r.counts.needsCall }), { kept: 0, dropped: 0, needsCall: 0 });
  console.log(`re-score of ${runs.length} runs against pack ${newPack.revision} (stored revisions ${[...kept.keys()].join(', ')}): ${counts.kept} verdicts stand, ${counts.dropped} dropped as n/a, ${counts.needsCall} wait for a call (judge-verdicts, all judges)`);
  console.log(formatTable(rows));
  console.log('n is the runs where the dimension has a score from 3 judges; "wait" counts runs where some criterion of it needs the paid rejudge, so the score covers only the criteria that stand.');
  if (flag('--json')) fs.writeFileSync(flag('--json'), `${JSON.stringify({ pack: newPack.revision, counts, rows, runs: runs.map(({ judges, ...r }) => r) }, null, 2)}\n`);
  return 0;
}

if (require.main === module) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`rescore: ${e.message}`); process.exit(1); }
}

module.exports = { judgedRuns, rescoreRun, rescoreOpened, formatTable };
