// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { validate, loadSchema } = require('../lib/schema.js');
const { apply, families, callsOf, itemsProblem, CHECKS } = require('../../ops/workspace/debt-paid/apply-recheck.js');

const items = (verdicts = {}) => CHECKS.map((c) => ({ check: c, verdict: verdicts[c] || 'pass', note: `note ${c}` }));

// A scratch repo with two tasks (t1 and t5), a fake stage.js family table, a jobs file and a results dir.
function fixture() {
  const repo = mkScratch('applyrc-');
  const sc = path.join(repo, 'bench/packs/konductor/scenarios');
  const lib = path.join(repo, 'bench/scenarios/lib');
  fs.mkdirSync(lib, { recursive: true });
  fs.writeFileSync(path.join(lib, 'stage.js'), "module.exports = { FAMILY: { 'deepseek-3.2': 'deepseek', 'glm-5': 'zhipu', 'claude-x': 'claude' } };\n");
  for (const [batch, id, version] of [['t1', 't1-a', 4], ['t1', 't1-b', 6], ['t5', 't5-c', 3]]) {
    fs.mkdirSync(path.join(sc, batch), { recursive: true });
    fs.writeFileSync(path.join(sc, batch, `${id}.json`), `${JSON.stringify({ id, version, prompt: 'p', review: { family: 'zhipu', recheck: { family: 'zhipu', items: [] } }, handEdited: { version } })}\n`);
  }
  const jobs = path.join(repo, 'jobs.txt');
  fs.writeFileSync(jobs, 'cap J 90\nJ R1 recheck deepseek-3.2 - t1-a t1-b\nJ R2 recheck glm-5 - t5-c\nOTHER R1 recheck glm-5 - t5-c\n');
  const results = path.join(repo, 'results');
  fs.mkdirSync(results);
  return { repo, jobs, results, task: (id) => JSON.parse(fs.readFileSync(path.join(sc, id.split('-')[0], `${id}.json`), 'utf8')) };
}

test('callsOf reads only the recheck lines of the job', () => {
  const f = fixture();
  assert.deepEqual(callsOf(f.jobs, 'J'), [{ name: 'R1', model: 'deepseek-3.2', ids: ['t1-a', 't1-b'] }, { name: 'R2', model: 'glm-5', ids: ['t5-c'] }]);
});

test('itemsProblem wants the four checks once each with a pass or fail verdict', () => {
  assert.equal(itemsProblem(items()), '');
  assert.match(itemsProblem(items().slice(1)), /needs 4 items/);
  assert.match(itemsProblem([...items().slice(1), { check: CHECKS[1], verdict: 'pass' }]), /missing or repeated/);
  assert.match(itemsProblem(items().map((i) => ({ ...i, verdict: 'maybe' }))), /not pass or fail/);
});

test('a plan changes nothing; --write records an all-pass task with the current version and the model family', () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.results, 'R1.json'), JSON.stringify({ tasks: { 't1-a': { items: items() }, 't1-b': { items: items() } } }));
  fs.writeFileSync(path.join(f.results, 'R2.json'), JSON.stringify({ tasks: { 't5-c': { items: items() } } }));
  const before = fs.readFileSync(path.join(f.repo, 'bench/packs/konductor/scenarios/t1/t1-a.json'), 'utf8');
  const plan = apply(f.repo, f.jobs, 'J', f.results, { date: '2026-12-01' });
  assert.deepEqual(plan.map((r) => r.status), ['pass', 'pass', 'pass']);
  assert.equal(fs.readFileSync(path.join(f.repo, 'bench/packs/konductor/scenarios/t1/t1-a.json'), 'utf8'), before);
  apply(f.repo, f.jobs, 'J', f.results, { write: true, date: '2026-12-01' });
  const r = f.task('t1-b').review.recheck;
  assert.deepEqual([r.family, r.model, r.date, r.version, r.items.length], ['deepseek', 'deepseek-3.2', '2026-12-01', 6, 4]);
  assert.equal(f.task('t5-c').review.recheck.family, 'zhipu');
  assert.equal(f.task('t5-c').review.recheck.version, 3);
  assert.equal(f.task('t1-a').prompt, 'p', 'nothing but review.recheck changed');
  assert.equal(f.task('t1-a').review.family, 'zhipu');
});

test('two rechecks of one task by two families keep both in review.rechecks, keyed by family; review.recheck is the last (D-378)', () => {
  const f = fixture();
  fs.writeFileSync(f.jobs, 'cap J 45\nJ R1 recheck glm-5 - t1-a\nJ R2 recheck deepseek-3.2 - t1-a\n');
  fs.writeFileSync(path.join(f.results, 'R1.json'), JSON.stringify({ tasks: { 't1-a': { items: items() } } }));
  fs.writeFileSync(path.join(f.results, 'R2.json'), JSON.stringify({ tasks: { 't1-a': { items: items() } } }));
  apply(f.repo, f.jobs, 'J', f.results, { write: true, date: '2026-12-05' });
  const rv = f.task('t1-a').review;
  assert.deepEqual(Object.keys(rv.rechecks).sort(), ['deepseek', 'zhipu']);
  assert.deepEqual([rv.rechecks.zhipu.model, rv.rechecks.deepseek.model, rv.rechecks.zhipu.version], ['glm-5', 'deepseek-3.2', 4]);
  assert.equal(rv.recheck.family, 'deepseek', 'review.recheck stays the shape its readers use: the last recheck');
  assert.deepEqual(rv.recheck, rv.rechecks.deepseek);
  // The task schema must accept what apply-recheck writes: review.rechecks once broke the task loader for every
  // gate that read t9-impl-cart-summary-v4 (LITE and STANDARD --plan, 2026-12-06).
  const review = { ...rv, verdicts: [] };
  assert.deepEqual(validate(loadSchema('task').properties.review, review, '$.review'), []);
});

test('the task schema accepts the review.rechecks map --write adds, so the pack still loads (D-381, after D-374)', () => {
  const { validate, loadSchema } = require('../lib/schema.js');
  const f = fixture();
  fs.writeFileSync(f.jobs, 'cap J 15\nJ R1 recheck glm-5 - t1-a\n');
  fs.writeFileSync(path.join(f.results, 'R1.json'), JSON.stringify({ tasks: { 't1-a': { items: items() } } }));
  apply(f.repo, f.jobs, 'J', f.results, { write: true, date: '2026-12-06' });
  const review = f.task('t1-a').review;
  const reviewSchema = loadSchema('task').properties.review;
  assert.deepEqual(validate(reviewSchema, review, '$.review'), []);
  const t9 = JSON.parse(fs.readFileSync(path.join(__dirname, '../../packs/konductor/scenarios/t9/t9-impl-cart-summary-v4.json'), 'utf8'));
  assert.deepEqual(validate(loadSchema('task'), t9), [], 't9-impl-cart-summary-v4, recorded by D-374');
});

test('a fail is neither recorded nor ruled: the task file stays, HAND-EDITS.md names it for Fable', () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.results, 'R1.json'), JSON.stringify({ tasks: { 't1-a': { items: items({ 'key-matches-fixture': 'fail' }) }, 't1-b': { items: items() } } }));
  fs.writeFileSync(path.join(f.results, 'R2.json'), JSON.stringify({ tasks: { 't5-c': { items: items() } } }));
  const old = f.task('t1-a');
  const rows = apply(f.repo, f.jobs, 'J', f.results, { write: true, date: '2026-12-01' });
  assert.deepEqual(rows.map((r) => r.status), ['fail', 'pass', 'pass']);
  assert.deepEqual(f.task('t1-a'), old);
  const log = fs.readFileSync(path.join(f.repo, 'bench/packs/konductor/scenarios/t1/HAND-EDITS.md'), 'utf8');
  assert.match(log, /Recheck fails for Fable \(J, 2026-12-01\)/);
  assert.match(log, /`t1-a` v4 \(deepseek-3.2, call R1\): key-matches-fixture: note key-matches-fixture/);
  assert.ok(!fs.existsSync(path.join(f.repo, 'bench/packs/konductor/scenarios/t5/HAND-EDITS.md')), 'no log for a batch with no fail');
});

test('a missing result, a missing task entry, a bad item set and a Claude model are refused task by task', () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.results, 'R1.json'), JSON.stringify({ tasks: { 't1-a': { items: items().slice(1) } } }));
  const rows = apply(f.repo, f.jobs, 'J', f.results, { write: true });
  assert.deepEqual(rows.map((r) => [r.id, r.status]), [['t1-a', 'refused'], ['t1-b', 'refused'], ['t5-c', 'refused']]);
  assert.match(rows[0].why, /needs 4 items/);
  assert.match(rows[1].why, /no entry/);
  assert.match(rows[2].why, /no result R2.json/);
  assert.equal(f.task('t1-a').review.recheck.items.length, 0, 'nothing written');
  fs.writeFileSync(f.jobs, 'J R1 recheck claude-x - t1-a\n');
  assert.match(apply(f.repo, f.jobs, 'J', f.results)[0].why, /Claude or has no known family/);
});

test('families: a reviewer of the author family, of the editor family or of Claude is a clash', () => {
  const f = fixture();
  const set = (id, authorship, handEdited) => {
    const file = path.join(f.repo, 'bench/packs/konductor/scenarios', id.split('-')[0], `${id}.json`);
    fs.writeFileSync(file, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), authorship, handEdited })}\n`);
  };
  set('t1-a', { family: 'openai' }, { family: 'gpt' });
  set('t1-b', { family: 'zhipu' }, { family: 'claude' });
  set('t5-c', { family: 'claude' }, { family: 'gpt' });
  const rows = families(f.repo, f.jobs, 'J');
  assert.deepEqual(rows.map((r) => [r.id, r.reviewer, r.ok]), [['t1-a', 'deepseek', true], ['t1-b', 'deepseek', true], ['t5-c', 'zhipu', true]]);
  set('t1-b', { family: 'deepseek' }, { family: 'claude' });
  set('t5-c', { family: 'claude' }, { family: 'zhipu' });
  assert.deepEqual(families(f.repo, f.jobs, 'J').map((r) => r.ok), [true, false, false]);
});
