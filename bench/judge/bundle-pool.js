// SPDX-License-Identifier: Apache-2.0
'use strict';

// N bundles of a routed panel at once, under caps that parallel work cannot pass. Each bundle is its own `bench judge`
// pass with its own panel ledger, so the pool gives every pass a disjoint slice of the cap: a pass gets its ledger's
// earlier spend plus one slice (two calls of each judge, the most a bundle can hold), and a new bundle starts only
// when the cap minus the spend so far minus the slices already granted still covers a whole slice. Each pass's own
// reserve-settle guard (panel-caller.js) then holds it to its slice, so the sum never passes the cap.
// shortcut: a slice is the bundle's worst case, so the last bundles run one at a time, which costs a few minutes at the end of a pass.

const fs = require('node:fs');
const { UNITS } = require('./panel-caller.js');

const UNIT_NAMES = ['usd', 'credits'];

/** The most one bundle can hold, per unit: two calls (a call and its re-ask) of each judge, at that unit's worst case per call. */
function sliceOf(rows) {
  const out = { usd: 0, credits: 0 };
  for (const r of rows) out[r.unit] += 2 * UNITS[r.unit].worst;
  return { usd: +out.usd.toFixed(6), credits: out.credits };
}

/**
 * Judges `units` (`{id, dir, done}`: the run folder and its done-marker path), at most `parallel` at a time.
 * `caps` and `full` are `{usd, credits}`: the whole cap and one bundle's slice. `spentOf()` is the spend of all
 * ledgers since the step began (held reserves included); `ledgerOf(dir)` is one run folder's own ledger total.
 * `launch(unit, caps)` runs one pass under `caps` (its ledger's earlier spend plus its slice) and returns `{ok}`.
 * A success writes the done marker; a failure or a cap stops new launches, lets the passes in flight finish, and is reported.
 */
async function runBundlePool({ units, parallel, caps, full, spentOf, ledgerOf, launch, log = () => {} }) {
  const pending = units.filter((u) => !fs.existsSync(u.done));
  const skipped = units.length - pending.length;
  const inflight = new Map();
  const failed = [];
  let done = 0;
  let stopped = null;

  const grant = () => {
    const now = spentOf();
    const out = {};
    let whole = true;
    for (const k of UNIT_NAMES) {
      if (!full[k]) { out[k] = 0; continue; }
      let mine = 0;
      let held = 0;
      for (const f of inflight.values()) { mine += f.spent(k); held += f.slice[k]; }
      const free = caps[k] - (now[k] - mine) - held;
      if (free < full[k] / 2) return { stop: `cap: ${k} ${+free.toFixed(4)} left of ${caps[k]} after the passes in flight, under one call's worst case` };
      out[k] = Math.min(free, full[k]);
      if (free < full[k]) whole = false;
    }
    return { slice: out, whole };
  };

  while (pending.length || inflight.size) {
    if (!stopped && !failed.length && pending.length && inflight.size < parallel) {
      const g = grant();
      if (g.stop) stopped = g.stop;
      else if (g.whole || !inflight.size) {
        const u = pending.shift();
        const hist = ledgerOf(u.dir);
        const entry = { slice: g.slice, spent: (k) => ledgerOf(u.dir)[k] - hist[k] };
        const childCaps = { usd: hist.usd + g.slice.usd, credits: hist.credits + g.slice.credits };
        log(u, childCaps);
        inflight.set(u.id, entry);
        entry.p = launch(u, childCaps).then((r) => ({ u, r }), (e) => ({ u, r: { ok: false, error: e.message } }));
        continue;
      }
    }
    if (!inflight.size) break;
    const { u, r } = await Promise.race([...inflight.values()].map((f) => f.p));
    inflight.delete(u.id);
    if (r.ok) { fs.writeFileSync(u.done, ''); done++; } else failed.push({ id: u.id, error: r.error ?? null });
  }
  return { done, skipped, failed, stopped, left: pending.length };
}

module.exports = { runBundlePool, sliceOf };
