// SPDX-License-Identifier: Apache-2.0
'use strict';

// The task bank of one batch, full or trimmed, rebuilt from the frozen files. The frozen tasks-<batch>.json always
// holds the full set; kept-<batch>.json (baselineformats.js validateKept) records each trim as the ids it kept.

/**
 * The scenarios of a batch after its latest trim.
 * @param {{scenarios: {id: string}[]}} tasks the parsed tasks-<batch>.json (the full set)
 * @param {{trims: {kept: string[]}[]}|null} kept the parsed kept-<batch>.json, or null when no trim was recorded
 * @returns {object[]} the full scenarios when `kept` is null, else those the latest trim kept, in file order
 */
function scenariosOf(tasks, kept) {
  if (!kept) return tasks.scenarios;
  const keep = new Set(kept.trims[kept.trims.length - 1].kept);
  return tasks.scenarios.filter((s) => keep.has(s.id));
}

/**
 * The trims of a batch in the form his `trims` field has: { run_id, threshold, min_per_batch, date, dropped }, where
 * `dropped` is the tasks that trim removed from the bank the one before it left. The report reads this form.
 * @returns {object[]} empty when `kept` is null
 */
function droppedTrims(tasks, kept) {
  if (!kept) return [];
  let bank = tasks.scenarios.map((s) => s.id);
  return kept.trims.map(({ kept: ids, ...rest }) => {
    const stay = new Set(ids);
    const dropped = bank.filter((id) => !stay.has(id));
    bank = bank.filter((id) => stay.has(id));
    return { ...rest, dropped };
  });
}

module.exports = { scenariosOf, droppedTrims };
