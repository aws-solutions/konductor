// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/scripts/split-golden.js: the safety net of the harness/corpus split (B-035, B-036). It records every task hash,
// the run contentHash and the content-lock entries, and fails when any of them moves.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { snapshot, diffSnapshots, GOLDEN_FILE } = require('../../scripts/split-golden.js');

const BENCH = path.join(__dirname, '..', '..');

function toyBench() {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mate-golden-'));
  for (const d of ['tasks', 'fixtures', 'suites', 'real', 'scenarios']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.mkdirSync(path.join(dir, 'fixtures', 'f1'));
  fs.writeFileSync(path.join(dir, 'fixtures', 'f1', 'a.txt'), 'one');
  fs.writeFileSync(path.join(dir, 'suites', 's.json'), '{}');
  return dir;
}

test('snapshot: the run contentHash is hashTree over tasks, fixtures, suites, real, and each dir has its own hash', () => {
  const dir = toyBench();
  try {
    const { hashTree } = require('../lib/runconfig.js');
    const s = snapshot(dir);
    assert.equal(s.contentHash, hashTree(dir, ['tasks', 'fixtures', 'suites', 'real']));
    assert.deepEqual(Object.keys(s.dirHashes), ['tasks', 'fixtures', 'suites', 'real']);
    assert.equal(s.dirHashes.fixtures, hashTree(dir, ['fixtures']));
    assert.deepEqual(snapshot(dir), s, 'the same tree gives the same snapshot');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('diffSnapshots: names the run hash, a dir hash, a task hash and a lock entry that moved, and nothing when equal', () => {
  const dir = toyBench();
  try {
    const a = snapshot(dir);
    assert.deepEqual(diffSnapshots(a, structuredClone(a)), []);
    fs.writeFileSync(path.join(dir, 'fixtures', 'f1', 'a.txt'), 'two');
    const b = snapshot(dir);
    const msgs = diffSnapshots(a, b);
    assert.ok(msgs.some((m) => m.startsWith('contentHash')), msgs.join('\n'));
    assert.ok(msgs.some((m) => m.startsWith('dirHashes.fixtures')), msgs.join('\n'));
    const c = structuredClone(a);
    c.taskHashes.t1 = 'x'; c.lockTasks.t2 = { version: 1, sha256: 'y' }; c.taskInputHashes.t3 = { fixture: 'z' };
    const m2 = diffSnapshots(a, c);
    for (const key of ['taskHashes.t1', 'lockTasks.t2', 'taskInputHashes.t3']) assert.ok(m2.some((m) => m.startsWith(key)), `${key}: ${m2.join('\n')}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the recorded golden matches the bench tree: no task hash, content-lock entry or run contentHash moved', () => {
  const golden = JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8'));
  const msgs = diffSnapshots(golden, snapshot(BENCH));
  assert.deepEqual(msgs, [], `${msgs.slice(0, 20).join('\n')}\nIf a task or fixture was edited on purpose, run: node bench/scripts/split-golden.js --write`);
});
