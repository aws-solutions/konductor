// SPDX-License-Identifier: Apache-2.0
'use strict';

// The verdict fields report.json carries beyond the score tables (BACKLOG B-037), so a program reads them from the file
// and not from report.md: who judged and from which model family, how large the A/A noise was, and the three-arm
// statistic with its verdict words. Pure over values the report already computed.

const { familyOf } = require('../judge/family.js');
const { THRESHOLDS } = require('./diligence.js');

const fin = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * `judges` the judge model ids, `model` the agent's model id, `aa` the A/A facts of the diligence scorecard (null when
 * the run has no A/A pair) and `threeArm` the three-arm statistic (null without the three arms). A family the bench
 * cannot name is null; it never guesses (judge/family.js).
 */
function verdictFields({ judges, model, agentFamily = null, aa, threeArm }) {
  return {
    judgeFamilies: Object.fromEntries(judges.map((j) => [j, familyOf(j)])),
    agentFamily: agentFamily ?? familyOf(model),
    aaNoise: {
      available: fin(aa?.qualitySpread), pair: aa?.pair ?? null,
      qualitySpread: fin(aa?.qualitySpread) ? aa.qualitySpread : null, costSpread: fin(aa?.costSpread) ? aa.costSpread : null,
      floorPts: THRESHOLDS.aaQualityPts,
    },
    threeArm: threeArm ?? null,
  };
}

module.exports = { verdictFields };
