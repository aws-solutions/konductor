#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// Checks bench/DEBT.md and bench/BACKLOG.md and counts the debt rows. Free: reads the file and, for --week, git history.
//   node bench/scripts/debt-check.js [--today YYYY-MM-DD]
//                                                     every row of both tables has its cell count, a known status, a due
//                                                     date and, when not closed, an owner and a next action; ids are
//                                                     unique. Also prints how many rows are not closed and past their due
//                                                     date, with their ids. Exit 1 on a format problem or a past-due row.
//                                                     --today defaults to the host's UTC date. A second line counts the
//                                                     same rows on the owner clock: the date in America/New_York (the
//                                                     owner's calendar; --owner-tz or BENCH_OWNER_TZ names another zone,
//                                                     --owner-today a date). The exit code follows the host clock.
//   node bench/scripts/debt-check.js --past-due       also one line per past-due row (due date, status, owner)
//   node bench/scripts/debt-check.js --week [--since YYYY-MM-DD]
//                                                     opened, closed and net this week: rows now against the file at the
//                                                     last commit before --since (default 7 days ago)
// The counts are printed, not checked into a doc: they move whenever a row lands (see gen-docs.js).

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const DEBT_FILE = path.join(__dirname, '..', 'DEBT.md');
const STATUSES = ['open', 'in progress', 'blocked', 'closed'];
const COLUMNS = ['id', 'area', 'symptom', 'evidence', 'owner', 'next', 'proof', 'due', 'status', 'reviewed'];

/** One table's shape: its file, which lines are rows, its columns, its statuses and the one that means finished. */
const DEBT = { file: DEBT_FILE, rowRe: /^\| (?:[DK]-|#)\d/, columns: COLUMNS, statuses: STATUSES, closed: 'closed' };
const BACKLOG = {
  file: path.join(__dirname, '..', 'BACKLOG.md'), rowRe: /^\| B-\d/,
  columns: ['id', 'title', 'owner', 'next', 'due', 'status', 'debt'], statuses: ['todo', 'doing', 'done'], closed: 'done',
};

/** The table rows of `spec`'s text: [{ line, cells: { id, ... } , raw: [cells] }]. A `\|` stays inside a cell. */
function parseRows(text, spec = DEBT) {
  const rows = [];
  String(text).split('\n').forEach((l, i) => {
    if (!spec.rowRe.test(l)) return;
    const raw = l.slice(1, l.endsWith('|') ? -1 : undefined).split(/(?<!\\)\|/).map((c) => c.trim());
    rows.push({ line: i + 1, raw, cells: Object.fromEntries(spec.columns.map((k, j) => [k, raw[j] ?? ''])) });
  });
  return rows;
}

/** Format problems of `spec`'s rows: [string]. */
function checkRows(rows, spec = DEBT) {
  const problems = [];
  const seen = new Map();
  for (const r of rows) {
    const c = r.cells;
    const at = `line ${r.line} ${c.id || '(no id)'}`;
    if (r.raw.length !== spec.columns.length) problems.push(`${at}: ${r.raw.length} cells, expected ${spec.columns.length}`);
    if (seen.has(c.id)) problems.push(`${at}: id also on line ${seen.get(c.id)}`);
    seen.set(c.id, r.line);
    if (!spec.statuses.includes(c.status)) problems.push(`${at}: status "${c.status.slice(0, 40)}" is not one of ${spec.statuses.join(', ')}`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(c.due)) problems.push(`${at}: due date "${c.due.slice(0, 40)}" is not YYYY-MM-DD`);
    if (c.status !== spec.closed && (!c.owner || !c.next)) problems.push(`${at}: a row that is not closed needs an owner and a next action`);
  }
  return problems;
}

const countBy = (rows) => Object.fromEntries(STATUSES.map((s) => [s, rows.filter((r) => r.cells.status === s).length]));

/** Rows not closed whose due date is before `today` (YYYY-MM-DD). */
const pastDue = (rows, today) => rows.filter((r) => r.cells.status !== 'closed' && /^\d{4}-\d{2}-\d{2}$/.test(r.cells.due) && r.cells.due < today);

/** { opened, closed, net } between two parsed versions of the table. */
function weekCounts(before, now) {
  const was = new Map(before.map((r) => [r.cells.id, r.cells.status]));
  const opened = now.filter((r) => !was.has(r.cells.id)).length;
  const closed = now.filter((r) => r.cells.status === 'closed' && was.get(r.cells.id) !== 'closed').length;
  return { opened, closed, net: opened - closed };
}

/** The time zone of the owner's calendar. The owner's dates (due dates, "today") follow it, not the host's UTC clock. */
const OWNER_TZ = 'America/New_York';

/**
 * The calendar date (YYYY-MM-DD) of a moment in a time zone.
 * @param {number} ms the moment, in epoch milliseconds.
 * @param {string} timeZone an IANA zone name such as America/New_York.
 * @returns {string} the date there.
 * @throws {RangeError} naming the time zone when it is not a known one.
 */
function localDate(ms, timeZone) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
  } catch {
    throw new RangeError(`unknown time zone "${timeZone}" (--owner-tz or BENCH_OWNER_TZ takes an IANA name such as ${OWNER_TZ})`);
  }
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function textAt(since) {
  const root = path.join(__dirname, '..', '..');
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
  const rev = git('rev-list', '-1', '--first-parent', `--before=${since}T00:00:00`, 'HEAD');
  if (!rev) return '';
  try { return execFileSync('git', ['-C', root, 'show', `${rev}:bench/DEBT.md`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; }
}

function main() {
  const rows = parseRows(fs.readFileSync(DEBT_FILE, 'utf8'));
  const backlog = checkRows(parseRows(fs.readFileSync(BACKLOG.file, 'utf8'), BACKLOG), BACKLOG);
  const problems = [...checkRows(rows), ...backlog.map((p) => `BACKLOG.md ${p}`)];
  const c = countBy(rows);
  console.log(`${rows.length} rows: ${STATUSES.map((s) => `${c[s]} ${s}`).join(', ')}`);
  for (const p of problems) console.log(`format: ${p}`);
  const today = arg('--today') ?? new Date().toISOString().slice(0, 10);
  const late = pastDue(rows, today);
  if (process.argv.includes('--past-due')) {
    for (const r of late) console.log(`past due: ${r.cells.id} (due ${r.cells.due}, ${r.cells.status}, ${r.cells.owner})`);
  }
  console.log(`${late.length} row(s) past due on ${today}${late.length ? `: ${late.map((r) => r.cells.id).join(', ')}` : ''}`);
  const zone = arg('--owner-tz') ?? process.env.BENCH_OWNER_TZ ?? OWNER_TZ;
  let ownerToday;
  try {
    ownerToday = arg('--owner-today') ?? localDate(Date.now(), zone);
  } catch (error) {
    console.error(error.message);
    process.exit(64);
  }
  const lateOwner = pastDue(rows, ownerToday);
  console.log(`${lateOwner.length} row(s) past due on the owner clock ${ownerToday} (${zone})${lateOwner.length ? `: ${lateOwner.map((r) => r.cells.id).join(', ')}` : ''}`);
  const bad = problems.length > 0 || late.length > 0;
  if (process.argv.includes('--week')) {
    const since = arg('--since') ?? new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
    const w = weekCounts(parseRows(textAt(since)), rows);
    console.log(`since ${since}: opened ${w.opened}, closed ${w.closed}, net ${w.net >= 0 ? '+' : ''}${w.net}`);
  }
  if (bad) process.exitCode = 1;
}

if (require.main === module) main();

module.exports = { localDate, OWNER_TZ, parseRows, checkRows, countBy, pastDue, weekCounts, STATUSES, COLUMNS, DEBT_FILE, BACKLOG };
