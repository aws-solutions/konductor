// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-414: `cap skill-author --skill-from DIR --from-source FILE` drafts a baseline for a skill that lives outside this
// repository (free, no model call). The skill is staged like `cap keep-prune --skill-from`; the source carries the
// skill's trigger queries (`queries`) because an outside skill has no bench/skill-evals folder.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { verifyBaselines } = require('../../cap/baselineverify.js');

const BENCH_JS = path.join(__dirname, '..', 'bench.js');
const NAME = 'plan-check';
const SKILL_MD = [
  '---', `name: ${NAME}`, 'description: Use when asked to check a plan before release.', '---', '', '# Plan Check', '',
  'Always confirm the rollback step exists before release.',
  'Report the plan length in a single opening line.',
  'Flag every external dependency that has no named owner.',
  'Ask for a measured figure behind every latency promise.',
  'Keep each finding tied to the plan section it came from.', '',
].join('\n');
const LONG = 'Our team is about to release a small change to the billing service next Tuesday, and the plan below lists the steps, the people involved, the systems it touches and the checks we intend to run before and after the release goes out to customers.';
const task = (n) => ({ title: `Plan ${n}`, section: 'Plan Check', prompt: `${LONG} (case ${n})`, why: 'tests the checks',
  rubric: [[1, 'Asks where the rollback step is.'], [3, 'Names each dependency with no owner.'], [4, 'Asks for a measured latency figure.'], [1, 'Says the release waits for a rollback.'], [5, 'Ties each finding to a plan section.']] });
const queries = [
  ...[1, 2, 3, 4, 5, 6].map((i) => ({ query: `Please look over release plan number ${i} for gaps before we ship it.`, should_trigger: true })),
  ...[1, 2, 3, 4, 5, 6].map((i) => ({ query: `Write the release notes for version ${i} of the app.`, should_trigger: false })),
];
const source = () => ({
  skill: NAME, request_context: 'A request to check a release plan.', writtenBy: 'a person', queries,
  rules: [
    { c: 'useful', q: 'Always confirm the rollback step exists before release.', o: 'Checks for a rollback step.', h: 'Any plan.' },
    { c: 'style', q: 'Report the plan length in a single opening line.', o: 'Opens with the length.', h: 'Any plan.' },
    { c: 'useful', q: 'Flag every external dependency that has no named owner.', o: 'Flags ownerless dependencies.', h: 'A plan with vendors.' },
    { c: 'useful', q: 'Ask for a measured figure behind every latency promise.', o: 'Asks for data.', h: 'A plan with a latency claim.' },
    { c: 'generic', q: 'Keep each finding tied to the plan section it came from.', o: 'Points to the section.', h: 'Any plan.' },
  ],
  batches: { a: [1, 2, 3, 4, 5, 6, 7, 8].map(task), b: [9, 10, 11, 12, 13, 14, 15, 16].map(task) },
});

/** A folder holding the outside skill, a source file for it and an empty drafts folder. */
function rig(t, src = source()) {
  const root = mkScratch('ksa-out-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, NAME));
  fs.writeFileSync(path.join(root, NAME, 'SKILL.md'), SKILL_MD);
  fs.writeFileSync(path.join(root, 'source.json'), JSON.stringify(src));
  return { root, skillDir: path.join(root, NAME), sourceFile: path.join(root, 'source.json'), out: path.join(root, 'drafts') };
}

const author = (r, extra = []) => spawnSync(process.execPath, [BENCH_JS, 'cap', 'skill-author', '--skill-from', r.skillDir, '--from-source', r.sourceFile, '--out', r.out, ...extra], { encoding: 'utf8', timeout: 60000 });

test('an outside skill folder and a source become a draft baseline the frozen verifier passes', (t) => {
  const r = rig(t);
  const run = author(r);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /verifier problems: 0/);
  const files = fs.readdirSync(path.join(r.out, NAME)).sort();
  assert.deepEqual(files, ['rules.json', 'selection.json', 'tasks-a.buckets.json', 'tasks-a.json', 'tasks-b.buckets.json', 'tasks-b.json']);
  const sel = JSON.parse(fs.readFileSync(path.join(r.out, NAME, 'selection.json'), 'utf8'));
  assert.equal(sel.requests.length, 10);
  assert.deepEqual(verifyBaselines({ dir: r.out, skillsDir: path.dirname(r.skillDir) }).problems, []);
});

test('the outside skill folder gives the skill name, and a source for another name is refused', (t) => {
  const r = rig(t, { ...source(), skill: 'other-name' });
  const run = author(r);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /is for other-name, not plan-check/);
  assert.equal(fs.existsSync(r.out), false);
});

test('an outside skill with no queries in its source is refused, naming the field', (t) => {
  const { queries: _q, ...noQueries } = source();
  const r = rig(t, noQueries);
  const run = author(r);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /queries/);
});

test('--skill-from with a paid author run is refused: the paid call stays the owner\'s', (t) => {
  const r = rig(t);
  const run = spawnSync(process.execPath, [BENCH_JS, 'cap', 'skill-author', '--skill-from', r.skillDir, '--cap', '10', '--out', r.out], { encoding: 'utf8', timeout: 60000 });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /--from-source/);
});
