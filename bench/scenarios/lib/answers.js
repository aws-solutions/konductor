// SPDX-License-Identifier: Apache-2.0
'use strict';
// Moved to bench/authoring/lib/answers.js (B-035). This stub keeps the old path and its command line working until the stubs are removed (step 7).
const real = require('../../authoring/lib/answers.js');
module.exports = real;
if (require.main === module) process.exitCode = real.main(process.argv.slice(2));
