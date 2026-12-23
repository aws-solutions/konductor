// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench rows` (what is ready, waiting, running or done, and the next row) and `bench run-row ID [--plan] [--again] [--parallel N]`
// (the free plan check, or the start). A start refuses while the row's cap is not approved, a row it needs has not finished, the row
// or any other paid row is running, or it is done already. Rows come from ops/rows.json; see lib/rows/registry.js.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { loadRegistry, rowsFilePath, checkoutDir } = require('./registry.js');
const { baselinesWhy, listProcs, rowStates, writeRecord, procStart, stateDir } = require('./state.js');
const { buildCommands, awsProfileProblem } = require('./command.js');
const { fetchPin, pinTree } = require('./pin.js');
const { signinLine } = require('./signin.js');

/** The cap column: each cap as "value unit", joined with " + ", or "-" for a row with none. */
function capText(row) {
  const caps = (row.caps || []).map((c) => `${c.value}${c.unit ? ` ${c.unit}` : ''}`);
  return caps.length ? caps.join(' + ') : '-';
}

/**
 * True when `row` may start while paid row `other` runs: its `parallelOk` names `other` and its owner approval says
 * "beside <other id>". Without both, the one-paid-row rule holds.
 */
const mayRunBeside = (row, other) => (row.parallelOk || []).includes(other.id) && String(row.approved || '').includes(`beside ${other.id}`);

/** The paid row other than `row` that is running and that `row` may not run beside, or undefined. */
const busyRow = (row, rows, states) => rows.find((r) => r.id !== row.id && r.paid !== false && states.get(r.id).state === 'running' && !mayRunBeside(row, r));

/**
 * The state a row shows: as `states` says, except that while one paid row runs, any other paid row that could start shows
 * waiting ("row X running"), since a start would refuse it (refusals). `states` keeps it ready, so the next line still names it.
 */
function shownState(row, rows, states) {
  const st = states.get(row.id);
  if (st.state !== 'ready' || row.paid === false) return st;
  const busy = busyRow(row, rows, states);
  return busy ? { ...st, state: 'waiting', why: `row ${busy.id} running` } : st;
}

/** One line a row, then the next row to run (see nextLine). `order` is the owner's run order, row ids. */
function renderRows(rows, states, order = [], signin = () => null) {
  const pad = (s, n) => String(s).padEnd(n);
  const lines = rows.map((r) => {
    const st = shownState(r, rows, states);
    // The AWS sign-in beside the row's hours, for a row still to run (D-463).
    const si = ['done', 'superseded'].includes(st.state) ? null : signin(r);
    return `${pad(r.id, 5)} ${pad(st.state, 8)} ${pad(capText(r), 22)} ${r.title}${si ? ` [${si}]` : ''}${st.why ? ` (${st.why})` : ''}`;
  });
  lines.push(nextLine(rows, states, order));
  return lines.join('\n');
}

/**
 * The last line of the table. The owner's `order` comes first: the first unfinished row of it, or the one after it when that row
 * is running ("next: bench run-row 50 (after 48)"). With the order finished or empty, the first ready row of the sheet.
 */
function nextLine(rows, states, order) {
  const known = new Set(rows.map((r) => r.id));
  const queue = order.filter((id) => known.has(id) && !['done', 'superseded'].includes(states.get(id).state));
  const head = queue[0];
  const target = head && states.get(head).state === 'running' ? queue[1] : head;
  if (target) {
    const st = states.get(target);
    const after = target !== head ? ` (after ${head})` : '';
    return st.state === 'ready' ? `next: bench run-row ${target}${after}` : `next in order: ${target} is ${st.state}${st.why ? ` (${st.why})` : ''}`;
  }
  const next = rows.find((r) => r.script && states.get(r.id).state === 'ready');
  if (!next) return 'next: nothing is ready';
  const busy = busyRow(next, rows, states);
  return `next: bench run-row ${next.id}${busy && next.paid !== false ? ` (row ${busy.id} is running, so it waits)` : ''}`;
}

function context(deps, opts = {}) {
  const ws = deps.ws !== undefined ? deps.ws : process.env.KONDUCTOR_WS;
  if (!ws) throw new Error('set KONDUCTOR_WS to the workspace folder (the owner scripts/ launchers do)');
  const { rows, order } = loadRegistry(deps.rowsFile || rowsFilePath());
  const needles = [...new Set(rows.filter((r) => r.script).map((r) => path.basename(r.script)))];
  const procs = deps.procs ? deps.procs() : listProcs(needles);
  const ctx = { ws, procs, lockHolder: deps.lockHolder, procStart: deps.procStart, git: deps.git, overrideMerged: Boolean(opts['override-merged']) };
  return { ws, rows, order, procs, states: rowStates(rows, ctx) };
}

/** Why a start of `row` would refuse now, as a list of plain sentences (empty when it would start). */
function refusals(row, { ws, rows, states }, opts) {
  const st = states.get(row.id);
  const out = [];
  if (st.state === 'running') out.push(`row ${row.id} is already running (pid ${st.pid})`);
  if (st.state === 'done' && !opts.again) out.push(`row ${row.id} is already done; run it again with --again`);
  // A rerun of a done row must still find the baselines it needs (12-21: 56-b1 and 56-b2 again on the old baselines).
  const baselines = st.state === 'done' && opts.again ? baselinesWhy(row, ws) : null;
  if (baselines) out.push(baselines);
  if (['locked', 'waiting', 'superseded'].includes(st.state)) out.push(st.why);
  if (!row.script) out.push(`row ${row.id} has no start line`);
  const other = busyRow(row, rows, states);
  if (other && row.paid !== false) out.push(`row ${other.id} is running (pid ${states.get(other.id).pid}): one paid row at a time`);
  if (row.script) {
    if (!fs.existsSync(checkoutDir(row, ws))) out.push(`checkout ${checkoutDir(row, ws)} is missing`);
    else if (!fs.existsSync(path.join(checkoutDir(row, ws), row.script))) out.push(`${row.script} is not in checkout ${checkoutDir(row, ws)}`);
  }
  const aws = awsProfileProblem(row);
  if (aws) out.push(aws);
  return out;
}

const shown = (c) => `${Object.entries(c.env).filter(([k]) => !k.startsWith('KONDUCTOR_')).map(([k, v]) => `${k}=${v}`).join(' ')} ${c.cmd === 'bash' ? 'bash' : 'node'} ${c.args.join(' ')}`.trim();

/**
 * The real stage start. With `o.log`, bash runs the stage with its stdout and stderr through tee, so the terminal still
 * shows them live and the log keeps a copy; the stage's own exit code (PIPESTATUS) is returned.
 */
function teeSpawn(cmd, args, o) {
  const { log, ...rest } = o;
  if (!log) return spawnSync(cmd, args, rest);
  // tee keeps writing the log when the terminal cannot be written (12-19: row 71b stopped on exit 1 when the owner's
  // terminal link failed), and the row takes the stage's own exit code, not tee's.
  return spawnSync('bash', ['-c', 'log=$1; shift; "$@" 2>&1 | tee -a --output-error=warn "$log"; exit "${PIPESTATUS[0]}"', 'run-row', log, cmd, ...args], rest);
}

/** Bytes of the log read back for a stop line: a job's STOP line is near its end. */
const STOP_TAIL_BYTES = 65536;

/**
 * The line that says why a stage failed, from what it wrote to `log` after byte `from`: its last `STOP (` line (job.js
 * prints `STOP (<kind>): <message>`, the message naming the failed call), else its last line that is not JSON; cut to
 * 400 characters. null when the stage wrote nothing or the log cannot be read.
 */
function stopLine(log, from) {
  let text;
  try {
    const fd = fs.openSync(log, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(from, size - STOP_TAIL_BYTES);
      const buf = Buffer.alloc(Math.max(0, size - start));
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const line = lines.filter((l) => l.startsWith('STOP (')).pop() || lines.filter((l) => !l.startsWith('{')).pop();
  return line ? line.slice(0, 400) : null;
}

const logSize = (log) => { try { return fs.statSync(log).size; } catch { return 0; } };

/**
 * Runs each invocation in turn (inherited stdio), stopping at the first failure; returns that exit code, or 0. An exit
 * code in `continueOn` (the row's continueOnExit, e.g. 3 = a partial job) does not stop the row: the next invocation
 * runs, and the row returns the highest such code once all have run. With `seen.log` (a start), each stage's output is
 * copied there too, and `seen.stop` is set to the stopLine of the stage that ends the row with a failure.
 */
function runAll(cmds, ws, deps, continueOn = [], stopped = () => null, seen = {}) {
  const spawn = deps.spawn || teeSpawn;
  let passed = 0;
  for (const c of cmds) {
    if (stopped()) return passed;
    deps.out(`> ${shown(c)}`);
    const from = seen.log ? logSize(seen.log) : 0;
    const r = spawn(c.cmd, c.args, { env: { ...process.env, ...c.env }, stdio: 'inherit', cwd: ws, ...(seen.log ? { log: seen.log } : {}) });
    // A stage whose shell a signal killed has no status, only r.signal. run-row's own handler cannot have run yet (it
    // waits for spawnSync to return), so the signal is read here and ends the row (12-23: 56-b3 stamped 'exit 1').
    const killed = (r.status === null || r.status === undefined) && r.signal ? r.signal : null;
    if (killed) {
      const line = seen.log ? stopLine(seen.log, from) : null;
      seen.signal = killed;
      seen.stop = `stage ended by ${killed}${line ? `; last output: ${line}` : ''}`;
      return 128 + (os.constants.signals[killed] || 0);
    }
    const code = r.status === null || r.status === undefined ? 1 : r.status;
    if (code !== 0 && seen.log) {
      const line = stopLine(seen.log, from);
      // A line that is not a STOP line says only where the stage was, not why it ended (12-19: "written e2e-...").
      seen.stop = line && line.startsWith('STOP (') ? line : `exit ${code} with no STOP line${line ? `; last output: ${line}` : ''}`;
    }
    if (stopped()) return code;
    if (code === 0) continue;
    if (!continueOn.includes(code)) return code;
    deps.out(`exit ${code}: the row goes on (continueOnExit)`);
    passed = Math.max(passed, code);
  }
  return passed;
}

/** The signals that end a row: run-row stamps the record and starts no further stage (exit 128 + the signal number). */
const STOP_SIGNALS = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 };

/**
 * Runs the row and always stamps `ended` and `exit` in its record (12-17: 56-b2's start died with no stamp). A handler
 * per STOP_SIGNALS entry keeps node from dying while it waits in spawnSync (a closed terminal sends SIGHUP); the stage
 * gets the signal too, and no further stage starts. A thrown error is stamped with its message and gives exit 1.
 * `deps.signals` (default `process`) is where the handlers go, for tests.
 */
function startRow(row, c, cmds, deps, extra = {}) {
  const rec = { started: new Date().toISOString(), pid: process.pid, pidStart: procStart(process.pid), ...extra };
  writeRecord(c.ws, row.id, rec);
  // The stages' output, kept beside the record (owner-only: a stage may print paths and prompts), appended per start.
  const seen = { log: path.join(stateDir(c.ws), `${row.id}.log`) };
  fs.appendFileSync(seen.log, `== run-row ${row.id}: start ${rec.started}, pid ${process.pid}\n`, { mode: 0o600 });
  const signals = deps.signals || process;
  let signal = null;
  const handlers = Object.keys(STOP_SIGNALS).map((s) => [s, () => { signal = signal || s; }]);
  for (const [s, h] of handlers) signals.on(s, h);
  let exit = 1;
  let error = null;
  try {
    exit = runAll(cmds, c.ws, deps, row.continueOnExit || [], () => signal, seen);
  } catch (e) {
    error = String(e && e.message ? e.message : e).slice(0, 400);
    (deps.err || console.error)(`run-row: row ${row.id} stopped: ${error}`);
  } finally {
    for (const [s, h] of handlers) signals.removeListener(s, h);
    const sig = signal || seen.signal;
    if (sig) exit = 128 + (STOP_SIGNALS[sig] || os.constants.signals[sig] || 0);
    const stop = exit && seen.stop ? { stop: seen.stop } : {};
    writeRecord(c.ws, row.id, { ...rec, ended: new Date().toISOString(), exit, ...(sig ? { signal: sig } : {}), ...(error ? { error } : {}), ...stop });
  }
  return exit;
}

/** `bench rows [--json]`: prints the table (or the same rows as JSON); returns the exit code. */
function cmdRows(opts, deps = {}) {
  const out = deps.out || console.log;
  try {
    const c = context(deps);
    if (opts.json) out(JSON.stringify(c.rows.map((r) => ({ id: r.id, title: r.title, caps: capText(r), ...shownState(r, c.rows, c.states) })), null, 2));
    else out(renderRows(c.rows, c.states, c.order, (r) => signinLine(r, c.ws, (deps.now || Date.now)())));
    return 0;
  } catch (e) {
    (deps.err || console.error)(`rows: ${e.message}`);
    return 1;
  }
}

/** `bench run-row ID`: the plan check (--plan) or the start; returns the exit code (the script's, or 1 on a refusal). */
/**
 * `run-row <id> --prep [--plan]`: the row's free owner step (row field prep), or its dry run, in the row's checkout and env.
 * Not a start: no record, no approval gate; it refuses only while the row itself runs, since the step may move what it reads.
 */
function runPrep(row, c, opts, deps, refuse) {
  if (!row.prep) return refuse([`row ${row.id} has no prep step`]);
  if (opts.plan && !row.prep.planArgs) return refuse([`row ${row.id}'s prep step has no dry run`]);
  const st = c.states.get(row.id);
  if (st.state === 'running') return refuse([`row ${row.id} is already running (pid ${st.pid})`]);
  const exit = runAll(buildCommands(row, { ws: c.ws, plan: Boolean(opts.plan), prep: true }), c.ws, deps);
  deps.out(`row ${row.id}: prep step${opts.plan ? ' dry run' : ''} ${exit ? `exited ${exit}` : 'done'}`);
  return exit;
}

function cmdRunRow(opts, deps = {}) {
  const out = deps.out || console.log;
  const err = deps.err || console.error;
  const refuse = (lines) => { lines.forEach((l) => err(`run-row: ${l}`)); err('nothing was started'); return 1; };
  try {
    let c = context({ ...deps, out }, opts);
    const row = c.rows.find((r) => r.id === String(opts._[0]));
    if (!row) return refuse([`no row ${opts._[0]}; \`bench rows\` lists them`]);
    if (row.pinSkills) {
      fetchPin(row, c.ws, deps.git);
      c = context({ ...deps, out }, opts);
    }
    if (opts.parallel !== undefined && !(row.overrides || {}).parallel) return refuse([`row ${row.id} has no --parallel override`]);
    if (opts.prep) return runPrep(row, c, opts, { ...deps, out }, refuse);
    const cmds = row.blocked || !row.script ? [] : buildCommands(row, { ws: c.ws, plan: Boolean(opts.plan), again: Boolean(opts.again), overrides: opts.parallel === undefined ? {} : { parallel: opts.parallel } });
    const why = refusals(row, c, opts);
    // The job is told which approved row it runs beside, so its own one-paid-call wait lets it start (debt-paid/run.sh busy).
    const beside = c.rows.find((r) => r.id !== row.id && c.states.get(r.id).state === 'running' && mayRunBeside(row, r));
    if (beside) for (const x of cmds) x.env.BENCH_BESIDE_ROW = beside.id;
    if ((row.eachOff || []).length) out(`row ${row.id}: ${row.eachOff.length} each entries parked (eachOff), not run; move them back to each to run them`);
    if (opts.plan) {
      if (!cmds.length) return refuse(why);
      const exit = runAll(cmds, c.ws, { ...deps, out });
      const si = signinLine(row, c.ws, (deps.now || Date.now)());
      if (si) out(`row ${row.id}: ${si}`);
      // A plan that exits non-zero found a stop of its own (12-17: row 35's failed task-load check), so the verdict names it.
      const all = exit ? [...why, `its plan exited ${exit}`] : why;
      out(all.length ? `a start would refuse: ${all.join('; ')}` : 'a start would pass every check');
      return exit;
    }
    if (why.length) return refuse(why);
    const extra = row.pinSkills ? { skills: pinTree(row, c.ws, opts['override-merged'], deps.git) } : {};
    if (extra.skills) out(`skills: worktrees/${extra.skills.checkout} at ${extra.skills.sha} (${extra.skills.ref}${extra.skills.override ? ', --override-merged' : ''})`);
    out(`row ${row.id}: ${row.title}`);
    return startRow(row, c, cmds, { ...deps, out }, extra);
  } catch (e) {
    return refuse([e.message]);
  }
}

module.exports = { cmdRows, cmdRunRow, renderRows, teeSpawn, context, refusals, capText, runAll, shown, STOP_SIGNALS };
