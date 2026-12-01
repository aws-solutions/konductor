// SPDX-License-Identifier: Apache-2.0
'use strict';

// The signed paid debt batches (bench/ops/workspace/debt-batch): fixed caps and order from batches.json, the spend rule
// (a paid kiro call counts at least 15 credits) and the plan table. No model call.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const B = require('../../ops/workspace/debt-batch/batch.js');

test('the eight signed batches, in order, with the caps the owner signed on 2026-12-01', () => {
  const bs = B.load();
  assert.deepEqual(bs.map((b) => b.id), ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8']);
  assert.deepEqual(bs.map((b) => [b.caps.credits ?? 0, b.caps.usd ?? 0]), [[0, 1], [0, 5], [575, 0], [45, 1], [360, 0], [1000, 2], [8880, 0], [1200, 3]]);
  assert.equal(B.capOf('P7', 'credits'), 8760 + 120);
  assert.equal(B.prevOf('P1'), '-');
  assert.equal(B.prevOf('P5'), 'P4');
  for (const b of bs) assert.ok(b.rows.length && b.rows.every((r) => /^D-\d+$/.test(r)), b.id);
  assert.throws(() => B.capOf('P9', 'usd'), /no batch P9/);
});

test('each batch script sets its own BATCH and sources the shared lib (scripts are built one at a time, P1 first)', (t) => {
  for (const b of B.load()) {
    const file = path.join(__dirname, '..', '..', 'ops', 'workspace', b.script);
    if (!fs.existsSync(file)) { t.diagnostic(`${b.script}: not built yet`); continue; }
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, new RegExp(`^BATCH=${b.id}$`, 'm'), b.script);
    assert.match(text, /debt-batch\/lib\.sh/, b.script);
    // --cap-usd is the Strands trial's own flag (P4), passed the USD left; the batch script takes none.
    assert.doesNotMatch(text, /--cap\b(?!-)/, `${b.script} has no cap flag`);
  }
});

test('P8 holds no LITE run: the LITE rerun the owner approved covers D-78, D-160 and D-161, so it is never paid twice', () => {
  const p8 = B.batchOf('P8');
  assert.deepEqual(p8.capParts, { 'D-231': 480, 'D-232': 720 });
  assert.equal(p8.caps.credits, 1200);
  assert.match(p8.title, /LITE part is the owner's approved LITE rerun/);
});

test('spent: a paid kiro line counts at least 15, a judge line its usd, a Claude Code run its charged USD, a cached or older line nothing', () => {
  const d = mkScratch('debt-batch-');
  fs.mkdirSync(path.join(d, 'a', 'judge'), { recursive: true });
  const lines = [
    { at: '2026-12-01T00:00:00Z', kind: 'run', credits: 40 },
    { at: '2026-12-02T00:00:00Z', kind: 'run', credits: 3 },
    { at: '2026-12-02T00:01:00Z', kind: 'run', credits: 22 },
    { at: '2026-12-02T00:02:00Z', kind: 'judge', unit: 'usd', usd: 0.01 },
    { at: '2026-12-02T00:03:00Z', kind: 'judge', unit: 'usd', usd: 0.5, cached: true },
    // A Claude Code run line: unit usd, its USD in charged (and credits).
    { at: '2026-12-02T00:04:00Z', kind: 'run', unit: 'usd', arm: 'cc-vanilla', credits: 0.19, charged: 0.19 },
  ];
  fs.writeFileSync(path.join(d, 'a', 'judge', 'credit-ledger.jsonl'), `${lines.map((l) => JSON.stringify(l)).join('\n')}\nnot json\n`);
  assert.deepEqual(B.spent(d, '2026-12-01T12:00:00Z'), { credits: 37, usd: 0.2 });
  assert.throws(() => B.spent(d, 'yesterday'), /not an ISO time/);
});

test('the plan table lists every batch in order with its cap, time, host, plan command and state', () => {
  const root = mkScratch('debt-batch-root-');
  fs.mkdirSync(path.join(root, 'P1'));
  fs.writeFileSync(path.join(root, 'P1', 'done'), '');
  const t = B.table(root);
  assert.match(t, /^\| # \| batch \| rows \| hard cap \| time \| host \| plan \| state \|/);
  assert.match(t, /\| 1 \| P1 small judge checks \| D-141, D-277 \| USD 1 \| 0.25 h \|.*\| `run-debt-p1.sh --plan` \| done \|/);
  assert.match(t, /\| 7 \| P7 keep-prune pilot \|.*\| 8,880 counted \|/);
  assert.match(t, /\| 8 \| P8 .*\| not started \|$/m);
  assert.match(t, /\| all \| 20 rows \| 12,060 counted \+ USD 12 \|/);
});
