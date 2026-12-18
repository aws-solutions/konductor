// SPDX-License-Identifier: Apache-2.0
'use strict';

// `run --grader container` (12-18, Harbor gap 3): a task's hidden tests run in a fresh container that sees only the graded
// copy of the workspace, the way Harbor's separate verifier does. A fake docker on PATH stands in for the real one: it records
// its arguments and runs the command in the mounted directory, so no image, daemon or network is needed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, write } = require('./helpers.js');
const { graderOf, containerCmd, GRADERS } = require('../lib/grader.js');
const { evalCheck } = require('../lib/check-matcher.js');
const { loadTasks } = require('../lib/tasks.js');
const { DEFAULT_IMAGE } = require('../lib/harbor-export.js');

const FAKE_DOCKER = `#!/bin/bash
echo "$*" >> "$FAKE_DOCKER_LOG"
case "$1" in
  version) [ -n "$FAKE_DOCKER_DOWN" ] && { echo "Cannot connect to the Docker daemon" >&2; exit 1; }; echo 27.0.0; exit 0 ;;
  image) [ -n "$FAKE_DOCKER_NO_IMAGE" ] && exit 1; exit 0 ;;
  run) shift ;;
  *) exit 2 ;;
esac
dir=
while [ $# -gt 0 ]; do
  case "$1" in
    -v) case "$2" in *:/grade) dir="\${2%:/grade}" ;; esac; shift 2 ;;
    -w|-e|--user|--network|--cap-drop|--security-opt|--pull) shift 2 ;;
    --rm) shift ;;
    *) break ;;
  esac
done
shift
cd "$dir" && exec "$@"
`;

function fakeDocker(root, env = {}) {
  const bin = path.join(root, 'docker');
  write(bin, FAKE_DOCKER);
  fs.chmodSync(bin, 0o755);
  const log = path.join(root, 'docker.log');
  Object.assign(process.env, { FAKE_DOCKER_LOG: log }, env);
  return { bin, log };
}

test.afterEach(() => { delete process.env.FAKE_DOCKER_DOWN; delete process.env.FAKE_DOCKER_NO_IMAGE; });

test('--grader takes workspace (the default, no container) or container, nothing else', () => {
  assert.deepEqual(GRADERS, ['workspace', 'container']);
  assert.equal(graderOf({}), null);
  assert.equal(graderOf({ grader: 'workspace' }), null);
  assert.throws(() => graderOf({ grader: 'vm' }), /--grader takes workspace or container, not vm/);
});

test('--grader container refuses before any run when docker does not answer or the image is not pulled', () => {
  const { bin } = fakeDocker(tmp());
  assert.deepEqual(graderOf({ grader: 'container' }, { docker: bin }), { mode: 'container', docker: bin, image: DEFAULT_IMAGE });
  assert.equal(graderOf({ grader: 'container', 'grader-image': 'node:x' }, { docker: bin }).image, 'node:x');
  process.env.FAKE_DOCKER_NO_IMAGE = '1';
  assert.throws(() => graderOf({ grader: 'container' }, { docker: bin }), new RegExp(`docker pull ${DEFAULT_IMAGE}`));
  process.env.FAKE_DOCKER_DOWN = '1';
  assert.throws(() => graderOf({ grader: 'container' }, { docker: bin }), /needs a working docker.*Cannot connect/s);
});

test('the container sees only the graded copy, as the caller\'s user, with no network, no capabilities and no host env', () => {
  const g = { mode: 'container', docker: '/x/docker', image: 'img:1' };
  const w = containerCmd(g, { dir: '/s/hidden-1', cmd: 'node --test', env: { SECRET: 'v', BENCH_FINAL_TEXT: '/r/final-text.txt' } });
  assert.equal(w.file, '/x/docker');
  const a = w.args.join(' ');
  for (const part of ['run --rm', '--network none', '--cap-drop ALL', '--security-opt no-new-privileges', `--user ${process.getuid()}:${process.getgid()}`, '--pull never', '-v /s/hidden-1:/grade', '-w /grade', '-v /r/final-text.txt:/bench-inputs/final-text.txt:ro', '-e BENCH_FINAL_TEXT=/bench-inputs/final-text.txt']) assert.ok(a.includes(part), `${part} in ${a}`);
  assert.deepEqual(w.args.slice(-4), ['img:1', 'sh', '-c', 'node --test']);
  assert.ok(!a.includes('SECRET'), 'no host variable reaches the container');
});

test('a tests check under the container grader fails the fixture, passes the reference solution, and never touches the workspace', () => {
  const root = tmp();
  const { bin, log } = fakeDocker(root);
  const task = loadTasks().get('hard-quota-service');
  const check = task.checks.find((c) => c.type === 'tests');
  const grader = { mode: 'container', docker: bin, image: 'img:1' };
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const opts = { hiddenDir: task.hiddenDir, pristineDir: task.fixtureDir, scratchDir: path.join(root, 'scratch'), env, grader };
  const before = path.join(root, 'before');
  fs.cpSync(task.fixtureDir, before, { recursive: true });
  const fail = evalCheck(before, check, opts);
  assert.equal(fail.passed, false);
  assert.match(fail.detail, /graded in a fresh img:1 container/);
  const after = path.join(root, 'after');
  fs.cpSync(task.fixtureDir, after, { recursive: true });
  fs.cpSync(path.join(task.hiddenDir, '..', '..', 'solutions', task.id), after, { recursive: true });
  const pass = evalCheck(after, check, opts);
  assert.equal(pass.passed, true, pass.detail);
  assert.match(pass.detail, /^36\/36 hidden tests passed \(graded in a fresh img:1 container\)$/);
  assert.ok(!fs.existsSync(path.join(after, 'hidden')), 'the hidden tests stay out of the workspace');
  const runs = fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('run '));
  assert.equal(runs.length, 2);
  assert.ok(runs.every((l) => l.includes('--network none') && /-v \S+\/hidden-[^:]+:\/grade/.test(l)), runs.join('\n'));
});

// The real docker, opt-in: BENCH_GRADER_IMAGE names a local node image (pinned digest, e.g. node@sha256:...), else skipped.
test('a real container grades the fixture 0 and the solution 36/36 (BENCH_GRADER_IMAGE)', { skip: !process.env.BENCH_GRADER_IMAGE && 'set BENCH_GRADER_IMAGE to a local node image' }, () => {
  const root = tmp();
  const grader = graderOf({ grader: 'container', 'grader-image': process.env.BENCH_GRADER_IMAGE });
  const task = loadTasks().get('hard-quota-service');
  const check = task.checks.find((c) => c.type === 'tests');
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const opts = { hiddenDir: task.hiddenDir, pristineDir: task.fixtureDir, scratchDir: path.join(root, 'scratch'), env, grader };
  assert.equal(evalCheck(task.fixtureDir, check, opts).passed, false);
  const after = path.join(root, 'after');
  fs.cpSync(task.fixtureDir, after, { recursive: true });
  fs.cpSync(path.join(task.hiddenDir, '..', '..', 'solutions', task.id), after, { recursive: true });
  assert.match(evalCheck(after, check, opts).detail, /^36\/36 hidden tests passed \(graded in a fresh /);
});

test('without a grader the tests check runs as before, with no container', () => {
  const root = tmp();
  const { log } = fakeDocker(root);
  const task = loadTasks().get('hard-quota-service');
  const r = evalCheck(task.fixtureDir, task.checks.find((c) => c.type === 'tests'), { hiddenDir: task.hiddenDir, pristineDir: task.fixtureDir, scratchDir: path.join(root, 's') });
  assert.doesNotMatch(r.detail, /container/);
  assert.ok(!fs.existsSync(log));
});
