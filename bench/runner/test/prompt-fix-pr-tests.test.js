// SPDX-License-Identifier: Apache-2.0
'use strict';

// The #427 and #446 test plans (run-ctx-test.sh --test pr427-tdd / pr446-handoffs) and ctxtest.js's test-first and rules checks.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp } = require('./helpers.js');
const { cells, forecast, after, testFirst, rulesCheck } = require('../../ops/prompt-fixes/ctxtest.js');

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
