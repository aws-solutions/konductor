// SPDX-License-Identifier: Apache-2.0
'use strict';

// One ledger, two units (Fable's ruling 2026-12-04). The skill-benchmark ledger (scripts/bench/lib/ledger.js: reserve,
// settle, one lock) reads its rows through core/spend.js. A row has `unit`: "usd" (the default of every older row) or
// "credits". The two never add together; an unknown credit cost counts 15, a USD row with no cost is refused.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { tmp, write } = require('./helpers.js');
const { readLedger, readLedgerRows, LedgerError } = require('../../../scripts/bench/lib/ledger.js');

const NOW = Date.parse('2026-12-04T12:00:00Z');
const row = (o) => JSON.stringify({ ts: '2026-12-04T11:00:00Z', run: 'r1', label: 'x', ...o });
const settle = (o) => row({ type: 'settle', status: 'ok', ...o });
const reserve = (o) => row({ type: 'reserve', expires: '2026-12-04T13:00:00Z', ...o });
const read = (...rows) => {
  const file = path.join(tmp(), 'ledger.jsonl');
  write(file, `${rows.join('\n')}\n`);
  return readLedger(file, { now: () => NOW });
};

test('credit rows and USD rows never add together', () => {
  const l = read(
    settle({ id: 'a', usd: 0.5 }),
    settle({ id: 'b', unit: 'usd', usd: 0.25 }),
    settle({ id: 'c', unit: 'credits', credits: 40 }),
    reserve({ id: 'd', unit: 'credits', credits: 15 }),
    reserve({ id: 'e', usd: 0.1 }),
  );
  assert.equal(l.total, 0.75, 'USD total counts USD rows only');
  assert.equal(l.reserved, 0.1);
  assert.deepEqual(l.credits, { total: 40, reserved: 15, calls: 1 });
  assert.equal(l.runs.get('r1').spent, 0.75, 'a run total in USD counts no credits');
});

test('an unknown credit cost counts 15, never 0', () => {
  const l = read(settle({ id: 'a', unit: 'credits' }), settle({ id: 'b', unit: 'credits', credits: 40 }));
  assert.equal(l.credits.total, 15 + 40, 'the unknown row counts 15 (core/spend.js), the known one its cost');
  assert.equal(read(settle({ id: 'a', unit: 'credits' })).credits.total, 15);
  assert.equal(read(settle({ id: 'a', unit: 'credits' })).total, 0);
});

test('a USD row with no cost, or a unit that is neither, is refused, never defaulted', () => {
  assert.throws(() => read(settle({ id: 'a' })), LedgerError);
  assert.throws(() => read(settle({ id: 'a', unit: 'usd' })), LedgerError);
  assert.throws(() => read(settle({ id: 'a', unit: 'usd', usd: null, credits: 0 })), LedgerError);
  assert.throws(() => read(settle({ id: 'a', unit: 'eur', usd: 1 })), LedgerError);
});

test('readLedgerRows (the cost profile rebuild) lists USD rows only', () => {
  const file = path.join(tmp(), 'ledger.jsonl');
  write(file, `${settle({ id: 'a', usd: 0.5 })}\n${settle({ id: 'b', unit: 'credits', credits: 3 })}\n`);
  assert.deepEqual(readLedgerRows(file).map((r) => r.id), ['a']);
});
