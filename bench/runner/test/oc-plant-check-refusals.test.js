// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/ops/workspace/run-oc-plant-check.sh (B-017): the paid OpenCode plant check. Its safety is in what it refuses before any
// trial starts, so this tests each refusal in order, on fixtures, with no bench run, no model and no key.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const SCRIPT = path.join(__dirname, '..', '..', 'ops', 'workspace', 'run-oc-plant-check.sh');
const TASK = 'plant-p1-overspeed.v01';

/** A checkout, a release whose manifest hash is pinned, a fake plant venv and a workspace, all under one scratch dir. */
function setup() {
  const root = mkScratch('ocplant-');
  const checkout = path.join(root, 'co');
  const release = path.join(root, 'release');
  const venv = path.join(root, 'venv');
  const out = path.join(root, 'out');
  fs.mkdirSync(path.join(checkout, 'bench', 'runner'), { recursive: true });
  fs.writeFileSync(path.join(checkout, 'bench', 'runner', 'bench.js'), '');
  fs.mkdirSync(path.join(release, 'tasks'), { recursive: true });
  fs.writeFileSync(path.join(release, 'manifest.json'), '{"m":1}');
  fs.writeFileSync(path.join(release, 'manifest.json.sig'), 'sig');
  fs.writeFileSync(path.join(release, 'tasks', `${TASK}.json`), '{}');
  fs.mkdirSync(path.join(venv, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(venv, 'bin', 'python'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  fs.mkdirSync(out);
  const env = {
    OC_CHECKOUT: checkout, OC_WORKSPACE: root, PLANT_VENV: venv, PLANT_FFI: '/ffi', OC_RELEASE: release, OC_TASK: TASK,
    OC_RELEASE_SHA: crypto.createHash('sha256').update('{"m":1}').digest('hex'), OC_RG_BIN: '/bin/true', OC_OUT_ROOT: out,
    OC_OPENCODE_BIN: '', OC_AWS_PROFILE: '', OC_AWS_CREDS: path.join(root, 'creds'),
  };
  return { root, checkout, release, venv, out, env, run: (args = [], extra = {}) => spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, ...env, ...extra } }) };
}

test('--help prints the header and exits 0; an unknown argument exits 64', () => {
  const s = setup();
  const h = s.run(['--help']);
  assert.equal(h.status, 0);
  assert.match(h.stdout, /the first REAL OpenCode plant check/);
  const bad = s.run(['--bogus']);
  assert.equal(bad.status, 64);
  assert.match(bad.stderr, /unknown arg --bogus/);
});

test('refuses, with STOP and exit 1, when the checkout, release, pin, task, venv or ripgrep is wrong', () => {
  const s = setup();
  const stops = [
    [{ OC_CHECKOUT: path.join(s.root, 'nowhere') }, /STOP: no bench at/],
    [{ OC_RELEASE: path.join(s.root, 'norelease') }, /STOP: no plant release with a manifest signature/],
    [{ OC_RELEASE_SHA: '0'.repeat(64) }, /is not the sha-pinned release/],
    [{ OC_TASK: 'nope' }, /STOP: no task nope in the release/],
    [{ PLANT_VENV: path.join(s.root, 'novenv') }, /the plant venv .* lacks cedarpy/],
    [{ OC_RG_BIN: path.join(s.root, 'no-rg') }, /STOP: no ripgrep/],
  ];
  for (const [extra, re] of stops) {
    const r = s.run(['--dry-run'], extra);
    assert.equal(r.status, 1, JSON.stringify(extra) + r.stdout + r.stderr);
    assert.match(r.stdout, re);
  }
});

test('--dry-run stops when the checkout has no scripted opencode control; no trial dir is left behind', () => {
  const s = setup();
  const r = s.run(['--dry-run']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /STOP: no opencode plant control at .*scripted-calls-opencode/);
  assert.deepEqual(fs.readdirSync(s.out), []);
});

test('a paid run stops before any trial without a real opencode binary, a profile, or that profile in the credentials file', () => {
  const s = setup();
  assert.match(s.run([]).stdout, /STOP: no real opencode binary/);
  const bin = path.join(s.root, 'opencode');
  fs.writeFileSync(bin, '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  assert.match(s.run([], { OC_OPENCODE_BIN: bin }).stdout, /STOP: a paid run needs OC_AWS_PROFILE/);
  fs.writeFileSync(path.join(s.root, 'creds'), '[other]\nk=v\n');
  assert.match(s.run([], { OC_OPENCODE_BIN: bin, OC_AWS_PROFILE: 'p' }).stdout, /has no \[p\] profile/);
  assert.deepEqual(fs.readdirSync(s.out), []);
});
