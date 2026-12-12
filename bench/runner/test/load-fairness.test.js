// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fairMustLoad, RULES } = require('../lib/load-fairness.js');
const { loadCheckOf } = require('../lib/load-check.js');
const { loadTaskFiles } = require('../../authoring/files.js');

test('fairMustLoad: k-existing-design-review is met by a k-architect spawn; backend-development stays only on a stack fixture', () => {
  assert.deepEqual(fairMustLoad('t2-dr-rate-limits', ['risk-management', 'k-existing-design-review']), ['risk-management', 'k-architect']);
  assert.deepEqual(fairMustLoad('t9-impl-cart-summary', ['backend-development', 'code-review']), ['code-review']);
  assert.deepEqual(fairMustLoad('t4-iam-ci-deploy-role-twin', ['backend-development']), ['backend-development']);
  assert.deepEqual(fairMustLoad('t2-dr-rate-limits', ['k-architect', 'k-existing-design-review']), ['k-architect'], 'no unit twice');
});

// notNeeded (2026-12-09): pairs both blind reviewers (Fable, Amazon Ergo) marked NOT NEEDED; every version of the task drops them.
test('fairMustLoad: a notNeeded pair leaves the needed list, on the task and its -vN versions; other skills stay', () => {
  const notNeeded = { 't9-x': ['git-workflow'] };
  assert.deepEqual(fairMustLoad('t9-x', ['code-review', 'git-workflow'], { ...RULES, notNeeded }), ['code-review']);
  assert.deepEqual(fairMustLoad('t9-x-v4', ['git-workflow', 'verification'], { ...RULES, notNeeded }), ['verification']);
  assert.deepEqual(fairMustLoad('t9-y', ['git-workflow'], { ...RULES, notNeeded }), ['git-workflow'], 'another task keeps it');
  assert.deepEqual(fairMustLoad('t1-neg-config-alias', ['code-review', 'verification', 'git-workflow']), ['code-review', 'verification'], 'the shipped rules');
});

test('every notNeeded pair names a task that marks that skill needed (no stale entry), and the 17 agreed pairs are there', () => {
  const pack = PACK;
  const key = (u) => String(u).replace(/^(skill|sop|agent):/, '');
  const needs = new Map();
  for (const { task } of loadTaskFiles(pack)) {
    const base = task.id.replace(/-v\d+$/, '');
    const must = (task.loadCheck?.mustLoad ?? task.targetSkills ?? []).map(key);
    needs.set(base, new Set([...(needs.get(base) ?? []), ...must]));
  }
  const pairs = Object.entries(RULES.notNeeded).flatMap(([t, ss]) => ss.map((s) => [t, s]));
  for (const [t, s] of pairs) assert.ok(needs.get(t)?.has(s), `${t} does not mark ${s} needed`);
  assert.equal(pairs.length, 17);
});

test('loadCheckOf applies the fairness rules: a k-architect spawn meets the design-review SOP', () => {
  const order = { order: [{ name: 'k-architect', kind: 'agent', at: 3, failed: false }], firstWriteAt: null };
  const lc = loadCheckOf({ order, extraction: { skillsLoaded: [] }, task: { id: 't2-dr-rate-limits', loadCheck: { mustLoad: ['k-existing-design-review', 'backend-development'] } }, arm: {} });
  assert.deepEqual(lc.mustLoad, [{ unit: 'k-architect', loaded: true, beforeFirstWrite: true }]);
});

// The keep list must match the fixtures: a task keeps backend-development only when its fixture names its stack.
// The corpus moved into the pack (B-035/B-036); bench/scenarios holds no task files, so a test reading it checked nothing.
const PACK = path.join(__dirname, '..', '..', 'packs', 'konductor', 'scenarios');

test('the backend-development keep list matches the fixtures that use Lambda or DynamoDB', () => {
  const pack = PACK;
  assert.ok(loadTaskFiles(pack).length > 100, 'the pack has its tasks');
  const stack = /lambda|dynamodb|aws-sdk|serverless/i;
  const usesStack = (dir) => {
    if (!fs.existsSync(dir)) return false;
    for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
      if (e.isFile() && stack.test(fs.readFileSync(path.join(e.parentPath ?? e.path, e.name), 'utf8'))) return true;
    }
    return false;
  };
  for (const { file, task } of loadTaskFiles(pack)) {
    const must = task.loadCheck?.mustLoad ?? task.targetSkills ?? [];
    if (!must.includes('backend-development')) continue;
    const keep = RULES.stackSkills['backend-development'].includes(task.id);
    assert.equal(keep, usesStack(path.join(path.dirname(file), 'fixtures', String(task.fixture))), task.id);
  }
});
