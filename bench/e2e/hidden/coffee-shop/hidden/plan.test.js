// SPDX-License-Identifier: Apache-2.0
'use strict';

// docs/plan.md, 4 code points (e2e/docs.js).
const { scoreArtifact } = require('./e2e/points.js');
const { scorePlan, PLAN_ITEMS } = require('./e2e/docs.js');

scoreArtifact('plan', PLAN_ITEMS, async () => scorePlan());
