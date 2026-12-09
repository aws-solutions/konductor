// SPDX-License-Identifier: Apache-2.0
'use strict';

// Turns an artifact's scored items into node:test tests, so the bench's `tests` check counts points: each point is four
// tests (quarter points), and an item that earns the share f of its p points passes round(f * p * 4) of its p * 4
// tests. The bench adds passed and total over every `tests` check of the task, so the run's hidden share is the code
// points earned over the 82 code points. The item list is fixed when the file loads; the scores come in `before`.

const { test, before } = require('node:test');
const assert = require('node:assert/strict');

const UNITS = 4;

/** Units earned of `points` at share `f` (0..1, clamped). */
const earnedUnits = (points, f) => Math.round(Math.min(1, Math.max(0, Number(f) || 0)) * points * UNITS);

/**
 * Registers one artifact. items: [{ id, points }] (fixed), compute: async () => ({ id: share 0..1 } plus `detail`).
 * The detail is printed once as a TAP comment line ("# e2e <artifact> {...}") for the report and for debugging.
 */
function scoreArtifact(artifact, items, compute) {
  for (const it of items) {
    if (!Number.isInteger(it.points * UNITS)) throw new Error(`${artifact}/${it.id}: points must be quarters, got ${it.points}`);
  }
  let shares = null;
  let failure = null;
  before(async () => {
    try { shares = await compute(); } catch (e) { failure = e; shares = {}; }
    const out = Object.fromEntries(items.map((it) => [it.id, earnedUnits(it.points, shares[it.id]) / UNITS]));
    console.log(`# e2e ${artifact} ${JSON.stringify({ points: out, detail: shares.detail ?? null, error: failure ? String(failure.message || failure) : null })}`);
  });
  for (const it of items) {
    const total = it.points * UNITS;
    for (let k = 0; k < total; k++) {
      test(`${artifact} ${it.id} ${k + 1}/${total}`, () => {
        assert.ok(!failure, `scorer failed: ${failure && failure.message}`);
        assert.ok(k < earnedUnits(it.points, shares[it.id]), `${it.id}: share ${shares[it.id] ?? 0}`);
      });
    }
  }
}

module.exports = { scoreArtifact, earnedUnits, UNITS };
