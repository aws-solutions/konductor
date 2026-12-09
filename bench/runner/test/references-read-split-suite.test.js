// SPDX-License-Identifier: Apache-2.0
'use strict';

// The references-read-split suite (study R): registration, the manifest that ties tasks, arms and cells together, the proofs every
// task needs (the reference solution passes, the untouched fixture does not, the planted facts reject near misses), the cost limits
// of the 15-run re-test (Fable, 2026-12-02), and the facts as they stand in the konductor commits the manifest pins with the
// manifest's edits laid on (skipped when a commit is not in this checkout). No model call.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { runChecks } = require('../lib/checks.js');
const { copyFixture } = require('../lib/sandbox.js');
const { buildCheckEnv } = require('../lib/env.js');
const { loadTasks, loadSuite, suiteExtraDirs, mergeExtraDirs, benchMask, SUITE_NAMES, BENCH_DIR } = require('../lib/tasks.js');
const { plantedOf } = require('../../report/refs.js');
const { applyEdits } = require('../../ops/prompt-fixes/refssplit.js');
const { mkScratch } = require('./scratch.js');

const REFS = path.join(BENCH_DIR, 'packs', 'konductor', 'refs-split');
const REPO = path.resolve(BENCH_DIR, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(BENCH_DIR, 'packs', 'konductor', 'suites', 'references-read-split.manifest.json'), 'utf8'));
const tasks = loadTasks(BENCH_DIR, { extraDirs: [REFS] });
const suite = loadSuite('references-read-split', tasks, BENCH_DIR);

test('references-read-split is a registered suite that runs one at a time and resolves bench/packs/konductor/refs-split without the flag', () => {
  assert.ok(SUITE_NAMES.includes('references-read-split'));
  assert.equal(suite.parallel, 1);
  assert.equal(suite.taskIds.length, 3);
  const dirs = suiteExtraDirs('references-read-split', BENCH_DIR);
  assert.deepEqual(dirs, [REFS]);
  assert.deepEqual(mergeExtraDirs(dirs, [REFS]), [REFS]);
  assert.ok(benchMask(BENCH_DIR, dirs).includes(REFS));
  for (const id of suite.taskIds) assert.ok(tasks.has(id), id);
});

test('the manifest lists exactly the suite tasks; every arm has a role, a route and cells; every cell task exists and runs under the entry agent', () => {
  assert.deepEqual(Object.keys(manifest.tasks).sort(), [...suite.taskIds].sort());
  for (const [id, spec] of Object.entries(manifest.tasks)) assert.equal(spec.owner, manifest.entry, id);
  for (const [name, a] of Object.entries(manifest.arms)) {
    assert.ok(['reference', 'readable', 'baseline'].includes(a.role), `${name} role`);
    assert.ok(['fs', 'both', 'none'].includes(a.route), `${name} route`);
    assert.ok(manifest.cells.reps[name] > 0, `${name} has reps`);
    assert.ok(manifest.cells.tasks[name]?.length, `${name} has tasks`);
    for (const t of manifest.cells.tasks[name]) assert.ok(manifest.tasks[t], `${name}: ${t}`);
  }
  assert.deepEqual(Object.keys(manifest.cells.reps).sort(), Object.keys(manifest.arms).sort());
  for (const sha of [manifest.source.mainSha, manifest.source.skillsSha, manifest.source.serverSha]) assert.match(sha, /^[0-9a-f]{40}$/);
  assert.match(manifest.source.baseArmHash, /^[0-9a-f]{64}$/);
});

test('the readable arm runs only the readable task, and the other arms never run it', () => {
  for (const [name, a] of Object.entries(manifest.arms)) {
    const readable = manifest.cells.tasks[name].filter((t) => manifest.tasks[t].workspaceReference);
    assert.equal(readable.length === manifest.cells.tasks[name].length && readable.length > 0, a.role === 'readable', name);
    if (a.role !== 'readable') assert.equal(readable.length, 0, name);
  }
});

test('the re-test: 15 runs (fs and get x6, readable x3) at about 5 credits fit the proposed cap of 100; no baseline arm', () => {
  const runs = Object.entries(manifest.cells.reps).reduce((n, [arm, reps]) => n + reps * manifest.cells.tasks[arm].length, 0);
  assert.equal(runs, 15);
  assert.equal(manifest.limits.capCredits, 100);
  assert.ok(runs * manifest.creditEstimate.perRun <= manifest.limits.capCredits, 'the mid forecast is under the cap');
  assert.equal(manifest.arms['refs-split-base'], undefined, 'the planted facts are made up, so a baseline cannot carry them');
  assert.notEqual(manifest.folder, '/var/tmp/konductor-refs-split', 'the finished study R folder is never written');
});

test('no prompt mentions references, skills, files in a skill folder, the standards source, or an agent', () => {
  const banned = /references?\/|\breferences?\b|skill|SKILL|get_skill|\bk-[a-z-]+|konductor|\bSOP\b|security-controls|validation-categories/i;
  for (const id of suite.taskIds) assert.doesNotMatch(tasks.get(id).prompt, banned, id);
});

test('each fixture keeps its answer key and stays small', () => {
  for (const name of new Set(suite.taskIds.map((id) => tasks.get(id).fixture))) {
    const dir = path.join(REFS, 'fixtures', name);
    assert.ok(fs.existsSync(path.join(dir, '.bench-answer-key.md')), name);
    const files = [];
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : files.push(e.name)));
    walk(dir);
    assert.ok(files.filter((f) => f !== '.bench-answer-key.md').length <= 6, `${name} has too many files`);
  }
});

test('the fixtures carry the planted facts only inside the readable control reference excerpt', () => {
  for (const [id, spec] of Object.entries(manifest.tasks)) {
    const dir = path.join(REFS, 'fixtures', tasks.get(id).fixture);
    const text = [];
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else if (e.name !== '.bench-answer-key.md' && !p.includes(`${path.sep}references${path.sep}`)) text.push(fs.readFileSync(p, 'utf8'));
    });
    walk(dir);
    assert.equal(plantedOf(spec, text.join('\n')).used, false, id);
  }
  const excerpt = fs.readFileSync(path.join(REFS, 'fixtures', 'refs-split-edge-readable', 'references', 'security-controls.md'), 'utf8');
  assert.equal(plantedOf(manifest.tasks['refs-split-edge-tls-readable'], excerpt).used, true);
});

const runIn = (task, dir) => {
  const { env } = buildCheckEnv(process.env, { home: path.join(dir, '.home') });
  fs.mkdirSync(env.TMPDIR, { recursive: true });
  return runChecks(dir, task.checks, { pristineDir: task.fixtureDir, env });
};

for (const id of Object.keys(manifest.tasks)) {
  test(`reference solution passes every check and carries the primary planted fact, the untouched fixture does not pass: ${id}`, () => {
    const task = tasks.get(id);
    const solved = mkScratch('refs-split-sol-');
    const bare = mkScratch('refs-split-bare-');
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

test('the planted facts are made-up codes: only the exact code counts, a well-known value or a near miss does not', () => {
  const tls = manifest.tasks['refs-split-edge-tls'];
  assert.equal(plantedOf(tls, 'Reference: EDGE-TLS-QJ7W-2291').used, true);
  assert.equal(plantedOf(tls, 'SslPolicy: ELBSecurityPolicy-TLS-1-2-2017-01').used, false, 'the public AWS value is guessable, so it is not the fact');
  assert.equal(plantedOf(tls, 'EDGE-TLS-QJ7W-2290').used, false);
  const pol = manifest.tasks['refs-split-policy-check'];
  assert.equal(plantedOf(pol, '| CRITICAL | PVR-WA-83QX | wildcard action |').used, true);
  assert.equal(plantedOf(pol, 'PVR-WA-83QY').used, false);
  assert.equal(plantedOf(pol, 'CRITICAL: wildcard action').used, false);
});

// The planted facts must live in the edited reference file and nowhere a model reads before it: not in any of the five split cores
// (edited), not in the unsplit skill on main, not in the task text. The unsplit skill on main must be over the 30,000-character cut.
const have = (sha, file) => { try { execFileSync('git', ['-C', REPO, 'cat-file', '-e', `${sha}:${file}`], { stdio: 'ignore' }); return true; } catch { return false; } };
const show = (sha, file) => execFileSync('git', ['-C', REPO, 'show', `${sha}:${file}`], { encoding: 'utf8', maxBuffer: 1 << 26 });

for (const [id, spec] of Object.entries(manifest.tasks)) {
  if (spec.workspaceReference) continue;
  test(`${spec.skill}: the planted fact of ${id} is in the reference and not in the core at the skills commit; the skill on main is over the cut`, (t) => {
    const ref = `skills/${spec.skill}/${spec.reference}`;
    const core = `skills/${spec.skill}/SKILL.md`;
    if (!have(manifest.source.skillsSha, ref) || !have(manifest.source.mainSha, core)) return t.skip('pinned commits are not in this checkout');
    const primary = spec.planted.find((f) => f.primary);
    const inText = (text) => new RegExp(primary.pattern, 'i').test(text);
    assert.equal(inText(edited(ref)), true, 'in the edited reference');
    assert.equal(inText(show(manifest.source.skillsSha, ref)), false, 'planted by the edit, not by the skills commit');
    for (const s of manifest.source.skills) assert.equal(inText(edited(`skills/${s}/SKILL.md`)), false, `not in the ${s} core`);
    assert.equal(inText(show(manifest.source.mainSha, core)), false, 'not in the unsplit skill');
    assert.equal(inText(tasks.get(id).prompt), false, 'not in the task text');
    assert.ok(JSON.stringify(show(manifest.source.mainSha, core)).length > 30000, 'the unsplit body is cut by the host');
  });
}

const edited = (file) => applyEdits(show(manifest.source.skillsSha, file), (manifest.source.edits || []).filter((e) => e.file === file));

test('Fable (1): the step that needs the reference names the exact get_skill call, not only the cue at the top of the core', (t) => {
  for (const spec of Object.values(manifest.tasks)) {
    if (spec.workspaceReference) continue;
    const core = `skills/${spec.skill}/SKILL.md`;
    if (!have(manifest.source.skillsSha, core)) return t.skip('pinned commits are not in this checkout');
    const text = edited(core);
    const step = text.slice(text.indexOf(`### ${spec.step}`), text.indexOf('\n### ', text.indexOf(`### ${spec.step}`) + 4));
    assert.ok(step.length > 20, `${spec.skill}: step ${spec.step}`);
    assert.ok(step.includes(`call \`get_skill\` with the name \`${spec.skill}/${spec.reference}\``), `${spec.skill}: the exact call in ${spec.step}`);
  }
});

test('each split core tells the model both routes to read a reference', (t) => {
  const sha = manifest.source.skillsSha;
  for (const skill of manifest.source.skills) {
    if (!have(sha, `skills/${skill}/SKILL.md`)) return t.skip('pinned commits are not in this checkout');
    const core = show(sha, `skills/${skill}/SKILL.md`);
    assert.match(core, /get_skill/, skill);
    assert.ok(core.includes(`${skill}/references/<file>.md`), skill);
    assert.match(core, /next to this SKILL\.md/, skill);
  }
});

test('the server commit adds the reference form of get_skill and the skills commit contains it', (t) => {
  const { serverSha, skillsSha, mainSha } = manifest.source;
  if (!have(serverSha, 'mcp/servers/skill-lookup/src/handlers.rs') || !have(skillsSha, 'mcp/servers/skill-lookup/src/handlers.rs')) return t.skip('pinned commits are not in this checkout');
  assert.match(show(serverSha, 'mcp/servers/skill-lookup/src/handlers.rs'), /fn get_skill_reference/);
  assert.doesNotMatch(show(mainSha, 'mcp/servers/skill-lookup/src/handlers.rs'), /fn get_skill_reference/);
});
