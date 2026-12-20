// SPDX-License-Identifier: Apache-2.0
'use strict';

// Re-evaluates a task's current checks against the workspace snapshot a run saved, so a
// corrected check can be applied to old runs without re-running the agent. Only the check
// fields of result.json change; the first-ever check results stay under `checksOriginal`.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runChecks } = require('./checks.js');
const { aggregateHidden, aggregateRegression, aggregateGroup } = require('./check-matcher.js');
const { completedWithoutHelp } = require('./autonomy.js');
const { buildCheckEnv } = require('./env.js');
const { loadTasks, BENCH_DIR } = require('./tasks.js');
const real = require('./real.js');
const { makeIsolation, workingMode } = require('./isolate.js');
const { loadRun } = require('./load-run.js');
const { archivedWorkspace } = require('./archive.js');
const { interpreterVersions, versionMatches } = require('./toolchain.js');

const checksRevision = (task) => crypto.createHash('sha256').update(JSON.stringify(task.checks)).digest('hex').slice(0, 12);

/**
 * Why `dir` cannot be rechecked for `task`, or null. A fixture with a `dotgit/` dir runs as a git repository, and the
 * run's snapshot leaves `.git` out (run-one.js), so checks that read the history would score the run 0.
 */
function skipReason(result, dir, task) {
  if (result.status === 'budget_skipped') return 'budget-skipped run';
  if (result.infraError) return 'infrastructure error';
  if (!result.checks?.length && !result.checksOriginal?.length) return 'run has no checks';
  if (!fs.existsSync(path.join(dir, 'workspace'))) {
    return archivedWorkspace(dir) ? `workspace is archived (run: node bench/runner/bench.js archive --restore ${dir})` : 'no workspace snapshot';
  }
  if (task.fixtureDir && fs.existsSync(path.join(task.fixtureDir, 'dotgit')) && !fs.existsSync(path.join(dir, 'workspace', '.git'))) {
    return 'the fixture is a git repository and the snapshot has no .git, so checks that read its history cannot run';
  }
  return null;
}

// Runs in a throwaway copy: a check command that writes files must not alter the snapshot. `grader` is grader.js's
// container grader (bench regrade), or null for the workspace grader.
function evaluate(dir, task, { grader = null } = {}) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'recheck-'));
  try {
    const work = path.join(scratch, 'work');
    fs.cpSync(path.join(dir, 'workspace'), work, { recursive: true });
    const { env } = buildCheckEnv(process.env, { home: path.join(scratch, 'home'), tmpdir: path.join(scratch, 'tmp'), konductor: false });
    fs.mkdirSync(env.TMPDIR, { recursive: true });
    const opts = { pristineDir: task.fixtureDir, env, hiddenDir: task.hiddenDir, scratchDir: path.join(scratch, 'check-scratch'), grader };
    if (task.real) {
      // Same conditions as a run: no network and the host copies of the project hidden, when the OS isolation works here.
      opts.real = real.testSpec(task);
      const mode = workingMode();
      if (mode) {
        const iso = makeIsolation({ mode, scratchRoot: scratch, hide: real.hidePaths(task), offline: true });
        opts.wrapCmd = (cmd) => iso.wrap('sh', ['-c', cmd]);
      }
    }
    return runChecks(work, task.checks, opts);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function writeAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/**
 * dir: a run directory holding result.json and workspace/. Returns
 * {status: 'rechecked'|'unchanged'|'skipped', reason?, before, after}.
 */
function recheckRun({ dir, task, dryRun = false, now = () => new Date().toISOString() }) {
  if (!task) throw new Error(`no task definition for ${dir}`);
  const file = path.join(dir, 'result.json');
  const result = JSON.parse(fs.readFileSync(file, 'utf8'));
  const reason = skipReason(result, dir, task);
  if (reason) return { status: 'skipped', reason, before: result.checks || [], after: null };
  const revision = checksRevision(task);
  const original = result.checksOriginal ?? result.checks;
  if (result.checksRevision === revision) return { status: 'unchanged', before: original, after: result.checks };

  const after = evaluate(dir, task);
  if (!dryRun) writeAtomic(file, JSON.stringify({ ...withChecks(result, after), checksOriginal: original, checksRevision: revision, checksRecheckedAt: now() }, null, 2) + '\n');
  return { status: 'rechecked', before: original, after };
}

/** `result` with the check results `after` and the totals built from them (hidden, autonomy and regression tests). */
function withChecks(result, after) {
  const next = { ...result, checks: after, checksAllPassed: after.length > 0 && after.every((c) => c.passed) };
  const hidden = aggregateHidden(after);
  if (hidden || 'hiddenTests' in result) next.hiddenTests = hidden;
  if ('intendedTests' in result || 'invariantTests' in result) {
    next.intendedTests = aggregateGroup(after, 'intended');
    next.invariantTests = aggregateGroup(after, 'invariant');
    next.completedWithoutHelp = result.autonomous === null || result.autonomous === undefined ? result.completedWithoutHelp ?? null : completedWithoutHelp({ autonomous: result.autonomous, intendedTests: next.intendedTests, invariantTests: next.invariantTests });
  }
  const regression = aggregateRegression(after);
  if (regression || 'regressionTests' in result) next.regressionTests = regression;
  return next;
}

const majorMinor = (v) => String(v).replace(/^[^\d]*/, '').split(/[^\d]+/).filter(Boolean).slice(0, 2).join('.');

/**
 * [{ tool, run, here }] for each interpreter the run's env.json recorded whose major.minor differs from `here` (this
 * shell's, from toolchain.interpreterVersions), or [] when the run has no env.json. A different Python can fail tests
 * the run passed (DEBT D-291).
 */
function interpreterDrift(runDir, here = interpreterVersions()) {
  let recorded;
  try { recorded = JSON.parse(fs.readFileSync(path.join(runDir, 'env.json'), 'utf8')).interpreters; } catch { return []; }
  return Object.entries(recorded || {})
    .filter(([tool, v]) => v && majorMinor(v) && !versionMatches(majorMinor(v), here[tool]))
    .map(([tool, v]) => ({ tool, run: v, here: here[tool] ?? null }));
}

const describeDrift = (drift) => drift.map((d) => `${d.tool}: run had ${d.run}, this shell has ${d.here ?? 'none'}`).join('; ');

/**
 * Rechecks every run in `runDir`. `envDrift` is interpreterDrift's answer; with `strictEnv` a non-empty one skips
 * every run, so no result is scored on a different interpreter.
 */
function recheckAll({ runDir, benchDir = BENCH_DIR, extraDirs = [], dryRun = false, now, strictEnv = false, envDrift = [] }) {
  const run = loadRun(runDir);
  const tasks = loadTasks(benchDir, { extraDirs });
  const blocked = strictEnv && envDrift.length ? `interpreter differs from the run (${describeDrift(envDrift)}); --strict-env` : null;
  return run.runs.map((r) => ({
    armId: r.armId, taskId: r.taskId, replicate: r.replicate,
    ...(blocked ? { status: 'skipped', reason: blocked, before: [], after: null } : recheckRun({ dir: r.dir, task: tasks.get(r.taskId), dryRun, now })),
  }));
}

module.exports = { recheckRun, recheckAll, checksRevision, interpreterDrift, describeDrift, skipReason, evaluate, withChecks, writeAtomic };
