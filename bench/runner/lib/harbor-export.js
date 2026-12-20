// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench tasks export --format harbor` (12-18, Harbor gap 1): writes a task as a Harbor task directory (Harbor 0.28.0,
// task schema 1.4) so a Harbor run can use our tasks:
//   instruction.md          the task prompt
//   task.toml               a separate verifier (it never runs in the agent's container), /app saved as the artifact it reads,
//                           the agent as the image's non-root user "node", the agent timeout of the task
//   environment/            Dockerfile plus app/, the task's fixture, copied to /app
//   tests/                  Dockerfile of the grading image, overlay/ (the hidden dir with its shared helpers, as the
//                           `tests` check lays it), and test.sh: it grades a copy of /app with every `tests` check and
//                           writes 1 or 0 to /logs/verifier/reward.txt
//   solution/               solve.sh and files/, the reference solution overlay (when the task has one)
//   tests/konductor-task.json  the task file itself, so `bench tasks import` (harbor-import.js) brings the task back whole
// Only tasks with a fixture and a hidden `tests` check export: real-repository tasks need a fetch, and the other checks
// (contains, cmd, rubric) have no Harbor reward yet.
// shortcut: reward is all-or-nothing over the `tests` checks; the per-check counts stay in /logs/verifier/tests.log.

const fs = require('node:fs');
const path = require('node:path');
const { shq } = require('./isolate.js');
const { addSharedHelpers } = require('./hidden-lib.js');

// The pinned Harbor of the bench host; BENCH_HARBOR names another.
const HARBOR_BIN = process.env.BENCH_HARBOR || '/var/tmp/konductor-bench-tools/harbor-0.28.0/bin/harbor';
// The Node image of bench/clients/container. It has no digest here, so `harbor lint` reports unpinned-image until
// --image names one (IMAGE@sha256:...).
const DEFAULT_IMAGE = 'node:22.12.0-bookworm-slim';
const VERIFIER_TIMEOUT_SEC = 600;
// Where an export keeps the parts the import reads back (harbor-import.js), relative to the task directory.
const LAYOUT = Object.freeze({ idKey: 'konductor_task_id', taskFile: 'tests/konductor-task.json', app: 'environment/app', overlay: 'tests/overlay', solution: 'solution/files' });

/** The loaded tasks (a Map or a list) that can export: a fixture, a hidden dir and at least one `tests` check, not real. */
function harborTasks(tasks) {
  return [...tasks.values()].filter((t) => exportProblem(t) === null);
}

/** Why `task` cannot export, or null. */
function exportProblem(task) {
  if (task.real !== undefined) return 'is a real-repository task (its tree needs a fetch)';
  if (!task.fixtureDir || !task.hiddenDir || !(task.checks || []).some((c) => c.type === 'tests' && !c.manifest)) return 'has no hidden tests check';
  return null;
}

function taskToml(task) {
  return `schema_version = "1.4"
artifacts = ["/app"]

[metadata]
${LAYOUT.idKey} = ${JSON.stringify(task.id)}

[verifier]
timeout_sec = ${VERIFIER_TIMEOUT_SEC.toFixed(1)}
environment_mode = "separate"
network_mode = "no-network"

[agent]
timeout_sec = ${Number(task.timeoutSec || 1200).toFixed(1)}
user = "node"

[environment]
build_timeout_sec = 600.0
os = "linux"
`;
}

function testSh(task) {
  const checks = task.checks.filter((c) => c.type === 'tests' && !c.manifest);
  const runs = checks.map((c) => `check ${shq(c.cmd)} ${Math.max(1, Number.isInteger(c.min) ? c.min : 0)}`).join('\n');
  return `#!/bin/bash
# Grades a copy of the agent's /app with the hidden tests of konductor task ${task.id}. Each check passes when its
# command exits 0 and at least MIN tests passed; the reward is 1 when every check passes, else 0.
# HARBOR_APP, HARBOR_TESTS and HARBOR_LOGS move the three paths for a run outside Harbor.
set -u
APP="\${HARBOR_APP:-/app}"
TESTS="\${HARBOR_TESTS:-/tests}"
LOGS="\${HARBOR_LOGS:-/logs/verifier}"
mkdir -p "$LOGS"
reward=1
check() {
  local work out status pass
  work="$(mktemp -d)"
  cp -a "$APP/." "$work/"
  for name in $(ls -A "$TESTS/overlay"); do rm -rf "\${work:?}/$name"; done
  cp -a "$TESTS/overlay/." "$work/"
  out="$(cd "$work" && sh -c "$1" 2>&1)"
  status=$?
  rm -rf "$work"
  # The summary line of node --test: "# pass N" (tap reporter) or "ℹ pass N" (spec reporter).
  pass="$(printf '%s\\n' "$out" | sed -En 's/^(#|ℹ) pass ([0-9]+)$/\\2/p' | tail -n 1)"
  printf '== %s: exit %s, %s passed (need %s)\\n%s\\n' "$1" "$status" "\${pass:-0}" "$2" "$out" >> "$LOGS/tests.log"
  if [ "$status" -ne 0 ] || [ "\${pass:-0}" -lt "$2" ]; then reward=0; fi
}
${runs}
echo "$reward" > "$LOGS/reward.txt"
`;
}

function copyInto(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
}

function writeExec(file, text) {
  fs.writeFileSync(file, text);
  fs.chmodSync(file, 0o755);
}

/**
 * Writes `task` as the Harbor task directory <outDir>/<id> and returns its path. `image` is the base image of both
 * containers. Throws when the task cannot export (exportProblem) or the directory exists.
 */
function exportHarborTask(task, outDir, { image = DEFAULT_IMAGE } = {}) {
  const problem = exportProblem(task);
  if (problem) throw new Error(`task ${task.id} ${problem}`);
  const dir = path.join(outDir, task.id);
  if (fs.existsSync(dir)) throw new Error(`${dir} exists; export into an empty directory`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'instruction.md'), `${task.prompt}\n`);
  fs.writeFileSync(path.join(dir, 'task.toml'), taskToml(task));

  const env = path.join(dir, 'environment');
  copyInto(task.fixtureDir, path.join(dir, LAYOUT.app));
  fs.writeFileSync(path.join(env, 'Dockerfile'), `FROM ${image}\nWORKDIR /app\nCOPY --chown=node:node app/ /app/\nUSER node\n`);

  const tests = path.join(dir, 'tests');
  const overlay = path.join(dir, LAYOUT.overlay);
  copyInto(task.hiddenDir, overlay);
  addSharedHelpers(task.hiddenDir, overlay, undefined, { pristineDir: task.fixtureDir });
  fs.writeFileSync(path.join(tests, 'Dockerfile'), `FROM ${image}\nWORKDIR /app\nCOPY . /tests/\n`);
  writeExec(path.join(tests, 'test.sh'), testSh(task));
  if (task.taskFile) fs.copyFileSync(task.taskFile, path.join(dir, LAYOUT.taskFile));

  const solution = path.join(task.hiddenDir, '..', '..', 'solutions', task.id);
  if (fs.existsSync(solution)) {
    copyInto(solution, path.join(dir, LAYOUT.solution));
    writeExec(path.join(dir, 'solution', 'solve.sh'), '#!/bin/bash\n# The reference solution of this task: its files laid over /app.\nset -e\ncp -a /solution/files/. /app/\n');
  }
  return dir;
}

/** `bench tasks export`: --format harbor --out DIR [--tasks id,id] [--image REF] [--bench-dir DIR]. Exit 2 on a bad call. */
function cmdTasks(opts) {
  const fail = (msg) => { console.error(`tasks: ${msg}`); process.exitCode = 2; };
  if (opts._[0] === 'import') return require('./harbor-import.js').cmdImport(opts);
  if (opts._[0] !== 'export') return fail('expected: tasks export --format harbor --out DIR [--tasks id,id] [--image REF], or tasks import --format harbor DIR [--out DIR]');
  if (opts.format !== 'harbor') return fail('only --format harbor is supported');
  if (!opts.out || opts.out === true) return fail('--out DIR is required');
  const { loadTasks } = require('./tasks.js');
  const all = loadTasks(opts['bench-dir'] ? path.resolve(opts['bench-dir']) : undefined);
  const ids = opts.tasks && opts.tasks !== true ? String(opts.tasks).split(',').filter(Boolean) : harborTasks(all).map((t) => t.id);
  for (const id of ids) {
    if (!all.has(id)) return fail(`no task ${id}`);
    const problem = exportProblem(all.get(id));
    if (problem) return fail(`task ${id} ${problem}`);
  }
  const image = opts.image && opts.image !== true ? String(opts.image) : DEFAULT_IMAGE;
  try {
    for (const id of ids) console.log(exportHarborTask(all.get(id), path.resolve(opts.out), { image }));
  } catch (e) {
    return fail(e.message);
  }
}

module.exports = { harborTasks, exportProblem, exportHarborTask, cmdTasks, HARBOR_BIN, DEFAULT_IMAGE, LAYOUT };
