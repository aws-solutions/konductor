// SPDX-License-Identifier: Apache-2.0
'use strict';

// `pose` mode of bench/ops/workspace/arm-signed-release-test-v2.sh (was arm-pose-two-host.sh, folded under D-352; B-017): the D-30 two-host pose check. The test gives it a fake checkout (with a stub
// arm_pose_fingerprint.py path) and a fake venv python that prints what it was called with, so no simulator runs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const SCRIPT = path.join(__dirname, '..', '..', 'ops', 'workspace', 'arm-signed-release-test-v2.sh');

function setup({ withTool = true } = {}) {
  const ws = mkScratch('armpose-');
  const checkout = path.join(ws, 'co');
  const venv = path.join(ws, 'venv');
  const reports = path.join(ws, 'reports');
  fs.mkdirSync(path.join(checkout, 'bench', 'physical', 'ci'), { recursive: true });
  fs.mkdirSync(path.join(venv, 'bin'), { recursive: true });
  fs.mkdirSync(reports);
  if (withTool) fs.writeFileSync(path.join(checkout, 'bench', 'physical', 'ci', 'arm_pose_fingerprint.py'), '');
  const py = path.join(venv, 'bin', 'python');
  fs.writeFileSync(py, '#!/usr/bin/env bash\necho "PY $* LD=$LD_LIBRARY_PATH"\nexit ${FAKE_PY_EXIT:-0}\n');
  fs.chmodSync(py, 0o755);
  const env = { KONDUCTOR_WS: ws, PLANT_CHECKOUT: checkout, PLANT_VENV: venv, PLANT_FFI: '/ffi', POSE_REPORTS: reports };
  return { ws, checkout, reports, run: (args, extra = {}) => spawnSync('bash', [SCRIPT, 'pose', ...args], { encoding: 'utf8', env: { ...process.env, ...env, ...extra } }) };
}

test('refuses to start without KONDUCTOR_WS, and with no fingerprint tool in the checkout', () => {
  const s = setup();
  assert.match(s.run(['here'], { KONDUCTOR_WS: '' }).stderr, /set KONDUCTOR_WS to the owner workspace/);
  const none = setup({ withTool: false }).run(['here']);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /STOP: no .*arm_pose_fingerprint\.py/);
});

test('here: runs the tool with --out under the reports folder, named by host and UTC date, with the ffi path', () => {
  const s = setup();
  const r = s.run(['here']);
  assert.equal(r.status, 0, r.stderr);
  const host = spawnSync('hostname', ['-s'], { encoding: 'utf8' }).stdout.trim();
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  assert.match(r.stdout, new RegExp(`PY .*arm_pose_fingerprint\\.py --out ${s.reports}/arm-pose-${host}-\\d{8}\\.json LD=/ffi`));
  assert.ok(r.stdout.includes(`-${day}.json`), 'dated with the UTC day');
});

test('compare: passes both files to the tool and returns its exit code; a wrong argument count is 64', () => {
  const s = setup();
  const ok = s.run(['compare', 'A.json', 'B.json']);
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /--compare A\.json B\.json/);
  assert.equal(s.run(['compare', 'A.json', 'B.json'], { FAKE_PY_EXIT: '1' }).status, 1);
  assert.equal(s.run(['compare', 'A.json']).status, 64);
});

test('no or an unknown command prints the header usage and exits 64', () => {
  const r = setup().run(['bogus']);
  assert.equal(r.status, 64);
  assert.match(r.stdout, /two-host pose repeat check/);
});
