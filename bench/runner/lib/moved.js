// SPDX-License-Identifier: Apache-2.0
'use strict';

/**
 * What a stub at the old path of a script that moved into the konductor pack runs: print the new path and exit 64 (usage).
 * @param {string} oldRel the old path, relative to bench/
 * @param {string} newRel the new path, relative to bench/
 */
function moved(oldRel, newRel) {
  console.error(`bench/${oldRel} moved to bench/${newRel}; run it from there.`);
  process.exit(64);
}

module.exports = moved;
