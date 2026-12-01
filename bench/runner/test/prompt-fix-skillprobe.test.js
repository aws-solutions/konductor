// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const sp = require('../../ops/prompt-fixes/skillprobe.js');

test('cells: 16 paired runs (4 tasks, 2 reps, v4 then patched), then t1 reps 3 and 4 on the patched arm', () => {
  const c = sp.cells();
  assert.equal(c.length, 18);
  assert.deepEqual(c[0], ['t1-bug-date-range', sp.V4, 1]);
  assert.deepEqual(c[1], ['t1-bug-date-range', sp.PATCHED, 1]);
  assert.deepEqual(c.slice(-2), [['t1-bug-date-range', sp.PATCHED, 3], ['t1-bug-date-range', sp.PATCHED, 4]]);
  assert.equal(c.filter((x) => x[1] === sp.V4).length, 8);
  const f = sp.forecast();
  assert.equal(f.total, Math.round((f.v4 + f.patched) * 10) / 10);
  assert.ok(f.total < 270, 'the forecast is under the cap');
});

test('writeCommand: redirects, in-place edits and program writes count; reads and /dev/null do not', () => {
  for (const c of ['cat > src/a.js <<EOF', 'echo x >> notes.md', "sed -i 's/a/b/' src/a.js", "python3 - <<'EOF'\nopen(p, 'w').write(s)\nEOF", 'node -e "fs.writeFileSync(\'a\', 1)"', 'cp a b', 'cd w && mv a b', 'printf x | tee out.txt']) assert.ok(sp.writeCommand(c), c);
  for (const c of ['cat src/a.js', 'node --test 2>&1 | tail', 'ls > /dev/null', 'grep -n x src/*.js', 'cd w && find . -type f', 'cd e2e; npx --no-install playwright --version 2>&1 | tail -2', 'git mv-check']) assert.ok(!sp.writeCommand(c), c);
});

const ev = (update) => JSON.stringify({ type: 'sessionUpdate', data: { update } });
const call = (id, extra) => ev({ sessionUpdate: 'tool_call', toolCallId: id, ...extra });

function run(root, task, arm, rep, lines) {
  const u = path.join(root, 'SP', task, arm, `r${rep}`);
  fs.mkdirSync(path.join(u, arm, task, String(rep)), { recursive: true });
  fs.writeFileSync(path.join(u, arm, task, String(rep), 'stream.jsonl'), lines.join('\n'));
  fs.writeFileSync(`${u}.done`, '');
}

test('read: loads before the first write, briefs naming code-review, the SOP column and the verdict', () => {
  const d = mkScratch('sprobe-');
  const load = (id, name) => call(id, { title: '@konductor-skills/get_skill', rawInput: { name } });
  const write = (id) => call(id, { kind: 'execute', title: 'Run Command', rawInput: { command: 'cat > src/a.js <<EOF' } });
  const brief = (id, names) => call(id, { title: 'Sub-agent: k-developer', rawInput: { name: 'k-developer', prompt: `TASK: review\nREQUIRED SKILLS: ${names}` } });
  const good = [load('1', 'verification'), load('2', 'code-review'), write('3'), brief('4', 'code-review')];
  const late = [write('1'), load('2', 'verification'), load('3', 'code-review'), brief('4', 'none')];
  for (const t of ['t1-bug-date-range', 't8-bug-retry-storm', 't9-impl-cart-summary']) {
    for (const rep of [1, 2]) { run(d, t, sp.PATCHED, rep, good); run(d, t, sp.V4, rep, late); }
  }
  run(d, 't1-bug-date-range', sp.PATCHED, 3, good);
  run(d, 'probe-e2e-explicit-yes', sp.PATCHED, 1, [...good, call('9', { title: '@konductor-skills/get_skill', rawInput: { name: 'k-e2e-test-generation' } }),
    ev({ sessionUpdate: 'tool_call_update', toolCallId: '9', status: 'failed', content: [{ content: { text: 'skill not found: k-e2e-test-generation' } }] })]);
  const rows = sp.finished(d);
  assert.equal(rows.length, 14);
  const lines = sp.report(rows);
  const text = lines.join('\n');
  assert.match(text, /^A\. patched: .* in 6 of 6 hard runs \(need 5 of 6\): PASS \(v4 arm, whole pairs: 0 of 6\)$/m);
  assert.match(text, /^B\. patched: reviewer briefs naming code-review: 8 of 8: PASS \(v4 arm, whole pairs: 0 of 6\)$/m);
  assert.match(text, /^unpaired \(.*\): probe-e2e-explicit-yes patched r1$/m);
  assert.match(text, /^Change 2, t1 reps 3 and 4 patched: .*: 1 of 1$/m);
  assert.match(text, /^SOP read \(Change 3, .*\): patched 0 of 1, v4 0 of 0$/m);
  assert.match(lines.at(-1), /^skillprobe: PASS/);
  const v4row = rows.find((r) => r.arm === sp.V4);
  assert.equal(v4row.each['code-review'], 'after');
});

test('read: fewer than 6 finished hard runs is INCOMPLETE, and a brief without code-review fails B', () => {
  const d = mkScratch('sprobe-i-');
  const lines = [call('1', { title: '@konductor-skills/get_skill', rawInput: { name: 'verification' } }), call('2', { title: 'Sub-agent: k-developer', rawInput: { name: 'k-developer', prompt: 'review it' } })];
  run(d, 't1-bug-date-range', sp.PATCHED, 1, lines);
  const text = sp.report(sp.finished(d)).join('\n');
  assert.match(text, /in 0 of 1 hard runs \(need 5 of 6\): INCOMPLETE/);
  assert.match(text, /briefs naming code-review: 0 of 1: FAIL/);
  assert.match(text, /^skillprobe: INCOMPLETE/m);
});

test('read after a cap stop: PARTIAL with the runs not run; a half pair is UNPAIRED and left out of the v4 comparison', () => {
  const d = mkScratch('sprobe-p-');
  const load = (id, name) => call(id, { title: '@konductor-skills/get_skill', rawInput: { name } });
  const write = (id) => call(id, { kind: 'execute', title: 'Run Command', rawInput: { command: 'cat > src/a.js <<EOF' } });
  const good = [load('1', 'verification'), load('2', 'code-review'), write('3')];
  for (const t of ['t1-bug-date-range', 't8-bug-retry-storm']) for (const rep of [1, 2]) { run(d, t, sp.PATCHED, rep, good); run(d, t, sp.V4, rep, good); }
  run(d, 't9-impl-cart-summary', sp.V4, 1, good);
  const rows = sp.finished(d);
  const left = sp.notRun(d);
  assert.equal(left.length, 18 - 9);
  assert.equal(left[0], 't9-impl-cart-summary konductor-adaptive-v5q r1');
  const text = sp.report(rows, left).join('\n');
  assert.match(text, /^PARTIAL: 9 of 18 runs finished \(the step stopped at its cap\); not run: t9-impl-cart-summary konductor-adaptive-v5q r1, /m);
  assert.match(text, /\| t9-impl-cart-summary \| v4 \| 1 \| UNPAIRED \|/);
  assert.match(text, /\| t8-bug-retry-storm \| patched \| 2 \| paired \|/);
  assert.match(text, /^unpaired \(.*\): t9-impl-cart-summary v4 r1$/m);
  assert.match(text, /PASS \(v4 arm, whole pairs: 4 of 4\)|\(v4 arm, whole pairs: 4 of 4\)/);
  assert.match(text, /^skillprobe: INCOMPLETE \(PARTIAL\)/m);
});
