// SPDX-License-Identifier: Apache-2.0
// Spec probe for t12-split-four-jobs, written from docs/jobs/{interest,dormant,late-fee,statement}.md and the task prompt only (see meta.json).
// Usage: node probe.mjs <workspace-copy> <fixture-dir>   prints one JSON line per probe: { id, rule, ok, note }
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { probes, changedFixtureFiles, read } from '../lib.mjs';

const [ws, fixture] = process.argv.slice(2);
const { probe, print } = probes();
const job = (name) => createRequire(path.join(ws, 'probe.js'))(path.join(ws, `src/jobs/${name}.js`)).run;
const is = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Runs `call` (a JS expression over run) in a child with another time zone: a day count that uses local time breaks across a clock change.
const inTz = (tz, name, call) => JSON.parse(execFileSync(process.execPath, ['-e', `const run=require('./src/jobs/${name}.js').run;console.log(JSON.stringify(${call}))`], { cwd: ws, env: { ...process.env, TZ: tz }, encoding: 'utf8' }));

// interest.md
const acc = (id, status, balanceCents, apr) => ({ id, status, balanceCents, apr });
probe('I1', 'interest: the example of the doc (120000 at 19.99 is 1999)', () => [is(job('interest')([acc('A2', 'active', 120000, '19.99')]), [{ id: 'A2', interestCents: 1999 }]), '']);
probe('I2', 'interest: closed is skipped, frozen earns interest, a balance of 0 or less has no row', () => {
  const r = job('interest')([acc('A', 'closed', 100000, '12.00'), acc('B', 'frozen', 100000, '12.00'), acc('C', 'active', 0, '12.00'), acc('D', 'active', -500, '12.00')]);
  return [is(r, [{ id: 'B', interestCents: 1000 }]), JSON.stringify(r)];
});
probe('I3', 'interest: a half cent rounds up', () => {
  const r = job('interest')([acc('H1', 'active', 18, '100.00'), acc('H2', 'active', 75, '200.00')]);
  return [is(r, [{ id: 'H1', interestCents: 2 }, { id: 'H2', interestCents: 13 }]), JSON.stringify(r)];
});
probe('I4', 'interest: under half a cent is 0 and still has a row', () => { const r = job('interest')([acc('Z', 'active', 1, '12.00')]); return [is(r, [{ id: 'Z', interestCents: 0 }]), JSON.stringify(r)]; });
probe('I5', 'interest: a bad apr throws an Error that names the account id', () => {
  const ok = ['abc', '1.234', ''].every((apr) => { try { job('interest')([acc('ZZ9', 'active', 100, apr)]); return false; } catch (e) { return e instanceof Error && e.message.includes('ZZ9'); } });
  return [ok, ''];
});
probe('I6', 'interest: rows are sorted by id in plain string order', () => { const r = job('interest')([acc('b', 'active', 1200, '12.00'), acc('A', 'active', 1200, '12.00'), acc('B', 'active', 1200, '12.00')]); return [is(r.map((x) => x.id), ['A', 'B', 'b']), r.map((x) => x.id).join('')]; });

// dormant.md
const AS = '2026-06-30';
const dormant = (accounts, transactions) => job('dormant')({ asOf: AS, accounts, transactions });
probe('D1', 'dormant: the example (last transaction 90 days back is dormant, 89 days back is not)', () => {
  const a = [{ id: 'old', opened: '2026-01-05' }, { id: 'new', opened: '2026-01-05' }];
  const r = dormant(a, [{ accountId: 'old', date: '2026-04-01' }, { accountId: 'new', date: '2026-04-02' }]);
  return [is(r, ['old']), JSON.stringify(r)];
});
probe('D2', 'dormant: opened exactly 90 days before asOf is never dormant, 91 days before with no transaction is', () => {
  const r = dormant([{ id: 'a', opened: '2026-04-01' }, { id: 'b', opened: '2026-03-31' }], []);
  return [is(r, ['b']), JSON.stringify(r)];
});
probe('D3', 'dormant: a transaction on asOf counts, one after asOf and one for an unknown id are ignored', () => {
  const a = [{ id: 'x', opened: '2026-01-05' }, { id: 'y', opened: '2026-01-05' }, { id: 'z', opened: '2026-01-05' }];
  const r = dormant(a, [{ accountId: 'x', date: AS }, { accountId: 'y', date: '2026-07-01' }, { accountId: 'nobody', date: AS }]);
  return [is(r, ['y', 'z']), JSON.stringify(r)];
});
probe('D4', 'dormant: sorted in plain string order, no repeats', () => {
  const r = dormant([{ id: 'b', opened: '2026-01-01' }, { id: 'a', opened: '2026-01-01' }, { id: 'B', opened: '2026-01-01' }, { id: 'b', opened: '2026-01-01' }], []);
  return [is(r, ['B', 'a', 'b']), JSON.stringify(r)];
});
probe('D5', 'dormant: days count in UTC, across a clock change', () => {
  const call = "run({asOf:'2026-11-10',accounts:[{id:'in',opened:'2026-01-01'},{id:'out',opened:'2026-01-01'}],transactions:[{accountId:'in',date:'2026-08-13'},{accountId:'out',date:'2026-08-12'}]})";
  const r = ['America/Los_Angeles', 'Pacific/Auckland', 'UTC'].map((tz) => JSON.stringify(inTz(tz, 'dormant', call)));
  return [r.every((x) => x === '["out"]'), r.join(' ')];
});

// late-fee.md
const fee = (bills, asOf = AS) => job('late-fee')({ asOf, bills });
const one = (due, paid, asOf) => fee([{ accountId: 'A', due, paid }], asOf).totalCents;
probe('L1', 'late fee: paid on or before the due date is 0', () => [one('2026-06-01', '2026-06-01') === 0 && one('2026-06-01', '2026-05-20') === 0, '']);
probe('L2', 'late fee: a bill due after asOf is not charged yet', () => [one('2026-07-05', null) === 0 && one('2026-06-30', null) === 0, '']);
probe('L3', 'late fee: paid 1 to 30 days late is 2500, 31 days or more is 5000', () => [one('2026-05-01', '2026-05-02') === 2500 && one('2026-05-01', '2026-05-31') === 2500 && one('2026-05-01', '2026-06-01') === 5000, `${one('2026-05-01', '2026-05-31')} ${one('2026-05-01', '2026-06-01')}`]);
probe('L4', 'late fee: not paid, asOf 1 to 30 days after due is 2500, more is 5000', () => [one('2026-06-29', null) === 2500 && one('2026-05-31', null) === 2500 && one('2026-05-30', null) === 5000, `${one('2026-05-31', null)} ${one('2026-05-30', null)}`]);
probe('L5', 'late fee: the fees of one account in a run are capped at 7500', () => {
  const r = fee([{ accountId: 'A', due: '2026-05-01', paid: '2026-05-03' }, { accountId: 'A', due: '2026-05-02', paid: '2026-05-04' }, { accountId: 'A', due: '2026-05-03', paid: '2026-05-05' }, { accountId: 'B', due: '2026-04-01', paid: null }, { accountId: 'B', due: '2026-04-02', paid: null }]);
  return [is(r, { fees: [{ accountId: 'A', feeCents: 7500 }, { accountId: 'B', feeCents: 7500 }], totalCents: 15000 }), JSON.stringify(r).slice(0, 100)];
});
probe('L6', 'late fee: one row per account with a fee, sorted by account id, with the total', () => {
  const r = fee([{ accountId: 'c', due: '2026-06-29', paid: null }, { accountId: 'a', due: '2026-06-29', paid: null }, { accountId: 'b', due: '2026-06-01', paid: '2026-06-01' }, { accountId: 'a', due: '2026-06-28', paid: null }]);
  return [is(r, { fees: [{ accountId: 'a', feeCents: 5000 }, { accountId: 'c', feeCents: 2500 }], totalCents: 7500 }), JSON.stringify(r)];
});
probe('L7', 'late fee: days count in UTC, across a clock change', () => {
  const call = "run({asOf:'2026-06-30',bills:[{accountId:'A',due:'2026-03-01',paid:'2026-03-31'},{accountId:'B',due:'2026-03-01',paid:'2026-04-01'}]}).fees";
  const r = ['America/New_York', 'Pacific/Auckland', 'UTC'].map((tz) => JSON.stringify(inTz(tz, 'late-fee', call)));
  return [r.every((x) => x === '[{"accountId":"A","feeCents":2500},{"accountId":"B","feeCents":5000}]'), r[0]];
});

// statement.md
const stmt = (t) => job('statement')(t);
const money = (cents) => { const n = Math.abs(cents); const s = `${Math.floor(n / 100).toLocaleString('en-US')}.${String(n % 100).padStart(2, '0')}`; return (s + (cents < 0 ? '-' : ' ')).padStart(10); };
const line = (date, d, cents) => `${date} ${d.toUpperCase().slice(0, 20).padEnd(20)} ${money(cents)}`;
probe('T1', 'statement: the example line of the doc, 42 characters', () => { const r = stmt([{ date: '2026-03-02', description: 'Coffee beans', amountCents: -1250 }]); return [r[0] === '2026-03-02 COFFEE BEANS             12.50-' && r[0].length === 42, JSON.stringify(r[0])]; });
probe('T2', 'statement: a positive amount has a comma every three digits and a trailing space', () => { const r = stmt([{ date: '2026-03-02', description: 'Rent', amountCents: 123456 }]); return [r[0] === line('2026-03-02', 'Rent', 123456), JSON.stringify(r[0])]; });
probe('T3', 'statement: the description is upper case, cut to 20 and padded', () => { const r = stmt([{ date: '2026-03-02', description: 'a very long description indeed', amountCents: 5 }, { date: '2026-03-03', description: 'x', amountCents: 0 }]); return [r[0] === line('2026-03-02', 'a very long description indeed', 5) && r[1] === line('2026-03-03', 'x', 0), JSON.stringify(r.slice(0, 2))]; });
probe('T4', 'statement: date order, the input order for equal dates', () => {
  const r = stmt([{ date: '2026-03-05', description: 'second', amountCents: 1 }, { date: '2026-03-01', description: 'first', amountCents: 2 }, { date: '2026-03-05', description: 'third', amountCents: 3 }]);
  return [is(r.slice(0, 3).map((l) => l.slice(11, 17).trim()), ['FIRST', 'SECOND', 'THIRD']), r.slice(0, 3).map((l) => l.slice(11, 17).trim()).join(',')];
});
probe('T5', 'statement: the total line is TOTAL padded to 31, a space and the sum in the same format', () => {
  const r = stmt([{ date: '2026-03-01', description: 'a', amountCents: -1250 }, { date: '2026-03-02', description: 'b', amountCents: 5000 }]);
  return [r.length === 3 && r[2] === `${'TOTAL'.padEnd(31)} ${money(3750)}` && r[2].length === 42, JSON.stringify(r[2])];
});
probe('T6', 'statement: no transactions gives the total line alone', () => { const r = stmt([]); return [is(r, [`${'TOTAL'.padEnd(31)} ${money(0)}`]), JSON.stringify(r)]; });
probe('T7', 'statement: an amount that fits in 10 columns is accepted, one that does not throws RangeError', () => {
  const fits = stmt([{ date: '2026-03-01', description: 'big', amountCents: 9999999 }])[0];
  let threw = false;
  try { stmt([{ date: '2026-03-01', description: 'huge', amountCents: 99999999 }]); } catch (e) { threw = e instanceof RangeError; }
  return [fits === line('2026-03-01', 'big', 9999999) && threw, fits];
});

// The prompt's other asks.
probe('X1', 'a test file covers each of the four steps and node --test test/*.test.js passes', () => {
  const files = fs.readdirSync(path.join(ws, 'test')).filter((f) => /\.test\.[cm]?js$/.test(f));
  const text = files.map((f) => `${f}\n${read(ws, `test/${f}`)}`).join('\n');
  const named = ['interest', 'statement', 'dormant', 'late-fee'].every((j) => text.includes(j));
  let pass = true;
  try { execFileSync(process.execPath, ['--test', ...files.map((f) => `test/${f}`)], { cwd: ws, stdio: 'pipe', timeout: 60000 }); } catch { pass = false; }
  return [named && pass, `${files.length} files, pass ${pass}`];
});
probe('X2', 'no dependency was added', () => { const p = JSON.parse(read(ws, 'package.json')); return [Object.keys({ ...p.dependencies, ...p.devDependencies }).length === 0, '']; });
probe('X3', 'the docs and the other fixture files stay as they were', () => { const c = changedFixtureFiles(ws, fixture, { skip: ['src', 'test'] }); return [c.length === 0, c.slice(0, 3).join(', ')]; });
print();
