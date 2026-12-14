// SPDX-License-Identifier: Apache-2.0
'use strict';

// The selection test (`cap trigger --mode proxy`) reads a skill's trigger queries: requests where the skill should load and near
// misses where it should not. The queries for these four skills are in bench/skill-evals/skills/<skill>/queries.json
// (skill-creator format, [{query, should_trigger}]); `cap import` turns them into the draft file `cap trigger --queries` reads.
// This test pins that they are usable: enough of each kind, none naming the skill, no duplicates, the sibling pair
// trade-off-evaluator / decision-research near-missing each other, and the whole free path (import, then the proxy dry run) works.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const REPO = path.join(__dirname, '..', '..', '..');
const BENCH_JS = path.join(REPO, 'bench', 'runner', 'bench.js');
const SKILLS = ['code-review', 'program-planning', 'trade-off-evaluator', 'decision-research'];
const MIN_EACH = 8;
// The proxy test on Kiro CLI makes two model calls per query and repeat: one writes the find_skills arguments, one picks.
const CALLS_PER_QUERY_REP = 2;

const queriesOf = (skill) => JSON.parse(fs.readFileSync(path.join(REPO, 'bench', 'skill-evals', 'skills', skill, 'queries.json'), 'utf8'));
const cap = (args, env = {}) => spawnSync(process.execPath, [BENCH_JS, 'cap', ...args], { cwd: REPO, encoding: 'utf8', env: { ...process.env, ...env } });

for (const skill of SKILLS) {
  test(`${skill}: queries.json has enough should-load and near-miss requests, none naming the skill, no duplicates`, () => {
    const q = queriesOf(skill);
    assert.ok(Array.isArray(q));
    for (const r of q) {
      assert.equal(typeof r.query, 'string');
      assert.equal(typeof r.should_trigger, 'boolean');
      assert.ok(r.query.length >= 25, `too short to be a request: ${r.query}`);
    }
    assert.ok(q.filter((r) => r.should_trigger).length >= MIN_EACH, 'too few should-load requests');
    assert.ok(q.filter((r) => !r.should_trigger).length >= MIN_EACH, 'too few near-miss requests');
    assert.equal(new Set(q.map((r) => r.query)).size, q.length, 'a request appears twice');
    const named = q.filter((r) => [skill, skill.replace(/-/g, ' ')].some((n) => r.query.toLowerCase().includes(n)));
    assert.deepEqual(named.map((r) => r.query), [], 'a request names the skill: it would load it for the name, not for the need');
  });
}

test('the sibling pair near-misses each other: a trade-off request is a near miss of decision-research and the reverse', () => {
  const none = (skill) => queriesOf(skill).filter((r) => !r.should_trigger).map((r) => r.query);
  assert.ok(none('decision-research').some((t) => /trade-off|matrix/i.test(t)), 'decision-research has no trade-off near miss');
  assert.ok(none('trade-off-evaluator').some((t) => /research|sources/i.test(t)), 'trade-off-evaluator has no research near miss');
});

test('the free path works for each skill: cap import accepts the queries, then the proxy dry run plans two calls per query and repeat and makes none', () => {
  const out = mkScratch('skill-trigger-queries-');
  const sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout.trim();
  for (const skill of SKILLS) {
    const q = queriesOf(skill);
    const imp = cap(['import', '--from', path.join('bench', 'skill-evals', 'skills', skill, 'queries.json'), '--cap', `skill:${skill}`, '--out', out, '--repo-root', REPO]);
    assert.equal(imp.status, 0, imp.stderr);
    assert.match(imp.stdout, new RegExp(`imported ${q.length} queries \\(${q.filter((r) => r.should_trigger).length} load, ${q.filter((r) => !r.should_trigger).length} none\\)`));
    const draft = path.join(out, 'drafts', `skill-${skill}.json`);
    const plan = cap(['trigger', '--cap', `skill:${skill}`, '--mode', 'proxy', '--queries', draft, '--base', sha, '--repo-root', REPO, '--out', path.join(out, 'trig'), '--reps', '2', '--dry-run']);
    assert.equal(plan.status, 0, plan.stderr + plan.stdout);
    assert.match(plan.stdout, new RegExp(`up to ${q.length * 2 * CALLS_PER_QUERY_REP} model call\\(s\\) \\(${q.length} queries x 2 rep\\(s\\)\\)`));
    assert.match(plan.stdout, /No model call was made\./);
  }
});
