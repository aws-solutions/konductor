// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-369 move: the runner ledger reserves a call's worst case before it and settles it after (core/spend.js rows).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp } = require('./helpers.js');
const { openLedger, readLedger, LEDGER_FILE, UNKNOWN_USD_FLOOR } = require('../lib/credit-ledger.js');

const lines = (dir) => fs.readFileSync(path.join(dir, LEDGER_FILE), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const withDir = (fn) => { const dir = tmp(); try { fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); } };

test('reserve takes 15 credits by default, then settle replaces it with the real cost', () => {
  withDir((dir) => {
    const l = openLedger({ dir, budget: 100 });
    const id = l.reserve();
    assert.equal(lines(dir)[0].type, 'reserve');
    assert.equal(lines(dir)[0].credits, 15);
    assert.equal(l.totals().held, 15);
    l.settle(id, { kind: 'run', credits: 2 });
    const t = l.totals();
    assert.deepEqual([t.held, t.session, t.total, t.calls], [0, 2, 2, 1]);
    const after = readLedger(dir).totals;
    assert.deepEqual([after.total, after.calls], [2, 1]);
  });
});

test('a call whose worst case could pass the guard is refused before it starts, and nothing is written', () => {
  withDir((dir) => {
    const l = openLedger({ dir, budget: 100 });
    l.record({ kind: 'run', credits: 80 });
    assert.equal(l.reserve(), null);
    assert.equal(fs.readFileSync(path.join(dir, LEDGER_FILE), 'utf8').trim().split('\n').length, 1);
    assert.notEqual(l.reserve({ worst: 5 }), null);
  });
});

test('two callers that start together with room for one: the second is refused', () => {
  withDir((dir) => {
    const l = openLedger({ dir, budget: 100 });
    l.record({ kind: 'run', credits: 70 });
    const a = l.reserve();
    const b = l.reserve();
    assert.notEqual(a, null);
    assert.equal(b, null);
  });
});

test('a killed call keeps its reserve counted: a later reader counts the unsettled reserve as spent', () => {
  withDir((dir) => {
    const l = openLedger({ dir, budget: 100 });
    l.reserve({ worst: 12 });
    const t = readLedger(dir).totals;
    assert.equal(t.total, 12);
    assert.equal(openLedger({ dir }).totals().total, 12);
  });
});

test('a call that reports no cost settles at its reserve', () => {
  withDir((dir) => {
    const l = openLedger({ dir, budget: 100 });
    const id = l.reserve({ worst: 7 });
    l.settle(id, { kind: 'run', credits: null });
    assert.equal(l.totals().session, 7);
  });
});

test('the 90% and 100% stops are unchanged, with held reserves counted toward them', () => {
  withDir((dir) => {
    const l = openLedger({ dir, budget: 100 });
    assert.equal(l.state(), 'ok');
    l.record({ kind: 'run', credits: 90 });
    assert.equal(l.state(), 'stop');
    l.record({ kind: 'run', credits: 10 });
    assert.equal(l.state(), 'hard');
  });
  withDir((dir) => {
    const l = openLedger({ dir, budget: 100 });
    l.reserve({ worst: 60 });
    assert.equal(l.state(), 'ok');
    assert.equal(l.reserve({ worst: 30 }), null, '60 + 30 reaches 90%');
  });
});

test('a ledger with no reserve rows reads and counts as before, and no budget never refuses', () => {
  withDir((dir) => {
    fs.writeFileSync(path.join(dir, LEDGER_FILE), `${JSON.stringify({ kind: 'run', credits: 3 })}\n${JSON.stringify({ kind: 'judge', credits: null })}\n`);
    const t = readLedger(dir).totals;
    assert.deepEqual([t.run, t.judge, t.total, t.unknown], [3, 15, 18, 1]);
    assert.notEqual(openLedger({ dir }).reserve(), null);
  });
});

test('USD: the reserve is in USD, defaults to the USD floor and leaves credit totals alone', () => {
  withDir((dir) => {
    const l = openLedger({ dir, budget: 1, budgetUnit: 'usd' });
    const id = l.reserve();
    assert.equal(lines(dir)[0].usd, UNKNOWN_USD_FLOOR);
    assert.equal(l.totals().heldUsd, UNKNOWN_USD_FLOOR);
    l.settle(id, { kind: 'judge', unit: 'usd', credits: 0, usd: 0.01 });
    const t = l.totals();
    assert.deepEqual([t.heldUsd, t.sessionUsd, t.total], [0, 0.01, 0]);
    assert.equal(l.reserve({ worst: 0.95 }), null);
  });
});
