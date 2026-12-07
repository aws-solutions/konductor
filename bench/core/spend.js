// SPDX-License-Identifier: Apache-2.0
'use strict';

// The one spend count. Every ledger reader in the bench (runner/lib/credit-ledger.js, cap/paidcall.js and the bash
// chains' scripts/lib/ledger.js) reads its JSON lines and counts a line's credits here, so an unknown cost is counted
// the same way everywhere: never as 0. Requires nothing from the bench.

const fs = require('node:fs');

/** The owner's spend rule: a call of unknown cost counts at 15 credits at least. */
const UNKNOWN_FLOOR = 15;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** The JSON lines of `file`: { exists, entries, bad }. A missing file reads as none; a line that is not JSON is counted in `bad`. */
function readJsonl(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return { exists: false, entries: [], bad: 0 }; }
  const out = { exists: true, entries: [], bad: 0 };
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.entries.push(JSON.parse(line)); } catch { out.bad++; }
  }
  return out;
}

/**
 * The known credit cost of a ledger line (its charge, else its credits), or null when it has none. A censored run with
 * no metered credits (killed before its metering, e.g. an early stop) and no measured cost counts at UNKNOWN_FLOOR at
 * least (#433, Fable 2026-12-05), as known: a reader that stops on unknown lines does not stop on it. One with `measured`
 * (the credit watch's live reading at the kill) counts its charge, which the runner sets to the larger of that reading and
 * --censored-floor (the set's largest finished run, orchestrate.js): a lower bound for short runs, not for long ones.
 */
const knownCredits = (entry) => {
  // A line that records the credit watch's own measurement of the killed run (`measured`, orchestrate.js) is known.
  if (entry.censored === true && !finite(entry.credits) && !finite(entry.measured)) return Math.max(UNKNOWN_FLOOR, finite(entry.charged) ? entry.charged : 0);
  return finite(entry.charged) ? entry.charged : finite(entry.credits) ? entry.credits : null;
};

/**
 * The credits a ledger line counts at: its known cost, else the larger of UNKNOWN_FLOOR and `maxSeen` (the highest
 * known cost of a line read before it). A USD line adds no credits, whatever other fields it carries.
 */
function creditsOf(entry, maxSeen = 0) {
  if (entry.unit === 'usd') return 0; // a USD row adds no credits, whatever other fields it carries
  const known = knownCredits(entry);
  if (known !== null) return known;
  return Math.max(UNKNOWN_FLOOR, maxSeen);
}

/** The unit of a ledger line: 'usd' when it says so, else 'credits' (every older line has no unit). */
const unitOf = (entry) => (entry.unit === 'usd' ? 'usd' : 'credits');

/**
 * The USD a USD line was charged. A USD line with no finite cost is refused: there is no USD floor, so a missing cost
 * must never read as 0 or as a default.
 */
function usdOf(entry) {
  if (unitOf(entry) !== 'usd') throw new Error('not a USD row');
  if (!finite(entry.usd)) throw new Error('USD row with no cost: its spend is unknown, so the ledger is refused');
  return entry.usd;
}

/** The expiry of a reserve row in ms; a reserve row without a valid one is refused, so a crash cannot hold a budget for ever. */
function expiryOf(entry) {
  const at = Date.parse(entry.expires);
  if (!Number.isFinite(at)) throw new Error(`reserve row ${entry.id} has no valid expiry: the ledger is refused`);
  return at;
}

/** The ids that have a settle row: their reserve rows are closed. */
const settledIds = (entries) => new Set(entries.filter((e) => e.type === 'settle').map((e) => e.id));

/**
 * The reserve rows still held at `now`: no settle row with their id and not yet past their expiry. A reserve row
 * with no valid expiry throws.
 */
function openReservations(entries, now = Date.now()) {
  const settled = settledIds(entries);
  return entries.filter((e) => e.type === 'reserve' && !settled.has(e.id) && expiryOf(e) > now);
}

/**
 * The totals of a mixed ledger: { credits, usd }. One reader, two units that never add together. A credit line with
 * no known cost counts per creditsOf (UNKNOWN_FLOOR at least); a USD line with no cost throws (usdOf).
 * Reservation rows: a settle row replaces the reserve row with the same id (a second settle row for one id, a
 * retried write, counts once); a reserve row with no settle row is held, not spent, until its expiry and counts as
 * spent after it (the call may have been paid for). A row with no `type` is a finished call, as in every older ledger.
 */
function totalsOf(entries, { now = Date.now() } = {}) {
  const totals = { credits: 0, usd: 0 };
  const settled = settledIds(entries);
  const counted = new Set();
  let maxSeen = 0;
  for (const entry of entries) {
    if (entry.type === 'settle') {
      if (counted.has(entry.id)) continue;
      counted.add(entry.id);
    } else if (entry.type === 'reserve' && (settled.has(entry.id) || expiryOf(entry) > now)) continue;
    if (unitOf(entry) === 'usd') { totals.usd += usdOf(entry); continue; }
    const known = knownCredits(entry);
    if (known !== null) maxSeen = Math.max(maxSeen, known);
    totals.credits += creditsOf(entry, maxSeen);
  }
  return totals;
}

/** What the open reservations hold at `now`: { credits, usd }, counted like finished calls so a guard sees the worst case. */
function reservedOf(entries, now = Date.now()) {
  return totalsOf(openReservations(entries, now).map((e) => ({ ...e, type: undefined })));
}

module.exports = { UNKNOWN_FLOOR, readJsonl, knownCredits, creditsOf, unitOf, usdOf, totalsOf, openReservations, reservedOf };
