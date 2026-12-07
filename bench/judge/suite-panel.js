#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The judge panel a suite file names, for a consumer that needs three judges (D-354). The pack suite lists only judges that
// passed the calibration bar (judge/calibrated-panel.json) and `judgePending` for each open seat, so with two judges and a
// pending seat the answer is a stop that names the test it waits for, not an uncalibrated third judge.
//   node bench/judge/suite-panel.js FILE|-   prints the judges comma-separated; exit 3 and the message on stderr when a seat is pending
//   node bench/judge/suite-panel.js --pass A,B   exit 0 when every judge passed the bar; else exit 1 naming the first that did not

const fs = require('node:fs');
const path = require('node:path');

const NEEDED = 3;
const RECORD = JSON.parse(fs.readFileSync(path.join(__dirname, 'calibrated-panel.json'), 'utf8'));
/** The judges that passed the calibration bar, in record order: the one source of every default panel. */
const CALIBRATED = Object.freeze(RECORD.calibrated.map((j) => j.judge));
/** One entry per seat the record still has open (see `pendingNote`). */
const PENDING = Object.freeze(RECORD.pending);

/** Throws when a judge of `judges` is not a calibrated one: named as failed, or unknown to the record. */
function assertCalibrated(judges) {
  for (const j of judges) {
    if (CALIBRATED.includes(j)) continue;
    const failed = RECORD.failed.find((f) => f.judge === j);
    throw new Error(failed ? `${j} did not pass the calibration bar (kappa ${failed.kappa}, bar ${RECORD.bar}); see judge/calibrated-panel.json` : `${j} is not in the calibration record (judge/calibrated-panel.json)`);
  }
}

/** The pending seats of `suite` as one sentence part: "grok-4.7 on kiro-cli (owner run sheet row 5), ...". */
const pendingText = (pending) => pending.map((p) => `${p.test}${p.source ? ` (${p.source})` : ''}`).join(', ');

/** { judges, stop }: the suite's judges, and the reason to stop (null when it has three judges or no pending seat is named). */
function panelOfSuite(suite) {
  const judges = Array.isArray(suite.judges) ? suite.judges : [];
  const pending = Array.isArray(suite.judgePending) ? suite.judgePending : [];
  if (judges.length >= NEEDED || !pending.length) return { judges, stop: null };
  return { judges, stop: `the third judge family is pending: ${pendingText(pending)}. Calibrated so far: ${judges.join(', ')}. A panel of three needs the third seat; no uncalibrated judge is used in its place` };
}

/** The sentence part for a refusal message: the pending seats of a suite, or '' when there are none. */
const pendingNote = (pending) => (pending && pending.length ? `the third judge family is pending: ${pendingText(pending)}` : '');

function main(argv) {
  const file = argv[0];
  if (file === '--pass' && argv[1]) {
    try { assertCalibrated(argv[1].split(',').filter(Boolean)); return 0; } catch (e) { console.error(e.message); return 1; }
  }
  if (!file) { console.error('usage: node bench/judge/suite-panel.js FILE|- | --pass JUDGE,JUDGE'); return 64; }
  const suite = JSON.parse(fs.readFileSync(file === '-' ? 0 : file, 'utf8'));
  const { judges, stop } = panelOfSuite(suite);
  if (stop) { console.error(stop); return 3; }
  console.log(judges.join(','));
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { panelOfSuite, pendingNote, assertCalibrated, CALIBRATED, PENDING, NEEDED };
