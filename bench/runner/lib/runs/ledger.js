// SPDX-License-Identifier: Apache-2.0
'use strict';

// Sums a cost ledger (JSON lines of the spend guard: a "reserve" line before each paid call and a "settle" line after it,
// both carrying the call's id). A reserve with no later line of the same id is open. Read-only.

const { readJsonLines, num } = require('./read.js');
const { round } = require('./record.js');

/** `{ calls, usd, open_reserves, by_kind }` of one ledger file: the settled calls, their dollars, the reserves never settled, and the same per call kind. */
function summarizeLedger(file) {
  const open = new Map();
  const byKind = new Map();
  let calls = 0;
  let usd = 0;
  let credits = null;
  for (const l of readJsonLines(file)) {
    if (l.type === 'reserve') { open.set(l.id, l); continue; }
    open.delete(l.id);
    if (l.type !== 'settle') continue;
    if (num(l.credits) !== null) credits = (credits ?? 0) + l.credits;
    const spent = num(l.usd) ?? 0;
    const kind = String(l.kind ?? 'unknown');
    const k = byKind.get(kind) || { calls: 0, usd: 0 };
    byKind.set(kind, { calls: k.calls + 1, usd: k.usd + spent });
    calls += 1;
    usd += spent;
  }
  const by_kind = {};
  for (const kind of [...byKind.keys()].sort()) by_kind[kind] = { calls: byKind.get(kind).calls, usd: round(byKind.get(kind).usd) };
  return { calls, usd: round(usd), credits: round(credits), open_reserves: open.size, by_kind };
}

/** The sum of several ledger summaries, in the shape the index keeps for a study's spend. */
function sumSpend(summaries) {
  return {
    usd: round(summaries.reduce((n, s) => n + s.usd, 0)),
    credits: summaries.some((s) => s.credits !== null) ? round(summaries.reduce((n, s) => n + (s.credits ?? 0), 0)) : null,
    calls: summaries.reduce((n, s) => n + s.calls, 0),
    open_reserves: summaries.reduce((n, s) => n + s.open_reserves, 0),
  };
}

module.exports = { summarizeLedger, sumSpend };
