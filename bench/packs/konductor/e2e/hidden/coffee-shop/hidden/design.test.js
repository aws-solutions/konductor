// SPDX-License-Identifier: Apache-2.0
'use strict';

// docs/design.md, 5 code points (e2e/docs.js).
const { scoreArtifact } = require('./e2e/points.js');
const { scoreDesign, DESIGN_ITEMS } = require('./e2e/docs.js');

scoreArtifact('design', DESIGN_ITEMS, async () => scoreDesign());
