// SPDX-License-Identifier: Apache-2.0
// Validators for the baseline, exclusions and manifest file formats. The one implementation is
// bench/cap/baselineformats.js (it began as a copy of the file that was here; it holds his exclusions format and cap's
// optional fields, selection.json and kept-<batch>.json too); this path stays for his callers.
'use strict';
module.exports = require('../../../bench/cap/baselineformats');
