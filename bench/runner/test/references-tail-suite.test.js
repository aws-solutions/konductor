// SPDX-License-Identifier: Apache-2.0
'use strict';

// The references-tail suite (study T): registration, the manifest that ties ten tail-fact tasks to two arms and 40 cells, the proofs every
// task needs (the reference solution passes and carries the fact, the untouched fixture does not, the facts reject near misses), the
// cost limits that keep 40 runs under the approved cap of 300, and the facts as they stand in the konductor commit study R pins (skipped
// when the commit is not in this checkout). No model call.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { runChecks } = require('../lib/checks.js');
const { copyFixture } = require('../lib/sandbox.js');
const { buildCheckEnv } = require('../lib/env.js');
const { loadTasks, loadSuite, suiteExtraDirs, SUITE_NAMES, BENCH_DIR } = require('../lib/tasks.js');
const { plantedOf } = require('../../report/refs.js');
const { mkScratch } = require('./scratch.js');

const REFS = path.join(BENCH_DIR, 'packs', 'konductor', 'refs-tail');
const REPO = path.resolve(BENCH_DIR, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(BENCH_DIR, 'packs', 'konductor', 'suites', 'references-tail.manifest.json'), 'utf8'));
const rManifest = JSON.parse(fs.readFileSync(path.join(BENCH_DIR, 'packs', 'konductor', 'suites', 'references-read-split.manifest.json'), 'utf8'));
const tasks = loadTasks(BENCH_DIR, { extraDirs: [REFS] });
const suite = loadSuite('references-tail', tasks, BENCH_DIR);
const SKILLS = rManifest.source.skills;

test('references-tail is a registered suite that runs one at a time and resolves bench/packs/konductor/refs-tail without the flag', () => {
  assert.ok(SUITE_NAMES.includes('references-tail'));
  assert.equal(suite.parallel, 1);
  assert.equal(suite.taskIds.length, 10);
  assert.deepEqual(suiteExtraDirs('references-tail', BENCH_DIR), [REFS]);
  for (const id of suite.taskIds) assert.ok(tasks.has(id), id);
});

test('the manifest lists exactly the suite tasks; each of the five skills has one core task and one reference task, e2e and test coverage included', () => {
  assert.deepEqual(Object.keys(manifest.tasks).sort(), [...suite.taskIds].sort());
  for (const skill of SKILLS) {
    const mine = Object.values(manifest.tasks).filter((t) => t.skill === skill);
    assert.deepEqual(mine.map((t) => t.kind).sort(), ['core', 'reference'], skill);
  }
  for (const [id, spec] of Object.entries(manifest.tasks)) {
    assert.equal(spec.owner, tasks.get(id).target, `${id}: the manifest owner is the task's target agent`);
    assert.ok(spec.planted.some((f) => f.primary), `${id} has a primary fact`);
    assert.equal(Boolean(spec.reference), spec.kind === 'reference', `${id}: a reference task names its reference file`);
  }
});

// Fable, 2026-12-03: four tasks targeted k-architect, whose skillNames hold neither e2e-test-strategy nor test-coverage-analysis, so every
// get_skill call of those 16 runs was refused by the server's --skill-name-filter. The target agent must list the task's skill.
const have = (sha, file) => { try { execFileSync('git', ['-C', REPO, 'cat-file', '-e', `${sha}:${file}`], { stdio: 'ignore' }); return true; } catch { return false; } };
test("each task's target agent lists the task's skill in its skillNames at study R's main commit (the server filters get_skill by them)", (t) => {
  const sha = rManifest.source.mainSha;
  for (const [id, spec] of Object.entries(manifest.tasks)) {
    const file = `agents/${spec.owner}.agent-spec.json`;
    if (!have(sha, file)) return t.skip('the pinned main commit is not in this checkout');
    const agent = JSON.parse(execFileSync('git', ['-C', REPO, 'show', `${sha}:${file}`], { encoding: 'utf8' }));
    assert.ok(agent.dependencies.skills.skillNames.includes(spec.skill), `${id}: ${spec.owner} does not list ${spec.skill}`);
  }
  for (const id of ['tail-e2e-priority', 'tail-e2e-schedule', 'tail-tca-readiness', 'tail-tca-mix']) assert.equal(manifest.tasks[id].owner, 'k-quality-assurance', id);
});

test('the re-test of the four tasks (Fable, 2026-12-03): 2 split and 1 baseline run each, 12 runs, whose high forecast fits the proposed cap of 50, in their own folder; 3 split reps at cap 70 is the alternative', () => {
  const r = manifest.retest;
  assert.deepEqual(r.tasks, ['tail-e2e-priority', 'tail-e2e-schedule', 'tail-tca-readiness', 'tail-tca-mix']);
  assert.equal(r.capCredits, 50);
  assert.notEqual(r.folder, '/var/tmp/konductor-refs-tail', 'the finished study T folder is never written');
  assert.deepEqual(r.reps, { 'refs-tail-split': 2, 'refs-tail-base': 1 });
  const runs = r.tasks.length * (r.reps['refs-tail-split'] + r.reps['refs-tail-base']);
  assert.equal(runs, 12);
  assert.ok(runs * r.perRun * manifest.creditEstimate.highFactor <= r.capCredits, 'the high forecast is under the cap');
  assert.deepEqual([r.alternative.splitReps, r.alternative.capCredits], [3, 70]);
});

test('40 runs at the hard run limit stay under the approved cap of 300 credits, and the mid and high forecasts leave room', () => {
  const runs = Object.entries(manifest.cells.reps).reduce((n, [arm, reps]) => n + reps * manifest.cells.tasks[arm].length, 0);
  assert.equal(runs, 40);
  assert.equal(manifest.limits.capCredits, 300);
  assert.ok(runs * manifest.limits.runLimitCredits <= manifest.limits.capCredits);
  assert.ok(runs * manifest.creditEstimate.perRun * manifest.creditEstimate.highFactor <= manifest.limits.capCredits);
  assert.deepEqual(Object.keys(manifest.arms).sort(), Object.keys(manifest.cells.reps).sort());
  for (const a of Object.values(manifest.arms)) assert.ok(['reference', 'baseline'].includes(a.role));
});

test('no prompt mentions references, skills, files in a skill folder, the standards source, or an agent', () => {
  const banned = /references?\/|\breferences?\b|skill|SKILL|get_skill|\bk-[a-z-]+|konductor|\bSOP\b|security-controls|stage-details|patterns\.md|validation-categories/i;
  for (const id of suite.taskIds) assert.doesNotMatch(tasks.get(id).prompt, banned, id);
});

test('each fixture keeps its answer key, stays small, and carries no planted fact', () => {
  for (const [id, spec] of Object.entries(manifest.tasks)) {
    const dir = path.join(REFS, 'fixtures', tasks.get(id).fixture);
    assert.ok(fs.existsSync(path.join(dir, '.bench-answer-key.md')), id);
    const text = [];
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else if (e.name !== '.bench-answer-key.md') text.push(fs.readFileSync(p, 'utf8'));
    });
    walk(dir);
    assert.ok(text.length <= 6, `${id} has too many files`);
    assert.equal(plantedOf(spec, text.join('\n')).used, false, id);
  }
});

const runIn = (task, dir) => {
  const { env } = buildCheckEnv(process.env, { home: path.join(dir, '.home') });
  fs.mkdirSync(env.TMPDIR, { recursive: true });
  return runChecks(dir, task.checks, { pristineDir: task.fixtureDir, env });
};

for (const id of Object.keys(manifest.tasks)) {
  test(`reference solution passes every check and carries the primary fact, the untouched fixture does not pass: ${id}`, () => {
    const task = tasks.get(id);
    const solved = mkScratch('refs-tail-sol-');
    const bare = mkScratch('refs-tail-bare-');
    try {
      copyFixture(task.fixtureDir, solved);
      fs.cpSync(path.join(REFS, 'solutions', id), solved, { recursive: true });
      assert.deepEqual(runIn(task, solved).filter((c) => !c.passed), []);
      const artifact = fs.readFileSync(path.join(solved, manifest.tasks[id].artifact), 'utf8');
      assert.equal(plantedOf(manifest.tasks[id], artifact).used, true);
      copyFixture(task.fixtureDir, bare);
      assert.ok(runIn(task, bare).some((c) => !c.passed), 'doing nothing must not pass');
    } finally {
      fs.rmSync(solved, { recursive: true, force: true });
      fs.rmSync(bare, { recursive: true, force: true });
    }
  });
}

test('the facts reject near misses', () => {
  const f = (id, text) => plantedOf(manifest.tasks[id], text).used;
  // dashes: any em or en dash fails, a short or empty text fails
  assert.equal(f('tail-humanize-dashes', `${'A plain sentence about the dashboard. '.repeat(6)}`), true);
  assert.equal(f('tail-humanize-dashes', `${'A plain sentence about the dashboard. '.repeat(6)} It is fast \u2014 and simple.`), false);
  assert.equal(f('tail-humanize-dashes', `${'A plain sentence about the dashboard. '.repeat(6)} Filter by region \u2013 no setup.`), false);
  assert.equal(f('tail-humanize-dashes', 'Short.'), false);
  // hyphens: dropped in predicate position, kept before a noun
  assert.equal(f('tail-humanize-hyphens', 'The high-quality, data-driven report. The report is high quality and the method is data driven.'), true);
  assert.equal(f('tail-humanize-hyphens', 'The high-quality, data-driven report. The report is high-quality and the method is data driven.'), false);
  assert.equal(f('tail-humanize-hyphens', 'The high quality, data driven report. The report is high quality and the method is data driven.'), false);
  // overall score: the weighted 63, not the plain average 60
  assert.equal(f('tail-policy-overall', 'Overall score = 0.30x90 + 0.25x50 + 0.25x70 + 0.20x30 = 63.'), true);
  assert.equal(f('tail-policy-overall', 'The overall score is 60, the average of the four.'), false);
  // tables: the exact column order
  assert.equal(f('tail-policy-gap-table', '| Threat ID | Threat Description | Assigned Controls | Mitigation Status | Gap Analysis |'), true);
  assert.equal(f('tail-policy-gap-table', '| Threat ID | Threat | Status | Controls | Gap |'), false);
  assert.equal(f('tail-iam-threat-map', '| Threat ID | Threat Description | Severity | Mitigation | Policy/Control | Validation Method |'), true);
  assert.equal(f('tail-iam-threat-map', '| Threat ID | Threat Description | Mitigation | Severity | Policy/Control | Validation Method |'), false);
  // e2e priority: the weighted 7.6 and 5.5 with their levels, not equal weights (8.0 and 5.0)
  assert.equal(f('tail-e2e-priority', 'A: 7.6 (P1). B: 5.5 (P2).'), true);
  assert.equal(f('tail-e2e-priority', 'A: 8.0 (P0). B: 5.0 (P2).'), false);
  assert.equal(f('tail-e2e-schedule', 'Merge: 15-30 minutes. Staging: 30-60 minutes.'), true);
  assert.equal(f('tail-e2e-schedule', 'Merge: 10 minutes. Staging: 60 minutes.'), false);
  assert.equal(f('tail-tca-readiness', 'Lambda handlers: 85% unit. API workflows: 90% E2E.'), true);
  assert.equal(f('tail-tca-readiness', 'Lambda handlers: 80% unit. API workflows: 90% E2E.'), false);
  assert.equal(f('tail-iam-tls', 'SslPolicy: ELBSecurityPolicy-TLS-1-2-2017-01'), true);
  assert.equal(f('tail-iam-tls', 'SslPolicy: ELBSecurityPolicy-TLS13-1-2-2021-06'), false);
  assert.equal(f('tail-tca-mix', '| Integration tests | 35-45% | the flows |'), true);
  assert.equal(f('tail-tca-mix', '| Integration tests | 20% | the flows |'), false);
});

// Each fact must be where the task kind says: a core fact in the core of its skill, a reference fact in the reference and not in the core.
// The facts of the two reused tasks (the tasks of study R) are checked there too; a core fact is checked at the skills commit of study R.
const show = (sha, file) => execFileSync('git', ['-C', REPO, 'show', `${sha}:${file}`], { encoding: 'utf8', maxBuffer: 1 << 26 });
// The text that states each core or reference fact, as a regex on the skill text (a different shape from the answer pattern).
const WHERE = {
  'tail-humanize-dashes': /final rewrite contains no em dashes/,
  'tail-humanize-hyphens': /Keep attributive-position hyphens; drop them/,
  'tail-policy-overall': /Overall Score = \(IAM Policy Score . 0\.30\)/,
  'tail-policy-gap-table': /Create table with columns: Threat ID, Threat Description, Assigned Controls, Mitigation Status, Gap Analysis/,
  'tail-iam-threat-map': /a table of Threat ID, Threat Description, Severity, Mitigation, Policy\/Control and Validation Method/,
  'tail-iam-tls': /ELBSecurityPolicy-TLS-1-2-2017-01/,
  'tail-e2e-priority': /Priority Score = \(Business Impact . 0\.4\) \+ \(Technical Risk . 0\.3\) \+ \(Change Type Weight . 0\.3\)/,
  'tail-e2e-schedule': /Execution time: 15-30 minutes/,
  'tail-tca-readiness': /Hybrid \(serverless\) \| Lambda handlers 85% unit/,
  'tail-tca-mix': /Integration Tests: 35-45%/,
};
for (const [id, spec] of Object.entries(manifest.tasks)) {
  test(`${spec.skill}: the fact of ${id} is in the ${spec.kind === 'core' ? 'core' : 'reference and not in the core'} at the skills commit`, (t) => {
    const sha = rManifest.source.skillsSha;
    const core = `skills/${spec.skill}/SKILL.md`;
    const where = WHERE[id];
    assert.ok(where, `no location pattern for ${id}`);
    if (!have(sha, core)) return t.skip('the pinned skills commit is not in this checkout');
    const coreText = show(sha, core);
    if (spec.kind === 'core') {
      assert.match(coreText, where, 'in the core');
    } else {
      assert.doesNotMatch(coreText, where, 'not in the core');
      const refs = execFileSync('git', ['-C', REPO, 'ls-tree', '--name-only', sha, `skills/${spec.skill}/references/`], { encoding: 'utf8' }).split('\n').filter(Boolean);
      assert.ok(refs.some((f) => where.test(show(sha, f))), 'in a reference file');
    }
  });
}
