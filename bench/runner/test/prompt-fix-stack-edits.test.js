// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { applyEdits } = require('../../ops/prompt-fixes/build-candidates.js');
const se = require('../../ops/prompt-fixes/stack-edits.js');
const { BASE, EDITS, REPLY_EDITS, V3_EDITS, V4_EDITS, SAGE_EDITS, V5Q_EDITS, PASS6_EDITS } = require('../../ops/prompt-fixes/edits.js');

const roundTrip = (file, a, b) => {
  const edits = se.editsFor(file, a, b, 'T');
  return applyEdits(() => a, edits).get(file);
};

test('editsFor: a changed line, added lines after a blank line, a deleted line, and an unchanged text give edits that rebuild the new text', () => {
  const a = 'one\ntwo\n\nthree\nfour\n';
  const b = 'one\nTWO and more\n\nnew a\nnew b\n\nthree\n';
  assert.equal(roundTrip('x.md', a, b), b);
  assert.deepEqual(se.editsFor('x.md', a, a, 'T'), []);
  const c = 'h\n\nx\n\ny\n\nz\n';
  const d = 'h\n\nx\n\nadded\n\ny\n\nz\n';
  assert.equal(roundTrip('y.md', c, d), d, 'a blank anchor that is not unique takes more context');
});

test('editsFor: each edit names the fix id, the file and a before text found once', () => {
  const edits = se.editsFor('x.md', 'a\nb\nc\n', 'a\nB\nc\n', 'P6');
  assert.equal(edits.length, 1);
  assert.deepEqual(edits[0], { fix: 'P6.1', file: 'x.md', before: 'b\n', after: 'B\n' });
});

const repo = path.join(__dirname, '..', '..', '..');
const has = (sha) => spawnSync('git', ['-C', repo, 'cat-file', '-e', `${sha}^{commit}`]).status === 0;
test('the whole v5q arm (pass 6) equals the stack top 4d2e19331 for every installed file the arm writes', { skip: (!has(BASE) || !has(se.STACK_TOP)) && 'no c042c7ba or stack top here' }, () => {
  const read = (rel) => spawnSync('git', ['-C', repo, 'show', `${BASE}:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout;
  const out = applyEdits(read, [...EDITS, ...REPLY_EDITS, ...V3_EDITS, ...V4_EDITS, ...SAGE_EDITS.filter((e) => !e.doubt), ...V5Q_EDITS, ...PASS6_EDITS]);
  for (const rel of se.armFiles()) {
    if (!out.has(rel)) continue;
    const top = spawnSync('git', ['-C', repo, 'show', `${se.STACK_TOP}:${rel}`], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout;
    if (rel.endsWith('.json')) assert.deepEqual(JSON.parse(out.get(rel)), JSON.parse(top), `${rel} equals the stack top`);
    else assert.equal(out.get(rel), top, `${rel} equals the stack top`);
  }
  assert.ok(PASS6_EDITS.length > 0);
  assert.equal(se.main([se.STACK_TOP, '--check'], { quiet: true }), 0, 'the PASS6_EDITS block is what the stack top gives');
});
