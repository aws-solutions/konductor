// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench run-queue ID ID ... [--plan]` (owner 12-18): keeps the paid line busy with one command. It waits for any paid row
// already running to end (by its run record) and checks that it ended with exit 0, then runs the named rows one at a time, in
// order, each through run-row (the same refusals, caps, ledger, run record and ended stamp), after the row's own plan ran dry.
// Before each row it runs the free step that writes a needed file when the row names one (needsFile make), and checks the AWS
// sign-in. It stops at the first refusal, failed plan, failed sign-in check, file that does not show what the row needs, or
// non-zero exit, and keeps its state in <workspace>/reports/rows/queue.json: {rows, started, pid, pidStart, current, results
// [{id, exit, stop?}], ended, stop}. `--plan` prints the queue, each row's cap, expected spend and hours, the totals, and each
// row's plan dry; it spends nothing and writes no record.
// shortcut: a stop signal while the queue waits between rows ends it with no ended stamp in queue.json (a row in flight
// stamps its own record as run-row does); give the wait its own signal handling when that matters.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { context, refusals, capText, cmdRunRow, runAll, shown, STOP_SIGNALS } = require('./cmd.js');
const { readRecord, stateDir, procStart, fileReady } = require('./state.js');
const { checkoutDir, expand } = require('./registry.js');

const QUEUE_FILE = 'queue.json';
// A queue entry: a row id, or `ID:again` for a row that is done and runs once more (run-row ID --again).
const ENTRY_RE = /^[^:\s]+(:again)?$/;
/** The run-row options of queue row `r` (a row with its entry's `again`). */
const rowOpts = (r, more = {}) => ({ _: [r.id], ...(r.again ? { again: true } : {}), ...more });
const WAIT_MS = 60000;

/** "6 credits + 3 USD" for a list of {value, unit}, summed per unit; "-" for none. */
function sumText(items) {
  const by = new Map();
  for (const { value, unit } of items) by.set(unit || '', (by.get(unit || '') || 0) + value);
  return by.size ? [...by].map(([u, v]) => `${Math.round(v * 100) / 100}${u ? ` ${u}` : ''}`).join(' + ') : '-';
}

/** The free step that writes needsFile entry `f` (its `make`), as one invocation in the step's checkout. */
function makeCommand(f, row, ws) {
  const co = f.make.checkout ? checkoutDir({ checkout: f.make.checkout }, ws) : checkoutDir(row, ws);
  const script = path.join(co, f.make.script);
  return { cmd: script.endsWith('.js') ? process.execPath : 'bash', args: [script, ...f.make.args.map((a) => expand(a, row, ws))], env: { KONDUCTOR_WS: ws, KONDUCTOR_OPS: co } };
}

/** The AWS sign-in check before a row: `aws sts get-caller-identity`, plain, with the row's own AWS_PROFILE when it names one. */
function awsCheck(row) {
  const env = { ...process.env, ...((row.env || {}).AWS_PROFILE ? { AWS_PROFILE: row.env.AWS_PROFILE } : {}) };
  return spawnSync('aws', ['sts', 'get-caller-identity'], { env, encoding: 'utf8', timeout: 60000 });
}

/** A synchronous wait: the queue drives run-row, whose stages run with spawnSync, so nothing else runs meanwhile. */
const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Why an `ID:again` entry cannot run, or null. A row whose script resumes would skip every finished step and exit 0
 * (12-21 00:19: `70:again` skipped all 4 trials), so an again entry needs the row's againArgs to start a fresh round.
 */
const againProblem = (r) => (r.again && !(r.againArgs || []).length ? `row ${r.id} has no againArgs in rows.json, so its script would resume and skip every finished step` : null);

function planQueue(rows, c, deps) {
  const out = deps.out;
  let worst = 0;
  rows.forEach((r, i) => {
    out(`${i + 1}. ${r.id}${r.again ? ' --again' : ''}: ${r.title}; cap ${capText(r)}; expected ${sumText(r.expected || [])}; ${r.hours ? `~${r.hours} h` : 'hours not known'}`);
    for (const f of (r.needsFile || []).filter((x) => x.make)) out(`   free step before ${r.id} when its file is not ready: ${shown(makeCommand(f, r, c.ws))}`);
    const noAgain = againProblem(r);
    if (noAgain) { out(`   ${noAgain}`); worst = Math.max(worst, 1); }
    worst = Math.max(worst, cmdRunRow(rowOpts(r, { plan: true }), deps));
  });
  const unknown = rows.filter((r) => !r.hours).map((r) => r.id);
  const hours = rows.reduce((n, r) => n + (r.hours || 0), 0);
  out(`queue: ${rows.length} rows; worst case ${sumText(rows.flatMap((r) => r.caps || []))}; expected ${sumText(rows.flatMap((r) => r.expected || []))}; ~${Math.round(hours * 10) / 10} h${unknown.length ? ` (hours not known for ${unknown.join(', ')})` : ''}`);
  return worst;
}

/** The paid rows running now, other than the queue's own. */
const runningPaid = (c) => c.rows.filter((r) => r.paid !== false && c.states.get(r.id).state === 'running');

/** Waits for every paid row already running to end; returns why the queue must stop (a non-zero exit), or null. */
function waitForRunning(c0, deps, save) {
  let c = c0;
  const seen = new Set();
  for (let busy = runningPaid(c); busy.length; busy = runningPaid(c)) {
    for (const r of busy) {
      if (!seen.has(r.id)) deps.out(`run-queue: waiting for row ${r.id} (pid ${c.states.get(r.id).pid}) to end`);
      seen.add(r.id);
    }
    save({ current: `waiting for row ${busy.map((r) => r.id).join(', ')}` });
    (deps.sleep || (() => sleepMs(WAIT_MS)))();
    c = context(deps);
  }
  for (const id of seen) {
    const rec = readRecord(c.ws, id);
    if (rec && rec.exit !== 0) return `row ${id} ended with exit ${rec.exit}${rec.stop ? `: ${rec.stop}` : ''}`;
    if (!rec && c.states.get(id).state !== 'done') return `row ${id} ended with no run record and is not done`;
  }
  return null;
}

/** Runs the free step of each needed file that is not ready and names one; returns the first unmet file's reason, or null. */
function makeFiles(row, c, deps) {
  const exits = new Map();
  for (const f of row.needsFile || []) {
    if (fileReady(f, row, c) || !f.make) continue;
    deps.out(`run-queue: row ${row.id} needs a file a free step writes; running it`);
    exits.set(f, runAll([makeCommand(f, row, c.ws)], c.ws, deps));
  }
  const c2 = context(deps);
  const unmet = (row.needsFile || []).find((f) => !fileReady(f, row, c2));
  // 12-20: row 67's step exited 64 (no --config) and the stop line named only the file it waits for.
  const code = unmet && exits.get(unmet);
  return unmet ? `row ${row.id}: waits for: ${unmet.why}${code ? ` (its free step exited ${code})` : ''}` : null;
}

function cmdRunQueue(opts, deps0 = {}) {
  const deps = { ...deps0, out: deps0.out || console.log, err: deps0.err || console.error };
  const refuse = (line) => { deps.err(`run-queue: ${line}`); deps.err('nothing was started'); return 1; };
  let c;
  try { c = context(deps); } catch (e) { return refuse(e.message); }
  const ids = opts._.map(String);
  if (!ids.length) return refuse('name the rows to run, in order: bench run-queue ID ID ...');
  const bad = ids.filter((e) => !ENTRY_RE.test(e));
  if (bad.length) return refuse(`${bad.join(', ')}: an entry is ID or ID:again (run-row ID --again)`);
  const entries = ids.map((e) => ({ id: e.replace(/:again$/, ''), again: e.endsWith(':again') }));
  const rows = entries.map(({ id, again }) => {
    const r = c.rows.find((x) => x.id === id);
    return r && { ...r, again };
  });
  const missing = entries.filter((e, i) => !rows[i]).map((e) => e.id);
  if (missing.length) return refuse(`no row ${missing.join(', ')}; \`bench rows\` lists them`);
  if (opts.plan) return planQueue(rows, c, deps);

  const file = path.join(stateDir(c.ws), QUEUE_FILE);
  const old = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  if (old && !old.ended && old.pid && (deps.procStart || procStart)(old.pid) === old.pidStart) return refuse(`a queue is already running (pid ${old.pid}): ${old.rows.join(' ')}`);
  const rec = { rows: ids, started: new Date().toISOString(), pid: process.pid, pidStart: (deps.procStart || procStart)(process.pid), current: null, results: [], ended: null, stop: null };
  const save = (more = {}) => {
    Object.assign(rec, more);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(rec, null, 2)}\n`);
  };
  const finish = (stop, code) => {
    save({ current: null, ended: new Date().toISOString(), stop });
    deps.out(stop ? `run-queue: stopped: ${stop}` : `run-queue: done: ${ids.join(' ')}`);
    return code;
  };
  save();
  // 12-21 14:56: a queue that died in a row's plan stage left no ended and no stop. A handler per stop signal keeps node
  // alive (the stage gets the signal too), and the queue stamps the stop and starts nothing more; an error is stamped too.
  const signals = deps.signals || process;
  let signal = null;
  const handlers = Object.keys(STOP_SIGNALS).map((s) => [s, () => { signal = signal || s; }]);
  for (const [s, h] of handlers) signals.on(s, h);
  let haltCode = null;
  const halted = () => {
    if (signal && haltCode === null) haltCode = finish(`run-queue stopped by ${signal}${rec.current ? ` during row ${rec.current}` : ''}`, 128 + STOP_SIGNALS[signal]);
    return haltCode;
  };
  try {
    return runRows(rows, c, deps, rec, save, finish, halted);
  } catch (e) {
    return finish(`run-queue crashed${rec.current ? ` during row ${rec.current}` : ''}: ${String(e && e.message ? e.message : e).slice(0, 400)}`, 1);
  } finally {
    for (const [s, h] of handlers) signals.removeListener(s, h);
  }
}

/** The queue's rows in order, each through its free steps, checks, plan and run; `halted` ends it after a stop signal. */
function runRows(rows, c0, deps, rec, save, finish, halted) {
  let c = c0;
  const waited = waitForRunning(c, deps, save);
  if (halted()) return halted();
  if (waited) return finish(waited, 1);
  for (const row of rows) {
    save({ current: row.id });
    c = context(deps);
    const unmet = makeFiles(row, c, deps);
    if (halted()) return halted();
    if (unmet) return finish(unmet, 1);
    c = context(deps);
    const why = [...refusals(row, c, { again: row.again }), ...[againProblem(row)].filter(Boolean)];
    if (why.length) return finish(`row ${row.id} was refused: ${why.join('; ')}`, 1);
    const aws = (deps.aws || awsCheck)(row);
    if (halted()) return halted();
    if (aws.status !== 0) return finish(`AWS sign-in check failed before row ${row.id}: ${String(aws.stderr || aws.error?.message || '').trim().split('\n')[0]}; run mwinit`, 1);
    const plan = cmdRunRow(rowOpts(row, { plan: true }), deps);
    if (halted()) return halted();
    if (plan !== 0) return finish(`row ${row.id}: its plan exited ${plan}`, plan);
    const exit = cmdRunRow(rowOpts(row), deps);
    const stop = readRecord(c.ws, row.id)?.stop;
    rec.results.push({ id: row.id, exit, ...(stop ? { stop } : {}) });
    save();
    if (halted()) return halted();
    if (exit !== 0) return finish(`row ${row.id} exited ${exit}${stop ? `: ${stop}` : ''}`, exit);
  }
  return finish(null, 0);
}

module.exports = { cmdRunQueue, QUEUE_FILE };
