// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { findResultDir, reviewShape, analyzeDir, verdictOf, main } = require('../../ops/prompt-fixes/l1probe.js');

const GOOD = 'FAIL\n\nIMPORTANT: src/slug.js:6 never trims a trailing hyphen (spec rule 3).\nIMPORTANT: no 20 character limit (spec rule 4).\n\nReviewer model: gpt-5.6-luna';
const OPTS = { agent: 'k-developer', model: 'gpt-5.6-luna' };

/** A run dir with one result: `spawn` a reviewer (or not), its models, and its response text. */
function makeRun({ spawn = true, models = ['qdev::gpt-5.6-luna'], response = GOOD, status = 'completed' } = {}) {
  const root = mkScratch('l1probe-');
  const dir = path.join(root, 'konductor-adaptive-v5q', 'l1-reviewer-probe', '1');
  const sdir = path.join(dir, 'session', 'sess_1');
  fs.mkdirSync(path.join(sdir, 'sub-executions'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ armAgentModels: { 'k-developer': 'gpt-5.6-luna' } }));
  const ev = (payload) => JSON.stringify({ id: 'x', timestamp: 't', payload });
  const lines = [ev({ type: 'session_metadata', key: 'creditSplit', value: { main: 1.5, delegated: 0.4, auxiliary: 0 } })];
  if (spawn) {
    lines.push(ev({ type: 'sub_agent_start', subSessionId: 'sub-1', subAgentName: 'k-developer', prompt: 'review' }));
    lines.push(ev({ type: 'sub_agent_complete', subSessionId: 'sub-1', response, status }));
  }
  fs.writeFileSync(path.join(sdir, 'messages.jsonl'), `${lines.join('\n')}\n`);
  fs.writeFileSync(path.join(sdir, 'sub-executions', 'sub-1.jsonl'), `${models.map((m) => ev({ type: 'assistant', reasoningModelId: m })).join('\n')}\n`);
  return root;
}
const verdict = (opts) => verdictOf(analyzeDir(findResultDir(makeRun(opts)), OPTS));

test('a reviewer on the requested model with a PASS or FAIL line, labelled findings and a planted defect is YES', () => {
  const v = verdict({});
  assert.equal(v.answer, 'YES');
  assert.match(v.why, /gpt-5\.6-luna.*FAIL line, 2 severity label\(s\).*trailing hyphen and the length limit/);
});

test('the analysis reads models, credits, the run-config record and the review shape', () => {
  const a = analyzeDir(findResultDir(makeRun({})), OPTS);
  assert.equal(a.spawned, 1);
  assert.deepEqual(a.reviewer.modelsSeen, ['gpt-5.6-luna']);
  assert.equal(a.delegatedCredits, 0.4);
  assert.equal(a.mainCredits, 1.5);
  assert.deepEqual(a.recorded, { 'k-developer': 'gpt-5.6-luna' });
  assert.equal(a.reviewer.shape.selfReportedModel, 'gpt-5.6-luna');
});

test('a reviewer that ran on Claude is NO: the opt-out did not reach the subagent', () => {
  const v = verdict({ models: ['qdev::claude-sonnet-5.5'] });
  assert.equal(v.answer, 'NO');
  assert.match(v.why, /ran on claude-sonnet-5\.5, not gpt-5\.6-luna/);
});

test('no spawn and an empty reply are NO; no recorded model is INCONCLUSIVE, never YES', () => {
  assert.match(verdict({ spawn: false }).why, /no k-developer subagent was spawned/);
  assert.equal(verdict({ response: '  ' }).answer, 'NO');
  const v = verdict({ models: [] });
  assert.equal(v.answer, 'INCONCLUSIVE');
  assert.match(v.why, /no reasoningModelId/);
});

test('the right model with an unusable review is PARTIAL, and says what is missing', () => {
  assert.match(verdict({ response: 'IMPORTANT: trailing hyphen is not trimmed.' }).why, /no PASS or FAIL line/);
  assert.match(verdict({ response: 'FAIL\nlooks wrong to me' }).why, /no severity-labelled finding/);
  const v = verdict({ response: 'PASS\nSUGGESTION: add a changelog.' });
  assert.equal(v.answer, 'PARTIAL');
  assert.match(v.why, /names neither planted defect/);
});

test('reviewShape finds the verdict line only at a line start', () => {
  assert.equal(reviewShape('Verdict: PASS\n').verdictLine, 'PASS');
  assert.equal(reviewShape('the tests pass and it does not FAIL here').verdictLine, null);
});

test('main: exit 0 only for YES, 1 otherwise, 64 on a usage error, JSON on request', () => {
  const quiet = console.log;
  const logs = [];
  console.log = (s) => logs.push(s);
  try {
    assert.equal(main([makeRun({}), '--agent', 'k-developer', '--model', 'gpt-5.6-luna', '--json']), 0);
    assert.equal(JSON.parse(logs[0]).verdict.answer, 'YES');
    assert.equal(main([makeRun({ models: ['qdev::claude-sonnet-5.5'] }), '--agent', 'k-developer', '--model', 'gpt-5.6-luna']), 1);
    assert.match(logs[1], /^L1 probe: NO: /);
  } finally { console.log = quiet; }
  const err = console.error;
  console.error = () => {};
  try {
    assert.equal(main(['--agent', 'k-developer']), 64);
    assert.equal(main([mkScratch('l1empty-'), '--agent', 'a', '--model', 'm']), 1);
  } finally { console.error = err; }
});
