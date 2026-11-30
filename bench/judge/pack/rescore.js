// SPDX-License-Identifier: Apache-2.0
'use strict';

// Re-scoring stored quality-pack verdicts against a newer pack revision without a model call. A stored verdict carries over
// only where the criterion's text (question, anchors, evidence rule, weight) is the same in both revisions and the newer
// gate still asks it; a criterion the newer gate makes n/a is dropped; a changed or new judged criterion waits for a call.
// shortcut: the judge rules (ask.js RULES) also changed between 0dc896b670c7 and the next revision, so a carried verdict was
// made under the older rules; read the re-score as indicative and replace it with the paid rejudge.
// Pure: no file read or write.

const { VERDICT_VALUE } = require('../config.js');

const textOf = (c) => JSON.stringify({ q: c.question, l: c.levels, e: c.evidence ?? null, w: c.weight, a: c.auto ?? null });

/**
 * One judge's record re-scored. `app` is the newer pack's applicability for the run; `fresh` maps criterion id to an
 * entry the newer pack scores without a call (auto counts and absent fails). Returns `{ kept, dropped, needsCall }`:
 * the criterion entries that stand, the ids the newer gate made n/a, and the judged ids that need a model call.
 */
function rescoreRecord({ oldPack, newPack, app, record, fresh = new Map() }) {
  void newPack;
  const before = new Map(oldPack.criteria.map((c) => [c.id, textOf(c)]));
  const stored = new Map(record.criteria.map((c) => [c.id, c]));
  const kept = [];
  const dropped = [];
  const needsCall = [];
  for (const item of app.criteria) {
    const id = item.criterion.id;
    if (item.status === 'na') { if (stored.has(id)) dropped.push(id); continue; }
    if (fresh.has(id)) { kept.push(fresh.get(id)); continue; }
    if (item.status !== 'judged') continue;
    const s = stored.get(id);
    if (s && s.status === 'judged' && before.get(id) === textOf(item.criterion)) kept.push(s);
    else needsCall.push(id);
  }
  return { kept, dropped, needsCall };
}

/** `{ dimension: { got, total } }` of one judge's entries, weighted by criterion. */
function dimensionSums(pack, entries) {
  const weight = new Map(pack.criteria.map((c) => [c.id, c.weight]));
  const out = {};
  for (const e of entries) {
    const d = (out[e.dimension] ||= { got: 0, total: 0 });
    d.total += weight.get(e.id);
    d.got += weight.get(e.id) * VERDICT_VALUE[e.verdict];
  }
  return out;
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const round = (x, n) => Math.round(x * 10 ** n) / 10 ** n;

/**
 * The per-dimension table by arm, as the report builds it: per run the median over judges of each judge's weighted score
 * (runs with fewer than 3 judges scoring the dimension are left out), then the mean over runs, 0 to 100. `runs`:
 * `[{ arm, judges: { judge: dimensionSums }, waiting: { dimension: count of criteria that need a call } }]`.
 * Each cell: `{ score, n, waitingRuns, spread }`, spread being the highest judge mean minus the lowest, 0 to 1.
 */
function dimensionTable(runs, arms, dimensions) {
  return dimensions.map((d) => {
    const cells = {};
    for (const arm of arms) {
      const mine = runs.filter((r) => r.arm === arm);
      const scored = mine.map((r) => Object.values(r.judges).map((j) => j[d.id]).filter((x) => x && x.total > 0).map((x) => x.got / x.total)).filter((xs) => xs.length >= 3);
      const byJudge = {};
      for (const r of mine) for (const [j, sums] of Object.entries(r.judges)) if (sums[d.id]?.total > 0) (byJudge[j] ||= []).push(sums[d.id].got / sums[d.id].total);
      const jm = Object.values(byJudge).map(mean);
      cells[arm] = {
        score: scored.length ? round(100 * mean(scored.map(median)), 1) : null,
        n: scored.length,
        waitingRuns: mine.filter((r) => (r.waiting[d.id] ?? 0) > 0).length,
        spread: jm.length ? round(Math.max(...jm) - Math.min(...jm), 2) : null,
      };
    }
    return { id: d.id, label: d.label, cells };
  });
}

module.exports = { rescoreRecord, dimensionSums, dimensionTable };
