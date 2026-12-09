// SPDX-License-Identifier: Apache-2.0
'use strict';

// Stub tests of bench/ops/workspace/run-e2e.sh: a fake bench.js and kiro-cli, a fake pinned CDK, a temp folder and lock.
// No model call, no network.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const R = path.join(__dirname, '..', '..', '..');
const SCRIPT = path.join(R, 'bench', 'ops', 'workspace', 'run-e2e.sh');
const CDK_PIN = require(path.join(R, 'bench', 'packs', 'konductor', 'e2e', 'cdk', 'package.json')).dependencies;

// The fake bench run: logs its --arms and --run-credit-limit, writes a run ledger line of FAKE_CREDITS and a result.json.
const FAKE_BENCH = `
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2), at = (f) => a[a.indexOf(f) + 1];
const out = at('--out');
fs.mkdirSync(out, { recursive: true });
fs.appendFileSync(process.env.FAKE_LOG, [at('--arms'), at('--run-credit-limit'), at('--budget-credits')].join(' ') + '\\n');
fs.writeFileSync(path.join(out, 'credit-ledger.jsonl'), JSON.stringify({ kind: 'run', unit: 'credits', credits: Number(process.env.FAKE_CREDITS) }) + '\\n');
fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({ task: 'e2e-coffee-shop', arm: at('--arms').split('=')[0], checks: [] }));
`;

function setup(t) {
  const root = mkScratch('e2e-run-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'bench.js'), FAKE_BENCH);
  const kbin = path.join(root, 'kiro-cli');
  fs.writeFileSync(kbin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const cdk = path.join(root, 'cdk', CDK_PIN['aws-cdk-lib'], 'node_modules');
  for (const [name, v] of Object.entries(CDK_PIN)) {
    fs.mkdirSync(path.join(cdk, name), { recursive: true });
    fs.writeFileSync(path.join(cdk, name, 'package.json'), JSON.stringify({ version: v }));
  }
  fs.mkdirSync(path.join(root, 'pw'));
  const env = {
    ...process.env, OWN_LOCK: path.join(root, 'own.lock'), HEAVY_LOCK: path.join(root, 'heavy.lock'), F: path.join(root, 'wave'),
    BENCH_JS: path.join(root, 'bench.js'), KBIN: kbin, KBIN_PIN: crypto.createHash('sha256').update(fs.readFileSync(kbin)).digest('hex'),
    HOST_CHECK: '0', GIT_CHECK: '0', E2E_CDK_ROOT: path.join(root, 'cdk'), BENCH_PLAYWRIGHT: path.join(root, 'pw'),
    ARM_FROM: 'HEAD', FAKE_LOG: path.join(root, 'calls.log'), WAIT_MAX: '1', WAIT_STEP: '1',
  };
  return { root, env };
}

const run = (env, ...args) => spawnSync('bash', [SCRIPT, ...args], { env, encoding: 'utf8', timeout: 60000 });

test('--plan is free and shows the forecast and the checks', (t) => {
  const { root, env } = setup(t);
  const r = run(env, '--wave', '1', '--plan');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /forecast: expected 510 credits, high 770; cap 800 credits, USD 0/);
  assert.match(r.stdout, /check: the wave plan and its cap: ok/);
  assert.match(r.stdout, /check: pinned CDK and Playwright: ok/);
  assert.ok(!fs.existsSync(path.join(root, 'wave')), 'the plan writes nothing');
  assert.ok(!fs.existsSync(path.join(root, 'calls.log')), 'the plan runs nothing');
});

test('a paid wave runs its six cells in order and writes the report', (t) => {
  const { root, env } = setup(t);
  const r = run({ ...env, FAKE_CREDITS: '100' }, '--wave', '1', '--foreground');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const calls = fs.readFileSync(path.join(root, 'calls.log'), 'utf8').trim().split('\n').map((l) => l.split(' '));
  assert.deepEqual(calls.map((c) => c[0].split('=')[0]), ['konductor', 'konductor-b', 'vanilla', 'konductor', 'konductor-b', 'vanilla']);
  assert.deepEqual(calls.map((c) => c[1]), ['250', '250', '80', '250', '250', '80']);
  assert.equal(calls[1][2], '700');
  assert.ok(calls[0][0].includes('='), 'konductor is a git-ref arm');
  assert.ok(fs.existsSync(path.join(root, 'wave', 'report.md')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'wave', 'plan.json'), 'utf8')).awsCdkLib, CDK_PIN['aws-cdk-lib']);
  const again = run({ ...env, FAKE_CREDITS: '100' }, '--wave', '1', '--foreground');
  assert.equal(again.status, 0);
  assert.equal(fs.readFileSync(path.join(root, 'calls.log'), 'utf8').trim().split('\n').length, 6, 'done runs are skipped');
});

test('a run whose limit does not fit under the cap ends the wave PARTIAL', (t) => {
  const { root, env } = setup(t);
  const r = run({ ...env, FAKE_CREDITS: '200' }, '--wave', '1', '--foreground');
  assert.equal(r.status, 4, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /PARTIAL: wave 1 stopped at its cap: 3 of 6 runs done/);
  assert.equal(fs.readFileSync(path.join(root, 'calls.log'), 'utf8').trim().split('\n').length, 3);
});

test('a test override without a test lock is refused', () => {
  const r = spawnSync('bash', [SCRIPT, '--wave', '1', '--plan'], { env: { ...process.env, F: '/tmp/x', OWN_LOCK: '' }, encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /refusing: F is set/);
});
