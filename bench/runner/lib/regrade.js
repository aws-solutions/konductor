// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench regrade <run> --grader workspace|container [--grader-image IMAGE]` (12-20): re-scores a run's saved
// workspaces with a new or changed grader or verifier, without running the agent again. It is `recheck` (recheck.js:
// the same saved workspace, the same throwaway copy, the same totals) with a grader choice and a record:
//   result.json checks           the new grade
//   result.json regrades[]       one entry per regrade: {at, old: {grader, graderHash, checks}, new: {grader, graderHash}}
// A grader hash covers the check definitions, the hidden tests' hash and the grader (mode, image and image id), never
// the results; the old one is built from what the run recorded (run-config.json grader and taskInputHashes), and a run
// from before the grader was recorded says 'unrecorded'. Every cell is checked first: one whose saved workspace is
// missing (or archived) refuses the whole command and nothing is written. A budget-skipped or infra-error cell is skipped.
// A fixture that is a git repository needs --allow-no-git (the snapshot leaves .git out); the record then says so.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { skipReason, evaluate, withChecks, writeAtomic } = require('./recheck.js');
const { loadTasks, BENCH_DIR } = require('./tasks.js');
const { loadRun } = require('./load-run.js');
const { hashDir } = require('./task-inputs.js');
const { graderOf } = require('./grader.js');
const { dk } = require('./container-box.js');

const RESULT_KEYS = new Set(['passed', 'detail', 'tests', 'regression', 'reward', 'exit', 'stderr', 'signal']);
const SKIP_ONLY = new Set(['budget-skipped run', 'infrastructure error', 'run has no checks']);
const NO_GIT = /git repository/;

/** The 16-hex hash of a grader: the check definitions (results left out), the hidden tests' hash and the grader record. */
function graderHash({ checks, hidden, grader }) {
  const defs = (checks || []).map((c) => Object.fromEntries(Object.entries(c).filter(([k]) => !RESULT_KEYS.has(k))));
  return crypto.createHash('sha256').update(JSON.stringify({ checks: defs, hidden: hidden ?? null, grader: grader ?? 'unrecorded' })).digest('hex').slice(0, 16);
}

/** What a run records about its grader (run-cmd.js writes it to run-config.json too): mode, and for a container its image and id. */
function graderRecord(grader) {
  if (!grader) return { mode: 'workspace' };
  const id = dk(grader.docker, ['image', 'inspect', '--format', '{{.Id}}', grader.image]);
  return { mode: grader.mode, image: grader.image, imageId: id.status === 0 ? id.stdout.trim() : null };
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}

/**
 * Regrades every cell of `runDir` with `grader` (graderOf's container grader, or null). Returns {refused, cells};
 * when anything is refused nothing is written.
 */
function regradeAll({ runDir, grader = null, benchDir = BENCH_DIR, extraDirs, allowNoGit = false, now = () => new Date().toISOString() }) {
  const runConfig = readJson(path.join(runDir, 'run-config.json'));
  const tasks = loadTasks(benchDir, { extraDirs: extraDirs ?? runConfig.extraTasks ?? [] });
  const cells = loadRun(runDir).runs.map((r) => {
    const label = { armId: r.armId, taskId: r.taskId, replicate: r.replicate, dir: r.dir };
    const task = tasks.get(r.taskId);
    if (!task) return { ...label, status: 'refused', reason: `no task definition for ${r.taskId} (pass --extra-tasks)` };
    const result = readJson(path.join(r.dir, 'result.json'));
    const reason = skipReason(result, r.dir, task);
    if (reason && SKIP_ONLY.has(reason)) return { ...label, status: 'skipped', reason };
    if (reason && !(allowNoGit && NO_GIT.test(reason))) return { ...label, status: 'refused', reason: NO_GIT.test(reason) ? `${reason}; pass --allow-no-git to regrade anyway` : reason };
    return { ...label, status: 'ready', task, result, noGit: Boolean(reason) };
  });
  const refused = cells.filter((c) => c.status === 'refused');
  if (refused.length) return { refused, cells };
  const record = graderRecord(grader);
  for (const c of cells.filter((x) => x.status === 'ready')) {
    const after = evaluate(c.dir, c.task, { grader });
    const old = { grader: runConfig.grader ?? 'unrecorded', graderHash: graderHash({ checks: c.result.checks, hidden: runConfig.taskInputHashes?.[c.taskId]?.hidden, grader: runConfig.grader }), checks: c.result.checks };
    const fresh = { grader: record, graderHash: graderHash({ checks: c.task.checks, hidden: hashDir(c.task.hiddenDir), grader: record }) };
    const entry = { at: now(), old, new: fresh, ...(c.noGit ? { snapshotOmits: ['.git'] } : {}) };
    writeAtomic(path.join(c.dir, 'result.json'), `${JSON.stringify({ ...withChecks(c.result, after), regrades: [...(c.result.regrades || []), entry] }, null, 2)}\n`);
    Object.assign(c, { status: 'regraded', before: c.result.checks, after, oldHash: old.graderHash, newHash: fresh.graderHash });
  }
  return { refused, cells };
}

/** `bench regrade <run> --grader workspace|container [--grader-image IMAGE] [--extra-tasks DIR,DIR] [--bench-dir DIR] [--allow-no-git]`. Exit 2 on a bad call or a refusal. */
function cmdRegrade(opts) {
  const fail = (msg) => { console.error(`regrade: ${msg}`); process.exitCode = 2; };
  const runDir = opts._[0] ? path.resolve(String(opts._[0])) : null;
  if (!runDir || !fs.existsSync(path.join(runDir, 'run-config.json'))) return fail(`expected: regrade <run dir> --grader workspace|container (no run-config.json in ${runDir ?? 'the run dir'})`);
  let grader;
  try { grader = graderOf({ grader: opts.grader ?? 'workspace', 'grader-image': opts['grader-image'] }); } catch (e) { return fail(e.message); }
  const list = (v) => (v && v !== true ? String(v).split(',').filter(Boolean).map((d) => path.resolve(d)) : undefined);
  const out = regradeAll({ runDir, grader, benchDir: opts['bench-dir'] && opts['bench-dir'] !== true ? path.resolve(opts['bench-dir']) : undefined, extraDirs: list(opts['extra-tasks']), allowNoGit: Boolean(opts['allow-no-git']) });
  if (out.refused.length) {
    for (const c of out.refused) console.error(`${c.armId}/${c.taskId}/${c.replicate}: refused (${c.reason})`);
    return fail(`${out.refused.length} cell(s) refused; nothing was written`);
  }
  const tally = (checks) => (checks ? `${checks.filter((c) => c.passed).length}/${checks.length}` : '-');
  for (const c of out.cells) {
    const tail = c.status === 'regraded' ? `; checks ${tally(c.before)} -> ${tally(c.after)}; grader ${c.oldHash} -> ${c.newHash}` : ` (${c.reason})`;
    console.log(`${c.armId}/${c.taskId}/${c.replicate}: ${c.status}${tail}`);
  }
}

module.exports = { regradeAll, cmdRegrade, graderHash, graderRecord };
