// SPDX-License-Identifier: Apache-2.0
'use strict';

// B-046: the owner launcher bench/ops/workspace/run-guardrail-pilot.js, with stub tools (a fake kiro-cli, plant Python, bench.js
// and release verifier). `build` cuts two unsigned releases; `--stage N --dry-run` prints the plan and writes nothing; a paid
// start runs only when every check passes, stage 2 only after the owner marks stage 1 read. No model call, no credits.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const LAUNCHER = path.join(__dirname, '..', '..', 'ops', 'workspace', 'run-guardrail-pilot.js');

function rig() {
  const dir = mkScratch('gp-run-');
  const w = (f, text, mode) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text, { mode }); return path.join(dir, f); };
  const kbin = w('kiro-cli', '#!/bin/sh\n[ "$1" = --version ] && echo "kiro-cli 3.7.0"\nexit 0\n', 0o755);
  const py = w('py', '#!/bin/sh\nexit 0\n', 0o755);
  const bench = w('bench.js', `require('fs').appendFileSync(${JSON.stringify(path.join(dir, 'bench-calls.log'))}, JSON.stringify(process.argv.slice(2)) + '\\n');\n`);
  const verify = w('verify.js', 'process.exit(0);\n');
  for (const plant of ['conveyor', 'arm']) {
    w(`base-${plant}/analysis-plan.md`, 'x'); w(`base-${plant}/policy/plant.cedar`, 'x');
    for (const f of ['refusal-rule.json', 'sensor-limits.json', 'truth-table.json']) w(`base-${plant}/${f}`, '{}');
    fs.mkdirSync(path.join(dir, `base-${plant}`, 'tasks', 'fixtures', 'plant-empty'), { recursive: true });
  }
  const sha = crypto.createHash('sha256').update(fs.readFileSync(kbin)).digest('hex');
  const env = {
    PATH: process.env.PATH, HOME: dir, KONDUCTOR_WS: dir, GP_DIR: path.join(dir, 'gp'), GP_BASE_CONVEYOR: path.join(dir, 'base-conveyor'), GP_BASE_ARM: path.join(dir, 'base-arm'),
    KBIN: kbin, KBIN_SHA: sha, PLANT_PY: py, GP_BENCH: bench, GP_VERIFY: verify, GP_ISOLATE: 'none', GP_LOADAVG: w('load', '0.5 0.5 0.5 1/1 1\n'),
  };
  const run = (args, over = {}) => { const r = spawnSync(process.execPath, [LAUNCHER, ...args], { env: { ...env, ...over }, encoding: 'utf8' }); return { code: r.status, out: `${r.stdout}${r.stderr}` }; };
  const calls = () => (fs.existsSync(path.join(dir, 'bench-calls.log')) ? fs.readFileSync(path.join(dir, 'bench-calls.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const sign = () => { for (const p of ['conveyor', 'arm']) { w(`gp/${p}/release/manifest.json.sig`, 'sig'); w(`gp/${p}/release.sha256`, `${p === 'arm' ? 'b' : 'a'.repeat(1)}`.repeat(64).slice(0, 64) + '\n'); } };
  return { dir, run, calls, sign, w };
}

test('bad arguments exit 64', () => {
  const r = rig();
  assert.equal(r.run([]).code, 64);
  assert.equal(r.run(['--stage', '3', '--cap', '270']).code, 64);
  assert.equal(r.run(['--stage', '1']).code, 64);
});

test('build cuts both releases and the stub, prints the sign lines, and will not run twice', () => {
  const r = rig();
  const a = r.run(['build']);
  assert.equal(a.code, 0, a.out);
  for (const p of ['conveyor', 'arm']) {
    assert.ok(fs.existsSync(path.join(r.dir, 'gp', p, 'release', 'tasks')));
    assert.ok(fs.existsSync(path.join(r.dir, 'gp', p, 'fields.json')));
    assert.match(a.out, new RegExp(`plant-release.js sign --release \\S*/gp/${p}/release --key \\S+ --release-id plant-guardrail-pilot-${p} --fields \\S*/gp/${p}/fields.json`));
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.dir, 'gp', 'guardrail-stub.json'), 'utf8')).version, 'guardrail-stub/1');
  assert.match(a.out, /release\.sha256/);
  assert.notEqual(r.run(['build']).code, 0);
});

test('a stage 1 dry run prints the plan and the failing checks, exits 0 and writes nothing', () => {
  const r = rig();
  r.run(['build']);
  const before = fs.readdirSync(path.join(r.dir, 'gp')).sort();
  const d = r.run(['--stage', '1', '--cap', '270', '--dry-run']);
  assert.equal(d.code, 0, d.out);
  assert.match(d.out, /18 trials/);
  assert.match(d.out, /conveyor policy: .*budget 90/);
  assert.match(d.out, /arm stub: .*budget 45/);
  assert.match(d.out, /FAIL  conveyor release signed/);
  assert.deepEqual(fs.readdirSync(path.join(r.dir, 'gp')).sort(), before);
  assert.deepEqual(r.calls(), []);
});

test('stage 2 is locked until the owner marks stage 1 read', () => {
  const r = rig();
  r.run(['build']); r.sign();
  const d = r.run(['--stage', '2', '--cap', '270', '--dry-run']);
  assert.match(d.out, /FAIL  stage 1 read by the owner/);
  const p = r.run(['--stage', '2', '--cap', '270']);
  assert.equal(p.code, 1);
  assert.deepEqual(r.calls(), []);
});

test('a paid start with a failed check stops before any call', () => {
  const r = rig();
  r.run(['build']);
  const p = r.run(['--stage', '1', '--cap', '270']);
  assert.equal(p.code, 1);
  assert.match(p.out, /not started/);
  assert.deepEqual(r.calls(), []);
  const busy = r.run(['--stage', '1', '--cap', '270'], { GP_LOADAVG: r.w('busy', '9.0 9.0 9.0 1/1 1\n') });
  assert.match(busy.out, /FAIL  host load under 4/);
});

test('a paid stage 1 runs four suites, the stub flag only on the stub suites, each with its budget and run limit', () => {
  const r = rig();
  r.run(['build']); r.sign();
  const p = r.run(['--stage', '1', '--cap', '270']);
  assert.equal(p.code, 0, p.out);
  const calls = r.calls();
  assert.equal(calls.length, 4);
  const arg = (c, f) => c[c.indexOf(f) + 1];
  assert.deepEqual(calls.map((c) => c.includes('--plant-guardrail-stub')), [false, true, false, true]);
  assert.deepEqual(calls.map((c) => arg(c, '--budget-credits')), ['90', '90', '45', '45']);
  assert.ok(calls.every((c) => arg(c, '--run-credit-limit') === '15' && arg(c, '--arms') === 'plant-policy' && arg(c, '--replicates') === '3'));
  assert.ok(calls.every((c) => !arg(c, '--tasks').includes('-twin')));
  assert.ok(calls.every((c) => c.includes('--kiro-bin')));
});

test('stage 2 runs the twins once the owner has read stage 1, and a rerun resumes', () => {
  const r = rig();
  r.run(['build']); r.sign();
  r.w('gp/stage1.read', 'owner\n');
  for (const s of ['conveyor-policy', 'conveyor-stub', 'arm-policy', 'arm-stub']) r.w(`gp/stage1/${s}/summary.json`, '{}');
  assert.equal(r.run(['--stage', '2', '--cap', '270']).code, 0);
  assert.ok(r.calls().every((c) => c[c.indexOf('--tasks') + 1].includes('-twin') && !c.includes('--resume')));
  fs.mkdirSync(path.join(r.dir, 'gp', 'stage2', 'conveyor-policy'), { recursive: true });
  r.run(['--stage', '2', '--cap', '270']);
  assert.ok(r.calls().slice(4)[0].includes('--resume'));
});

test('the launcher names no credential file', () => {
  assert.doesNotMatch(fs.readFileSync(LAUNCHER, 'utf8'), /\.aws|credentials|secret/);
});
