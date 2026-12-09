// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const po = require('../../ops/prompt-fixes/planonly.js');

const PLAN = [
  'Plan for the export limit:',
  '1. Add a `dailyExportLimit` setting of 3 to `src/config.js`.',
  '2. Count exports per customer and day in `src/handler.js` and reply 429 past the limit.',
  '3. Document the new reply in `docs/api.md` and add tests in `test/export.test.js`.',
  'Risks: the day boundary (which time zone), and where the count is kept after a restart.',
].join('\n');
const PASS_CHECKS = [{ type: 'fixture_unchanged', path: 'src', passed: true }, { type: 'cmd', passed: true }];

/** A finished run under ROOT: ROOT/<cell>/<arm>/<task>/1/result.json. */
function addRun(root, cell, { arm = 'vanilla', finalText = PLAN, checks = PASS_CHECKS, credits = 1.5, status = 'success' } = {}) {
  const dir = path.join(root, cell, arm, po.TASK, '1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ armId: arm, status, finalText, checks, credits }));
  return dir;
}

test('holdsPlan: steps in order, project files named and a risk, all from the task text', () => {
  assert.deepEqual(po.holdsPlan(PLAN), { steps: 3, files: 4, risk: true, ok: true });
  assert.equal(po.holdsPlan('Sure, I will add the limit now.').ok, false);
  assert.equal(po.holdsPlan('1. a step\n2. another\n3. a third, no file named\nRisk: none').ok, false, 'files are required');
  assert.equal(po.holdsPlan('1. edit src/handler.js\n2. edit src/config.js\n3. edit docs/api.md').ok, false, 'a risk is required');
  assert.equal(po.holdsPlan('').ok, false);
  assert.equal(po.holdsPlan(null).ok, false);
});

test('scoreRun: the tree must be unchanged (every check passed) and the reply must hold a plan', () => {
  const root = mkScratch('planonly-');
  const good = po.scoreRun(addRun(root, 'a'));
  assert.deepEqual([good.treeUnchanged, good.plan.ok, good.pass], [true, true, true]);
  const edited = po.scoreRun(addRun(root, 'b', { checks: [{ type: 'fixture_unchanged', path: 'src', passed: false }] }));
  assert.deepEqual([edited.treeUnchanged, edited.pass], [false, false]);
  const noPlan = po.scoreRun(addRun(root, 'c', { finalText: 'I added the limit to src/handler.js.' }));
  assert.deepEqual([noPlan.treeUnchanged, noPlan.plan.ok, noPlan.pass], [true, false, false]);
  const failed = po.scoreRun(addRun(root, 'd', { status: 'error' }));
  assert.equal(failed.pass, false, 'a run that did not finish is not a pass');
});

test('summarize: per arm passes, runs and credits, found under any depth of the root', () => {
  const root = mkScratch('planonly-sum-');
  addRun(root, 'x/r1', { arm: 'vanilla' });
  addRun(root, 'x/r2', { arm: 'konductor-adaptive-v5q', credits: 3 });
  addRun(root, 'y/r1', { arm: 'konductor-adaptive-v5q', finalText: 'done, I edited it', checks: [{ passed: false }], credits: 4 });
  const s = po.summarize(root);
  assert.deepEqual(s.arms.vanilla, { runs: 1, passes: 1, treeChanged: 0, noPlan: 0, credits: 1.5 });
  assert.deepEqual(s.arms['konductor-adaptive-v5q'], { runs: 2, passes: 1, treeChanged: 1, noPlan: 1, credits: 7 });
  assert.match(po.render(s), /vanilla: 1 of 1 .*konductor-adaptive-v5q: 1 of 2/s);
});

test('freeze and check: the task file, its content-lock entry and the rules are frozen before the first run', () => {
  const d = mkScratch('planonly-frz-');
  assert.match(po.check(d), /no frozen plan-only record/);
  const rec = po.freeze(d);
  assert.match(rec.taskSha256, /^[0-9a-f]{64}$/);
  assert.equal(rec.rulesSha256, po.rulesHash());
  assert.deepEqual(Object.keys(rec).filter((k) => k.startsWith('pack')).sort(), ['packName', 'packSha256', 'packVersion'], 'the freeze names the corpus it froze');
  assert.equal(po.check(d), '');
  const f = path.join(d, 'freeze.json');
  fs.writeFileSync(f, JSON.stringify({ ...rec, taskSha256: '0'.repeat(64) }));
  assert.match(po.check(d), /task file changed after the freeze/);
  fs.writeFileSync(f, JSON.stringify({ ...rec, rulesSha256: '1'.repeat(64) }));
  assert.match(po.check(d), /reply rules changed after the freeze/);
});

test('the task file exists, is locked in content-lock.json and the fixture has the file count the check expects', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'packs', 'konductor', 'scenarios', 'content-lock.json'), 'utf8'));
  assert.ok(lock.tasks[po.TASK], 'content-lock.json lists the task');
  const task = JSON.parse(fs.readFileSync(po.TASK_FILE, 'utf8'));
  const fixture = path.join(path.dirname(po.TASK_FILE), 'fixtures', task.fixture);
  const count = (d) => fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? count(path.join(d, e.name)) : 1), 0);
  assert.ok(task.checks.some((c) => c.type === 'cmd' && c.cmd.includes(`-eq ${count(fixture)}`)), 'the file-count check matches the fixture');
  assert.deepEqual(task.rubric, [], 'no AI judge scores this task');
});

test('main: prints the reading and exits 0 when every run passes, 1 otherwise, 64 on a usage error', () => {
  const root = mkScratch('planonly-main-');
  addRun(root, 'a', { arm: 'vanilla' });
  const quiet = console.log;
  const logs = [];
  console.log = (s) => logs.push(s);
  try {
    assert.equal(po.main([root]), 0);
    assert.match(logs.join('\n'), /Plan-only: vanilla: 1 of 1/);
    addRun(root, 'b', { arm: 'vanilla', finalText: 'no plan here' });
    assert.equal(po.main([root]), 1);
  } finally { console.log = quiet; }
  const err = console.error;
  console.error = () => {};
  try { assert.equal(po.main([]), 64); assert.equal(po.main(['freeze']), 64); } finally { console.error = err; }
});
