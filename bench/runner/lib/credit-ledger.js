// SPDX-License-Identifier: Apache-2.0
'use strict';

// The study credit ledger: one JSON line per agent run and per judge call, appended to credit-ledger.jsonl in the
// results directory. By default it only tracks and prints totals. A budget passed with --budget-credits turns it into a
// guard for the command that was given it: at 90% of the budget no new work starts, at 100% the stop is hard.
// Lines are read and counted by core/spend.js, the one spend count: a credit line with no known cost counts at the
// larger of UNKNOWN_FLOOR and the highest cost seen, never 0. A USD line with no known cost follows the same rule in
// USD: the larger of UNKNOWN_USD_FLOOR and the highest USD cost seen.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { UNKNOWN_FLOOR, readJsonl, knownCredits, creditsOf } = require('../../core/spend.js');

const LEDGER_FILE = 'credit-ledger.jsonl';
const SOFT_STOP = 0.9;
/** The USD floor of a call of unknown cost: the worst case of one opencode judge call (judge/run.js REASK_WORST_USD). */
const UNKNOWN_USD_FLOOR = 0.05;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** 'ok' | 'stop' (90% or more of the budget) | 'hard' (the budget or more). No budget is always 'ok'. */
function guardState(spent, budget) {
  if (!finite(budget) || budget <= 0) return 'ok';
  if (spent >= budget) return 'hard';
  return spent >= budget * SOFT_STOP ? 'stop' : 'ok';
}

function emptyTotals() {
  return { run: 0, judge: 0, other: 0, total: 0, calls: 0, unknown: 0, maxCall: 0, unknownUsd: 0, maxUsd: 0 };
}

// Judge calls on the opencode backend carry their cost in `usd` (with `credits: 0`), so they never add to a credit total or guard.
// `totals.usd` exists once such a line has been seen.
const usdOf = (entry) => (entry.unit === 'usd' && finite(entry.usd) ? entry.usd : null);

/**
 * Adds `entry` to the totals `t` and returns `{ credits, usd }`, what it was counted at. An unknown credit cost counts
 * at UNKNOWN_FLOOR or the highest seen; an unknown USD cost on a USD line at UNKNOWN_USD_FLOOR or the highest seen.
 */
function addTo(t, entry) {
  const known = knownCredits(entry);
  const inUsd = entry.unit === 'usd';
  const c = creditsOf(entry, t.maxCall);
  const key = entry.kind === 'run' || entry.kind === 'judge' ? entry.kind : 'other';
  t[key] += c;
  t.total += c;
  t.calls++;
  if (known === null) t.unknown++;
  else if (!inUsd && entry.type !== 'reserve') t.maxCall = Math.max(t.maxCall, known); // a reserve is a worst case, not a seen cost
  if (entry.censored === true) t.censored = (t.censored || 0) + 1;
  let usd = 0;
  if (inUsd) {
    const u = usdOf(entry);
    if (u === null) t.unknownUsd++;
    else t.maxUsd = Math.max(t.maxUsd, u);
    usd = u ?? Math.max(UNKNOWN_USD_FLOOR, t.maxUsd);
    t.usd = (t.usd || 0) + usd;
  }
  return { credits: c, usd };
}

/** The ledger file of a results directory, parsed. A line that is not JSON is counted in `bad`, never fatal. */
function readLedger(dir) {
  const file = path.join(dir, LEDGER_FILE);
  const out = { file, ...readJsonl(file), totals: emptyTotals() };
  for (const e of countedEntries(out.entries)) addTo(out.totals, e);
  return out;
}

/**
 * The rows that count: a reserve row with a settle row of its id is closed (the settle row counts, once); a reserve
 * row with none counts at its worst case, held or expired, so a killed call is never forgotten. Rows with no `type`
 * are finished calls, as in every older ledger.
 */
function countedEntries(entries) {
  const settled = new Set(entries.filter((e) => e.type === 'settle').map((e) => e.id));
  const seen = new Set();
  return entries.filter((e) => {
    if (e.type === 'reserve') return !settled.has(e.id);
    if (e.type !== 'settle') return true;
    if (seen.has(e.id)) return false;
    seen.add(e.id);
    return true;
  });
}

/** Every directory under `dir` that holds a ledger file, depth first. An agent's `workspace` and `node_modules` are
 * skipped (their files are not this study's spend); an absent or unreadable directory yields nothing. */
function ledgerDirs(dir) {
  const out = [];
  const walk = (d) => {
    let es;
    try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (e.isDirectory() && e.name !== 'workspace' && e.name !== 'node_modules') walk(path.join(d, e.name));
      else if (e.name === LEDGER_FILE) out.push(d);
    }
  };
  if (dir) walk(dir);
  return out;
}

/** The spend of every ledger under `dir`: { credits (run credits, 2 decimals), unknown (credit entries of unknown cost),
 * usd (USD lines, 4 decimals, an unknown one at its floor) }. */
function sumLedgers(dir) {
  let credits = 0; let unknown = 0; let usd = 0;
  for (const d of ledgerDirs(dir)) { const t = readLedger(d).totals; credits += t.run; unknown += t.unknown; usd += t.usd || 0; }
  return { credits: Math.round(credits * 100) / 100, unknown, usd: Math.round(usd * 10000) / 10000 };
}

const fmt = (v) => v.toFixed(2);
/** How long an unsettled reserve is held before it counts as spent in core/spend.js: past the longest run (25 min) with a margin. */
const RESERVE_TTL_MS = 60 * 60 * 1000;

/**
 * A ledger bound to one results directory and one command. `totals().session` is what this command spent; the study
 * totals also include earlier commands on the same directory. `budget` is judged against the session only, in credits or
 * (`budgetUnit: 'usd'`, used by the opencode judge backend) in USD; the other unit never counts toward it.
 */
function openLedger({ dir, budget = null, budgetUnit = 'credits', create = true, now = () => new Date() }) {
  const file = path.join(dir, LEDGER_FILE);
  const study = readLedger(dir).totals;
  const t = { ...study, session: 0, sessionUsd: 0, held: 0, heldUsd: 0, writeFailures: 0 };
  let budgetValue = finite(budget) && budget > 0 ? budget : null;
  const inUsd = budgetUnit === 'usd';
  const holds = new Map(); // id -> the worst case held for a call that has not settled
  // What the guard sees: what this command spent plus what its open reservations hold, in the budget's unit.
  const guarded = () => (inUsd ? t.sessionUsd + t.heldUsd : t.session + t.held);
  const state = () => guardState(guarded(), budgetValue);
  const append = (e) => {
    try {
      if (create) fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify(e)}\n`);
    } catch { t.writeFailures++; }
  };
  return {
    file,
    get budget() { return budgetValue; },
    record(entry) {
      const e = { at: now().toISOString(), ...entry };
      const counted = addTo(t, e);
      t.session += counted.credits;
      t.sessionUsd += counted.usd;
      append(e);
    },
    /**
     * Holds `worst` (credits, or USD on a USD ledger; default UNKNOWN_FLOOR or UNKNOWN_USD_FLOOR, or the highest cost
     * a path measured) before a paid call and appends a `reserve` row. Returns the id to settle, or null, with
     * nothing written, when spent plus held plus `worst` would reach the 90% stop. No budget never refuses.
     * shortcut: holds live in this process; two commands on one directory each guard their own budget.
     */
    reserve({ worst = inUsd ? UNKNOWN_USD_FLOOR : UNKNOWN_FLOOR, kind = 'run' } = {}) {
      if (budgetValue !== null && guardState(guarded() + worst, budgetValue) !== 'ok') return null;
      const id = crypto.randomUUID();
      const at = now();
      holds.set(id, worst);
      if (inUsd) t.heldUsd += worst; else t.held += worst;
      append({ type: 'reserve', id, kind, unit: inUsd ? 'usd' : 'credits', credits: inUsd ? 0 : worst, ...(inUsd ? { usd: worst } : {}), counted: worst, expires: new Date(at.getTime() + RESERVE_TTL_MS).toISOString(), at: at.toISOString() });
      return id;
    },
    /**
     * Closes the reservation `id` with the call's ledger `entry`: a `settle` row that replaces the reserve. A call that
     * reported no cost settles at its reserve. A call that never settles keeps its reserve counted.
     */
    settle(id, entry) {
      if (!holds.has(id)) throw new Error(`settle: no open reservation ${id}`);
      const worst = holds.get(id);
      holds.delete(id);
      if (inUsd) t.heldUsd -= worst; else t.held -= worst;
      const unknown = inUsd ? !finite(entry.usd) : knownCredits(entry) === null;
      const real = unknown ? worst : (inUsd ? entry.usd : knownCredits(entry));
      const cost = unknown ? (inUsd ? { usd: worst } : { charged: worst }) : {};
      this.record({ ...entry, ...cost, type: 'settle', id, counted: real - worst });
    },
    totals: () => ({ ...t }),
    // The fill pass of `bench run --fill-skipped X`: a larger guard for the rest of this command. Never lowers it.
    raise(b) { if (budgetValue !== null && finite(b) && b > budgetValue) budgetValue = b; },
    // Whether a call that may cost up to `worst` (in the budget's unit) still fits under the guard. No budget: always.
    canAfford: (worst) => budgetValue === null || guardState(guarded() + worst, budgetValue) === 'ok',
    state,
    shouldStop: () => state() !== 'ok',
    stopReason() {
      const s = state();
      if (s === 'ok') return null;
      const pct = s === 'hard' ? '100%' : '90%';
      if (inUsd) return `usd guard: this command has spent $${t.sessionUsd.toFixed(4)}, ${pct} of the $${budgetValue} guard`;
      const unknown = t.unknown ? `; ${t.unknown} call(s) had unknown credits and count at ${UNKNOWN_FLOOR} or the highest cost seen` : '';
      return `credit guard: this command has spent ${fmt(t.session)} credits, ${pct} of the ${budgetValue}-credit guard${unknown}`;
    },
    line() {
      const cap = budgetValue === null || inUsd ? 'no cap' : `guard ${budgetValue}`;
      const unknown = (t.unknown ? `; ${t.unknown} call(s) with unknown credits, counted at ${UNKNOWN_FLOOR} or the highest cost seen` : '') + (t.censored ? `; ${t.censored} run(s) timed out or were killed, so their share is an estimate, not a measured cost` : '');
      const unknownUsd = t.unknownUsd ? `; ${t.unknownUsd} USD call(s) with unknown cost, counted at $${UNKNOWN_USD_FLOOR} or the highest seen` : '';
      const usd = t.usd === undefined ? '' : `; usd: this command $${t.sessionUsd.toFixed(4)} (${inUsd && budgetValue !== null ? `guard $${budgetValue}` : 'no cap'}), study total $${t.usd.toFixed(4)}${unknownUsd}`;
      return `credits: this command ${fmt(t.session)} (${cap}), study total ${fmt(t.total)} (runs ${fmt(t.run)}, judge ${fmt(t.judge)}${t.other ? `, other ${fmt(t.other)}` : ''})${unknown}${usd}`;
    },
  };
}

module.exports = { openLedger, readLedger, sumLedgers, ledgerDirs, guardState, LEDGER_FILE, SOFT_STOP, UNKNOWN_FLOOR, UNKNOWN_USD_FLOOR };
