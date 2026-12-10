// SPDX-License-Identifier: Apache-2.0
'use strict';

/**
 * Whether one record of judgments-quality.json is a valid score: no judgeError and a `dimensions` object. The one definition the judge
 * pool (bundle-pool.js bundleState) and the pack run (packrun.js, which skips a judge that already has a score) both use.
 * @param {object} record a judge record
 * @param {string|null} [packRevision] when given, the score must have been made against this pack revision; null accepts any revision
 */
function isValidScore(record, packRevision = null) {
  return !record.judgeError && Boolean(record.dimensions) && (packRevision === null || record.packRevision === packRevision);
}

module.exports = { isValidScore };
