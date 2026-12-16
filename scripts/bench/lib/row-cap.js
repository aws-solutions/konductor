// SPDX-License-Identifier: Apache-2.0
'use strict';

// One USD stop for a paid row whose stages book into several ledgers (row 66: r56-bench's and r54-bench's).
//
// Each stage keeps its own ledger and caps. With `judge --row-cap USD --row-ledger FILE --call-worst USD`, every call
// also reserves in the row's own ledger FILE, capped at USD, before it starts: it reserves the larger of its own
// reserve and 1.5 x the measured worst call (D-467), and settles there to the same real cost as in the stage ledger.
// A reserve the row ledger refuses stops the job before the call, so the row's spend cannot pass its cap.

const { createLedger, readLedger } = require('./ledger');

/** The run id of every row in a row ledger: the row cap is one total, so max_usd and total_cap_usd are the same. */
const ROW_CAP_RUN = 'row-cap';
/** A call's reserve in the row ledger is at least this many times the measured worst call (D-467). */
const RESERVE_FACTOR = 1.5;
const EPS = 1e-9;
/** A call's row reserve floor, rounded up to 4 places so a reserve never falls under 1.5 x the worst. */
const callReserveOf = (callWorstUsd) => Math.ceil(RESERVE_FACTOR * callWorstUsd * 1e4 - EPS) / 1e4;
const usd2 = (x) => x.toFixed(2);
const usd4 = (x) => x.toFixed(4);

/**
 * What is left of the row's cap now.
 * @param {object} args { file, capUsd, callWorstUsd, now }.
 * @returns {{ file, capUsd, callWorstUsd, spent, reserved, left, callReserve, fits }} `fits`: one more call's reserve fits.
 */
function rowCapState({ file, capUsd, callWorstUsd, now = Date.now }) {
  const { total, reserved } = readLedger(file, { now });
  const callReserve = callReserveOf(callWorstUsd);
  const left = capUsd - total - reserved;
  return { file, capUsd, callWorstUsd, spent: total, reserved, left, callReserve, fits: callReserve <= left + EPS };
}

/** The plan line of the row cap. */
const rowCapLine = (s) =>
  `row cap: USD ${usd2(s.capUsd)} across the row's ledgers, kept in ${s.file}: ${usd2(s.spent)} spent, ${usd2(s.reserved)} reserved, ${usd2(s.left)} left; a call reserves USD ${usd4(s.callReserve)} (${RESERVE_FACTOR} x the measured worst call ${s.callWorstUsd}) and settles to its real cost`;

/** The refusal when one call's reserve does not fit what is left, or null. */
const rowCapRefusal = (s) =>
  s.fits ? null : `row cap: one call reserves USD ${usd4(s.callReserve)}, above the USD ${usd4(Math.max(0, s.left))} left of the row's USD ${usd2(s.capUsd)} cap in ${s.file}`;

/**
 * `main` (a stage ledger: { reserve, read, file }) with every reservation made in the row ledger first.
 * @param {object} main the stage ledger.
 * @param {object} args { file, capUsd, callWorstUsd, now }.
 * @returns {object} a ledger like `main` whose reserve throws SpendStopError when the row cap refuses.
 */
function guardLedger(main, { file, capUsd, callWorstUsd, now = Date.now }) {
  const row = createLedger({ file, limits: { max_usd: capUsd, total_cap_usd: capUsd }, runId: ROW_CAP_RUN, now });
  const floor = callReserveOf(callWorstUsd);
  return {
    ...main,
    async reserve(callUsd, label, options = {}) {
      const rowReservation = await row.reserve(Math.max(callUsd, floor), label, options);
      let reservation;
      try {
        reservation = await main.reserve(callUsd, label, options);
      } catch (error) {
        rowReservation.cancel(); // no call starts: the row holds nothing for it
        throw error;
      }
      return {
        ...reservation,
        settle(settlement = {}) {
          const charged = reservation.settle(settlement);
          const model = settlement.model ?? reservation.model;
          // The row books the stage's charge as reported, so both ledgers hold the same dollars.
          const rowCharged = rowReservation.settle(charged.usd > 0 ? { model, reportedUsd: charged.usd, ok: settlement.ok } : { model, modelStarted: false, ok: settlement.ok });
          return { ...charged, limit_passed: charged.limit_passed ?? rowCharged.limit_passed };
        },
        cancel() {
          reservation.cancel();
          rowReservation.cancel();
        },
      };
    },
  };
}

module.exports = { ROW_CAP_RUN, RESERVE_FACTOR, rowCapState, rowCapLine, rowCapRefusal, guardLedger };
