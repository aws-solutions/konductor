// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-369: the bash chains' own ledgers (a text file, the counted credits in column 3) hold a call's worst case before the
// call and settle it after. ledger_reserve / ledger_settle in bench/ops/lib.sh. The column-3 sum stays the spend, so
// every older reader of these files is unchanged.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const LIB = path.join(__dirname, '..', '..', 'ops', 'lib.sh');
const sh = (body) => spawnSync('bash', ['-c', `. "${LIB}"; ${body}`], { encoding: 'utf8' });
const spent = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).reduce((s, l) => s + Number(l.split(/\s+/)[2]), 0) : 0);
const withDir = (fn) => { const d = mkScratch('ops-ledger-'); try { fn(path.join(d, 'ledger.tsv')); } finally { fs.rmSync(d, { recursive: true, force: true }); } };

test('reserve holds the worst case as a row counted at that figure; settle adds the difference, so the sum is the counted cost', () => {
  withDir((l) => {
    assert.equal(sh(`ledger_reserve "${l}" x.author glm-5 15 100`).status, 0);
    assert.equal(spent(l), 15);
    assert.equal(sh(`ledger_settle "${l}" x.author glm-5 22.5 15 real=22.5`).status, 0);
    assert.equal(spent(l), 22.5, 'a call that cost more than its reserve counts what it cost');
    assert.equal(fs.readFileSync(l, 'utf8').trim().split('\n').length, 2, 'rows are only appended');
  });
});

test('a call refused before it starts: spent plus its worst case would pass the cap, and nothing is written', () => {
  withDir((l) => {
    fs.writeFileSync(l, 'old glm-5 90 real=3 rc=0 2026-12-01T00:00:00Z\n');
    const r = sh(`ledger_reserve "${l}" y.author glm-5 15 100`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /spent 90 \+ worst 15 would pass the cap 100/);
    assert.equal(spent(l), 90);
    assert.equal(sh(`ledger_reserve "${l}" y.author glm-5 10 100`).status, 0, 'a smaller worst case that still fits is held');
  });
});

test('LEDGER_COL=2: a tab ledger with the credits in column 2 (the plant wave) reserves and settles the same way', () => {
  withDir((l) => {
    fs.writeFileSync(l, '2026-12-01T00:00:00Z\t30\twave1\texit 0\n');
    assert.equal(sh(`LEDGER_COL=2 ledger_reserve "${l}" wave1 m 15 45`).status, 0, '30 + 15 is exactly the cap');
    assert.equal(sh(`LEDGER_COL=2 ledger_reserve "${l}" wave1 m 1 45`).status, 1, 'the held 15 leaves no room');
    assert.equal(sh(`LEDGER_COL=2 ledger_settle "${l}" wave1 m 20.5 15 "exit 0"`).status, 0);
    const sum = fs.readFileSync(l, 'utf8').split('\n').filter(Boolean).reduce((s, r) => s + Number(r.split('\t')[1]), 0);
    assert.equal(sum, 50.5, '30 + 20.5');
    assert.match(fs.readFileSync(l, 'utf8'), /\twave1\texit 0 counted=20\.5 settle\n$/);
  });
});

test('a killed call keeps its reserve counted', () => {
  withDir((l) => {
    sh(`ledger_reserve "${l}" k.author glm-5 15 100`);
    assert.equal(spent(l), 15);
    assert.equal(sh(`ledger_reserve "${l}" k2.author glm-5 15 20`).status, 1, 'the open reserve leaves room for no second call');
  });
});

test('two callers that start together with room for one: the second is refused', () => {
  withDir((l) => {
    fs.writeFileSync(l, 'old glm-5 80 real=3 rc=0 2026-12-01T00:00:00Z\n');
    const r = sh(`ledger_reserve "${l}" a glm-5 15 100 & ledger_reserve "${l}" b glm-5 15 100 & wait`);
    assert.equal(fs.readFileSync(l, 'utf8').trim().split('\n').length, 2, 'one reserve row was added');
    assert.equal(spent(l), 95);
    assert.match(r.stderr, /would pass the cap 100/);
  });
});
