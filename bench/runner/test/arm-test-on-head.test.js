// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/ops/workspace/run-arm-test-on-head.sh (B-017: every script that stays has a test). It moves a detached worktree to the
// origin head of feat/bench-pilot-nk and runs the arm test on it. The test gives it a throw-away origin and clone, and a fake
// arm-signed-release-test-v2.sh that prints what it was given, so no model, plant or network is used.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const SCRIPT = path.join(__dirname, '..', '..', 'ops', 'workspace', 'run-arm-test-on-head.sh');
const BRANCH = 'feat/bench-pilot-nk';

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A workspace with the script beside a fake arm test, an origin with one commit on BRANCH, and its clone at worktrees/konductor-plant. */
function makeWorkspace() {
  const ws = mkScratch('armhead-');
  const origin = path.join(ws, 'origin');
  const clone = path.join(ws, 'worktrees', 'konductor-plant');
  fs.mkdirSync(origin);
  git(origin, 'init', '-q', '-b', BRANCH);
  fs.writeFileSync(path.join(origin, 'f.txt'), 'one\n');
  git(origin, 'add', 'f.txt');
  git(origin, 'commit', '-q', '-m', 'one');
  fs.mkdirSync(path.dirname(clone), { recursive: true });
  git(ws, 'clone', '-q', origin, clone);
  const bin = path.join(ws, 'bin');
  fs.mkdirSync(bin);
  fs.copyFileSync(SCRIPT, path.join(bin, 'run-arm-test-on-head.sh'));
  fs.writeFileSync(path.join(bin, 'arm-signed-release-test-v2.sh'), '#!/usr/bin/env bash\necho "FAKE-ARM-TEST checkout=$PLANT_CHECKOUT args=$*"\n');
  return { ws, origin, clone, run: (args = [], env = {}) => spawnSync('bash', [path.join(bin, 'run-arm-test-on-head.sh'), ...args], { encoding: 'utf8', env: { ...process.env, KONDUCTOR_WS: ws, ...env } }) };
}

test('refuses to start without KONDUCTOR_WS', () => {
  const { run } = makeWorkspace();
  const r = run([], { KONDUCTOR_WS: '' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /set KONDUCTOR_WS to the owner workspace/);
});

test('first run adds a detached worktree at the origin head and passes it to the arm test with the arguments', () => {
  const w = makeWorkspace();
  const head = git(w.origin, 'rev-parse', 'HEAD');
  const r = w.run(['--plan']);
  assert.equal(r.status, 0, r.stderr);
  const wt = path.join(w.clone, '.worktrees', 'arm-test');
  assert.match(r.stdout, new RegExp(`arm test on ${BRANCH} head ${head} `));
  assert.match(r.stdout, new RegExp(`FAKE-ARM-TEST checkout=${wt} args=--plan`));
  assert.equal(git(wt, 'rev-parse', 'HEAD'), head);
});

test('a later run moves the same worktree to the new origin head', () => {
  const w = makeWorkspace();
  assert.equal(w.run().status, 0);
  fs.writeFileSync(path.join(w.origin, 'f.txt'), 'two\n');
  git(w.origin, 'commit', '-q', '-am', 'two');
  const head = git(w.origin, 'rev-parse', 'HEAD');
  const r = w.run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(git(path.join(w.clone, '.worktrees', 'arm-test'), 'rev-parse', 'HEAD'), head);
});

test('stops with exit 2 when the worktree has uncommitted changes, and leaves them alone', () => {
  const w = makeWorkspace();
  assert.equal(w.run().status, 0);
  const wt = path.join(w.clone, '.worktrees', 'arm-test');
  fs.writeFileSync(path.join(wt, 'f.txt'), 'dirty\n');
  const r = w.run();
  assert.equal(r.status, 2);
  assert.match(r.stdout, /STOP: .* has changes/);
  assert.equal(fs.readFileSync(path.join(wt, 'f.txt'), 'utf8'), 'dirty\n');
});
