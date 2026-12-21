// SPDX-License-Identifier: Apache-2.0
'use strict';

// What state each row is in, read from the machine and not kept by hand: a live process (running), a done-file, or the record
// `bench run-row` writes at <workspace>/reports/rows/<id>.json ({started, pid, ended, exit}, plus stop: the failing stage's STOP
// line from <id>.log, which keeps the stages' output). A record is plain JSON, so a row
// that ran before run-row existed is marked done by writing {"exit": 0} there.

const fs = require('node:fs');
const path = require('node:path');
const { readJsonOrNull, readTextOrNull } = require('../util.js');
const { checkoutDir, expand } = require('./registry.js');
const { pinReason } = require('./pin.js');
const { baselineNotReady } = require('../../../core/baseline-gate.js');

const stateDir = (ws) => path.join(ws, 'reports', 'rows');

function readRecord(ws, id) {
  return readJsonOrNull(path.join(stateDir(ws), `${id}.json`));
}

function writeRecord(ws, id, rec) {
  fs.mkdirSync(stateDir(ws), { recursive: true });
  fs.writeFileSync(path.join(stateDir(ws), `${id}.json`), `${JSON.stringify(rec)}\n`);
}

/**
 * The processes of this user whose command line holds one of `needles`: pid and argv. The environment is not read: the sandbox
 * hides it for another session's process. `root` is /proc, or a stub tree in tests. The calling process is left out.
 */
function listProcs(needles, root = '/proc') {
  const found = [];
  for (const name of fs.readdirSync(root)) {
    const pid = Number(name);
    if (!Number.isInteger(pid) || pid === process.pid) continue;
    const raw = readTextOrNull(path.join(root, name, 'cmdline'));
    if (raw && needles.some((n) => raw.includes(n))) found.push({ pid, cmd: raw.split('\0').filter(Boolean) });
  }
  return found;
}

/**
 * The pid that holds a lock on `file`, read from /proc/locks by the file's inode (no lock is taken, so a starting job is never
 * disturbed); null when the file is missing or nothing holds it. `locks` is /proc/locks, or a stub file in tests.
 */
function lockHolder(file, locks = '/proc/locks') {
  let ino;
  try { ino = fs.statSync(file).ino; } catch { return null; }
  for (const line of (readTextOrNull(locks) || '').split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length >= 6 && f[5].split(':')[2] === String(ino)) return Number(f[4]);
  }
  return null;
}

/** The start time (clock ticks since boot, field 22 of /proc/PID/stat) of a process, or null when it is gone: a pid plus this names one process. */
function procStart(pid, root = '/proc') {
  const stat = readTextOrNull(path.join(root, String(pid), 'stat'));
  return stat ? stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] : null;
}

/** The parent pid of a process (field 4 of /proc/PID/stat), or null when it is gone. */
function ppidOf(pid, root = '/proc') {
  const stat = readTextOrNull(path.join(root, String(pid), 'stat'));
  return stat ? Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) : null;
}

/**
 * The id of the row whose live starter (`starters`: row id -> pid) is `pid` or one of its parents, else null. Rows that share a
 * script and checkout (54 and 54e both run job.js with the same run ids) are told apart by who started the job.
 */
function startedBy(pid, starters, parentOf) {
  for (let p = pid, hops = 0; p && p > 1 && hops < 64; p = parentOf(p), hops++) {
    for (const [id, s] of starters) if (s === p) return id;
  }
  return null;
}

/** The words a process of this row has in its command line: its `running.cmd`, else the script name and the first plain argument. */
function matcher(row) {
  if (row.running) return row.running.cmd;
  const first = (row.args || []).find((a) => !a.startsWith('-') && !a.startsWith('{'));
  return [path.basename(row.script || ''), ...(first ? [first] : [])];
}

/**
 * True when `proc` is one of the jobs of a row that runs one script per `each` entry (rows 54, 55a, 55 all run
 * scripts/bench/job.js): its command line has the script of the row's checkout and the `--run` id of one entry, so a
 * job of another row or another checkout is not taken for this one.
 */
function isEachJob(row, proc, ws) {
  const script = realOr(path.join(checkoutDir(row, ws), row.script));
  const runs = new Set(row.each.filter((entry) => entry.includes('--run')).map((entry) => entry[entry.indexOf('--run') + 1]));
  const at = proc.cmd.indexOf('--run');
  const name = path.basename(row.script);
  // By real path: KONDUCTOR_WS and the job's own command line may spell one folder two ways (/home and /local/home, D-452).
  const hasScript = proc.cmd.some((c) => path.basename(c) === name && realOr(c) === script);
  return hasScript && at >= 0 && runs.has(proc.cmd[at + 1]);
}

/** The real path of `p` (links resolved), or `p` resolved as written when it does not exist. */
function realOr(p) {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

/** True when `proc` is the row's free plan check: its command line has a planArgs flag (e.g. --plan, --dry-run) the start args lack. */
function isPlan(row, proc) {
  const start = new Set(row.args || []);
  const flags = (row.planArgs || []).filter((a) => a.startsWith('-') && !start.has(a));
  return flags.some((f) => proc.cmd.includes(f));
}

/**
 * True when `proc` runs the row's script: an argument whose file name is the script's (not a longer name that holds it, such
 * as test-run-x.sh), and when it is a path, the row's own checkout script by real path (D-452). A copy of the script in another
 * checkout (a stub test in scratch) is not this row (12-16: 46c refused twice on row 30).
 */
function fromCheckout(row, proc, ws) {
  const name = path.basename(row.script);
  const hits = proc.cmd.filter((c) => path.basename(c) === name);
  if (!hits.length) return false;
  if (!ws || hits.some((c) => !c.includes('/'))) return true;
  const script = realOr(path.join(checkoutDir(row, ws), row.script));
  return hits.some((c) => realOr(c) === script);
}

/** The first process that matches the row: every word of its matcher is in the process's command line. A plan check never counts. */
function runningProc(row, procs, ws) {
  if (!row.script) return null;
  const live = procs.filter((p) => !isPlan(row, p));
  if (row.each && !row.running && ws) return live.find((p) => isEachJob(row, p, ws)) || null;
  const words = matcher(row);
  const local = row.running ? live : live.filter((p) => fromCheckout(row, p, ws));
  return local.find((p) => words.every((w) => p.cmd.some((c) => c.includes(w)))) || null;
}

/** The pid that runs the row now, or null: its lock file when the row names one, else a process with its script in the command line. */
function runningPid(row, ctx) {
  if (row.running && row.running.lock) return (ctx.lockHolder || lockHolder)(expand(row.running.lock, row, ctx.ws));
  // A job another row's live record started is that row's, even when its command line also fits this row.
  const starters = ctx.starters || new Map();
  const mine = ctx.procs.filter((p) => { const by = startedBy(p.pid, starters, ctx.ppidOf || ppidOf); return by === null || by === row.id; });
  const proc = runningProc(row, mine, ctx.ws);
  return proc ? proc.pid : null;
}

/** True when the row's record says its starter is still the same process: the pid exists and has the recorded start time. */
function starterAlive(rec, ctx) {
  const start = (ctx.procStart || procStart)(rec.pid);
  return rec.exit === undefined && Boolean(rec.pid) && start !== null && start === rec.pidStart;
}

/** True when the row's done-file exists (and holds `contains`, when the row names a word). */
function doneByFile(row, ctx) {
  if (!row.done) return false;
  const text = readTextOrNull(expand(row.done.file, row, ctx.ws));
  return text !== null && (!row.done.contains || text.includes(row.done.contains));
}

/**
 * True when a needsFile entry is met: the file exists, holds `contains` when given, and when `after` names a row, was
 * last written after that row's run record ended (so a readout from before that row does not count).
 */
function fileReady(f, row, ctx) {
  const file = expand(f.path, row, ctx.ws);
  if (!fs.existsSync(file)) return false;
  if (f.contains && !(readTextOrNull(file) || '').includes(f.contains)) return false;
  if (!f.after) return true;
  const ended = Date.parse(readRecord(ctx.ws, f.after)?.ended);
  return Number.isFinite(ended) && fs.statSync(file).mtimeMs > ended;
}

/** Running, done or stopped from the machine alone; null when nothing says the row has started. */
function startedState(row, ctx) {
  // The row's own run record (started by `bench run-row`, not ended, its starter alive) comes first; a process match is the fallback.
  const rec = readRecord(ctx.ws, row.id);
  if (rec && starterAlive(rec, ctx)) return { state: 'running', why: `pid ${rec.pid}`, pid: rec.pid };
  const pid = runningPid(row, ctx);
  if (pid) return { state: 'running', why: `pid ${pid}`, pid };
  if (doneByFile(row, ctx) || (rec && rec.exit === 0 && !row.detaches)) return { state: 'done', why: '' };
  if (rec && row.detaches && rec.exit === 0) return { state: 'stopped', why: `${statusLine(row, ctx) || 'the launcher detached the job and the job has not finished'}; a rerun resumes` };
  if (rec) return { state: 'stopped', why: rec.exit === undefined ? 'interrupted; a rerun resumes' : `exit ${rec.exit}; a rerun resumes` };
  return null;
}

/** The first line of a detaching row's status file (how its job ended), else ''. */
function statusLine(row, ctx) {
  const text = row.done ? readTextOrNull(expand(row.done.file, row, ctx.ws)) : null;
  return text ? text.split('\n')[0].trim() : '';
}

/**
 * Every reason a row cannot start yet, joined by '; ' (a row it needs, a file, then its pinned skill tree), or null. All
 * are named so a plan shows what is left after the row it needs ends (12-14: 56-b2 also waits for the precedence clause).
 */
function waitingFor(row, ctx, done) {
  const open = (row.needs || []).filter((n) => !done.has(n));
  const file = (row.needsFile || []).find((f) => !fileReady(f, row, ctx));
  const pin = row.pinSkills && !ctx.overrideMerged ? pinReason(row, ctx.ws, ctx.git) : null;
  const why = [open.length ? `waits for row ${open.join(', ')}` : null, file ? `waits for: ${file.why}` : null, pin, baselinesWhy(row, ctx.ws)].filter(Boolean);
  return why.length ? why.join('; ') : null;
}

/**
 * A row with needsBaselines {why}: null when every skill of its `--skills` lists (args and each entries) has, in the row's own
 * checkout, a baseline no Claude model wrote (d475.js) that is signed off for its current bytes (baselinefreeze.js signoffWhy);
 * else `waits for: <why>: N of M skills not ready in <checkout> (<skill>: <reason>; ...)`. Run-row --again is gated the same.
 */
function baselinesWhy(row, ws) {
  if (!row.needsBaselines) return null;
  const co = checkoutDir(row, ws);
  const lists = [row.args || [], ...(row.each || [])].flatMap((a) => a.flatMap((x, i) => (a[i - 1] === '--skills' ? x.split(',') : [])));
  const skills = [...new Set(lists)];
  const dir = path.join(co, 'bench', 'baselines');
  const signoffsFile = path.join(co, 'bench', 'cap', 'baseline-signoffs.json');
  const bad = skills.map((s) => { const w = baselineNotReady(dir, s, signoffsFile); return w ? `${s}: ${w}` : null; }).filter(Boolean);
  return bad.length ? `waits for: ${row.needsBaselines.why}: ${bad.length} of ${skills.length} skills not ready in ${co} (${bad.slice(0, 3).join('; ')}${bad.length > 3 ? '; ...' : ''})` : null;
}

/**
 * Map of row id to {state, why, pid?}. States: running, done, locked (a note or a cap nobody approved), waiting (a row or file it
 * needs, or a pull request its pinned skill tree waits for), stopped (started before and ended without success; a rerun resumes),
 * ready. ctx: {ws, procs, alive?, git? (stub for pin.js), overrideMerged? (the owner's --override-merged)}.
 */
function rowStates(rows, ctx0) {
  const out = new Map();
  const starters = new Map();
  for (const r of rows) {
    const rec = readRecord(ctx0.ws, r.id);
    if (rec && starterAlive(rec, ctx0)) starters.set(r.id, rec.pid);
  }
  const ctx = { ...ctx0, starters };
  for (const r of rows) out.set(r.id, startedState(r, ctx) || { state: 'ready', why: '' });
  // A variant row (variantOf: the same work under other settings, 12-18: 56-b2f) that is done makes its row done too.
  for (const r of rows) {
    const base = out.get(r.variantOf);
    if (base && base.state !== 'running' && base.state !== 'done' && out.get(r.id).state === 'done') out.set(r.variantOf, { state: 'done', why: `via row ${r.id}` });
  }
  const done = new Set([...out].filter(([, v]) => v.state === 'done').map(([k]) => k));
  for (const r of rows) {
    const cur = out.get(r.id);
    if (cur.state === 'running' || cur.state === 'done') continue;
    if (r.superseded) out.set(r.id, { state: 'superseded', why: r.superseded });
    else if (r.blocked) out.set(r.id, { state: 'locked', why: r.blocked });
    else if (!r.approved) out.set(r.id, { state: 'locked', why: 'cap not approved' });
    else {
      const wait = waitingFor(r, ctx, done);
      if (wait) out.set(r.id, { state: 'waiting', why: wait });
    }
  }
  return out;
}

module.exports = { baselinesWhy, listProcs, rowStates, runningProc, lockHolder, procStart, ppidOf, readRecord, writeRecord, stateDir, fileReady };
