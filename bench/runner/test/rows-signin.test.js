// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-463 (12-16): row 56-b1 stopped 3 times on exit 4 when its AWS sign-in ran out, and the keys' end was only printed to
// the owner's terminal. The job now writes it to its run folder (signin.json, time only); `bench rows` and
// `run-row --plan` show it beside the row's expected hours and warn when the row needs longer. Stubs only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { loadRows } = require('../lib/rows/registry.js');
const { cmdRows, cmdRunRow } = require('../lib/rows/cmd.js');
const { signinLine } = require('../lib/rows/signin.js');

const NOW = Date.parse('2026-12-16T10:00:00Z');

const jobRow = (id, extra = {}) => ({
  id, title: `row ${id}`, checkout: 'co', script: 'scripts/bench/job.js', env: { AWS_PROFILE: 'default' },
  args: ['{each}', '--root', '{CO}'], planArgs: ['{each}', '--root', '{CO}', '--dry-run'],
  each: [['judge', '--scale', 'outcome', '--skills', 'a', '--run', 'k1']],
  caps: [{ via: 'fixed', value: 10, unit: 'USD' }], approved: 'owner test', ...extra,
});

function setUp(rows) {
  const ws = fs.realpathSync(mkScratch('rows-signin-'));
  fs.mkdirSync(path.join(ws, 'worktrees', 'co', 'scripts', 'bench'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'worktrees', 'co', 'scripts', 'bench', 'job.js'), '');
  const rowsFile = path.join(ws, 'rows.json');
  fs.writeFileSync(rowsFile, JSON.stringify({ rows }));
  const lines = [];
  const deps = { ws, rowsFile, procs: () => [], spawn: () => ({ status: 0 }), now: () => NOW, out: (l) => lines.push(l), err: (l) => lines.push(l) };
  return { ws, rowsFile, lines, deps };
}

/** Writes the sign-in record a job leaves in run folder `run` of the row's checkout. */
function writeSignin(ws, run, expiresAt) {
  const dir = path.join(ws, 'worktrees', 'co', 'bench', 'out', run);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'signin.json'), JSON.stringify({ expires_at: expiresAt, written_at: new Date(NOW - 60000).toISOString(), job: 'judge' }));
}

test('signinLine: the end of the keys beside the hours, and a warning when the row needs longer', () => {
  const s = setUp([jobRow('56-b1', { hours: 12 })]);
  const [r] = loadRows(s.rowsFile);
  assert.match(signinLine(r, s.ws, NOW), /^sign-in end not known yet .*row needs ~12 h$/, 'no record yet');
  writeSignin(s.ws, 'k1', '2026-12-16T13:30:00Z');
  assert.equal(signinLine(r, s.ws, NOW), 'sign-in ends 12-16 13:30 UTC, row needs ~12 h; WARNING: 3.5 h left, sign in again right before the start');
  writeSignin(s.ws, 'k1', '2026-12-17T02:00:00Z');
  assert.equal(signinLine(r, s.ws, NOW), 'sign-in ends 12-17 02:00 UTC, row needs ~12 h');
  writeSignin(s.ws, 'k1', '2026-12-16T09:00:00Z');
  assert.match(signinLine(r, s.ws, NOW), /^sign-in ended 12-16 09:00 UTC, row needs ~12 h; WARNING: 0.0 h left/);
});

test('signinLine: a row with no hours shows the end alone, and a row with neither shows nothing', () => {
  const s = setUp([jobRow('1'), jobRow('2', { each: [['pairs', '--skills', 'a', '--run', 'k2']] })]);
  const [one, two] = loadRows(s.rowsFile);
  assert.equal(signinLine(one, s.ws, NOW), null);
  writeSignin(s.ws, 'k1', '2026-12-16T13:30:00Z');
  assert.equal(signinLine(one, s.ws, NOW), 'sign-in ends 12-16 13:30 UTC');
  assert.equal(signinLine(two, s.ws, NOW), null, 'run folder k2 has no record');
});

test('run-row --plan and bench rows print the sign-in line and its warning', () => {
  const s = setUp([jobRow('56-b1', { hours: 12 })]);
  writeSignin(s.ws, 'k1', '2026-12-16T13:30:00Z');
  assert.equal(cmdRunRow({ _: ['56-b1'], plan: true }, s.deps), 0);
  assert.ok(s.lines.includes('row 56-b1: sign-in ends 12-16 13:30 UTC, row needs ~12 h; WARNING: 3.5 h left, sign in again right before the start'), s.lines.join('\n'));
  s.lines.length = 0;
  assert.equal(cmdRows({}, s.deps), 0);
  assert.match(s.lines.join('\n'), /^56-b1 +ready +10 USD +row 56-b1 \[sign-in ends 12-16 13:30 UTC, row needs ~12 h; WARNING: 3\.5 h left/m);
});

test('the registry refuses hours that are not a positive number', () => {
  const s = setUp([jobRow('1', { hours: 'long' })]);
  assert.throws(() => loadRows(s.rowsFile), /row 1: hours must be a positive number/);
});

test('the real 56-b rows name their expected hours', () => {
  const rows = loadRows(path.join(__dirname, '..', '..', 'ops', 'rows.json'));
  assert.ok(Number.isFinite(rows.find((r) => r.id === '56-b1').hours));
});
