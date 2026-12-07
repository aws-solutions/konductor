// SPDX-License-Identifier: Apache-2.0
// One spend rule: an unknown cost never counts as 0, and the paid keep-or-prune call checks the ledger under a lock
// and gives kiro-cli only the runner's env allowlist. No model, no network, no spend.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { tmp, write } = require('./helpers.js');
const { openLedger, readLedger, UNKNOWN_FLOOR } = require('../lib/credit-ledger.js');
const { paidCall, ledgerSpent, sweepStaleHomes } = require('../../cap/paidcall.js');
const { withFileLock } = require('../lib/file-lock.js');

const FAKE = path.join(__dirname, 'fake-kp-kiro.js');
const FAKE_SHA = require('node:crypto').createHash('sha256').update(fs.readFileSync(FAKE)).digest('hex');

test('an unknown cost counts at the larger of 15 and the highest cost seen, never 0', () => {
  const dir = tmp();
  try {
    const l = openLedger({ dir, budget: 100 });
    l.record({ kind: 'run', credits: null });
    assert.equal(l.totals().session, UNKNOWN_FLOOR);
    l.record({ kind: 'run', credits: 40 });
    l.record({ kind: 'judge', credits: null });
    assert.equal(l.totals().session, 15 + 40 + 40);
    assert.equal(l.totals().unknown, 2);
    assert.equal(l.state(), 'stop', '95 of 100 is past the 90% soft stop');
    assert.equal(readLedger(dir).totals.total, 95, 'a re-read counts the same');
    l.record({ kind: 'judge', unit: 'usd', credits: 0, usd: 0.01 });
    assert.equal(l.totals().session, 95, 'a USD line adds no credits');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/** A paid-call rig on the fake kiro-cli. */
function rig() {
  const root = tmp();
  const authDb = path.join(root, 'auth.sqlite3');
  write(authDb, 'fake');
  return { root, paid: { cap: 1000, ledger: path.join(root, 'ledger.jsonl'), workDir: path.join(root, 'work'), bin: FAKE, sha: FAKE_SHA, authDb } };
}

test('a paid kiro-cli call gets the env allowlist, not the host env', () => {
  const r = rig();
  const envFile = path.join(r.root, 'env.json');
  const keep = process.env.BENCH_PAID_ENV_KEEP;
  process.env.BENCH_PAID_ENV_KEEP = 'FAKE_KP_ENV_OUT';
  process.env.FAKE_KP_ENV_OUT = envFile;
  process.env.AWS_SECRET_ACCESS_KEY = 'host-secret';
  try {
    paidCall({ ...r.paid, model: 'glm-5', prompt: 'hello', out: path.join(r.root, 'out', 'a') });
    const seen = JSON.parse(fs.readFileSync(envFile, 'utf8'));
    assert.equal(seen.AWS_SECRET_ACCESS_KEY, undefined, 'a host credential never reaches the call');
    assert.ok(seen.HOME.startsWith(r.paid.workDir));
    assert.ok(seen.PATH);
  } finally {
    delete process.env.AWS_SECRET_ACCESS_KEY;
    delete process.env.FAKE_KP_ENV_OUT;
    if (keep === undefined) delete process.env.BENCH_PAID_ENV_KEEP; else process.env.BENCH_PAID_ENV_KEEP = keep;
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

test('BENCH_PAID_ENV_KEEP refuses a name that looks like a credential', () => {
  const r = rig();
  const keep = process.env.BENCH_PAID_ENV_KEEP;
  process.env.BENCH_PAID_ENV_KEEP = 'AWS_SECRET_ACCESS_KEY';
  try {
    assert.throws(() => paidCall({ ...r.paid, model: 'glm-5', prompt: 'hello', out: path.join(r.root, 'out', 'a') }), /looks like a credential/);
    assert.equal(ledgerSpent(r.paid.ledger), 0, 'refused before any reservation');
  } finally {
    if (keep === undefined) delete process.env.BENCH_PAID_ENV_KEEP; else process.env.BENCH_PAID_ENV_KEEP = keep;
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

/** Spawns one paid caller per index under a 20-credit cap; resolves to what each printed. */
function callers(r, indexes, env = {}) {
  const script = path.join(r.root, 'caller.js');
  write(script, `const { paidCall } = require(${JSON.stringify(path.join(__dirname, '..', '..', 'cap', 'paidcall.js'))});
try { paidCall({ ...${JSON.stringify(r.paid)}, cap: 20, model: 'glm-5', prompt: 'p' + process.argv[2], out: process.argv[3] }); console.log('called'); }
catch (e) { console.log(e.constructor.name); }\n`);
  return indexes.map((i) => new Promise((res) => {
    const c = spawn(process.execPath, [script, String(i), path.join(r.root, 'out', `c${i}`)], { env: { ...process.env, ...env } });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('close', () => res(out.trim()));
  }));
}

test('a paid caller waits for the ledger lock and reads the spend written under it', async () => {
  const r = rig();
  try {
    fs.mkdirSync(path.dirname(r.paid.ledger), { recursive: true });
    const pending = callers(r, [1, 2]);
    withFileLock(`${r.paid.ledger}.lock`, () => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
      fs.appendFileSync(r.paid.ledger, `${JSON.stringify({ label: 'other', counted: 15, reserved: true })}\n`);
    });
    const outs = await Promise.all(pending);
    assert.deepEqual(outs, ['PaidCallRefused', 'PaidCallRefused'], 'both saw the 15 written while they waited');
  } finally { fs.rmSync(r.root, { recursive: true, force: true }); }
});

test('two paid callers racing on one ledger never both pass the cap', async () => {
  const r = rig();
  try {
    // Three processes each try one call under a 20-credit cap. The call that gets in holds its 15-credit reserve for the
    // 1.5 s it takes, so only one reservation fits; it then settles at the fake's real 0.5 credits.
    const outs = await Promise.all(callers(r, [1, 2, 3], { BENCH_PAID_ENV_KEEP: 'FAKE_KP_SLEEP_MS', FAKE_KP_SLEEP_MS: '1500' }));
    assert.equal(outs.filter((o) => o === 'called').length, 1, outs.join(' | '));
    assert.equal(outs.filter((o) => o === 'PaidCallRefused').length, 2, outs.join(' | '));
    assert.equal(ledgerSpent(r.paid.ledger), 0.5);
  } finally { fs.rmSync(r.root, { recursive: true, force: true }); }
});

test('withFileLock takes over a lock left by a dead process', () => {
  const dir = tmp();
  try {
    const lock = path.join(dir, 'x.lock');
    fs.writeFileSync(lock, '999999999\n');
    assert.equal(withFileLock(lock, () => 'ran', { timeoutMs: 2000 }), 'ran');
    assert.equal(fs.existsSync(lock), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a caller killed during its call leaves the call counted at 15, and the rerun counts both calls', async () => {
  const r = rig();
  const keep = process.env.BENCH_PAID_ENV_KEEP;
  try {
    const out = path.join(r.root, 'out', 'k');
    const script = path.join(r.root, 'killed.js');
    write(script, `const { paidCall } = require(${JSON.stringify(path.join(__dirname, '..', '..', 'cap', 'paidcall.js'))});
paidCall({ ...${JSON.stringify(r.paid)}, model: 'glm-5', prompt: 'slow', out: ${JSON.stringify(out)} });\n`);
    const child = spawn(process.execPath, [script], { detached: true, stdio: 'ignore', env: { ...process.env, BENCH_PAID_ENV_KEEP: 'FAKE_KP_SLEEP_MS', FAKE_KP_SLEEP_MS: '20000' } });
    const closed = new Promise((res) => child.on('close', res));
    const until = Date.now() + 15000;
    while (ledgerSpent(r.paid.ledger) === 0 && Date.now() < until) await new Promise((res) => setTimeout(res, 50));
    process.kill(-child.pid, 'SIGKILL');
    await closed;
    const lines = fs.readFileSync(r.paid.ledger, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((l) => [l.counted, l.reserved]), [[15, true]], 'one pending line after the kill');
    assert.equal(fs.existsSync(`${out}.json`), false, 'no saved reply, so a rerun calls again');
    paidCall({ ...r.paid, model: 'glm-5', prompt: 'slow', out });
    assert.equal(ledgerSpent(r.paid.ledger), 15.5, 'the rerun total holds the killed call at its 15 reserve until it expires, plus the new call at its real 0.5');
  } finally {
    if (keep === undefined) delete process.env.BENCH_PAID_ENV_KEEP; else process.env.BENCH_PAID_ENV_KEEP = keep;
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

test('a stale scratch HOME left by a killed call is swept before the next call; a fresh one is left alone', () => {
  const r = rig();
  try {
    const stale = path.join(r.paid.workDir, 'home-stale');
    const fresh = path.join(r.paid.workDir, 'home-fresh');
    write(path.join(stale, '.local', 'share', 'kiro-cli', 'data.sqlite3'), 'copied sign-in');
    write(path.join(fresh, 'x'), 'live');
    const old = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
    fs.utimesSync(stale, old, old);
    assert.deepEqual(sweepStaleHomes(r.paid.workDir, 60 * 60 * 1000), [stale]);
    assert.equal(fs.existsSync(stale), false);
    assert.equal(fs.existsSync(fresh), true);
    fs.utimesSync(fresh, old, old);
    paidCall({ ...r.paid, model: 'glm-5', prompt: 'hello', out: path.join(r.root, 'out', 'a') });
    assert.equal(fs.existsSync(fresh), false, 'paidCall sweeps before it makes its own HOME');
  } finally { fs.rmSync(r.root, { recursive: true, force: true }); }
});

