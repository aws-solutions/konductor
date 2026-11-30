// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { coveringSentence, briefSkills, runFacts, replay, ruleTexts } = require('../../ops/prompt-fixes/skill-routing-replay.js');
const { BASE } = require('../../ops/prompt-fixes/edits.js');

const CODE_RUN = { codeWrite: true, fileChange: true, spawn: false };

test('coveringSentence: a unit counts only next to a trigger the run meets; the nearest trigger owns the unit', () => {
  const joined = 'Load `delegation-protocol` before your first spawn and `verification` before reporting done.';
  assert.equal(coveringSentence(joined, 'verification', CODE_RUN), null, '"before reporting done" is not a recorded checkpoint');
  assert.equal(coveringSentence(joined, 'verification', { ...CODE_RUN, spawn: true }), null, 'the spawn trigger belongs to delegation-protocol');
  assert.equal(coveringSentence(joined, 'delegation-protocol', { ...CODE_RUN, spawn: true }), joined);
  const c1 = 'Before your first code or test write, load `verification` and `code-review`, on any stack: follow `verification` up to your final reply.';
  assert.equal(coveringSentence(c1, 'code-review', CODE_RUN), c1);
  assert.equal(coveringSentence(c1, 'code-review', { codeWrite: false, fileChange: true, spawn: false }), null, 'a run with no code write does not meet it');
  const sc = '- Before a final reply that follows a file change: did I load `verification`, and `code-review` for code? If not, load them now.';
  assert.match(coveringSentence(sc, 'verification', { codeWrite: false, fileChange: true, spawn: false }), /^- Before a final reply/);
  assert.equal(coveringSentence('The NEVER rules and publish authorization (`code-review`) yield to none of these.', 'code-review', CODE_RUN), null, 'a name with no trigger');
});

test('briefSkills: the code row, the "For code, name" clause, and the stack names only under the stack condition', () => {
  const oldDw = '| code | yes, unless Verification Protocol item 2 exempts it | none |\n\nName the same checker skill in the brief, and `backend-review` or `frontend-review` for code under the same stack condition; otherwise ask for a review against the codebase\'s conventions.';
  const newDw = '| code | yes, unless Verification Protocol item 2 exempts it | `code-review`, done by you |\n\nName the same checker skill in the brief. For code, name `code-review`, plus `backend-review` or `frontend-review` under the same stack condition, and ask for a review against the codebase\'s conventions as well.';
  assert.deepEqual(briefSkills(oldDw, false), []);
  assert.deepEqual(briefSkills(oldDw, true), ['backend-review', 'frontend-review']);
  assert.deepEqual(briefSkills(newDw, false), ['code-review']);
  assert.deepEqual(briefSkills(newDw, true), ['code-review', 'backend-review', 'frontend-review']);
});

test('runFacts: changed files against the fixture, code writes, skill loads, reviewer briefs and the stack', () => {
  const d = mkScratch('srr-');
  const fixture = path.join(d, 'fixture');
  const run = path.join(d, 'run');
  for (const [root, body] of [[fixture, 'a'], [path.join(run, 'workspace'), 'b']]) {
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'x.js'), body);
    fs.writeFileSync(path.join(root, 'README.md'), 'same');
    fs.writeFileSync(path.join(root, 'package.json'), '{"name":"p"}');
  }
  fs.mkdirSync(path.join(run, 'workspace', '.kiro'));
  fs.writeFileSync(path.join(run, 'workspace', '.kiro', 'noise.json'), '{}');
  const ev = (update) => JSON.stringify({ data: { update } });
  fs.writeFileSync(path.join(run, 'stream.jsonl'), [
    ev({ sessionUpdate: 'tool_call', title: '@konductor-skills/get_skill', rawInput: { name: 'verification' } }),
    ev({ sessionUpdate: 'tool_call', title: 'Sub-agent: k-developer', rawInput: { name: 'k-developer', prompt: 'TASK: review\nREQUIRED SKILLS: none; review against codebase conventions.\n' } }),
    'not json',
  ].join('\n'));
  const f = runFacts(run, fixture);
  assert.deepEqual(f.changed, ['src/x.js']);
  assert.equal(f.codeWrite, true);
  assert.equal(f.fileChange, true);
  assert.equal(f.spawn, true);
  assert.deepEqual(f.loaded, ['verification']);
  assert.deepEqual(f.briefs, [{ line: 2, agent: 'k-developer', required: 'none; review against codebase conventions.' }]);
  assert.equal(f.stackMet, false);
});

// The real replay over the recorded v4 runs (skipped when this host has no run folder or this clone lacks c042c7ba).
const repo = path.join(__dirname, '..', '..', '..');
const RUNS = '/var/tmp/konductor-prompt-fix-v4/runs';
const hasBase = spawnSync('git', ['-C', repo, 'cat-file', '-e', `${BASE}^{commit}`]).status === 0;
test('the replay: the v4 rules reach 0 of the 19 missed loads, the v5q rules reach 19 of 19, and every rebuilt brief names code-review', { skip: (!hasBase || !fs.existsSync(RUNS)) && 'no recorded v4 runs or no c042c7ba here' }, () => {
  const r = replay(ruleTexts(repo), RUNS, repo);
  assert.equal(r.runs.length, 10, 'the 10 hard code runs');
  assert.equal(r.units.length, 19);
  assert.equal(r.units.filter((u) => u.old).length, 0);
  assert.equal(r.units.filter((u) => u.new).length, 19);
  assert.ok(r.briefs.length >= 3);
  for (const b of r.briefs) assert.ok(b.newSkills.includes('code-review') && !b.oldSkills.includes('code-review'), `${b.run} L${b.line}`);
});
