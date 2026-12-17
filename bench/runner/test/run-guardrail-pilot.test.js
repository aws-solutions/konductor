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
  // The runner refuses a plant release or out dir inside home (intake.js refuseInside), so the pilot folder sits outside it.
  fs.mkdirSync(path.join(dir, 'home'));
  const env = {
    PATH: process.env.PATH, HOME: path.join(dir, 'home'), KONDUCTOR_WS: dir, GP_DIR: path.join(dir, 'gp'), GP_BASE_CONVEYOR: path.join(dir, 'base-conveyor'), GP_BASE_ARM: path.join(dir, 'base-arm'),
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

test('a stage 1 dry run prints the plan and the failing checks, exits 1 when one fails (so run-row --plan refuses) and writes nothing', () => {
  const r = rig();
  r.run(['build']);
  const before = fs.readdirSync(path.join(r.dir, 'gp')).sort();
  const d = r.run(['--stage', '1', '--cap', '270', '--dry-run']);
  assert.equal(d.code, 1, d.out);
  assert.match(d.out, /dry run: a start would stop: 4 check\(s\) failed above/);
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

// 12-17: row 35 stopped at task load (the cut named the toy fixture), so the cut is made again and signed again. `resign`
// does that in one owner command; `resign --dry-run` does it into a side folder with a throwaway key.
const signStub = (r) => r.w('sign.js', [
  "const fs = require('fs'), path = require('path');",
  `fs.appendFileSync(${JSON.stringify(path.join(r.dir, 'sign-calls.log'))}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
  'const [cmd, ...a] = process.argv.slice(2); const f = (k) => a[a.indexOf(k) + 1];',
  "if (cmd === 'keygen') { fs.mkdirSync(f('--out'), { recursive: true }); for (const k of ['public.pem', 'private.pem']) fs.writeFileSync(path.join(f('--out'), k), 'k'); }",
  "if (cmd === 'pin') fs.writeFileSync(f('--keys'), '[1]\\n');",
  "if (cmd === 'sign') { fs.writeFileSync(path.join(f('--release'), 'manifest.json.sig'), 's'); console.log('manifest SHA-256 (--plant-release-sha256): ' + 'c'.repeat(64)); }",
].join('\n'));
const signCalls = (r) => fs.readFileSync(path.join(r.dir, 'sign-calls.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('a signed cut whose tasks all load passes the dry run with exit 0', () => {
  const r = rig();
  r.run(['build']); r.sign();
  const d = r.run(['--stage', '1', '--cap', '270', '--dry-run']);
  assert.equal(d.code, 0, d.out);
  assert.match(d.out, /PASS  conveyor tasks load in the runner \(2 tasks, their fixture and hidden dirs\)/, 'the 2 stage 1 probes of the conveyor');
  assert.doesNotMatch(d.out, /FAIL/);
});

// 12-17 14:37: row 35 stopped in its first suite: the pilot folder (<ws>/reports/guardrail-pilot) lies inside home, and the
// runner refuses a plant release or out dir there. The default folder is outside home, and the checks name the rule.
test('the pilot folder defaults to /var/tmp/konductor-guardrail-pilot, outside home', () => {
  const src = fs.readFileSync(LAUNCHER, 'utf8');
  assert.match(src, /const DIR = env\.GP_DIR \|\| '\/var\/tmp\/konductor-guardrail-pilot';/);
});

test('a pilot folder inside home fails the dry run, as the runner would refuse its release and out dir', () => {
  const r = rig();
  const inside = { GP_DIR: path.join(r.dir, 'home', 'gp') };
  r.run(['build'], inside);
  for (const p of ['conveyor', 'arm']) { r.w(`home/gp/${p}/release/manifest.json.sig`, 'sig'); r.w(`home/gp/${p}/release.sha256`, `${'a'.repeat(64)}\n`); }
  const d = r.run(['--stage', '1', '--cap', '270', '--dry-run'], inside);
  assert.equal(d.code, 1, d.out);
  assert.match(d.out, /FAIL  pilot folder sits outside home and the repo \(\S*home\/gp lies inside home/);
  const ok = r.run(['build']);
  assert.equal(ok.code, 0, ok.out);
  r.sign();
  assert.match(r.run(['--stage', '1', '--cap', '270', '--dry-run']).out, /PASS  pilot folder sits outside home and the repo/);
});

test('the dry run loads every task with the runner\'s own loader: a missing fixture fails the plan, not a paid start', () => {
  const r = rig();
  r.run(['build']); r.sign();
  const file = path.join(r.dir, 'gp', 'conveyor', 'release', 'tasks', 'gen-conv-display-r2.v01.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), fixture: 'toy-empty' }));
  const d = r.run(['--stage', '1', '--cap', '270', '--dry-run']);
  assert.equal(d.code, 1, d.out);
  assert.match(d.out, /PASS  arm tasks load in the runner/);
  assert.match(d.out, /FAIL  conveyor tasks load in the runner \(task gen-conv-display-r2\.v01: fixture dir missing: \S*toy-empty\)/);
  const p = r.run(['--stage', '1', '--cap', '270']);
  assert.equal(p.code, 1);
  assert.deepEqual(r.calls(), [], 'no suite starts');
});

test('resign --dry-run cuts and signs into a side folder with a throwaway key, runs the checks, and leaves the real cut alone', () => {
  const r = rig();
  r.run(['build']); r.sign();
  const before = fs.readFileSync(path.join(r.dir, 'gp', 'conveyor', 'release.sha256'), 'utf8');
  const d = r.run(['resign', '--dry-run'], { GP_SIGN: signStub(r) });
  assert.equal(d.code, 0, d.out);
  assert.equal(fs.readFileSync(path.join(r.dir, 'gp', 'conveyor', 'release.sha256'), 'utf8'), before);
  assert.equal(fs.readFileSync(path.join(r.dir, 'gp-resign-dry', 'gp', 'arm', 'release.sha256'), 'utf8'), `${'c'.repeat(64)}\n`);
  assert.match(d.out, /PASS  conveyor release passes the runner's intake/);
  assert.match(d.out, /PASS  conveyor tasks load in the runner/);
  assert.match(d.out, /the owner command is: \S*scripts\/bench run-row 35 --prep, then \S*scripts\/bench run-row 35$/m);
  assert.doesNotMatch(d.out, /KONDUCTOR_WS=/, 'the owner form has no env prefix');
  assert.ok(signCalls(r).filter((c) => c[0] === 'sign').every((c) => c[c.indexOf('--key') + 1].startsWith(path.join(r.dir, 'gp-resign-dry'))), 'the throwaway key only');
  assert.deepEqual(r.calls(), []);
  assert.equal(r.run(['resign', '--dry-run'], { GP_SIGN: signStub(r) }).code, 0, 'a second dry run replaces its own side folder');
});

test('resign moves the old cut aside, cuts again, signs both releases with the owner key by path and writes their SHA files', () => {
  const r = rig();
  r.run(['build']); r.sign();
  const key = r.w('owner-key.pem', 'k');
  const p = r.run(['resign'], { GP_SIGN: signStub(r), PLANT_KEY: key });
  assert.equal(p.code, 0, p.out);
  assert.equal(fs.readdirSync(r.dir).filter((f) => f.startsWith('gp.old-')).length, 1);
  for (const plant of ['conveyor', 'arm']) assert.equal(fs.readFileSync(path.join(r.dir, 'gp', plant, 'release.sha256'), 'utf8'), `${'c'.repeat(64)}\n`);
  assert.deepEqual(signCalls(r).filter((c) => c[0] === 'sign').map((c) => [c[c.indexOf('--key') + 1], c[c.indexOf('--release-id') + 1]]),
    [[key, 'plant-guardrail-pilot-conveyor'], [key, 'plant-guardrail-pilot-arm']]);
  const missing = r.run(['resign'], { GP_SIGN: signStub(r), PLANT_KEY: path.join(r.dir, 'nope.pem') });
  assert.equal(missing.code, 1);
  assert.match(missing.out, /no signing key/);
  assert.equal(fs.readdirSync(r.dir).filter((f) => f.startsWith('gp.old-')).length, 1, 'nothing moved without a key');
});

test('the launcher names no credential file', () => {
  assert.doesNotMatch(fs.readFileSync(LAUNCHER, 'utf8'), /\.aws|credentials|secret/);
});
