// SPDX-License-Identifier: Apache-2.0
'use strict';

// Pairs the "with" and "without" answers of one skill study task. A skill study asks each task twice, once with the skill
// loaded and once without; the gap between the two answers is what the study measures. Each record of a pair gets a `pair`
// link, and each complete pair gets a row in the index with every seat's gap (with minus without, in points of the judge
// scale: above 0 means the skill helped on that seat). Records of other sources are not paired.

const rec = require('./record.js');

const ARM_SUFFIX = /^(.*)\/(with|without)(\/r\d+)?$/;
const usable = (j) => j.status === 'valid' && Number.isFinite(j.score);
const sortKey = (g) => `${g.scale}/${g.reading ?? ''}/${g.seat ?? ''}`;

/** The seat-by-seat gaps of one pair, and the mean gap per scale and reading. */
function gapsOf(withRec, withoutRec) {
  const gaps = [];
  for (const a of withRec.judgments.filter(usable)) {
    const b = withoutRec.judgments.find((j) => usable(j) && j.scale === a.scale && j.reading === a.reading && j.seat === a.seat);
    if (b) gaps.push({ scale: a.scale, reading: a.reading, seat: a.seat, family: a.family, with: a.score, without: b.score, diff: rec.round(a.score - b.score) });
  }
  gaps.sort((x, y) => sortKey(x).localeCompare(sortKey(y)));
  const groups = new Map();
  for (const g of gaps) {
    const k = `${g.scale}\u0000${g.reading ?? ''}`;
    if (!groups.has(k)) groups.set(k, { scale: g.scale, reading: g.reading, diffs: [] });
    groups.get(k).diffs.push(g.diff);
  }
  const mean_gaps = [...groups.values()].map((g) => ({ scale: g.scale, reading: g.reading, seats: g.diffs.length, diff: rec.round(g.diffs.reduce((n, d) => n + d, 0) / g.diffs.length) }));
  return { gaps, mean_gaps };
}

/**
 * Sets `pair` on every paired skill study record (also one with no partner, where `other` is null) and returns the complete
 * pairs, sorted by id.
 * @param {object[]} records run records (changed in place)
 */
function pairUp(records) {
  const groups = new Map();
  for (const r of records) {
    const m = r.source === 'skill-study' ? ARM_SUFFIX.exec(r.id) : null;
    if (!m) continue;
    const key = `${m[1]}${m[3] || ''}`;
    if (!groups.has(key)) groups.set(key, {});
    groups.get(key)[m[2]] = r;
  }
  const pairs = [];
  for (const [id, g] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    for (const arm of ['with', 'without']) if (g[arm]) g[arm].pair = { id, arm, other: (g[arm === 'with' ? 'without' : 'with'] || {}).id ?? null };
    if (!g.with || !g.without) continue;
    pairs.push({ id, study: g.with.study, group: g.with.task.group, task: g.with.task.id, rep: g.with.rep, with: g.with.id, without: g.without.id, ...gapsOf(g.with, g.without) });
  }
  return pairs;
}

module.exports = { pairUp };
