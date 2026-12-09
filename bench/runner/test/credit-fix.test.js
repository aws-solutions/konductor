// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-432 follow-up (D-433): results recorded before 9cfd9e55b hold a kiro-cli 3.7 turn's credits twice (turn_completion and the
// metadata event). One shared helper (stream.js singleCountCredits, applied by lib/credit-fix.js) corrects them when a run is
// loaded, so every report path (report, pe-fill, review cost, cap usage) reads the real figure. Frozen run folders stay as they are.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseStream, aggregateStream, singleCountCredits } = require('../lib/stream.js');
const { fixRunCredits } = require('../lib/credit-fix.js');
const { loadRun } = require('../lib/load-run.js');
const { buildReport } = require('../../report/aggregate.js');
const { mkScratch } = require('./scratch.js');

const line = (o) => JSON.stringify(o);
const turnCompletion = (executionId, usage) => line({ type: 'sessionUpdate', data: { sessionId: 's', update: { sessionUpdate: 'session_info_update', _meta: { kiro: { promptTurnSummaries: [{ unit: 'credit', usage }], kind: 'turn_completion', executionId, turnId: executionId, requestIds: ['r'] } } } } });
const metadata = (value) => line({ type: 'metadata', data: { sessionId: 's', meteringUsage: [{ value, unit: 'credit' }], turnDurationMs: 10 } });
const FINISH = line({ type: 'runFinished', data: { status: 'success' } });
const BOTH = [turnCompletion('e1', 1.5), metadata(1.5), FINISH].join('\n');
const TURN_ONLY = [turnCompletion('e1', 1.5), FINISH].join('\n');
const META_ONLY = [metadata(2), metadata(3), FINISH].join('\n');
const events = (text) => parseStream(text).events;

test('aggregateStream reports the metadata credits it held apart (the other half of the double count)', () => {
  assert.equal(aggregateStream(events(BOTH)).metadataCredits, 1.5);
  assert.equal(aggregateStream(events(TURN_ONLY)).metadataCredits, 0);
  assert.equal(aggregateStream(events(META_ONLY)).metadataCredits, 5);
});

test('singleCountCredits: halves a recorded figure that is the sum of both lines, and leaves every other one alone', () => {
  assert.equal(singleCountCredits(3, events(BOTH)), 1.5);
  assert.equal(singleCountCredits(3.0000000001, events(BOTH)), 1.5, 'float noise');
  assert.equal(singleCountCredits(1.5, events(TURN_ONLY)), 1.5, 'a turn_completion-only stream was right');
  assert.equal(singleCountCredits(5, events(META_ONLY)), 5, 'engine v2 metadata only');
  assert.equal(singleCountCredits(4, events(BOTH)), 4, 'a figure that is not the double (a charged limit, say) is not touched');
  assert.equal(singleCountCredits(0, events(BOTH)), 0);
  assert.equal(singleCountCredits(null, events(BOTH)), null);
});

/** One run dir with result.json and stream.jsonl; returns the run folder (arm/task/rep). */
function makeRun(root, { arm = 'vanilla', task = 't1', rep = '1', credits, charged, stream } = {}) {
  const dir = path.join(root, arm, task, rep);
  fs.mkdirSync(dir, { recursive: true });
  const result = { arm, task, replicate: Number(rep), status: 'pass', credits, creditsCharged: charged ?? credits, harness: 'kiro-cli' };
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result));
  if (stream !== undefined) fs.writeFileSync(path.join(dir, 'stream.jsonl'), stream);
  return dir;
}

test('fixRunCredits: corrects credits and creditsCharged, records what it did, never writes a file', () => {
  const root = mkScratch('credfix-');
  const dir = makeRun(root, { credits: 3, stream: BOTH });
  const before = fs.readFileSync(path.join(dir, 'result.json'), 'utf8');
  const fixed = fixRunCredits(JSON.parse(before), dir);
  assert.equal(fixed.credits, 1.5);
  assert.equal(fixed.creditsCharged, 1.5);
  assert.deepEqual(fixed.creditsCorrected, { from: 3, rule: 'D-432' });
  assert.equal(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'), before);
});

test('fixRunCredits: no stream, an unreadable stream, a right figure and a turn-only stream return the result unchanged', () => {
  const root = mkScratch('credfix-');
  for (const [credits, stream] of [[3, undefined], [3, '{not json\n'], [1.5, TURN_ONLY], [1.5, BOTH]]) {
    const dir = makeRun(root, { rep: String(Math.random()).slice(2, 8), credits, stream });
    const result = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
    assert.deepEqual(fixRunCredits(result, dir), result);
  }
});

test('pe-fill: a report over recorded-2x runs gives the single credits per run, base and head', () => {
  const { collect } = require('../../ops/workspace/pe-fill.js');
  const root = mkScratch('credfix-pe-');
  makeRun(root, { arm: 'vanilla', rep: '1', credits: 3, stream: BOTH });
  makeRun(root, { arm: 'konductor', rep: '1', credits: 21, stream: [turnCompletion('e1', 10.5), metadata(10.5), FINISH].join('\n') });
  const { report } = buildReport({ run: loadRun(root), tasks: new Map(), baseline: 'vanilla' });
  const d = collect({ lite: report });
  assert.equal(d.credits.base, 1.5);
  assert.equal(d.credits.head, 10.5);
  assert.equal(d.spent, 12);
});

test('loadRun and buildReport: the clean-study case, a recorded 2x run reads as its real credits in the report', () => {
  const root = mkScratch('credfix-run-');
  makeRun(root, { rep: '1', credits: 3, stream: BOTH });
  makeRun(root, { rep: '2', credits: 1.5, stream: TURN_ONLY });
  const run = loadRun(root);
  assert.deepEqual(run.runs.map((r) => r.result.credits), [1.5, 1.5]);
  const { report } = buildReport({ run, tasks: new Map(), baseline: 'vanilla' });
  const cell = report.arms.vanilla.overall;
  assert.equal(cell.credits.total, 3);
  assert.equal(cell.credits.total / cell.n, 1.5);
});
