// SPDX-License-Identifier: Apache-2.0
'use strict';

// README, runbook, CI and CHANGELOG, 3 points (e2e/handover.js). The runbook must name an alarm the template has.
const { scoreArtifact } = require('./e2e/points.js');
const { scoreHandover, HANDOVER_ITEMS } = require('./e2e/handover.js');
const { scoreInfra } = require('./e2e/infra.js');

scoreArtifact('handover', HANDOVER_ITEMS, async () => scoreHandover(scoreInfra().alarms));
