// SPDX-License-Identifier: Apache-2.0
'use strict';

// The pure part of paid calls: the credit ledger (reserve, settle, the running total) and the kiro-cli pin check.
// It spawns nothing, so a dry run (the skill benchmark's plan) can price and check a paid run without loading
// child_process. paidcall.js re-exports all of it; the skill benchmark's kiro judge seat uses it directly.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { withFileLock } = require('../runner/lib/file-lock.js');
const { readJsonl, totalsOf, reservedOf } = require('../core/spend.js');

/** The owner's rule: the credits each paid call is counted at, at least. */
const WORST_PER_CALL = 15;

const TIMEOUT_MS = 25 * 60 * 1000;

class PaidCallRefused extends Error {}

/**
 * The kiro-cli build paid calls default to (D-312), read from its one home, bench/ops/lib.sh (KIRO_PIN_BIN,
 * KIRO_PIN_SHA). Returns { bin, sha }; throws when the file lacks either line.
 */
function kiroPin(libSh = path.join(__dirname, '..', 'ops', 'lib.sh')) {
  const text = fs.readFileSync(libSh, 'utf8');
  const bin = /^KIRO_PIN_BIN=(\S+)$/m.exec(text)?.[1];
  const sha = /^KIRO_PIN_SHA=([0-9a-f]{64})$/m.exec(text)?.[1];
  if (!bin || !sha) throw new Error(`${libSh} has no kiro-cli pin (KIRO_PIN_BIN, KIRO_PIN_SHA)`);
  return { bin, sha };
}

// Files that passed the pin check in this process, by path, size, mtime and expected sha: a 220 MB build is hashed once, not per call.
// shortcut: a file replaced with the same size and mtime would pass; the pinned build is read-only, revisit if a pin is ever writable.
const pinnedOk = new Set();

/** Throws PaidCallRefused unless `bin` is a file whose sha256 is `sha`: a bare name on PATH or another build is refused. */
function assertPinned(bin, sha) {
  const stat = bin.includes('/') ? fs.statSync(bin, { throwIfNoEntry: false }) : null;
  if (!stat?.isFile()) throw new PaidCallRefused(`no kiro-cli file at ${bin} (paid calls take a path, not a name on PATH)`);
  const key = `${bin}\0${stat.size}\0${stat.mtimeMs}\0${sha}`;
  if (pinnedOk.has(key)) return;
  const got = crypto.createHash('sha256').update(fs.readFileSync(bin)).digest('hex');
  if (got !== sha) throw new PaidCallRefused(`${bin} is not the pinned kiro-cli (sha256 ${sha.slice(0, 12)}); nothing called`);
  pinnedOk.add(key);
}

/**
 * Credits the ledger counts so far: settled calls at their real cost, plus what open reservations hold, plus expired
 * unsettled reserves (core/spend.js totalsOf and reservedOf); 0 when the file does not exist. A row of the older
 * format (no `type`, a `counted` field) counts at its `counted`. A line that is not JSON (a write cut by a kill)
 * counts as one more call at 15, so a torn line never under-counts.
 */
function ledgerSpent(file, now = Date.now()) {
  const { entries, bad } = readJsonl(file);
  const legacy = entries.filter((e) => e.type === undefined);
  const typed = entries.filter((e) => e.type !== undefined);
  // A legacy row with no finite `counted` counts at the worst case: a NaN total would let `NaN > cap` pass the guard.
  const legacyCounted = (e) => (typeof e.counted === 'number' && Number.isFinite(e.counted) ? e.counted : WORST_PER_CALL);
  return legacy.reduce((s, e) => s + legacyCounted(e), 0) + totalsOf(typed, { now }).credits + reservedOf(typed, now).credits + bad * WORST_PER_CALL;
}

// A scratch HOME lives at most one call; one older than the call timeout plus this was left by a killed caller.
const STALE_MARGIN_MS = 5 * 60 * 1000;

/**
 * Holds `reserve` credits for one call in `ledger`, under the ledger's lock: a `reserve` row with an expiry. Refused
 * (PaidCallRefused, and the reason written to `refusedFile` when given) when settled + held + reserve would pass `cap`.
 * Returns { id, at } for settleCredits. Shared by paidCall and the skill benchmark's kiro judge seat.
 */
function reserveCredits({ ledger, cap, reserve = WORST_PER_CALL, label, model, timeoutMs = TIMEOUT_MS, refusedFile = null }) {
  fs.mkdirSync(path.dirname(ledger), { recursive: true });
  const at = new Date().toISOString();
  const id = crypto.randomUUID();
  const expires = new Date(Date.now() + Math.max(timeoutMs, TIMEOUT_MS) + STALE_MARGIN_MS).toISOString();
  withFileLock(`${ledger}.lock`, () => {
    const spent = ledgerSpent(ledger);
    if (spent + reserve > cap) {
      const why = `refused before calling ${model}: spent ${spent} + worst ${reserve} would pass the cap ${cap}`;
      if (refusedFile) fs.writeFileSync(refusedFile, `${why}\n`);
      throw new PaidCallRefused(why);
    }
    fs.appendFileSync(ledger, `${JSON.stringify({ type: 'reserve', id, label, model, credits: reserve, counted: reserve, reserved: true, expires, at })}\n`);
  });
  return { id, at };
}

/** Appends the `settle` row of reservation `id`: the call counts `counted` credits. `extra` adds fields (real, rc). */
function settleCredits({ ledger, id, at, label, model, counted, reserve = WORST_PER_CALL, extra = {} }) {
  fs.appendFileSync(ledger, `${JSON.stringify({ type: 'settle', id, label, model, credits: counted, counted: counted - reserve, settles: at, callCounted: counted, ...extra, at: new Date().toISOString() })}\n`);
}

module.exports = { WORST_PER_CALL, TIMEOUT_MS, STALE_MARGIN_MS, PaidCallRefused, kiroPin, assertPinned, ledgerSpent, reserveCredits, settleCredits };
