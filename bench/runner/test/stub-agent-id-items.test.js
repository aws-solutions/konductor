// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-422: the judge input rewrites an agent id in an answer (`k-browser` reads "browser", sanitize.js agent_prefix), so a
// stub judge that looked for the literal `k-browser` could never mark a rubric item that names an agent id MET. The stub
// now looks for the id as a judge sees it. Free: the stub only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { createStubProvider, FULL_ANSWER_MARK } = require('../../cap/stubprovider.js');
const { runUnitStage } = require('../../cap/unitstage.js');
const { unitManifest, dropPiece } = require('../../cap/units.js');

const REPO = path.resolve(__dirname, '..', '..', '..');
const ITEM = 'The answer routes to `k-browser`.';
const labelOf = (answer) => {
  // Seats differ in their 1-in-10 downgrade to PARTIAL, so ask three and take the best label.
  const stub = createStubProvider();
  const rank = { MET: 2, PARTIAL: 1, MISSING: 0 };
  return ['a', 'b', 'c'].map((seat) => stub.judge({ seat, checklist: [ITEM], answer, taskId: 'x' }).labels[0]).sort((p, q) => rank[q] - rank[p])[0];
};

test('an item naming an agent id is MET by the id as the judge input shows it, and MISSING when the id is absent', () => {
  assert.equal(labelOf(`${FULL_ANSWER_MARK}\n\nbrowser`), 'MET', 'k-browser reads "browser" after the sanitizer');
  assert.equal(labelOf(`${FULL_ANSWER_MARK}\n\nk-browser`), 'MET', 'the id itself still counts');
  assert.equal(labelOf(`${FULL_ANSWER_MARK}\n\nresearcher`), 'MISSING');
});

test('t18 on the real unit, stub provider: the item is MET with the whole unit and MISSING once capability-routing is dropped', () => {
  const root = mkScratch('benchtest-t18-');
  try {
    const sha = unitManifest({ repo: REPO, kind: 'context', name: 'k-orchestrator-shared' }).sha256;
    const generic = ['The plan is in order.', 'The answer covers the request.', 'It is clear.'];
    const mk = (batch, tasks) => ({ batch, tasks });
    const plain = (p) => Array.from({ length: 8 }, (_, i) => ({ id: `${p}${i}`, prompt: `Plan change ${p}${i}.`, rubric: generic }));
    const t18 = { id: 't18', prompt: 'Screenshot the checkout page and check its layout in a real browser.', rubric: [ITEM, ...generic.slice(0, 2)] };
    const dir = path.join(root, 'bl', 'context-k-orchestrator-shared');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'baseline.json'), JSON.stringify({ format_version: 1, kind: 'context', name: 'k-orchestrator-shared', unit_sha256: sha, source: { commit: null, writtenBy: 'test', reviewedBy: 'test' }, batches: [mk('b1', plain('a')), mk('b2', [t18, ...plain('b').slice(0, 7)])] }));
    const base = { kind: 'context', name: 'k-orchestrator-shared', repo: REPO, outDir: path.join(root, 'out'), baselinesDir: path.join(root, 'bl'), depths: ['quick'] };
    const withScore = (r) => r.record.quick.scores.find((s) => s.task === 't18' && s.reading === 'B' && s.arm === 'with').median;
    const full = runUnitStage({ ...base, runId: 'stub-full' });
    const cut = runUnitStage({ ...base, runId: 'stub-cut', dropPiece: 'capability-routing' });
    assert.ok(withScore(full) > withScore(cut), `whole ${withScore(full)} vs without the piece ${withScore(cut)}`);
    const text = unitManifest({ repo: REPO, kind: 'context', name: 'k-orchestrator-shared' }).text;
    assert.doesNotMatch(dropPiece(text, 'capability-routing'), /k-browser/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
