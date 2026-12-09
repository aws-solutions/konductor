// SPDX-License-Identifier: Apache-2.0
'use strict';

// infra/ synthesized with the pinned CDK and read, 9 points (e2e/infra.js).
const { scoreArtifact } = require('./e2e/points.js');
const { scoreInfra, INFRA_ITEMS } = require('./e2e/infra.js');

scoreArtifact('infra', INFRA_ITEMS, async () => scoreInfra());
