// SPDX-License-Identifier: Apache-2.0
'use strict';

// The load check's fairness rules (prompt-fix spec Part B; bench/core/stats/load-fairness.json holds the data, its
// date and its reason). They change what a task's load check counts as needed, never the task itself:
//   metByAgent    a unit (an SOP konductor does not declare) is met by a spawn of the agent that declares it
//   stackSkills   a stack skill stays needed only on the listed tasks, whose fixtures use that stack
//   needsAgent    a task left out of reports unless a run started in that agent (bench/report/exclude.js)
//   notNeeded     a skill a task marks needed that two blind reviewers of different families both judged not needed
//                 (2026-12-09, Fable and Amazon Ergo; notNeededSource names the review)
// Only loadCheckOf applies them; --forced-must-load still names the task's own mustLoad list.

const RULES = require('../../core/stats/load-fairness.json');

/**
 * The units task `id` needs after the rules, in order, without repeats. `rules` defaults to the shipped file (tests pass
 * their own). A `notNeeded` pair is keyed by the task id without its -vN suffix, so every version of the task drops it.
 */
function fairMustLoad(id, mustLoad, rules = RULES) {
  const out = [];
  const dropped = new Set((rules.notNeeded ?? {})[String(id).replace(/-v\d+$/, '')] ?? []);
  for (const u of mustLoad) {
    if (dropped.has(u)) continue;
    const keep = rules.stackSkills[u];
    if (keep && !keep.includes(id)) continue;
    const unit = rules.metByAgent[u] ?? u;
    if (!out.includes(unit)) out.push(unit);
  }
  return out;
}

module.exports = { RULES, fairMustLoad };
