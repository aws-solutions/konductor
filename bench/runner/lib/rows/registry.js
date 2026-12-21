// SPDX-License-Identifier: Apache-2.0
'use strict';

// The row registry (bench/ops/rows.json): one entry per run-sheet row the owner starts with `bench run-row ID`. Each row names
// its checkout, script, fixed env, caps and the owner's approval, what must finish first, and how to tell it is running or done.
//
// Row fields: id, title, paid (default true), checkout (folder under <workspace>/worktrees), script (path in that checkout),
// args and planArgs ({caps} and {each} are replaced), againArgs (added by run-row --again, to the plan too: a fresh round
// for a script that would otherwise resume; a queue ID:again entry needs them), prep {args, planArgs} (a free owner step before a start, such as cutting
// and signing a release again; `run-row <id> --prep`, its dry run with --plan), continueOnExit (exit codes of an `each` entry that do not stop the row), env ({WS} and {CO} are replaced), caps [{via: arg|env|fixed, flag|name,
// value, unit}], expected [{value, unit}] (the expected spend, beside the caps in `run-queue --plan`), approved (who approved the caps; null refuses a start), needs [row ids], needsBaselines {why} (each skill of its --skills lists needs, in the row's checkout, a signed baseline no Claude model wrote; state.js baselinesWhy), needsFile [{path, why, contains?, after?, make?}] (contains: text the file must hold; after: a row id whose run record must have ended before the file was last written; make {checkout?, script, args}: the free, deterministic step that writes it, which `run-queue` runs when the file is not ready), blocked
// (a reason that refuses a start), superseded (the row that replaced it; shown, never started), a row with no script is shown
// only (its state still comes from `done`), done {file, contains?} (evidence that the row ran: the file exists and holds the word),
// running {lock} (a lock file the job holds while it runs; read from /proc/locks) or {cmd} (words a live process has in its
// command line; the default is the script name and the first plain argument), overrides {flag: ENV_NAME}, each [[args]] (one
// script run per entry), eachOff [[args]] (entries parked: kept in the row but never run; move them back to each to run them), pinned (the checkout is an older tree than this one), hours (how long the row is expected to run; `bench rows` and
// `run-row --plan` warn when its AWS sign-in ends sooner, rows/signin.js), detaches (the launcher starts the job in the background and exits 0 at once, so a
// record's exit 0 only means started: the row is done when its `done` file says so, and otherwise reads stopped with that file's first line), parallelOk [row ids] (the
// paid rows it may start beside; honoured only when `approved` says "beside <id>", so every other row runs one paid row at a time). A row that `bench run-row` started is also
// running while the pid in its record still has the recorded start time.

const path = require('node:path');
const { readJson } = require('../util.js');

const DEFAULT_FILE = path.join(__dirname, '..', '..', '..', 'ops', 'rows.json');

/** The registry file: KONDUCTOR_ROWS_FILE when set (tests), else bench/ops/rows.json. */
function rowsFilePath(env = process.env) {
  return env.KONDUCTOR_ROWS_FILE || DEFAULT_FILE;
}

function checkRow(r, ids) {
  if (!r.id || !r.title) throw new Error(`a row needs an id and a title: ${JSON.stringify(r).slice(0, 80)}`);
  if (!r.script && !r.blocked && !r.superseded && !r.done) throw new Error(`row ${r.id} has no script and is not blocked`);
  for (const c of r.caps || []) {
    if (c.value === undefined) throw new Error(`row ${r.id}: cap needs a value`);
    if (c.via === 'arg' && !c.flag) throw new Error(`row ${r.id}: an arg cap needs a flag`);
    if (c.via === 'env' && !c.name) throw new Error(`row ${r.id}: an env cap needs a name`);
  }
  for (const n of r.needs || []) {
    if (!ids.has(n)) throw new Error(`row ${r.id} needs ${n}, which is not a row`);
  }
  if (r.parallelOk !== undefined && !(Array.isArray(r.parallelOk) && r.parallelOk.every((x) => typeof x === 'string'))) {
    throw new Error(`row ${r.id}: parallelOk must be a list of row ids`);
  }
  const off = r.eachOff;
  if (off !== undefined && (!Array.isArray(off) || !off.every(Array.isArray)))
    throw new Error(`row ${r.id}: eachOff must be a list of arg lists, like each`);
  if (r.hours !== undefined && !(typeof r.hours === 'number' && r.hours > 0))
    throw new Error(`row ${r.id}: hours must be a positive number`);
  const go = r.continueOnExit;
  if (go !== undefined && (!Array.isArray(go) || !go.every((c) => Number.isInteger(c) && c > 0 && c < 256)))
    throw new Error(`row ${r.id}: continueOnExit must be a list of exit codes 1 to 255`);
  const strs = (a) => Array.isArray(a) && a.every((t) => typeof t === 'string');
  if (r.expected !== undefined && !(Array.isArray(r.expected) && r.expected.every((e) => typeof e.value === 'number' && e.value >= 0 && typeof e.unit === 'string')))
    throw new Error(`row ${r.id}: expected must be a list of {value, unit}, like caps`);
  for (const f of r.needsFile || []) {
    if (f.make !== undefined && !(typeof f.make.script === 'string' && strs(f.make.args)))
      throw new Error(`row ${r.id}: a needsFile make must be {checkout?, script, args: [strings]}, a free step with no model call`);
  }
  if (r.againArgs !== undefined && !strs(r.againArgs)) throw new Error(`row ${r.id}: againArgs must be a list of strings`);
  if (r.prep !== undefined && !(strs(r.prep.args) && (r.prep.planArgs === undefined || strs(r.prep.planArgs))))
    throw new Error(`row ${r.id}: prep must be {args: [strings], planArgs: [strings]} (planArgs optional)`);
}

/**
 * Reads and checks the registry: `rows` in sheet order and `order`, the owner's run order (row ids; an id with no row yet is
 * skipped). Throws a plain message on a bad file.
 */
function loadRegistry(file = rowsFilePath()) {
  const { rows, order = [] } = readJson(file);
  const ids = new Set();
  for (const r of rows) {
    if (ids.has(r.id)) throw new Error(`duplicate row id ${r.id}`);
    ids.add(r.id);
  }
  rows.forEach((r) => checkRow(r, ids));
  return { rows, order };
}

const loadRows = (file) => loadRegistry(file).rows;

/** The row's checkout folder under the workspace; the workspace itself for a row with none. */
function checkoutDir(row, ws) {
  return row.checkout ? path.join(ws, 'worktrees', row.checkout) : ws;
}

/** `text` with {WS} (the workspace) and {CO} (the row's checkout) replaced. */
function expand(text, row, ws) {
  return String(text).replaceAll('{WS}', ws).replaceAll('{CO}', checkoutDir(row, ws));
}

module.exports = { loadRows, loadRegistry, rowsFilePath, checkoutDir, expand, DEFAULT_FILE };
