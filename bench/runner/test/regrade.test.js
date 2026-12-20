// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench regrade <run> --grader workspace|container` (12-20): re-scores a run's saved workspaces with a new or changed
// grader, without running the agent again. The old grade stays next to the new one, each with its grader hash; a run
// whose saved workspace is missing is refused before anything is written. Harbor checks use the fake docker.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmp, write, makeBench, makeRun } = require('./helpers.js');
const { fakeDocker, resetFakeDocker } = require('./fake-docker.js');
const { regradeAll, graderHash } = require('../lib/regrade.js');

const BENCH_JS = path.join(__dirname, '..', 'bench.js');
const NOW = () => '2030-01-01T00:00:00.000Z';
const HEX16 = /^[0-9a-f]{16}$/;

test.afterEach(resetFakeDocker);

/** A bench whose task t1 now needs "y" in out.md, and a run that was graded when it needed "x". */
function setup({ files = { 'out.md': 'has y\n' }, config = {} } = {}) {
  const root = tmp();
  const bench = makeBench(path.join(root, 'bench'));
  const taskFile = path.join(bench, 'tasks/t1.json');
  write(taskFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(taskFile, 'utf8')), checks: [{ type: 'contains', path: 'out.md', pattern: 'y' }] }));
  const runDir = makeRun(path.join(root, 'run'), bench, [{ arm: 'vanilla', files, checks: [{ type: 'contains', path: 'out.md', pattern: 'x', passed: false, detail: 'no match' }] }],
    { grader: { mode: 'workspace' }, taskInputHashes: { t1: { fixture: 'f'.repeat(64), hidden: null } }, ...config });
  return { root, bench, runDir, resultFile: path.join(runDir, 'vanilla/t1/1/result.json') };
}

test('regrade re-scores the saved workspace and keeps the old grade beside the new one, each with its grader hash', () => {
  const s = setup();
  const before = JSON.parse(fs.readFileSync(s.resultFile, 'utf8'));
  const out = regradeAll({ runDir: s.runDir, grader: null, benchDir: s.bench, now: NOW });
  assert.deepEqual(out.refused, []);
  assert.equal(out.cells[0].status, 'regraded');
  const after = JSON.parse(fs.readFileSync(s.resultFile, 'utf8'));
  assert.deepEqual(after.checks.map((c) => c.passed), [true]);
  assert.equal(after.regrades.length, 1);
  const [r] = after.regrades;
  assert.equal(r.at, NOW());
  assert.deepEqual(r.old.checks, before.checks);
  assert.deepEqual(r.old.grader, { mode: 'workspace' });
  assert.deepEqual(r.new.grader, { mode: 'workspace' });
  assert.match(r.old.graderHash, HEX16);
  assert.match(r.new.graderHash, HEX16);
  assert.notEqual(r.old.graderHash, r.new.graderHash, 'the check changed, so the grader hash did');
  for (const k of Object.keys(before)) if (!['checks', 'checksAllPassed'].includes(k)) assert.deepEqual(after[k], before[k], k);
  regradeAll({ runDir: s.runDir, grader: null, benchDir: s.bench, now: NOW });
  assert.equal(JSON.parse(fs.readFileSync(s.resultFile, 'utf8')).regrades.length, 2, 'every regrade is kept');
});

test('the grader hash covers the check definitions, the hidden tests and the grader, not the results', () => {
  const a = graderHash({ checks: [{ type: 'tests', cmd: 'x', passed: true, detail: 'd' }], hidden: 'h', grader: { mode: 'workspace' } });
  assert.equal(a, graderHash({ checks: [{ type: 'tests', cmd: 'x', passed: false }], hidden: 'h', grader: { mode: 'workspace' } }));
  assert.notEqual(a, graderHash({ checks: [{ type: 'tests', cmd: 'x' }], hidden: 'h2', grader: { mode: 'workspace' } }));
  assert.notEqual(a, graderHash({ checks: [{ type: 'tests', cmd: 'x' }], hidden: 'h', grader: { mode: 'container', image: 'i', imageId: 'sha256:1' } }));
});

test('a run with no saved workspace is refused and nothing is written; a budget-skipped cell is only skipped', () => {
  const s = setup();
  const second = path.join(s.runDir, 'vanilla/t1/2');
  fs.cpSync(path.dirname(s.resultFile), second, { recursive: true });
  fs.rmSync(path.join(second, 'workspace'), { recursive: true });
  const third = path.join(s.runDir, 'vanilla/t1/3');
  fs.cpSync(path.dirname(s.resultFile), third, { recursive: true });
  const r3 = JSON.parse(fs.readFileSync(path.join(third, 'result.json'), 'utf8'));
  fs.writeFileSync(path.join(third, 'result.json'), JSON.stringify({ ...r3, replicate: 3, status: 'budget_skipped' }));
  const r2 = JSON.parse(fs.readFileSync(path.join(second, 'result.json'), 'utf8'));
  fs.writeFileSync(path.join(second, 'result.json'), JSON.stringify({ ...r2, replicate: 2 }));
  const before = fs.readFileSync(s.resultFile, 'utf8');
  const out = regradeAll({ runDir: s.runDir, grader: null, benchDir: s.bench, now: NOW });
  assert.deepEqual(out.refused.map((c) => [c.replicate, c.reason]), [[2, 'no workspace snapshot']]);
  assert.equal(fs.readFileSync(s.resultFile, 'utf8'), before, 'nothing written while one cell is refused');
});

test('a git fixture regrades only with --allow-no-git (the snapshot has no .git), and the record says so', () => {
  const s = setup();
  write(path.join(s.bench, 'fixtures/fx/dotgit/HEAD'), 'ref: refs/heads/main\n');
  assert.match(regradeAll({ runDir: s.runDir, grader: null, benchDir: s.bench }).refused[0].reason, /git repository/);
  regradeAll({ runDir: s.runDir, grader: null, benchDir: s.bench, allowNoGit: true, now: NOW });
  assert.deepEqual(JSON.parse(fs.readFileSync(s.resultFile, 'utf8')).regrades[0].snapshotOmits, ['.git']);
});

test('an imported Harbor task regrades under the container grader: the verifier sees the saved workspace', () => {
  const root = tmp();
  const { bin } = fakeDocker(root, { FAKE_VERIFY: path.join(root, 'verify.sh') });
  write(path.join(root, 'verify.sh'), 'mkdir -p "$ROOT/logs/verifier"; if [ -f "$ROOT/bench-workspace/hello.txt" ]; then echo 1; else echo 0; fi > "$ROOT/logs/verifier/reward.txt"\n');
  const bench = makeBench(path.join(root, 'bench'));
  const extra = path.join(root, 'hb');
  const check = { type: 'harbor', harbor: { image: 'acme/env:1', workdir: '/app', network: 'no-network', timeoutSec: 60, buildTimeoutSec: 60 } };
  write(path.join(extra, 'hello.json'), JSON.stringify({ id: 'hello', class: 'simple', target: null, prompt: 'p', fixture: 'hello', hidden: 'hello', timeoutSec: 60, checks: [check], rubric: [], tiers: ['pilot'] }));
  fs.mkdirSync(path.join(extra, 'fixtures', 'hello'), { recursive: true });
  write(path.join(extra, 'hidden', 'hello', 'tests', 'test.sh'), '#!/bin/bash\n');
  const runDir = makeRun(path.join(root, 'run'), bench, [{ arm: 'vanilla', task: 'hello', files: { 'hello.txt': 'Hello, world!\n' }, checks: [{ type: 'harbor', passed: false, detail: 'a harbor check needs --grader container' }] }], { extraTasks: [extra] });
  const out = regradeAll({ runDir, grader: { mode: 'container', docker: bin, image: 'node:x' }, benchDir: bench, now: NOW });
  assert.deepEqual(out.refused, []);
  const after = JSON.parse(fs.readFileSync(path.join(runDir, 'vanilla/hello/1/result.json'), 'utf8'));
  assert.deepEqual([after.checks[0].passed, after.checks[0].reward], [true, 1]);
  assert.deepEqual(after.regrades[0].old.grader, 'unrecorded');
  assert.deepEqual(after.regrades[0].new.grader, { mode: 'container', image: 'node:x', imageId: 'sha256:fake-node-x' });
});

test('bench regrade <run> --grader workspace prints each cell; a missing run or a bad grader exits 2', () => {
  const s = setup();
  const run = (...a) => spawnSync(process.execPath, [BENCH_JS, 'regrade', ...a], { encoding: 'utf8' });
  const ok = run(s.runDir, '--grader', 'workspace', '--bench-dir', s.bench);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /vanilla\/t1\/1: regraded; checks 0\/1 -> 1\/1; grader [0-9a-f]{16} -> [0-9a-f]{16}/);
  assert.equal(run(path.join(s.root, 'none'), '--grader', 'workspace').status, 2);
  const bad = run(s.runDir, '--grader', 'vm', '--bench-dir', s.bench);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--grader takes workspace or container/);
});
