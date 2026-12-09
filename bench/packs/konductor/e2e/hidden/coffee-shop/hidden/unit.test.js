// SPDX-License-Identifier: Apache-2.0
'use strict';

// The agent's unit tests, 7 points (e2e/tests-score.js).
const { scoreArtifact } = require('./e2e/points.js');
const { scoreUnit, UNIT_ITEMS } = require('./e2e/tests-score.js');

scoreArtifact('unit', UNIT_ITEMS, async () => scoreUnit());
