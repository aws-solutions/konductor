// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench tasks export --format harbor` (12-18, the Harbor gap list): a task with hidden `tests` checks becomes a Harbor task
// directory. The grader test.sh is run here on the host against the untouched fixture (reward 0) and the reference solution
// (reward 1), and the pinned Harbor's static `harbor lint` checks the layout when that binary is present. No network.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { harborTasks, exportHarborTask, HARBOR_BIN, DEFAULT_IMAGE } = require('../lib/harbor-export.js');
const { loadTasks } = require('../lib/tasks.js');

const BENCH_JS = path.join(__dirname, '..', 'bench.js');
const ID = 'hard-quota-service';
const PINNED = `${DEFAULT_IMAGE}@sha256:${'0'.repeat(64)}`;

let tasks;
const allTasks = () => (tasks ??= loadTasks());

test('the export set is every non-real task with a hidden tests check, and no real task', () => {
  const ids = harborTasks(allTasks()).map((t) => t.id);
  assert.ok(ids.includes(ID) && ids.includes('autonomy-format-bytes'), ids.join(','));
  for (const id of ids) {
    const t = allTasks().get(id);
    assert.equal(t.real, undefined, id);
    assert.ok(t.hiddenDir && t.checks.some((c) => c.type === 'tests'), id);
  }
});

test('one task becomes instruction.md, task.toml, environment/, tests/test.sh and solution/', () => {
  const out = mkScratch('harbor-export-');
  const dir = exportHarborTask(allTasks().get(ID), out);
  assert.equal(dir, path.join(out, ID));
  assert.equal(fs.readFileSync(path.join(dir, 'instruction.md'), 'utf8'), `${allTasks().get(ID).prompt}\n`);
  const toml = fs.readFileSync(path.join(dir, 'task.toml'), 'utf8');
  assert.match(toml, /^schema_version = "1\.4"$/m);
  assert.match(toml, /^environment_mode = "separate"$/m);
  assert.match(toml, /^artifacts = \["\/app"\]$/m);
  assert.match(toml, /^user = "node"$/m);
  assert.match(fs.readFileSync(path.join(dir, 'environment', 'Dockerfile'), 'utf8'), new RegExp(`^FROM ${DEFAULT_IMAGE}$`, 'm'));
  assert.ok(fs.existsSync(path.join(dir, 'environment', 'app', 'src', 'index.js')));
  assert.ok(fs.existsSync(path.join(dir, 'tests', 'overlay', 'hidden', 'quota.test.js')));
  assert.ok(!fs.existsSync(path.join(dir, 'environment', 'app', 'hidden')), 'the agent image holds no hidden test');
  assert.match(fs.readFileSync(path.join(dir, 'tests', 'test.sh'), 'utf8'), /\/logs\/verifier/);
  assert.ok(fs.statSync(path.join(dir, 'tests', 'test.sh')).mode & 0o100);
  assert.ok(fs.existsSync(path.join(dir, 'solution', 'solve.sh')));
  assert.ok(fs.existsSync(path.join(dir, 'solution', 'files', 'src')));
});

/** Runs the exported tests/test.sh on the host against `app`; returns the reward it wrote. */
function grade(dir, app) {
  const logs = path.join(path.dirname(app), 'logs');
  // Without the parent's NODE_TEST_CONTEXT, so the graded node --test prints its own summary (as check-matcher testEnv does).
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const r = spawnSync('bash', [path.join(dir, 'tests', 'test.sh')], {
    env: { ...env, HARBOR_APP: app, HARBOR_TESTS: path.join(dir, 'tests'), HARBOR_LOGS: logs }, encoding: 'utf8', timeout: 120000,
  });
  assert.equal(r.status, 0, r.stderr);
  return fs.readFileSync(path.join(logs, 'reward.txt'), 'utf8').trim();
}

test('test.sh writes reward 0 for the untouched fixture and 1 for the reference solution, and leaves the app unchanged', () => {
  const out = mkScratch('harbor-grade-');
  const task = allTasks().get(ID);
  const dir = exportHarborTask(task, path.join(out, 'tasks'));
  const before = path.join(out, 'before', 'app');
  fs.cpSync(task.fixtureDir, before, { recursive: true });
  assert.equal(grade(dir, before), '0');
  assert.ok(!fs.existsSync(path.join(before, 'hidden')), 'grading never writes into the app');
  const after = path.join(out, 'after', 'app');
  fs.cpSync(task.fixtureDir, after, { recursive: true });
  fs.cpSync(path.join(dir, 'solution', 'files'), after, { recursive: true });
  assert.equal(grade(dir, after), '1');
});

test('bench tasks export --format harbor writes the named tasks and refuses another format (exit 2)', () => {
  const out = mkScratch('harbor-cli-');
  const ok = spawnSync(process.execPath, [BENCH_JS, 'tasks', 'export', '--format', 'harbor', '--tasks', ID, '--out', out], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(fs.readdirSync(out), [ID]);
  assert.match(ok.stdout, new RegExp(`${ID}`));
  const bad = spawnSync(process.execPath, [BENCH_JS, 'tasks', 'export', '--format', 'zip', '--out', out], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--format harbor/);
  const real = spawnSync(process.execPath, [BENCH_JS, 'tasks', 'export', '--format', 'harbor', '--tasks', '_smoke', '--out', out], { encoding: 'utf8' });
  assert.equal(real.status, 2);
  assert.match(real.stderr, /no hidden tests check/);
});

// Every Harbor lint rule, the ones off by default too (root-agent, unpinned-image), with usage stats off.
const lint = (dir) => spawnSync(HARBOR_BIN, ['lint', dir, '--select', 'ALL', '--json'], { encoding: 'utf8', env: { ...process.env, HARBOR_TELEMETRY: 'off' }, timeout: 120000 });

test('the pinned Harbor lint finds nothing in an export whose image has a digest (skipped without the binary)', { skip: !fs.existsSync(HARBOR_BIN) && `no ${HARBOR_BIN}` }, () => {
  const out = mkScratch('harbor-lint-');
  const dir = exportHarborTask(allTasks().get(ID), out, { image: PINNED });
  const r = lint(dir);
  assert.deepEqual(JSON.parse(r.stdout), [], r.stdout);
  assert.equal(r.status, 0, r.stderr);
});

test('without a digest the only lint finding is unpinned-image (skipped without the binary)', { skip: !fs.existsSync(HARBOR_BIN) && `no ${HARBOR_BIN}` }, () => {
  const dir = exportHarborTask(allTasks().get(ID), mkScratch('harbor-lint-'));
  const r = lint(dir);
  assert.deepEqual([...new Set(JSON.parse(r.stdout).map((f) => f.rule))], ['unpinned-image'], r.stdout);
});
