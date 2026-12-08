// SPDX-License-Identifier: Apache-2.0
'use strict';

// Complete pairs (report --complete-pairs). A study that stops at its credit cap leaves some (task, replicate) cells run by one arm
// only. This keeps the cells every arm finished, lists the rest, and gives the per-batch table (cost, quality delta with its interval).
// A cell is a task and the replicate folder it ran in (rN): a merged run keeps that folder in sourceDir, a single folder has its replicate.
// The batch is the folder above the task in <step>/<batch>/<task>/<arm>/rN; a single folder has none.

const path = require('node:path');
const D = require('./doc.js');
const { pairedCellCI } = require('./stats.js');
const { qualityOfRun } = require('./scores.js');

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const fmt = (v, d = 1) => (finite(v) ? v.toFixed(d) : 'n/a');
const signed = (v) => (finite(v) ? `${v >= 0 ? '+' : ''}${v.toFixed(1)}` : 'n/a');

function cellOf(x) {
  const src = x.sourceDir ?? null;
  return { task: x.taskId, rep: src ? path.basename(src) : `r${x.replicate}`, batch: src ? path.basename(path.dirname(path.dirname(path.dirname(src)))) : null };
}

/**
 * Drops, in place, every run (and its judgments) outside a complete pair: a (task, replicate) cell that some arm did not finish.
 * A budget_skipped run is not finished. Returns { pairs: [{task, batch, rep}], unpaired: [{task, batch, rep, have, missing}] }, both sorted.
 */
function dropUnpaired(run) {
  const finished = (run.runs ?? []).filter((x) => x.result?.status !== 'budget_skipped');
  const arms = [...new Set((run.runs ?? []).map((x) => x.armId))].sort();
  const cells = new Map();
  for (const x of finished) {
    const c = cellOf(x);
    const key = `${c.task}\u0000${c.rep}`;
    if (!cells.has(key)) cells.set(key, { ...c, have: new Set() });
    cells.get(key).have.add(x.armId);
  }
  const pairs = [];
  const unpaired = [];
  for (const c of cells.values()) {
    const missing = arms.filter((a) => !c.have.has(a));
    if (missing.length) unpaired.push({ task: c.task, batch: c.batch, rep: c.rep, have: [...c.have].sort(), missing });
    else pairs.push({ task: c.task, batch: c.batch, rep: c.rep });
  }
  const order = (a, b) => (a.task + a.rep < b.task + b.rep ? -1 : 1);
  pairs.sort(order);
  unpaired.sort(order);
  const keep = new Set(pairs.map((c) => `${c.task}\u0000${c.rep}`));
  const kept = new Set();
  run.runs = run.runs.filter((x) => {
    const c = cellOf(x);
    const ok = x.result?.status !== 'budget_skipped' && keep.has(`${c.task}\u0000${c.rep}`);
    if (ok) kept.add(`${x.armId}|${x.taskId}|${x.replicate}`);
    return ok;
  });
  // shortcut: only judgments.json's rubric, pairwise and graded lists are filtered; the quality-pack file is read by arm and keeps unpaired runs, upgrade when a paired pack table is needed.
  if (run.judgments) for (const k of ['rubric', 'pairwise', 'graded']) if (Array.isArray(run.judgments[k])) run.judgments[k] = run.judgments[k].filter((j) => kept.has(`${j.armId}|${j.taskId}|${j.replicate}`));
  return { pairs, unpaired };
}

/** One sentence for the report header, or null when every run was paired. */
function pairsNote(info) {
  if (!info.unpaired.length) return null;
  return `Complete pairs only: ${info.pairs.length} pair(s) scored; ${info.unpaired.length} unpaired cell(s) left out of every table and listed in the section "Complete pairs".`;
}

// Per arm and batch: the paired-by-task quality delta against the baseline, and the cost, quality and clean passes of both sides.
function batchRow(arm, batch, tasks, rows, { baseline, weights }) {
  const mine = (a) => rows.filter((r) => r.arm === a && tasks.has(r.task));
  const q = (rs) => rs.map((r) => qualityOfRun(r, weights)?.score).filter(finite);
  const cells = [...tasks].map((t) => ({ head: q(rows.filter((r) => r.arm === arm && r.task === t)), base: q(rows.filter((r) => r.arm === baseline && r.task === t)) }));
  const ci = pairedCellCI(cells);
  const head = mine(arm);
  const base = mine(baseline);
  const credits = (rs) => mean(rs.map((r) => r.credits).filter(finite));
  const passes = (rs) => `${rs.filter((r) => r.outcome === 'good').length}/${rs.length}`;
  const interval = ci.ciLow === null ? 'n/a' : `[${signed(ci.ciLow)}, ${signed(ci.ciHigh)}]`;
  return [arm, batch, String(head.length), `${fmt(credits(base), 2)} vs ${fmt(credits(head), 2)}`, `${fmt(mean(q(base)))} vs ${fmt(mean(q(head)))}`, `${signed(ci.delta)} ${interval}`, `${passes(base)} vs ${passes(head)}`];
}

/** The "Complete pairs" blocks: the per-batch table and the unpaired list. `rows` are the report's rows, already limited to the pairs. */
function pairsBlocks(info, rows, { baseline, weights, unit }) {
  const heads = [...new Set(rows.map((r) => r.arm))].filter((a) => a !== baseline).sort();
  const batches = [...new Set(info.pairs.map((c) => c.batch ?? '-'))].sort();
  const tasksOf = (b) => new Set(info.pairs.filter((c) => (c.batch ?? '-') === b).map((c) => c.task));
  const all = new Set(info.pairs.map((c) => c.task));
  const body = heads.flatMap((arm) => [...batches.map((b) => batchRow(arm, b, tasksOf(b), rows, { baseline, weights })), batchRow(arm, 'all', all, rows, { baseline, weights })]);
  const blocks = [D.h(2, 'Complete pairs'), D.p(`${info.pairs.length} (task, replicate) cell(s) were finished by every arm and are scored; ${info.unpaired.length} cell(s) were not and are listed apart. Quality delta is the arm minus ${baseline} in points, paired by task, with a 95% t interval over tasks (n/a under two tasks).`)];
  blocks.push(D.table(['arm', 'batch', 'runs', `${unit} per run (${baseline} vs arm)`, `quality /100 (${baseline} vs arm)`, 'quality delta [95% CI]', `clean passes (${baseline} vs arm)`], body));
  blocks.push(D.h(3, 'Unpaired tasks'));
  if (info.unpaired.length) blocks.push(D.table(['task', 'batch', 'replicate', 'finished by', 'missing'], info.unpaired.map((u) => [u.task, u.batch ?? '-', u.rep, u.have.join(', '), u.missing.join(', ')])));
  else blocks.push(D.p('None: every cell was finished by every arm.'));
  return blocks;
}

module.exports = { dropUnpaired, pairsNote, pairsBlocks };
