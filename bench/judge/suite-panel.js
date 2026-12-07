#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The judge panel a suite file names, for a consumer that needs three judges (D-354). The pack suite lists only judges that
// passed the calibration bar (judge/calibrated-panel.json) and `judgePending` for each open seat, so with two judges and a
// pending seat the answer is a stop that names the test it waits for, not an uncalibrated third judge.
//   node bench/judge/suite-panel.js FILE|-   prints the judges comma-separated; exit 3 and the message on stderr when a seat is pending

const fs = require('node:fs');

const NEEDED = 3;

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
  if (!file) { console.error('usage: node bench/judge/suite-panel.js FILE|-'); return 64; }
  const suite = JSON.parse(fs.readFileSync(file === '-' ? 0 : file, 'utf8'));
  const { judges, stop } = panelOfSuite(suite);
  if (stop) { console.error(stop); return 3; }
  console.log(judges.join(','));
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { panelOfSuite, pendingNote, NEEDED };
