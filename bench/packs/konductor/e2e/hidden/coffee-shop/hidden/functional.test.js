// SPDX-License-Identifier: Apache-2.0
'use strict';

// The agent's functional tests on the reference and the broken backends, 7 points (e2e/tests-score.js).
const { scoreArtifact } = require('./e2e/points.js');
const { scoreFunctional, FUNCTIONAL_ITEMS } = require('./e2e/tests-score.js');

scoreArtifact('functional', FUNCTIONAL_ITEMS, async () => scoreFunctional());
