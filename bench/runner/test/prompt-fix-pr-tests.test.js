// SPDX-License-Identifier: Apache-2.0
'use strict';

// The #427, #446 and skill PR #433 pilot test plans (run-ctx-test.sh --test pr427-tdd / pr446-handoffs / skillpr-433-pilot), ctxtest.js's
// test-first and rules checks, and its selection cells.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp } = require('./helpers.js');
const { cells, forecast, after, testFirst, rulesCheck, baseline, report, selectionOf, selectionSkills } = require('../../ops/prompt-fixes/ctxtest.js');
const { writeTasks } = require('../../cap/selection.js');

const load = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, '../../suites', `${n}.manifest.json`), 'utf8'));

test('pr427-tdd: 16 runs interleaved (t8 A, t8 B, t9 A, t9 B, then the next rep), priced at the v4 means times 3.88, under the 700 cap', () => {
  const m = load('pr427-tdd');
  const c = cells(m);
  assert.equal(c.length, 16);
  assert.deepEqual(c.slice(0, 5), [['t8-bug-retry-storm', 'konductor-adaptive-v5q', 1], ['t8-bug-retry-storm', 'pr427', 1], ['t9-impl-cart-summary', 'konductor-adaptive-v5q', 1], ['t9-impl-cart-summary', 'pr427', 1], ['t8-bug-retry-storm', 'konductor-adaptive-v5q', 2]]);
  assert.deepEqual(m.cells.map((x) => x.mean), [31.2, 31.2, 45.9, 45.9]);
  assert.equal(m.cap, 700);
  assert.equal(m.stopAfter, 3, 'with 4 runs a cell, a rule after 4 could never stop a run');
  assert.deepEqual(after(m), ['/var/tmp/konductor-ctx-test']);
  assert.ok(forecast(m).withFactor <= m.cap);
});

test('pr446-handoffs: t4 x3 then t12 x5, cap 500, after the ctx test and #427; the forecast with the factor fits', () => {
  const m = load('pr446-handoffs');
  assert.equal(cells(m).length, 8);
  assert.equal(m.cap, 500);
  assert.deepEqual(after(m), ['/var/tmp/konductor-ctx-test', '/var/tmp/konductor-pr427-test']);
  const f = forecast(m);
  assert.equal(f.expected, 370.8);
  assert.equal(f.withFactor, 445);
  assert.ok(f.withFactor <= m.cap);
  assert.equal(m.rulesCheck.agents.length, 9);
});

/** A run dir whose session holds the given writes (tool, path), in order. */
function runWith(writes) {
  const d = tmp();
  const s = path.join(d, 'session', 'sess_x');
  fs.mkdirSync(s, { recursive: true });
  fs.writeFileSync(path.join(d, 'result.json'), '{}');
  fs.writeFileSync(path.join(s, 'messages.jsonl'), writes.map(([toolName, p]) => JSON.stringify({ payload: { type: 'tool_call', toolName, args: { path: p } } })).join('\n'));
  return path.join(d, 'result.json');
}

test('testFirst: a test file written before the first code file is true; code first is false; no code is null', () => {
  assert.equal(testFirst(runWith([['fs_write', '/w/test/retry.test.js'], ['fs_write', '/w/src/retry.js']])), true);
  assert.equal(testFirst(runWith([['fs_write', '/w/src/retry.js'], ['fs_write', '/w/test/retry.test.js']])), false);
  assert.equal(testFirst(runWith([['fs_write', '/w/docs/notes.md']])), null);
});

test('rulesCheck: a line moved into another listed context file is kept; a dropped line is listed', () => {
  const tree = (files) => { const d = tmp(); for (const [rel, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true }); fs.writeFileSync(path.join(d, rel), t); } return d; };
  const spec = (ctx) => JSON.stringify({ name: 'k-x', config: { systemPrompt: 'Be careful.' }, dependencies: { context: { contextNames: ctx } } });
  const p9 = tree({ 'agents/k-x.agent-spec.json': spec(['core.md']), 'context/core.md': '# Core\nRule one.\nRule two.\n' });
  const moved = tree({ 'agents/k-x.agent-spec.json': spec(['core.md', 'spec.md']), 'context/core.md': 'Rule one.\n', 'context/spec.md': 'Rule two.\n' });
  const lost = tree({ 'agents/k-x.agent-spec.json': spec(['core.md']), 'context/core.md': 'Rule one.\n' });
  const planDir = (t) => { const d = tmp(); fs.writeFileSync(path.join(d, 'plan.json'), JSON.stringify({ arm: `x=dir:${t}` })); return d; };
  const ct = (t) => { const d = tmp(); fs.mkdirSync(path.join(d, 'arms', 'a'), { recursive: true }); fs.writeFileSync(path.join(d, 'arms', 'a', 'plan.json'), JSON.stringify({ arm: `a=dir:${t}` })); return d; };
  const m = { rulesCheck: { arm: 'a', agents: ['k-x'] } };
  assert.match(rulesCheck(ct(moved), planDir(p9), m), /k-x: every line .* ok/);
  assert.match(rulesCheck(ct(lost), planDir(p9), m), /k-x: 1 line\(s\) .*"Rule two\."/);
});

test('skillpr-433-pilot: 4 frozen selection requests (2 load, 2 none) on pass 9 and on #433, interleaved, cap 66, each next run counted at 16.5', () => {
  const m = load('skillpr-433-pilot');
  const c = cells(m);
  assert.equal(c.length, 8);
  assert.deepEqual(c.map(([, arm]) => arm), Array.from({ length: 8 }, (_, i) => (i % 2 ? 'skillpr-433' : 'konductor-adaptive-v5q')));
  assert.equal(m.cap, 66);
  assert.equal(m.runFloor, 16.5, '1.1 x the hard limit 15');
  assert.ok(Math.floor(m.cap / m.runFloor) >= 4, 'two runs an arm are sure to start');
  assert.ok(forecast(m).withFactor <= m.cap);
  assert.deepEqual(after(m), ['/var/tmp/konductor-ctx-s1-s25-test']);
  assert.equal(m.arms[0].draft, '57d2977c0469c1ef55c3207a832414ac4586092e');
  // Every cell's task is one cap select --write-tasks makes from the skill's frozen set, and the kinds are 2 load and 2 none.
  const kinds = [];
  for (const s of selectionSkills(m)) {
    const set = JSON.parse(fs.readFileSync(path.join(__dirname, '../../cap/baselines', s, 'selection.json'), 'utf8'));
    const made = new Map(writeTasks({ name: s, set, dir: tmp() }).map((t) => [t.taskId, t.query.expect]));
    for (const cell of m.cells.filter((x) => x.selection === s && x.arm === 'skillpr-433')) { assert.ok(made.has(cell.task), cell.task); kinds.push(made.get(cell.task)); }
  }
  assert.deepEqual(kinds.sort(), ['load', 'load', 'none', 'none']);
  assert.equal(selectionOf(m.cells[0].task, m), 'design-quality-check');
  assert.equal(selectionOf('t2-dr-rate-limits', m), '-');
});

test('selection cells: no pass 9 scenario baseline is asked of them, and the report scores each run by its first skill load', () => {
  const runs = tmp();
  const task = 'trg-skill-s-s-sel-load-0';
  const m = { study: 'x', base: { arm: 'p9', vanilla: 'v', benchSha: 'nope' }, scopeTests: {}, cells: [
    { arm: 'p9', task, runs: 1, mean: 1, selection: 's' }, { arm: 'a', task, runs: 1, mean: 1, selection: 's' },
    { arm: 'p9', task: 'trg-skill-s-s-sel-none-1', runs: 1, mean: 1, selection: 's' }] };
  assert.equal(baseline(tmp(), m), '', 'a selection task has no scenario folder to compare');
  const put = (t, arm, queryId, expect, loaded, credits) => {
    const d = path.join(runs, t, arm, 'r1', arm, t, '1');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ status: 'error', flags: ['earlyStopped'], credits, capInvocation: {}, skillsLoaded: loaded.map((name) => ({ name })), triggerQuery: { queryId, expect, rep: 1 } }));
  };
  put(task, 'p9', 'sel-load-0', 'load', ['other'], 1.2);
  put(task, 'a', 'sel-load-0', 'load', ['s'], 2.5);
  put('trg-skill-s-s-sel-none-1', 'p9', 'sel-none-1', 'none', [], 0.8);
  const r = report(runs, tmp(), tmp(), m);
  assert.match(r, /## Selection requests/);
  assert.match(r, /\| s \| sel-load-0 \| load \| p9 \| no \| other \| 1\.2 \|/);
  assert.match(r, /\| s \| sel-load-0 \| load \| a \| yes \| - \| 2\.5 \|/);
  assert.match(r, /\| p9 \| 0 of 1 \| 1 of 1 \| 1\.2 \|/);
  assert.match(r, /largest selection run 2\.5 credits; times 1\.2: 3 a run/);
  assert.doesNotMatch(r, /\| hidden tests % \|/, 'no pack table when every cell is a selection cell');
});
