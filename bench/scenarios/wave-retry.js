// SPDX-License-Identifier: Apache-2.0
'use strict';
// Moved to bench/authoring/wave-retry.js (B-035). This stub keeps the old path and `node bench/scenarios/wave-retry.js` working until the stubs are removed (step 7).
const real = require('../authoring/wave-retry.js');
module.exports = real;
if (require.main === module) real.main(process.argv.slice(2));
