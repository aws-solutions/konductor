// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/ops/workspace/refs-study-lib.sh (B-017): helpers of studies R and T, sourced after bench/ops/lib.sh. Tested here:
// queue_running, queue_state, runner_why and quiet_why with HOST_CHECK=0 (the host-load branch reads /proc/loadavg and pgrep).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const OPS = path.join(__dirname, '..', '..', 'ops');
const LIB = path.join(OPS, 'workspace', 'refs-study-lib.sh');

function bash(body, env = {}) {
  const r = spawnSync('bash', ['-c', `. '${OPS}/lib.sh'; . '${LIB}'; ${body}`], { encoding: 'utf8', env: { ...process.env, ...env } });
  return { ...r, out: r.stdout.trim() };
}

/** Holds flock on `file` in a child until the returned function is called. */
async function holdLock(file) {
  const p = spawn('flock', ['-x', file, 'sleep', '60'], { stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    if (spawnSync('flock', ['-n', file, 'true']).status !== 0) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return () => p.kill();
}

function queueDir() {
  const d = mkScratch('refsstudy-');
  return { d, env: { QUEUE_LOCK: path.join(d, 'queue.lock'), REST_LOCK: path.join(d, 'rest.lock'), QDIR: path.join(d, 'q') } };
}

test('queue_state: notstarted with no summary, stopped for any other last line, finished only with a done line and v5q.done', () => {
  const { d, env } = queueDir();
  fs.mkdirSync(env.QDIR);
  assert.equal(bash('queue_state', env).out, 'notstarted');
  fs.writeFileSync(path.join(env.QDIR, 'summary.txt'), 'step 1 ok\nstep 2 failed\n');
  assert.equal(bash('queue_state', env).out, 'stopped');
  fs.writeFileSync(path.join(env.QDIR, 'summary.txt'), 'step 1 ok\nqueue: all 8 steps done\n');
  assert.equal(bash('queue_state', env).out, 'stopped', 'a done line without v5q.done is not finished');
  fs.writeFileSync(path.join(env.QDIR, 'v5q.done'), '');
  assert.equal(bash('queue_state', env).out, 'finished');
  assert.ok(fs.existsSync(d));
});

test('queue_running and queue_state: a held queue lock or study lock reads as running', async () => {
  const { env } = queueDir();
  fs.writeFileSync(env.QUEUE_LOCK, '');
  fs.writeFileSync(env.REST_LOCK, '');
  assert.equal(bash('queue_running && echo yes || echo no', env).out, 'no');
  const release = await holdLock(env.REST_LOCK);
  try {
    assert.equal(bash('queue_running && echo yes || echo no', env).out, 'yes');
    assert.equal(bash('queue_state', env).out, 'running');
  } finally { release(); }
});

test('runner_why: names a missing --no-telemetry install; empty when sandbox.js has it (GIT_CHECK=0)', () => {
  const r = mkScratch('refsstudy-r-');
  fs.mkdirSync(path.join(r, 'bench', 'runner', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(r, 'bench', 'runner', 'lib', 'sandbox.js'), 'install(args)\n');
  assert.match(bash('runner_why', { R: r, GIT_CHECK: '0' }).out, /does not install konductor with --no-telemetry/);
  fs.writeFileSync(path.join(r, 'bench', 'runner', 'lib', 'sandbox.js'), "args.push('--no-telemetry')\n");
  assert.equal(bash('runner_why', { R: r, GIT_CHECK: '0' }).out, '');
});

test('runner_why with GIT_CHECK on: a checkout without the fix commits is named, even before the telemetry check', () => {
  const r = mkScratch('refsstudy-r-');
  const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: r, encoding: 'utf8' });
  assert.equal(g('init', '-q').status, 0);
  fs.writeFileSync(path.join(r, 'a'), 'a');
  g('add', 'a');
  assert.equal(g('commit', '-q', '-m', 'a').status, 0);
  const out = bash('runner_why', { R: r, GIT_CHECK: '1', D314_FIX: '0'.repeat(40), D315_FIX: '1'.repeat(40) }).out;
  assert.match(out, /does not hold the runner fix 0{40} \(D-314, D-315\)/);
});

test('quiet_why: names a held heavy lock, and is empty on a free lock with HOST_CHECK=0', async () => {
  const d = mkScratch('refsstudy-q-');
  const heavy = path.join(d, 'heavy.lock');
  fs.writeFileSync(heavy, '');
  const env = { HEAVY_LOCK: heavy, HOST_CHECK: '0' };
  assert.equal(bash('quiet_why', env).out, '');
  const release = await holdLock(heavy);
  try {
    assert.match(bash('quiet_why', env).out, /the heavy lock .* is held/);
  } finally { release(); }
});
