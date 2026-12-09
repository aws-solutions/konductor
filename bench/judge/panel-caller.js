// SPDX-License-Identifier: Apache-2.0
'use strict';

// The one judge caller of a routed panel: an async ({model, prompt}) that sends each judge to its backend's caller (the
// opencode plugin's, kiro-cli's makeKiroCaller) and counts the spend in that backend's unit before and after the call.
// Reserve-settle as cap/paidcall.js and core/spend.js define it: a `reserve` row holds the call's worst case before it
// starts, a `settle` row with the same id replaces it with the real cost, and a call is refused (no backend call) when
// settled plus held plus its worst case would pass that unit's cap. One ledger, rows only appended, the read-check-reserve
// under a file lock. kiro-cli's worst case is the owner's 15 credits; USD has no owner floor, so it is WORST_USD.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { withFileLock } = require('../runner/lib/file-lock.js');
const { readJsonl, totalsOf, reservedOf, UNKNOWN_FLOOR } = require('../core/spend.js');

/** The USD one opencode call is held at before it starts (the credit ledger's USD floor: judge/run.js REASK_WORST_USD). */
const WORST_USD = 0.05;
/** How long an unsettled reserve (a killed call) stays held before it counts as spent. */
const HOLD_MS = 30 * 60 * 1000;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** What one unit costs to hold and how a result reports it: `{ worst, real(result) }`. */
const UNITS = {
  credits: { worst: UNKNOWN_FLOOR, real: (r) => (finite(r.credits) ? r.credits : null), field: 'credits' },
  usd: { worst: WORST_USD, real: (r) => (finite(r.usd) ? r.usd : null), field: 'usd' },
};

/** Settled plus held spend in `unit` as the ledger stands: { credits, usd }[unit]. */
function spentIn(file, unit) {
  const { entries } = readJsonl(file);
  return totalsOf(entries)[unit] + reservedOf(entries)[unit];
}

/** Appends the reserve row for a call, or returns the refusal text when it would pass `cap`. */
function reserve({ ledger, unit, cap, judge }) {
  const { worst, field } = UNITS[unit];
  const id = crypto.randomUUID();
  const refusal = withFileLock(`${ledger}.lock`, () => {
    const spent = spentIn(ledger, unit);
    if (spent + worst > cap) return `budget reached (${unit}): spent ${spent} plus worst case ${worst} would pass the cap ${cap}`;
    const expires = new Date(Date.now() + HOLD_MS).toISOString();
    fs.appendFileSync(ledger, `${JSON.stringify({ type: 'reserve', id, unit, judge, [field]: worst, expires, at: new Date().toISOString() })}\n`);
    return null;
  });
  return { id, refusal };
}

/** Appends the settle row: the real cost, or the reserve when the call reported none (an unknown cost is never 0). */
function settle({ ledger, unit, judge, id, result }) {
  const { worst, real, field } = UNITS[unit];
  const cost = real(result);
  // `unsettled`: the call reported no cost (a timeout, a failed turn), so the reserve stands in for it; reports show that part apart from real spend.
  fs.appendFileSync(ledger, `${JSON.stringify({ type: 'settle', id, unit, judge, [field]: cost ?? worst, ...(cost === null ? { unsettled: true } : {}), at: new Date().toISOString() })}\n`);
}

/**
 * The routed caller. `rows`: routePanel's rows. `callers`: `{ [backend]: async ({model, prompt}) }` for each backend the
 * rows use. `caps`: `{ usd, credits }`, the cap of each unit the rows spend in (capsProblems checks them first).
 * `ledger`: the JSONL spend file. The returned function has `cacheSalt(model)` (the judge's backend's own salt, or null,
 * the original key kiro-cli keeps) and `info` (the backends' infos, `models(judges)` merged).
 */
function makePanelCaller({ rows, callers, caps, ledger }) {
  const rowOf = new Map(rows.map((r) => [r.judge, r]));
  for (const b of new Set(rows.map((r) => r.backend))) if (typeof callers[b] !== 'function') throw new Error(`no caller for the ${b} backend`);
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  const call = async ({ model, prompt }) => {
    const row = rowOf.get(model);
    if (!row) throw new Error(`${model} is not in the routed panel (${[...rowOf.keys()].join(', ')})`);
    const { id, refusal } = reserve({ ledger, unit: row.unit, cap: caps[row.unit], judge: model });
    if (refusal) return { text: '', credits: 0, error: refusal };
    let result;
    try {
      result = await callers[row.backend]({ model, prompt });
    } catch (e) {
      settle({ ledger, unit: row.unit, judge: model, id, result: {} });
      throw e;
    }
    settle({ ledger, unit: row.unit, judge: model, id, result });
    return result;
  };
  call.cacheSalt = (model) => callers[rowOf.get(model)?.backend]?.cacheSalt?.(model) ?? null;
  call.info = infoOf(rows, callers);
  // A backend that stopped (opencode after repeated credential failures) ends the pass the way a budget does.
  call.stopReason = () => Object.values(callers).map((c) => c.stopReason?.() ?? null).find(Boolean) ?? null;
  return call;
}

/** The merged `info` of the backend callers that have one: `models(judges)` asks each backend only for its own judges. */
function infoOf(rows, callers) {
  const infos = Object.entries(callers).filter(([, c]) => c.info);
  if (!infos.length) return null;
  const models = (judges) => Object.assign({}, ...infos.map(([b, c]) => (typeof c.info.models === 'function'
    ? c.info.models(judges.filter((j) => rows.find((r) => r.judge === j)?.backend === b)) : {})));
  return { ...Object.assign({}, ...infos.map(([, c]) => c.info)), models };
}

module.exports = { makePanelCaller, WORST_USD, HOLD_MS, UNITS };
