// SPDX-License-Identifier: Apache-2.0
'use strict';

// Shared by the judge passes that write a records file (judgments.json, judgments-quality.json): how a rerun replaces
// records and how spend adds up across invocations.

/**
 * Records keyed by (judge, arm, task, replicate): a fresh record replaces the old one, except a failed one (budget skip, API or parse error,
 * rejected credentials) never replaces a result. `holdsResult(old)` says whether the old record is a result worth keeping (default: it has no
 * error); a redo on a new pack revision passes a test for that revision, so a failed redo replaces the stale score and its error is not lost (D-444).
 */
function mergeRecords(old, fresh, holdsResult = (r) => !r.judgeError) {
  const keyOf = (r) => `${r.judge}|${r.armId}|${r.taskId}|${r.replicate}`;
  const m = new Map(old.map((r) => [keyOf(r), r]));
  for (const r of fresh) {
    const kept = m.get(keyOf(r));
    if (r.judgeError && kept && holdsResult(kept)) continue;
    m.set(keyOf(r), r);
  }
  return [...m.values()];
}

/** { judge: amount } maps added key by key. Cached calls cost 0 now, so replacing a record never erases earlier spend. */
function addSpend(prev, current) {
  const out = { ...(prev || {}) };
  for (const [j, v] of Object.entries(current)) out[j] = (out[j] || 0) + v;
  return out;
}

module.exports = { mergeRecords, addSpend };
