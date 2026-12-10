// SPDX-License-Identifier: Apache-2.0
'use strict';

// N bundles of a routed panel at once, under caps that parallel work cannot pass. Each bundle is its own `bench judge`
// pass with its own panel ledger, so the pool gives every pass a disjoint slice of the cap: a pass gets its ledger's
// earlier spend plus one slice (the pass guard's hold for every judge, the most a bundle can hold), and a new bundle starts only
// when the cap minus the spend so far minus the slices already granted still covers a whole slice. Each pass's own
// reserve-settle guard (panel-caller.js) then holds it to its slice, so the sum never passes the cap.
// A bundle is judged when every panel judge has a valid score (bundleState), never by a marker alone.
// shortcut: a slice is the bundle's worst case, so the last bundles run one at a time, which costs a few minutes at the end of a pass.

const fs = require('node:fs');
const path = require('node:path');
const { UNITS } = require('./panel-caller.js');
const { REASK_WORST_CREDITS } = require('./run.js');

const UNIT_NAMES = ['usd', 'credits'];

/**
 * The most one bundle can hold, per unit. USD: two calls (a call and its re-ask) of each opencode judge. Credits: the
 * pass's own guard (judge/packrun.js) holds two calls' worst case in credits for EVERY judge of the panel at once,
 * the USD-priced judge too, so the slice is that hold for each judge plus one call of margin. Under it every judge of
 * a bundle gets its hold at once; a smaller slice refuses the last judges ('budget reached') before any call.
 */
function sliceOf(rows) {
  const out = { usd: 0, credits: 0 };
  for (const r of rows) if (r.unit === 'usd') out.usd += 2 * UNITS.usd.worst;
  out.credits = (2 * rows.length + 1) * REASK_WORST_CREDITS;
  return { usd: +out.usd.toFixed(6), credits: out.credits };
}

/** True when `slice` holds the whole of a bundle's worst case for `rows`: the pass guard's hold for every judge. */
function sliceCovers(rows, slice) {
  const need = sliceOf(rows);
  return slice.credits >= need.credits && slice.usd >= need.usd;
}

// A bundle that fails (a judge with no usable reply after its one re-ask) is left unmarked and the pass goes on. It stops on 3 failures in a row,
// or when more than 5% of the bundles tried in this pass failed. shortcut: the 5% rule starts at 20 tried bundles (one failure of one is 100%); raise it for a pass of thousands.
const MAX_STREAK = 3;
const MIN_SAMPLE = 20;
const MAX_FAIL_SHARE = 0.05;
// A provider outage is waited out, not counted against the judge: the bundle is asked again after 2, 5 and 10 min (a named, bounded wait),
// and a 4th failure ends the pass with 'STOP: <judge> unavailable since HH:MM' (about 20 min). A bad or empty reply is never waited for.
const OUTAGE_BACKOFF_MS = [2, 5, 10].map((m) => m * 60000);
const SERVICE_ERROR = /temporarily unavailable|service unavailable|throttl|too many requests|rate limit|overloaded|internal server error|\b(?:HTTP|status|code)\s*5\d\d\b/i;
const BUDGET_ERROR = /budget reached|\bcap\b/i;

/**
 * Where a bundle stands, from the scores in its judgments-quality.json (the done marker is not read): `complete` when
 * every panel judge has a record without judgeError and with dimensions, or when the run was not judged at all
 * (a notJudged entry and no records); `missing` the judges without a valid score; `budget` the first budget or cap error among them.
 */
function bundleState(dir, judges, packRevision = null) {
  const file = path.join(dir, 'judgments-quality.json');
  const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { records: [], notJudged: [] };
  const records = data.records ?? [];
  // packRevision (D-441, a redo on a new pack revision): only a score made against that revision counts; null keeps any valid score.
  const valid = (j) => records.some((r) => r.judge === j && !r.judgeError && r.dimensions && (packRevision === null || r.packRevision === packRevision));
  const missing = judges.filter((j) => !valid(j));
  const notJudged = records.length === 0 && (data.notJudged ?? []).length > 0;
  const errors = records.filter((r) => missing.includes(r.judge) && r.judgeError).map((r) => r.judgeError);
  const local = records.find((r) => missing.includes(r.judge) && r.localError)?.judgeError ?? null;
  // `service`: the first missing judge's error when EVERY missing judge failed with a provider outage (a bad reply beside it makes it a quality failure).
  const errorOf = (j) => records.find((r) => r.judge === j && r.judgeError)?.judgeError ?? null;
  const gone = missing.every((j) => SERVICE_ERROR.test(errorOf(j) ?? ''));
  const service = !notJudged && missing.length && gone ? { judge: missing[0], error: errorOf(missing[0]) } : null;
  return { complete: notJudged || missing.length === 0, missing: notJudged ? [] : missing, partly: judges.length > missing.length && missing.length > 0, budget: errors.find((e) => BUDGET_ERROR.test(e)) ?? null, local, service };
}

/**
 * Judges `units` (`{id, dir, done}`: the run folder and its done-marker path), at most `parallel` at a time.
 * `caps` and `full` are `{usd, credits}`: the whole cap and one bundle's slice. `spentOf()` is the spend of all
 * ledgers since the step began (held reserves included); `ledgerOf(dir)` is one run folder's own ledger total.
 * `launch(unit, caps)` runs one pass under `caps` (its ledger's earlier spend plus its slice) and returns `{ok}`.
 * A bundle is judged only when every one of `judges` has a valid score in it (bundleState); the done marker is written for
 * a complete bundle but never read, so a restart skips by scores. A pass that leaves a judge unscored fails the bundle; a
 * budget or cap error on a judge stops the whole pass with a STOP line. Any other failed bundle is recorded and the pass goes
 * on; 3 failures in a row or more than 5% failed stop it. A stop lets the passes in flight finish; every failure is reported.
 */
async function runBundlePool({
  units, parallel, caps, full, judges, spentOf, ledgerOf, launch, log = () => {}, note = () => {}, backoffMs = OUTAGE_BACKOFF_MS,
  now = Date.now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), packRevision = null,
}) {
  const pending = units.filter((u) => !bundleState(u.dir, judges, packRevision).complete);
  const skipped = units.length - pending.length;
  const inflight = new Map();
  const failed = [];
  let done = 0;
  let streak = 0;
  let qualityFailed = 0;
  let stopped = null;
  let outage = null;
  let pauseUntil = 0;
  const tries = new Map();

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
      // Passes in flight settle their unused reserve back, so with some running the pool waits for them; it stops only when none is.
      if (free < full[k] / 2) return inflight.size ? { wait: true } : { stop: `cap: ${k} ${+free.toFixed(4)} left of ${caps[k]} after the passes in flight, under one call's worst case` };
      out[k] = Math.min(free, full[k]);
      if (free < full[k]) whole = false;
    }
    return { slice: out, whole };
  };

  while (pending.length || inflight.size) {
    if (!stopped && pending.length && inflight.size < parallel && now() >= pauseUntil) {
      const g = grant();
      if (g.stop) stopped = g.stop;
      else if (!g.wait && (g.whole || !inflight.size)) {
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
    if (!inflight.size) {
      // Paused for an outage with nothing in flight: wait out the backoff, then go on (the bundle to re-ask is first in `pending`).
      if (!stopped && pending.length && now() < pauseUntil) { await sleep(pauseUntil - now()); continue; }
      break;
    }
    const { u, r } = await Promise.race([...inflight.values()].map((f) => f.p));
    inflight.delete(u.id);
    const st = bundleState(u.dir, judges, packRevision);
    if (r.ok && st.complete) { fs.writeFileSync(u.done, ''); done++; streak = 0; outage = null; } else if (st.service && !st.complete && !st.local && !st.budget && !stopped) {
      // A provider outage ("temporarily unavailable", throttling, 5xx), not a bad judge: pause, then ask this bundle again after 2, 5 and 10 min.
      // Only its missing judge is called again (a scored judge is skipped). It is not a quality failure, so the 3-in-a-row and 5% rules do not see it.
      outage ??= { judge: st.service.judge, since: now() };
      const n = (tries.get(u.id) ?? 0) + 1;
      tries.set(u.id, n);
      if (n > backoffMs.length) {
        failed.push({ id: u.id, service: true, error: `service error: ${st.service.error}` });
        stopped = `STOP: ${outage.judge} unavailable since ${new Date(outage.since).toISOString().slice(11, 16)} (${backoffMs.length} tries over ${Math.round(backoffMs.reduce((a, b) => a + b, 0) / 60000)} min; ${u.id} not judged, last error: ${String(st.service.error).slice(0, 120)}); restart when the service is back, only the missing judges run`;
      } else {
        pending.unshift(u);
        pauseUntil = now() + backoffMs[n - 1];
        note(`${outage.judge} unavailable: waiting ${Math.round(backoffMs[n - 1] / 60000)} min before asking ${u.id} again (try ${n} of ${backoffMs.length})`);
      }
      continue;
    } else {
      failed.push({ id: u.id, error: r.error ?? `not judged: no valid score from ${st.missing.join(', ')}` });
      if (!st.local) streak++;
      if (!st.local) qualityFailed++;
    }
    const attempts = done + qualityFailed;
    if (stopped) continue;
    if (st.local && !st.complete) stopped = `STOP: local error in ${u.id}: ${st.local} (a bug in our code, not a model failure; nothing was called for it, and every bundle of its size would fail the same way)`;
    else if (st.budget && !st.complete) stopped = `STOP: ${u.id} hit a budget or cap error (${st.budget}); the pass stops, nothing is marked judged, and a restart re-judges only the missing judges`;
    else if (streak >= MAX_STREAK) stopped = `STOP: ${MAX_STREAK} bundles in a row failed (last ${u.id}); not marked judged, a restart re-judges their missing judges`;
    else if (attempts >= MIN_SAMPLE && qualityFailed / attempts > MAX_FAIL_SHARE) stopped = `STOP: ${qualityFailed} of ${attempts} bundles judged in this pass failed, more than ${MAX_FAIL_SHARE * 100}%; not marked judged, a restart re-judges their missing judges`;
  }
  return { done, skipped, failed, stopped, left: pending.length };
}

module.exports = { runBundlePool, sliceOf, sliceCovers, bundleState };
