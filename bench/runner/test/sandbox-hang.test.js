// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-314: a run must end even when something inside the sandbox never exits. The real sandbox
// (`unshare --fork`) ignores SIGTERM and SIGINT in its parent and passes that to every child, so these
// tests use a fake sandbox that does the same: `trap "" TERM INT`, then the command in a child shell.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmp, waitFor, timeoutEndsTheGroup, NO_GROUP_KILL } = require('./helpers.js');
const { evalCheck } = require('../lib/check-matcher.js');
const { spawnWithTimeout } = require('../lib/run-one.js');
const procs = require('../lib/procs.js');

const fakeSandbox = (file, args) => ({ file: 'sh', args: ['-c', 'trap "" TERM INT; "$@"; exit $?', 'fake-unshare', file, ...args] });
// A process with a unique marker in its command line, so the test can look for it after the run.
const holder = (marker) => `${JSON.stringify(process.execPath)} -e "setInterval(() => {}, 1000)" ${marker}`;
const left = (marker) => spawnSync('pgrep', ['-f', marker], { encoding: 'utf8' }).stdout.trim();
const reap = (marker) => spawnSync('pkill', ['-KILL', '-f', marker]);
const markerOf = (name) => `bench-d314-${name}-${process.pid}-${Date.now()}`;

test('a cmd check that never ends inside a sandbox that ignores SIGTERM is killed, with nothing left behind', { timeout: 30000, skip: !timeoutEndsTheGroup() && NO_GROUP_KILL }, () => {
  const root = tmp();
  const marker = markerOf('check');
  try {
    const started = Date.now();
    const r = evalCheck(root, { type: 'cmd', cmd: `${holder(marker)} & sleep 300` }, {
      wrapCmd: (cmd) => fakeSandbox('sh', ['-c', cmd]), cmdTimeoutMs: 1000, env: { PATH: process.env.PATH },
    });
    assert.ok(Date.now() - started < 15000, `check took ${Date.now() - started} ms`);
    assert.equal(r.passed, false);
    assert.equal(left(marker), '', 'a process from the check is still running');
  } finally {
    reap(marker);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a cmd check that ends in time still passes', () => {
  const root = tmp();
  try {
    const r = evalCheck(root, { type: 'cmd', cmd: 'test 1 -eq 1' }, { wrapCmd: (cmd) => fakeSandbox('sh', ['-c', cmd]), env: { PATH: process.env.PATH } });
    assert.equal(r.passed, true, r.detail);
    assert.equal(r.detail, 'exit 0, expected 0');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const runAgent = (root, script, timeoutMs) => {
  const w = fakeSandbox('sh', ['-c', script]);
  return spawnWithTimeout(w.file, w.args, { cwd: root, env: { PATH: process.env.PATH }, timeoutMs, stdoutPath: path.join(root, 'o'), stderrPath: path.join(root, 'e') });
};

test('an agent that exits and leaves a background child holding the sandbox ends the run at once, with nothing left', { timeout: 30000 }, async () => {
  const root = tmp();
  const marker = markerOf('agent-bg');
  try {
    const started = Date.now();
    const r = await runAgent(root, `${holder(marker)} & sleep 0.3; exit 0`, 20000);
    assert.ok(Date.now() - started < 10000, `run took ${Date.now() - started} ms`);
    assert.equal(r.timedOut, false);
    await waitFor(() => left(marker) === '', 3000);
    assert.deepEqual(procs.liveGroups(), []);
  } finally {
    reap(marker);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an agent that pkills itself (pkill -f matching its own command) ends the run as killed, with nothing left', { timeout: 30000 }, async () => {
  const root = tmp();
  const marker = markerOf('agent-self');
  try {
    const started = Date.now();
    // The agent starts a background "node --test" stand-in, then kills everything with the marker, itself included.
    const r = await runAgent(root, `${holder(marker)} & sleep 0.3; pkill -KILL -f ${marker}; sleep 300 # ${marker}`, 20000);
    assert.ok(Date.now() - started < 10000, `run took ${Date.now() - started} ms`);
    assert.equal(r.timedOut, false);
    assert.notEqual(r.exitCode, 0);
    await waitFor(() => left(marker) === '', 3000);
    assert.deepEqual(procs.liveGroups(), []);
  } finally {
    reap(marker);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an agent whose sandbox ignores SIGTERM and never exits is ended by the run timeout, with nothing left', { timeout: 30000 }, async () => {
  const root = tmp();
  const marker = markerOf('agent-hang');
  try {
    const started = Date.now();
    const r = await runAgent(root, `${holder(marker)} & sleep 300`, 500);
    assert.ok(Date.now() - started < 10000, `run took ${Date.now() - started} ms`);
    assert.equal(r.timedOut, true);
    await waitFor(() => left(marker) === '', 3000);
    assert.deepEqual(procs.liveGroups(), []);
  } finally {
    reap(marker);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
