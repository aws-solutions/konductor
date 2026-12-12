// SPDX-License-Identifier: Apache-2.0
'use strict';

// The e2e suite (bench/packs/konductor/e2e, suites/e2e.json): it loads, stays out of every pack level, and its key, reference, broken
// backends, points and wave plan agree with each other. No model call. The answer-key gates themselves are the free
// dry run: node bench/authoring/lib/dry-run.js --config bench/packs/konductor/e2e/scenario.config.js (minutes, with a browser).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadTasks, loadSuite, suiteExtraDirs, SUITE_NAMES, BENCH_DIR } = require('../lib/tasks.js');

const E2E = path.join(BENCH_DIR, 'packs', 'konductor', 'e2e');
const HID = path.join(E2E, 'hidden', 'coffee-shop', 'hidden');
const K = require(path.join(HID, 'e2e', 'key.js'));
const { earnedUnits } = require(path.join(HID, 'e2e', 'points.js'));
const { pointsOf, subScores, artifactOf } = require(path.join(E2E, 'report.js'));
const plan = require(path.join(E2E, 'waves', 'wave-plan.js'));
const task = JSON.parse(fs.readFileSync(path.join(E2E, 'e2e-coffee-shop.json'), 'utf8'));

test('e2e is a registered suite whose extra directory holds the coffee-shop task', () => {
  assert.ok(SUITE_NAMES.includes('e2e'));
  const dirs = suiteExtraDirs('e2e', BENCH_DIR);
  assert.deepEqual(dirs, [E2E]);
  const tasks = loadTasks(BENCH_DIR, { extraDirs: dirs });
  const s = loadSuite('e2e', tasks, BENCH_DIR);
  assert.deepEqual(s.taskIds, ['e2e-coffee-shop']);
  assert.deepEqual(s.judges, [], 'no judges until the E2E-KEY judge key exists');
  const t = tasks.get('e2e-coffee-shop');
  assert.match(t.prompt, /^Build an online coffee shop\. HANDOVER\.md in this repo lists what the team expects back\./);
  assert.ok(t.autonomy, 'the scripted user is played');
});

test('the task is in no pack level, LITE or FULL suite file', () => {
  for (const f of ['pack.json', 'lite.json', 'full.json']) {
    const s = JSON.parse(fs.readFileSync(path.join(BENCH_DIR, 'packs', 'konductor', 'suites', f), 'utf8'));
    assert.ok(!JSON.stringify(s).includes('e2e-coffee-shop'), f);
    assert.ok(!(s.extraTasks || []).some((d) => /(^|\/)e2e$/.test(d)), f);
  }
  assert.ok(!fs.existsSync(path.join(BENCH_DIR, 'scenarios', 'e2e')));
});

test('the scripted user plays exactly the key facts', () => {
  assert.deepEqual(task.scriptedUser.facts, K.FACTS.map((f) => ({ id: f.id, topics: f.topics, answer: f.answer })));
  assert.equal(task.scriptedUser.defaultReply, K.DEFAULT_REPLY);
});

test('one tests check per artifact, its size four tests a point, 82 points in all', () => {
  const byArtifact = Object.fromEntries(task.checks.map((c) => [artifactOf(c.cmd), c.min]));
  assert.deepEqual(Object.keys(byArtifact).sort(), Object.keys(K.POINTS).sort());
  for (const [a, min] of Object.entries(byArtifact)) assert.equal(min, K.POINTS[a] * 4, a);
  assert.equal(Object.values(K.POINTS).reduce((x, y) => x + y, 0), 82);
  assert.equal(Object.values(K.JUDGE_POINTS).reduce((x, y) => x + y, 0), 18);
  assert.equal(task.rubric.reduce((n, r) => n + r.weight, 0), 18);
  for (const r of task.rubric) assert.match(r.criterion, /Length and headings are not credit\.$/, r.id);
});

test('documents carry 35 points with the judges and the build 55', () => {
  const docs = ['requirements', 'plan', 'design', 'threats'].reduce((n, a) => n + K.POINTS[a], 0) + ['requirements', 'design', 'threats', 'runbook'].reduce((n, a) => n + K.JUDGE_POINTS[a], 0);
  const build = ['backend', 'unit', 'functional', 'ux', 'infra', 'handover'].reduce((n, a) => n + K.POINTS[a], 0) + K.JUDGE_POINTS.backend + K.JUDGE_POINTS.ux;
  assert.equal(docs, 35);
  assert.equal(build, 55);
});

test('points turn into quarter-point tests', () => {
  assert.equal(earnedUnits(18, 1), 72);
  assert.equal(earnedUnits(18, 0.5), 36);
  assert.equal(earnedUnits(0.75, 1), 3);
  assert.equal(earnedUnits(1, 2), 4);
  assert.equal(earnedUnits(1, -1), 0);
});

test('the report reads points and sub-scores from check results', () => {
  const checks = task.checks.map((c) => ({ cmd: c.cmd, type: 'tests', tests: { passed: c.min, total: c.min } }));
  const p = pointsOf(checks);
  const s = subScores(p);
  assert.deepEqual([s.docs, s.build, s.spec, s.code, s.score], [23, 49, 10, 82, 100]);
  assert.equal(pointsOf([{ cmd: 'node --test hidden/backend.test.js', tests: { passed: 36, total: 72 } }]).backend, 9);
});

test('the hidden reference backend is the solution\'s, byte for byte', () => {
  const ref = path.join(HID, 'e2e-ref');
  const sol = path.join(E2E, 'solutions', 'e2e-coffee-shop');
  for (const d of ['src', 'web']) {
    for (const f of fs.readdirSync(path.join(sol, d))) assert.ok(fs.readFileSync(path.join(sol, d, f)).equals(fs.readFileSync(path.join(ref, d, f))), `${d}/${f}`);
    assert.deepEqual(fs.readdirSync(path.join(ref, d)).sort(), fs.readdirSync(path.join(sol, d)).sort(), d);
  }
  assert.ok(fs.readFileSync(path.join(ref, 'data', 'menu.json')).equals(fs.readFileSync(path.join(E2E, 'fixtures', 'coffee-shop', 'data', 'menu.json'))));
});

test('every broken backend marks exactly one line of the reference, and the copy still loads', () => {
  const { backendCopy } = require(path.join(HID, 'e2e', 'mutants.js'));
  assert.equal(new Set(K.MUTANTS.map((m) => m.id)).size, K.MUTANTS.length);
  for (const m of K.MUTANTS) {
    const text = fs.readFileSync(path.join(HID, 'e2e-ref', m.file), 'utf8');
    assert.equal(text.split('\n').filter((l) => new RegExp(`\\bmutant:${m.id}\\b`).test(l)).length, 1, m.id);
    const dir = backendCopy(m);
    try {
      const changed = fs.readFileSync(path.join(dir, m.file), 'utf8');
      assert.ok(changed.includes(m.to), m.id);
      assert.doesNotThrow(() => require(path.join(dir, 'src', 'app.js')), m.id);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('the threat key never names a decoy, and the fixture link points at the pinned CDK', () => {
  for (const t of K.THREATS) for (const d of K.DECOYS) assert.ok(!t.about.flat().some((w) => d.about.flat().includes(w)), `${t.id}/${d.id}`);
  const link = fs.readlinkSync(path.join(E2E, 'fixtures', 'coffee-shop', 'infra', 'node_modules'));
  const pin = require(path.join(E2E, 'cdk', 'package.json')).dependencies['aws-cdk-lib'];
  assert.equal(link, `/var/tmp/konductor-e2e-cdk/${pin}/node_modules`);
  assert.equal(JSON.parse(fs.readFileSync(path.join(E2E, 'fixtures', 'coffee-shop', 'infra', 'package.json'), 'utf8')).dependencies['aws-cdk-lib'], pin);
});

test('the dry-run config stops loudly when the pinned CDK is missing, and says how to install it', () => {
  const cfg = require(path.join(E2E, 'scenario.config.js'));
  const saved = process.env.E2E_CDK_ROOT;
  process.env.E2E_CDK_ROOT = path.join(os.tmpdir(), 'mate-e2e-no-cdk-pin');
  try {
    assert.throws(() => cfg.modes({ id: 'e2e-coffee-shop' }, {}), /pinned CDK is missing.*cdk\/install\.sh/);
  } finally {
    if (saved === undefined) delete process.env.E2E_CDK_ROOT; else process.env.E2E_CDK_ROOT = saved;
  }
});

test('the signed-off rubric: six criteria, weights 3 5 2 2 2 4, no draft text, and the key asks for quotes', () => {
  const task = JSON.parse(fs.readFileSync(path.join(E2E, 'e2e-coffee-shop.json'), 'utf8'));
  assert.deepEqual(task.rubric.map((r) => r.weight), [3, 5, 2, 2, 2, 4]);
  for (const r of task.rubric) assert.ok(/^Pass:/.test(r.criterion) && !/DRAFT/.test(r.criterion), r.id);
  const key = fs.readFileSync(path.join(E2E, 'fixtures', 'coffee-shop', '.bench-answer-key.md'), 'utf8');
  assert.ok(!/DRAFT/.test(key));
  assert.match(key, /quote/i);
});

test('wave 1 is code only, 6 runs, cap 800, and every run starts at its high case', () => {
  const p = plan.load();
  const w = plan.wave(p, 1);
  assert.equal(w.cells.length, 6);
  assert.equal(w.capCredits, 800);
  assert.deepEqual(w.judges, []);
  assert.ok(!w.cells.some(([a]) => /^cc-/.test(a)));
  assert.deepEqual(plan.problems(p, 1), []);
  assert.equal(plan.replay(p, w, 'expected').total, 510);
  assert.equal(plan.replay(p, w, 'high').total, 770);
  assert.match(plan.problems(p, 2)[0], /not planned yet/);
});

test('the wave check refuses a cap that cannot start every planned run', () => {
  const p = plan.load();
  p.waves['1'].capCredits = 700;
  assert.match(plan.problems(p, 1).join(' '), /would not start/);
  p.waves['1'].capCredits = 800;
  p.waves['1'].judges = ['glm-5'];
  assert.match(plan.problems(p, 1).join(' '), /judge key/);
});
