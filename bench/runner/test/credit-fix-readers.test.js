// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-436 follow-up: the refs, probe and plant reports open result.json themselves, so each must read a recorded-2x run as its
// single credits too (the run loader is not on their path). Files built in a scratch dir; no runner start.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const R = require('../../report/refs.js');
const P = require('../../report/probes.js');

const line = (o) => JSON.stringify(o);
const turnCompletion = line({ type: 'sessionUpdate', data: { sessionId: 's', update: { sessionUpdate: 'session_info_update', _meta: { kiro: { promptTurnSummaries: [{ unit: 'credit', usage: 1.5 }], kind: 'turn_completion', executionId: 'e1', turnId: 'e1', requestIds: ['r'] } } } } });
const metadata = line({ type: 'metadata', data: { sessionId: 's', meteringUsage: [{ value: 1.5, unit: 'credit' }], turnDurationMs: 10 } });
const DOUBLED = [turnCompletion, metadata, line({ type: 'runFinished', data: { status: 'success' } })].join('\n');

/** A run folder arm/agent/task/1 holding a result recorded at 3 credits and a stream whose real spend is 1.5. */
function doubledRun(root, arm, task) {
  const dir = path.join(root, arm, 'k-architect', task, '1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ armId: arm, taskId: task, replicate: 1, agent: 'k-architect', status: 'success', credits: 3, creditsCharged: 3 }));
  fs.writeFileSync(path.join(dir, 'stream.jsonl'), DOUBLED);
  return dir;
}

test('refs report: a recorded-2x run scores at its single credits', () => {
  const dir = doubledRun(mkScratch('credfix-refs-'), 'refs-pr155', 'refs-dynamodb-design');
  assert.equal(R.scoreRun(dir, { manifest: R.loadManifest() }).credits, 1.5);
});

test('planonly scoreRun and study results: a recorded-2x run reads as its single credits', () => {
  const dir = doubledRun(mkScratch('credfix-ops-'), 'plan-arm', 'plan-task');
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ armId: 'plan-arm', taskId: 'plan-task', status: 'success', credits: 3, creditsCharged: 3, checks: [], finalText: '' }));
  assert.equal(require('../../ops/prompt-fixes/planonly.js').scoreRun(dir).credits, 1.5);
  const study = require('../../ops/prompt-fixes/study.js');
  assert.ok(study.results, 'study exports results');
  assert.equal(study.results(path.dirname(path.dirname(path.dirname(dir))))[0].credits, 1.5);
});

test('probe report: a recorded-2x run scores at its single credits', () => {
  const dir = doubledRun(mkScratch('credfix-probes-'), 'k-canary', 'probe-u3-circuit-breaker');
  assert.equal(P.scoreRun(dir, { manifest: P.loadManifest() }).credits, 1.5);
});
