// SPDX-License-Identifier: Apache-2.0
'use strict';

// The spend check of the generator pilot: one reserve row before each model call and one settle row after it, in the
// same ledger format as cap/paidcall.js (core/spend.js counts both). The generator spends through its own client, so the
// bench cannot read the real cost: every call settles at its reserve, 15 credits (the owner's counted rule).

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { withFileLock } = require('../../../runner/lib/file-lock.js');
const { ledgerSpent, PaidCallRefused, WORST_PER_CALL } = require('../../../cap/paidcall.js');

const HOLD_MS = 35 * 60 * 1000;

/**
 * Holds `reserve` credits for one call, or throws PaidCallRefused when the credits spent so far plus `reserve` would pass
 * `cap`. Returns the row id to settle. The read, the check and the write run under a lock on the ledger.
 */
function reserveCall({ ledger, cap, label, model = 'strands-evals-default', reserve = WORST_PER_CALL }) {
  if (!(cap > 0)) throw new Error('a paid call needs a cap in credits (--cap N)');
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  const id = crypto.randomUUID();
  const at = new Date().toISOString();
  withFileLock(`${ledger}.lock`, () => {
    const spent = ledgerSpent(ledger);
    if (spent + reserve > cap) throw new PaidCallRefused(`refused before calling: spent ${spent} + worst ${reserve} would pass the cap ${cap}`);
    const expires = new Date(Date.now() + HOLD_MS).toISOString();
    fs.appendFileSync(ledger, `${JSON.stringify({ type: 'reserve', id, label, model, credits: reserve, counted: reserve, reserved: true, expires, at })}\n`);
  });
  return id;
}

/** Closes the reserve `id` at `credits` (the reserve itself: the real cost is not metered). `ok` records whether the call ended well. */
function settleCall({ ledger, id, label, model = 'strands-evals-default', credits = WORST_PER_CALL, ok }) {
  fs.appendFileSync(ledger, `${JSON.stringify({ type: 'settle', id, label, model, credits, counted: 0, callCounted: credits, real: null, finished: ok, at: new Date().toISOString() })}\n`);
}

module.exports = { reserveCall, settleCall, ledgerSpent, PaidCallRefused, WORST_PER_CALL };
