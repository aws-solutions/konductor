// SPDX-License-Identifier: Apache-2.0
'use strict';

// Per-run reader for a quality-pack study: judgments-quality.json in every run folder (<step>/<batch>/<task>/<arm>/rN), no
// model call. A judge's score for a run is the mean of its non-null dimension scores; the run's score is the median of the
// judges (SR-24, fewer than three judges is NO DATA and the run is left out with its partner). A pair is the same step, task
// and run number in both arms. Each run keeps its folder (`dir`) so a reader can open the run's own files. Returns what the PE draft needs that report.json does not carry: pair gaps, win/loss/tie,
// judge agreement on the points all judges graded, and the runs left out.

const fs = require('node:fs');
const path = require('node:path');
const { FILE, readQuality } = require('../judge/packrun.js');
const { panelScore } = require('../judge/score.js');
const { meanCI } = require('./stats.js');

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const MARGIN = 5;

/** One judge record's score, 0..100: the mean of its non-null dimension scores; null for an error or when none applied. */
function judgeScore(record) {
  if (record.judgeError || !record.dimensions) return null;
  const v = Object.values(record.dimensions).map((d) => d.score).filter(fin);
  return v.length ? mean(v) * 100 : null;
}

/** The run's score from { judge: score }: the median, or null under three judges. */
const runScore = (byJudge) => panelScore(Object.values(byJudge));

/** The graded points of a run's records: Map criterion id -> { judge: verdict }, judged criteria only. */
function pointsOf(records) {
  const out = new Map();
  for (const r of records) {
    if (r.judgeError) continue;
    for (const c of r.criteria ?? []) {
      if (c.status !== 'judged') continue;
      if (!out.has(c.id)) out.set(c.id, {});
      out.get(c.id)[r.judge] = c.verdict;
    }
  }
  return out;
}

/** Every run under `root` that has a judgments file: [{ step, task, arm, rep, judges, score, points }]. step is the first folder under root. */
function readStudy(root) {
  const runs = [];
  const files = fs.readdirSync(root, { recursive: true }).filter((p) => path.basename(p) === FILE && !p.split(path.sep).includes('judge'));
  for (const rel of files) {
    const dir = path.join(root, path.dirname(rel));
    const q = readQuality(dir);
    const byRun = new Map();
    for (const r of q.records) {
      const k = `${r.armId}\u0000${r.taskId}\u0000${r.replicate}`;
      if (!byRun.has(k)) byRun.set(k, []);
      byRun.get(k).push(r);
    }
    for (const recs of byRun.values()) {
      const judges = Object.fromEntries(recs.map((r) => [r.judge, judgeScore(r)]).filter(([, s]) => s !== null));
      runs.push({ dir, rev: recs[0].packRevision ?? 'unknown', step: rel.split(path.sep)[0], task: recs[0].taskId, arm: recs[0].armId, rep: recs[0].replicate, judges, score: runScore(judges), points: pointsOf(recs) });
    }
  }
  return runs;
}

/** Complete scored pairs: [{ step, task, rep, base, head }], and the runs left out (no score, or no scored partner). */
function pairUp(runs, base, head) {
  const cells = new Map();
  for (const r of runs) {
    const k = `${r.step}\u0000${r.task}\u0000${r.rep}`;
    if (!cells.has(k)) cells.set(k, {});
    cells.get(k)[r.arm] = r;
  }
  const pairs = [];
  const leftOut = [];
  for (const [k, c] of cells) {
    const [step, task, rep] = k.split('\u0000');
    if (c[base]?.score != null && c[head]?.score != null) pairs.push({ step, task, rep: Number(rep), base: c[base], head: c[head] });
    else leftOut.push(...Object.values(c).map((r) => `${r.step}/${r.task}/${r.arm}/r${r.rep}`));
  }
  return { pairs, leftOut };
}

const cls = (gap) => (gap >= MARGIN ? 1 : gap <= -MARGIN ? -1 : 0);

/** Agreement over the points every judge graded: how often all gave one mark, and per judge pair how often the two matched. */
function agreementOf(runs) {
  const out = { points: 0, all3: 0, pairwise: {} };
  for (const r of runs) {
    for (const marks of r.points.values()) {
      const js = Object.keys(marks);
      if (js.length < 3) continue;
      out.points++;
      if (new Set(Object.values(marks)).size === 1) out.all3++;
      for (let i = 0; i < js.length; i++) for (let k = i + 1; k < js.length; k++) {
        const key = `${js[i]}~${js[k]}`;
        out.pairwise[key] = (out.pairwise[key] ?? 0) + (marks[js[i]] === marks[js[k]] ? 1 : 0);
      }
    }
  }
  return out;
}

/**
 * Summary of a study's runs. `classOf(task)` names a task's type. The base arm is `base` (default vanilla); the head is the other arm.
 * Returns pairs, means, gap with its 95% range, wins/losses/ties at 5 points, per class and per step, per judge gap and how many
 * pairs each judge put in the same 5-point class as the panel, agreement, and leftOut.
 */
function summarizeStudy(runs, { classOf = () => 'unknown', base = 'vanilla' } = {}) {
  const head = [...new Set(runs.map((r) => r.arm))].find((a) => a !== base);
  const { pairs, leftOut } = pairUp(runs, base, head);
  const gapOf = (p) => p.head.score - p.base.score;
  const block = (ps) => {
    const gaps = ps.map(gapOf);
    const ci = meanCI(gaps);
    return {
      pairs: ps.length, baseMean: mean(ps.map((p) => p.base.score)), headMean: mean(ps.map((p) => p.head.score)),
      gap: ci.mean, ciLow: ci.ciLow, ciHigh: ci.ciHigh,
      wins: gaps.filter((g) => cls(g) > 0).length, losses: gaps.filter((g) => cls(g) < 0).length, ties: gaps.filter((g) => cls(g) === 0).length,
    };
  };
  const group = (keyOf) => {
    const by = new Map();
    for (const p of pairs) { const k = keyOf(p); if (!by.has(k)) by.set(k, []); by.get(k).push(p); }
    return Object.fromEntries([...by].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, ps]) => [k, block(ps)]));
  };
  const judges = [...new Set(pairs.flatMap((p) => [...Object.keys(p.base.judges), ...Object.keys(p.head.judges)]))].sort();
  const both = (p, j) => fin(p.base.judges[j]) && fin(p.head.judges[j]);
  const judgeGap = Object.fromEntries(judges.map((j) => [j, mean(pairs.filter((p) => both(p, j)).map((p) => p.head.judges[j] - p.base.judges[j]))]));
  const direction = Object.fromEntries(judges.map((j) => [j, pairs.filter((p) => both(p, j) && cls(p.head.judges[j] - p.base.judges[j]) === cls(gapOf(p))).length]));
  const byPackRevision = {};
  for (const r of pairs.flatMap((p) => [p.base, p.head])) byPackRevision[r.rev] = (byPackRevision[r.rev] ?? 0) + 1;
  return { base, head, ...block(pairs), byPackRevision, byClass: group((p) => classOf(p.task)), byStep: group((p) => p.step), judgeGap, direction, agreement: agreementOf(runs), leftOut, pairList: pairs };
}

module.exports = { judgeScore, runScore, readStudy, summarizeStudy, pairUp, MARGIN };
