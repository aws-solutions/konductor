// SPDX-License-Identifier: Apache-2.0
'use strict';

// docs/threat-model.md against the threat answer list, 8 points (e2e/docs.js).
const { scoreArtifact } = require('./e2e/points.js');
const { scoreThreats, THREAT_ITEMS } = require('./e2e/docs.js');

scoreArtifact('threats', THREAT_ITEMS, async () => scoreThreats());
