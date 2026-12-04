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

/** The known credit cost of a ledger line (its charge, else its credits), or null when it has none. */
const knownCredits = (entry) => (finite(entry.charged) ? entry.charged : finite(entry.credits) ? entry.credits : null);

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

/**
 * The totals of a mixed ledger: { credits, usd }. One reader, two units that never add together. A credit line with
 * no known cost counts per creditsOf (UNKNOWN_FLOOR at least); a USD line with no cost throws (usdOf).
 */
function totalsOf(entries) {
  const totals = { credits: 0, usd: 0 };
  let maxSeen = 0;
  for (const entry of entries) {
    if (unitOf(entry) === 'usd') { totals.usd += usdOf(entry); continue; }
    const known = knownCredits(entry);
    if (known !== null) maxSeen = Math.max(maxSeen, known);
    totals.credits += creditsOf(entry, maxSeen);
  }
  return totals;
}

module.exports = { UNKNOWN_FLOOR, readJsonl, knownCredits, creditsOf, unitOf, usdOf, totalsOf };
