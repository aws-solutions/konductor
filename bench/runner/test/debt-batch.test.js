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

test('the seven signed batches (P8 dropped 2026-12-01), in order, with the caps the owner signed on 2026-12-01, then the two plant checks', () => {
  const bs = B.load();
  assert.deepEqual(bs.map((b) => b.id), ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'CC', 'OC', 'CA', 'KP']);
  assert.deepEqual(bs.map((b) => [b.caps.credits ?? 0, b.caps.usd ?? 0]), [[0, 1], [0, 5], [575, 0], [45, 1], [360, 0], [1000, 2], [120, 0], [0, 2], [0, 2], [0, 180], [1320, 0]]);
  // The plant checks name the batch they wait for ('after'); appending them leaves P1 to P7 and their order as signed.
  assert.equal(B.prevOf('CC'), 'P4');
  assert.equal(B.prevOf('OC'), 'CC');
  // CA resumes the STANDARD Claude Code arms (approved stage cap USD 180, of which stage 2 had spent 105.10).
  // One line after P4, so only one batch starts at a time (Fable, 2026-12-01: CC, CA and P5 all waited on P4 and raced
  // for the prompt-fix lock): P4 -> CC -> OC -> CA -> KP -> P5 -> P6 -> P7. P1 to P4 keep their order and waits.
  // KP (keep-or-prune stages 2 to 4, approved 2026-12-02: 960 + 360) follows CA (Fable, 2026-12-02): P5 to P7 have no launcher in
  // run-restart-all.sh and P5 and P6 lack their prep, so a KP behind P7 would wait forever. Order only, no cap changed.
  const chain = ['P1', 'P2', 'P3', 'P4', 'CC', 'OC', 'CA', 'KP', 'P5', 'P6', 'P7'];
  assert.deepEqual(chain.map((id) => B.prevOf(id)), ['-', 'P1', 'P2', 'P3', 'P4', 'CC', 'OC', 'CA', 'KP', 'P5', 'P6']);
  const waiters = (id) => bs.filter((b) => B.prevOf(b.id, bs) === id).map((b) => b.id);
  for (const b of bs) assert.ok(waiters(b.id).length <= 1, `only one batch waits on ${b.id}: ${waiters(b.id)}`);
  const ids = new Set(bs.map((b) => b.id));
  for (const b of bs) {
    assert.ok(!b.after || ids.has(b.after), `${b.id}: after names a real batch`);
    const seen = new Set();
    for (let x = b.id; x !== '-'; x = B.prevOf(x, bs)) { assert.ok(!seen.has(x), `${b.id}: no cycle through ${x}`); seen.add(x); }
    assert.equal(seen.size, chain.indexOf(b.id) + 1, `${b.id} sits ${chain.indexOf(b.id) + 1} deep in the one line`);
  }
  assert.deepEqual(bs.map((b) => b.id).sort(), [...chain].sort(), 'every batch is on the line');
  // P7 is FW-30 only: the 8,760 pilot ran on 2026-11-23 and is not spent again.
  assert.equal(B.capOf('P7', 'credits'), 120);
  assert.equal(B.prevOf('P1'), '-');
  for (const b of bs) assert.ok(b.rows.length && b.rows.every((r) => /^D-\d+$/.test(r)), b.id);
  assert.throws(() => B.capOf('P9', 'usd'), /no batch P9/);
});

test('each batch script sets its own BATCH and sources the shared lib (scripts are built one at a time, P1 first)', (t) => {
  for (const b of B.load()) {
    // A script field may name a command of a larger script (KP: 'run-skill-keep-prune.sh stages').
    const file = path.join(__dirname, '..', '..', 'ops', 'workspace', b.script.split(' ')[0]);
    if (!fs.existsSync(file)) { t.diagnostic(`${b.script}: not built yet`); continue; }
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, new RegExp(`^BATCH=${b.id}$`, 'm'), b.script);
    assert.match(text, /debt-batch\/lib\.sh/, b.script);
    // --cap-usd is the Strands trial's own flag (P4), passed the USD left; the batch script takes none.
    // KP passes its fixed step caps on to cap unit-author (--cap) and names cap trigger's capability (--cap agent:...).
    // (and run-skill-keep-prune.sh's stage 1 passes its own --cap "$cap" to cap keep-prune, and its block mode the
    // paidcall cap "$pcap", the block's cap less the reserve, to cap unit-author).
    const own = text.replace(/--cap "(agent:\$DELEG_AGENT|\$2|\$cap|\$pcap)"/g, '');
    assert.doesNotMatch(own, /--cap\b(?!-)/, `${b.script} has no cap flag`);
  }
});

test('P8 is dropped: the approved LITE rerun covers D-78, D-160 and D-161, so nothing is paid twice', () => {
  assert.throws(() => B.batchOf('P8'), /no batch P8/);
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
  assert.match(t, /\| 7 \| P7 FW-30 pilot task rewrite \| D-224 \| 120 counted \|/);
  assert.match(t, /\| 7 \| P7 .*\| not started \|$/m);
  assert.match(t, /\| 8 \| CC Claude Code plant check \| D-340 \| USD 2 \|.*\| `run-cc-plant.sh --plan` \| not started \|/);
  assert.match(t, /\| 9 \| OC OpenCode plant check \| D-341 \| USD 2 \|.*\| `run-cc-plant.sh oc --plan` \| not started \|/);
  assert.match(t, /\| 10 \| CA Claude Code arms resume \| D-346 \| USD 180 \|.*\| `run-cc-arms-resume.sh --plan` \| not started \|/);
  assert.match(t, /\| all \| 18 rows \| 3,420 counted \+ USD 193 \|/);
});
