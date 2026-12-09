// SPDX-License-Identifier: Apache-2.0
'use strict';

// docs/requirements.md, 6 code points (e2e/docs.js).
const { scoreArtifact } = require('./e2e/points.js');
const { scoreRequirements, REQUIREMENT_ITEMS } = require('./e2e/docs.js');

scoreArtifact('requirements', REQUIREMENT_ITEMS, async () => scoreRequirements());
