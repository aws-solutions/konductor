// SPDX-License-Identifier: Apache-2.0
'use strict';
// Moved to bench/authoring/pack-suite.js (B-035). This stub keeps the old path and `node bench/scenarios/pack-suite.js` working until the stubs are removed (step 7).
const real = require('../authoring/pack-suite.js');
module.exports = real;
if (require.main === module) process.exitCode = real.main(process.argv.slice(2));
