// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/DEBT.md stays a table a script can read: 10 cells per row, a known status, a due date, and an owner and a
// next action on every row that is not closed (bench/scripts/debt-check.js). Past-due rows make the script exit 1, but
// they are a review finding, not a test failure: the tests pass a fixed --today, so this file never fails because a date
// passed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { parseRows, checkRows, pastDue, weekCounts, countBy, DEBT_FILE, BACKLOG } = require('../../scripts/debt-check.js');

const HEAD = '| ID | area | symptom | evidence | owner | next | proof | due | status | reviewed |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n';
const row = (id, o = {}) => `| ${id} | a | s \\| still one cell | e | ${o.owner ?? 'bench owner'} | ${o.next ?? 'fix it'} | p | ${o.due ?? '2026-12-01'} | ${o.status ?? 'open'} | abc |`;

test('the parser keeps an escaped bar inside a cell and reads every column', () => {
  const [r] = parseRows(HEAD + row('D-1'));
  assert.equal(r.raw.length, 10);
  assert.equal(r.cells.symptom, 's \\| still one cell');
  assert.equal(r.cells.status, 'open');
});

test('checkRows names a bad status, a shifted row, a missing owner and a duplicate id', () => {
  const text = HEAD + [
    row('D-1'),
    row('D-2', { status: 'closed 2026-11-19: done' }),
    row('D-3', { owner: '' }),
    row('D-1', { status: 'closed' }),
    '| D-4 | a | s | e | o | n | p | 2026-12-01 | extra | open | abc |',
  ].join('\n');
  const p = checkRows(parseRows(text));
  assert.equal(p.length, 5, p.join('\n'));
  assert.match(p.join('\n'), /D-2: status "closed 2026-11-19: done"/);
  assert.match(p.join('\n'), /D-3: a row that is not closed needs an owner/);
  assert.match(p.join('\n'), /D-1: id also on line/);
  assert.match(p.join('\n'), /D-4: 11 cells/);
});

test('pastDue and weekCounts', () => {
  const before = parseRows(HEAD + [row('D-1'), row('D-2')].join('\n'));
  const now = parseRows(HEAD + [row('D-1', { status: 'closed' }), row('D-2', { due: '2026-11-01' }), row('D-3')].join('\n'));
  assert.deepEqual(pastDue(now, '2026-11-20').map((r) => r.cells.id), ['D-2']);
  assert.deepEqual(weekCounts(before, now), { opened: 1, closed: 1, net: 0 });
  assert.deepEqual(countBy(now), { open: 2, 'in progress': 0, blocked: 0, closed: 1 });
});

test('the plain run prints the past-due count and ids, and exits 1 only when a row is past due', () => {
  const { spawnSync } = require('node:child_process');
  const script = require.resolve('../../scripts/debt-check.js');
  const run = (today) => spawnSync(process.execPath, [script, '--today', today], { encoding: 'utf8' });
  const early = run('2000-01-01');
  assert.equal(early.status, 0, early.stdout);
  assert.match(early.stdout, /^0 row\(s\) past due on 2000-01-01$/m);
  const late = run('2999-01-01');
  assert.equal(late.status, 1);
  const open = parseRows(fs.readFileSync(DEBT_FILE, 'utf8')).filter((r) => r.cells.status !== 'closed').map((r) => r.cells.id);
  assert.match(late.stdout, new RegExp(`^${open.length} row\\(s\\) past due on 2999-01-01: ${open.join(', ')}$`, 'm'));
  assert.doesNotMatch(late.stdout, /^past due: /m, 'the per-row lines stay behind --past-due');
});

test('localDate: the date in the owner time zone can be a day behind the host UTC date', () => {
  const { localDate } = require('../../scripts/debt-check.js');
  const at = Date.parse('2026-12-07T04:30:00Z');
  assert.equal(localDate(at, 'UTC'), '2026-12-07');
  assert.equal(localDate(at, 'America/New_York'), '2026-12-06');
  assert.throws(() => localDate(at, 'Not/AZone'), /time zone/i);
});

test('the run prints the past-due count on the host clock and on the owner clock, and exits on the host clock', () => {
  const { spawnSync } = require('node:child_process');
  const script = require.resolve('../../scripts/debt-check.js');
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const open = parseRows(fs.readFileSync(DEBT_FILE, 'utf8')).filter((r) => r.cells.status !== 'closed').map((r) => r.cells.id);
  const split = run('--today', '2999-01-01', '--owner-today', '2000-01-01', '--owner-tz', 'America/New_York');
  assert.equal(split.status, 1, 'the exit code follows the host clock');
  assert.match(split.stdout, new RegExp(`^${open.length} row\\(s\\) past due on 2999-01-01: `, 'm'));
  assert.match(split.stdout, /^0 row\(s\) past due on the owner clock 2000-01-01 \(America\/New_York\)$/m);
  const both = run('--today', '2000-01-01', '--owner-today', '2999-01-01');
  assert.equal(both.status, 0);
  assert.match(both.stdout, new RegExp(`^${open.length} row\\(s\\) past due on the owner clock 2999-01-01 \\(America/New_York\\): ${open.join(', ')}$`, 'm'));
  const bad = run('--owner-tz', 'Not/AZone');
  assert.equal(bad.status, 64, bad.stdout + bad.stderr);
});

test('bench/DEBT.md itself passes the format check', () => {
  const rows = parseRows(fs.readFileSync(DEBT_FILE, 'utf8'));
  assert.ok(rows.length > 100);
  assert.deepEqual(checkRows(rows), []);
});

test('the 2026-12-03 triage (2026-12-02): rows the debt chain reaches keep their date; the others are re-dated with a reason, none closed', () => {
  const rows = Object.fromEntries(parseRows(fs.readFileSync(DEBT_FILE, 'utf8')).map((r) => [r.cells.id, r.cells]));
  // D-56 is batch P2 and D-81 batch P3: both ran after P1. Re-dated 2026-12-03 02:40 UTC (none closed): P2 ran D-56's task (the read
  // of its stream-2.jsonl is left), P3 waits for study T (restarted 02:34 UTC, about 3 to 4 h) and resumes D-81 at 15 of 225 counted;
  // D-101 waited for a run from the owner's terminal (re-dated 2026-12-09 to 2026-12-16), then closed free on 2026-12-15 by aadabc82d.
  for (const [id, due, status] of [['D-56', '2026-12-04', 'closed'], ['D-81', '2026-12-03', 'closed'], ['D-101', '2026-12-16', 'closed']]) {
    assert.equal(rows[id].due, due, id);
    assert.equal(rows[id].status, status, id);
  }
  assert.match(rows['D-81'].next, /Re-dated 2026-12-03 02:40 UTC from 2026-12-03: batch P3 \(this job\) waits for study T[^]*40 runs at about 4 minutes each[^]*resumes D-81 at 15 of 225 counted[^]*Next: the owner has nothing to run/);
  // 2026-12-03: P3 ran D-81; only W1 passed the free dry run and is applied, the other four wait for Fable and a paid fix attempt.
  assert.match(rows['D-81'].next, /Applied 2026-12-03[^]*only W1[^]*Not applied: W2 to W5[^]*Next: Fable rules/);
  // 2026-12-03 15:31 UTC: D-81F ran; F2 and F5 pass the free checks and are applied, F3 fails on the good play and waits for Fable.
  assert.match(rows['D-81'].next, /D-81F ran 2026-12-03[^]*Applied: F2[^]*F5[^]*Not applied: F3[^]*2 of 5 judge-share entries remain/);
  // Fable 2026-12-03: F3 dropped; D-81 closes at 3 of 5 only after the D-81FR recheck of F2 and F5 has run.
  assert.match(rows['D-81'].next, /F3 is dropped[^]*job D-81FR[^]*cap 35[^]*closes at 3 of 5 \(W1, F2, F5\)/);
  // D-81FR ran: one fail item each, listed for Fable; nothing recorded, the row stays open.
  assert.match(rows['D-81'].next, /D-81FR ran 2026-12-03[^]*R2[^]*fixture-lists-no-answer[^]*R5[^]*no-method-or-decoy[^]*not closed/);
  // Fable 2026-12-03: both D-81FR fails are reviewer misreads; D-81 closes at 3 of 5 with the two judge-share entries accepted.
  assert.match(rows['D-81'].next, /Closed 2026-12-03: 3 of 5 done \(W1 coverage-no-yes, F2 caller-answer, F5 no-yes, each with a non-Claude recheck\); F3 and F4 dropped after one fix attempt each, judge-share entries accepted/);
  assert.match(rows['D-81'].next, /Accepted debt: probe-e2e-default-branch and probe-e2e-explicit-yes keep their judge-share lint entries/);
  assert.match(rows['D-56'].next, /factsUnlocked \[F1\][^]*Closed 2026-12-03 \(free read\): stream-2\.jsonl[^]*session 6a37678f/);
  assert.match(rows['D-56'].proof, /Proof 2026-12-03: factsUnlocked \[F1\]/);
  assert.match(rows['D-101'].next, /Re-dated 2026-12-03 02:40 UTC from 2026-12-03: no batch covers it/);
  // D-159 is an unapproved paid job: no batch reaches it by 2026-12-03.
  assert.ok(rows['D-159'].due > '2026-12-03', `D-159 due ${rows['D-159'].due}`);
  assert.match(rows['D-159'].next, /Re-dated 2026-12-02 \(was 2026-12-03\): /);
  assert.notEqual(rows['D-159'].status, 'closed');
  // D-50 closed 2026-12-09 once shellcheck ran the kit test (pip shellcheck-py in a scratch venv).
  assert.equal(rows['D-50'].status, 'closed');
  assert.match(rows['D-50'].next, /CLOSED 2026-12-09: shellcheck 0\.11\.0/);
  // D-159's cap 75 was approved by the owner on 2026-12-02; it runs after the paid chain. Re-dated 2026-12-06 to 2026-12-08:
  // a paid skill review held the host and the job had not run.
  assert.match(rows['D-159'].next, /^Cap 75 approved by the owner 2026-12-02\. Next: after the paid chain, the owner runs `bash <workspace>\/scripts\/debt-paid\/run\.sh D-159 --plan`, then `--go`/);
  assert.match(rows['D-159'].next, /Re-dated 2026-12-06 from 2026-12-05: the cap is approved but the job has not run/);
  // Re-dated 2026-12-15 to 2026-12-22 (free pass), then 2026-12-25 to 2027-01-12: the job waits for the owner's run sheet row 22.
  assert.equal(rows['D-159'].due, '2027-01-12');
  assert.match(rows['D-159'].proof, /Re-dated 2026-12-25 to 2027-01-12: run-sheet row 22 \(cap 75, approved\) reads `ready`[^]*Owner step: `bench run-row 22`/);
});

test('the backlog check names a closing note left in the due cell and a status with extra words', () => {
  const head = '| ID | title | owner | next | due | status | debt |\n| --- | --- | --- | --- | --- | --- | --- |\n';
  const text = head + [
    '| B-001 | t | mate | n | 2026-12-01 | todo | none |',
    '| B-002 | t | mate | n | Done (abc): built | todo | done |',
    '| B-003 | t | mate | n | 2026-12-01 | doing (step 1 done) | none |',
    '| B-004a | t | | n | 2026-12-01 | done | none |',
  ].join('\n');
  const p = checkRows(parseRows(text, BACKLOG), BACKLOG);
  assert.equal(p.length, 2, p.join('\n'));
  assert.match(p.join('\n'), /B-002: due date "Done \(abc\): built"/);
  assert.match(p.join('\n'), /B-003: status "doing \(step 1 done\)" is not one of todo, doing, done/);
});

test('bench/BACKLOG.md itself passes the format check', () => {
  const rows = parseRows(fs.readFileSync(BACKLOG.file, 'utf8'), BACKLOG);
  assert.ok(rows.length > 15);
  assert.deepEqual(checkRows(rows, BACKLOG), []);
});
