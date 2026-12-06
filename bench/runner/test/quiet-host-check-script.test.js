// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/ops/workspace/quiet-host-check.sh (D-95, D-412): the owner's free quiet-host check. It runs quiet-host.sh from
// QH_CHECKOUT: print (stops on a missing input), build, then start and login only when no container exists, then check.
// Free: a stub quiet-host.sh that logs its subcommand and a stub docker.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const SCRIPT = path.join(__dirname, '..', '..', 'ops', 'workspace', 'quiet-host-check.sh');

/** A stub checkout whose quiet-host.sh logs each call, a stub docker, and the env pointing the script at both. */
function setup(t, { container = false, printFails = false } = {}) {
  const d = mkScratch('qh-check-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const qh = path.join(d, 'checkout', 'bench', 'ops', 'quiet-host');
  fs.mkdirSync(qh, { recursive: true });
  const log = path.join(d, 'calls.log');
  fs.writeFileSync(path.join(qh, 'quiet-host.sh'), `echo "qh $* KIRO=$QH_KIRO R=$QH_R" >> '${log}'\n${printFails ? '[ "$1" = print ] && exit 1\n' : ''}exit 0\n`);
  const docker = path.join(d, 'docker');
  fs.writeFileSync(docker, `#!/bin/sh\necho "docker $*" >> '${log}'\n[ "$1 $2" = "container inspect" ] && exit ${container ? 0 : 1}\nexit 0\n`, { mode: 0o755 });
  const env = { PATH: process.env.PATH, HOME: d, KONDUCTOR_WS: path.join(d, 'ws'), QH_CHECKOUT: path.join(d, 'checkout'), QH_DOCKER: docker };
  const run = (...args) => spawnSync('bash', [SCRIPT, ...args], { env, encoding: 'utf8' });
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  return { run, calls, d };
}

test('--plan runs only quiet-host.sh print, with the pinned kiro-cli and the r2 wave dir by default', (t) => {
  const s = setup(t);
  const r = s.run('--plan');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(s.calls(), ['qh print KIRO=/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli R=/var/tmp/plant-counted-r2']);
});

test('no container: print, build, start, login, check, in that order', (t) => {
  const s = setup(t);
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(s.calls().map((l) => l.split(' KIRO=')[0]), ['qh print', 'qh build', 'docker container inspect konductor-quiet', 'qh start', 'qh login', 'qh check']);
});

test('a container already there: no start and no login, docker start, then check', (t) => {
  const s = setup(t, { container: true });
  const r = s.run();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(s.calls().map((l) => l.split(' KIRO=')[0]), ['qh print', 'qh build', 'docker container inspect konductor-quiet', 'docker start konductor-quiet', 'qh check']);
  assert.match(r.stdout, /container konductor-quiet exists: skipping start and login/);
});

test('a failed print stops before any docker command; a bad argument is a usage error (64)', (t) => {
  const s = setup(t, { printFails: true });
  assert.notEqual(s.run().status, 0);
  assert.deepEqual(s.calls().map((l) => l.split(' KIRO=')[0]), ['qh print']);
  const u = s.run('--go');
  assert.equal(u.status, 64);
  assert.match(u.stderr, /usage: .* \[--plan\]/);
});
