// SPDX-License-Identifier: Apache-2.0
// How the label, verdict and pass rules print a gap and an interval. The one implementation is
// scripts/bench/lib/report-text.js: it holds the two formatters cap copied (formatGap and formatInterval, the same
// code) and his report tables. This path stays for cap's callers.
'use strict';
module.exports = require('../../scripts/bench/lib/report-text');
