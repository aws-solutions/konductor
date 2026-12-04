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

module.exports = { scenariosOf };
