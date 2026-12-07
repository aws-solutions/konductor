// SPDX-License-Identifier: Apache-2.0
'use strict';

// The spend check of the generator pilot, reserve then settle as the Ergo rejudge does it (same ledger rows as
// cap/paidcall.js; core/spend.js counts both). Before a call the ledger holds its worst case: 15 credits for the first call,
// then 1.5 times the highest real cost settled so far, never below 3. After the call the row settles to the real cost
// (from the Bedrock usage, cost.js); a call with no reading settles at its reserve, never at 0. A call is refused when
// settled spend plus held reserves plus this reserve would pass the cap.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { withFileLock } = require('../../../runner/lib/file-lock.js');
const { readJsonl } = require('../../../core/spend.js');
const { ledgerSpent, PaidCallRefused, WORST_PER_CALL } = require('../../../cap/paidcall.js');

const HOLD_MS = 35 * 60 * 1000;
const RESERVE_FACTOR = 1.5;
const RESERVE_FLOOR = 3;
const round = (n) => Math.round(n * 10000) / 10000;

/** The reserve of the next call: WORST_PER_CALL before any real cost is settled, else RESERVE_FACTOR x the highest, at least RESERVE_FLOOR. */
function reserveOf(ledger) {
  const real = readJsonl(ledger).entries.filter((e) => e.type === 'settle' && Number.isFinite(e.real)).map((e) => e.real);
  return real.length ? round(Math.max(RESERVE_FLOOR, RESERVE_FACTOR * Math.max(...real))) : WORST_PER_CALL;
}

/**
 * Holds the reserve of the next call, or throws PaidCallRefused when settled spend plus held reserves plus that reserve would
 * pass `cap`. Returns `{id, reserve}` to settle. The read, the check and the write run under a lock on the ledger.
 */
function reserveCall({ ledger, cap, label, model = 'strands-evals-default' }) {
  if (!(cap > 0)) throw new Error('a paid call needs a cap in credits (--cap N)');
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  const id = crypto.randomUUID();
  const at = new Date().toISOString();
  let reserve;
  withFileLock(`${ledger}.lock`, () => {
    const spent = ledgerSpent(ledger);
    reserve = reserveOf(ledger);
    if (spent + reserve > cap) throw new PaidCallRefused(`refused before calling: spent ${round(spent)} + reserve ${reserve} would pass the cap ${cap}`);
    const expires = new Date(Date.now() + HOLD_MS).toISOString();
    fs.appendFileSync(ledger, `${JSON.stringify({ type: 'reserve', id, label, model, credits: reserve, counted: reserve, reserved: true, expires, at })}\n`);
  });
  return { id, reserve };
}

/** Closes the reserve `id` at `real` credits, or at `reserve` when the call gave no reading (`real` null). `ok` says whether the call ended well. */
function settleCall({ ledger, id, reserve, label, model = 'strands-evals-default', real = null, ok }) {
  const credits = Number.isFinite(real) ? real : reserve;
  fs.appendFileSync(ledger, `${JSON.stringify({ type: 'settle', id, label, model, credits, counted: 0, callCounted: credits, real: Number.isFinite(real) ? real : null, finished: ok, at: new Date().toISOString() })}\n`);
}

module.exports = { reserveCall, reserveOf, settleCall, ledgerSpent, PaidCallRefused, WORST_PER_CALL };
