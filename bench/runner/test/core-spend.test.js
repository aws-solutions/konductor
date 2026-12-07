// SPDX-License-Identifier: Apache-2.0
// The one spend count (core/spend.js): the run ledger, the paid keep-or-prune ledger and the bash chains' study sums
// all read lines and count unknown costs the same way. No model call.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, write } = require('./helpers.js');
const spend = require('../../core/spend.js');
const { readLedger } = require('../lib/credit-ledger.js');
const { ledgerSpent } = require('../../cap/paidcall.js');
const { studyCredits } = require('../../scripts/lib/ledger.js');

test('readJsonl keeps good lines, counts bad ones, and reads a missing file as empty', () => {
  const dir = tmp();
  try {
    const f = path.join(dir, 'l.jsonl');
    assert.deepEqual(spend.readJsonl(f), { exists: false, entries: [], bad: 0 });
    write(f, '{"a":1}\nnot json\n\n{"a":2}\n');
    assert.deepEqual(spend.readJsonl(f), { exists: true, entries: [{ a: 1 }, { a: 2 }], bad: 1 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('creditsOf: known cost as is, charge over credits, an unknown cost at the larger of 15 and the highest seen', () => {
  assert.equal(spend.creditsOf({ credits: 2 }, 0), 2);
  assert.equal(spend.creditsOf({ credits: 0.2, charged: 1.5 }, 0), 1.5);
  assert.equal(spend.creditsOf({ credits: null }, 0), 15);
  assert.equal(spend.creditsOf({ credits: null }, 40), 40);
  assert.equal(spend.creditsOf({ unit: 'usd', credits: null }, 40), 0, 'a USD line adds no credits');
});

test('a censored run with no metered credits counts at 15 at least, not at its estimated charge (#433, Fable 2026-12-05)', () => {
  const line = { kind: 'run', credits: null, charged: 0.598, censored: true };
  assert.equal(spend.creditsOf(line, 0), 15);
  assert.equal(spend.creditsOf({ ...line, measured: 0.598 }, 0), 0.598, 'an early stop the credit watch measured (creditMeasured) counts what it measured');
  assert.equal(spend.creditsOf({ ...line, charged: 22 }, 0), 22, 'a charge above the floor stands');
  assert.equal(spend.knownCredits(line), 15, 'counted as known, so a run-ctx-test ledger does not stop on it as unknown');
  assert.equal(spend.creditsOf({ credits: 0.4, charged: 0.6, censored: true }, 0), 0.6, 'metered credits keep their charge');
  assert.equal(spend.totalsOf([line, { credits: 1.2 }]).credits, 16.2);
});

test('the three ledger readers agree with the one count', () => {
  const dir = tmp();
  try {
    write(path.join(dir, 'credit-ledger.jsonl'), [{ kind: 'run', credits: 2 }, { kind: 'run', credits: null }, { kind: 'run', charged: 20, credits: 1 }, { kind: 'run', credits: null }].map((e) => JSON.stringify(e)).join('\n') + '\n');
    assert.equal(readLedger(dir).totals.total, 2 + 15 + 20 + 20);
    assert.equal(studyCredits([dir]).credits, 2 + 15 + 20 + 20, 'the bash chains print the same total');
    write(path.join(dir, 'kp.jsonl'), '{"counted":15}\n{"counted":3}\nbad\n');
    assert.equal(ledgerSpent(path.join(dir, 'kp.jsonl')), 15 + 3 + 15, 'a torn line in the paid ledger counts as one more call at 15');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('one ledger, two units: credit rows and USD rows never add together', () => {
  const rows = [
    { kind: 'run', credits: 10 },
    { kind: 'judge', unit: 'usd', usd: 0.25 },
    { kind: 'run', unit: 'credits', charged: 5 },
    { kind: 'judge', unit: 'usd', usd: 0.5 },
  ];
  assert.deepEqual(spend.totalsOf(rows), { credits: 15, usd: 0.75 });
  assert.equal(spend.unitOf({ credits: 1 }), 'credits', 'a row with no unit is credits');
  assert.equal(spend.unitOf({ unit: 'usd', usd: 1 }), 'usd');
});

test('an unknown cost counts 15 credits only for unit credits; a USD row with no cost is refused, never defaulted', () => {
  assert.deepEqual(spend.totalsOf([{ kind: 'run' }]), { credits: 15, usd: 0 });
  assert.deepEqual(spend.totalsOf([{ kind: 'run', unit: 'credits' }]), { credits: 15, usd: 0 });
  assert.throws(() => spend.totalsOf([{ kind: 'judge', unit: 'usd' }]), /USD row with no cost/);
  assert.throws(() => spend.totalsOf([{ kind: 'judge', unit: 'usd', usd: null, credits: 0 }]), /USD row with no cost/);
  assert.throws(() => spend.totalsOf([{ kind: 'judge', unit: 'usd', usd: 'x' }]), /USD row with no cost/);
  assert.throws(() => spend.usdOf({ unit: 'credits', credits: 3 }), /not a USD row/);
});

test('an unknown credit cost counts at the larger of 15 and the highest credit cost seen, and a USD cost never raises it', () => {
  const rows = [{ unit: 'usd', usd: 99 }, { credits: 40 }, { kind: 'run' }];
  assert.deepEqual(spend.totalsOf(rows), { credits: 80, usd: 99 });
});

test('creditsOf is 0 for any USD row, even one that carries a stray credits or charged field', () => {
  assert.equal(spend.creditsOf({ unit: 'usd', usd: 0.5, credits: 40 }), 0);
  assert.equal(spend.creditsOf({ unit: 'usd', usd: 0.5, charged: 7 }), 0);
  assert.deepEqual(spend.totalsOf([{ unit: 'usd', usd: 0.5, credits: 40 }]), { credits: 0, usd: 0.5 });
});

// Reservations (D-369 step 1, Fable 2026-12-07): a reserve row is written before a call, a settle row after it.
const NOW = Date.parse('2026-12-07T12:00:00Z');
const live = '2026-12-07T13:00:00Z';
const past = '2026-12-07T11:00:00Z';

test('a settle row replaces the reserve row with the same id', () => {
  const rows = [{ type: 'reserve', id: 'a', credits: 20, expires: live }, { type: 'settle', id: 'a', credits: 3 }];
  assert.deepEqual(spend.totalsOf(rows, { now: NOW }), { credits: 3, usd: 0 });
  assert.deepEqual(spend.openReservations(rows, NOW), []);
});

test('a live reserve row is held, not spent; an expired open one counts as spent', () => {
  const rows = [{ credits: 4 }, { type: 'reserve', id: 'a', credits: 20, expires: live }, { type: 'reserve', id: 'b', credits: 7, expires: past }];
  assert.deepEqual(spend.totalsOf(rows, { now: NOW }), { credits: 11, usd: 0 });
  assert.deepEqual(spend.openReservations(rows, NOW).map((r) => r.id), ['a']);
  assert.deepEqual(spend.reservedOf(rows, NOW), { credits: 20, usd: 0 });
});

test('a reserve row with no valid expiry is refused', () => {
  assert.throws(() => spend.totalsOf([{ type: 'reserve', id: 'a', credits: 5 }], { now: NOW }), /no valid expiry/);
  assert.throws(() => spend.openReservations([{ type: 'reserve', id: 'a', credits: 5, expires: 'soon' }], NOW), /no valid expiry/);
});

test('a second settle row for one id (a retried write) counts once; rows with no type read as before', () => {
  const rows = [{ type: 'settle', id: 'a', credits: 3 }, { type: 'settle', id: 'a', credits: 3 }, { credits: 2 }];
  assert.deepEqual(spend.totalsOf(rows, { now: NOW }), { credits: 5, usd: 0 });
});

test('reservations hold USD and credits apart', () => {
  const rows = [{ type: 'reserve', id: 'u', unit: 'usd', usd: 0.5, expires: live }, { type: 'reserve', id: 'c', credits: 9, expires: live }];
  assert.deepEqual(spend.reservedOf(rows, NOW), { credits: 9, usd: 0.5 });
  assert.deepEqual(spend.totalsOf(rows, { now: NOW }), { credits: 0, usd: 0 });
});
