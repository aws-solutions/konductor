// SPDX-License-Identifier: Apache-2.0
'use strict';

// The scripted Strands model (`--model fake:<script.json>`) ends a trial as `error` with a stream mismatch when a turn has both
// tools and text. fakeScriptProblem says so before any trial starts, with the turn number, and the Strands harness refuses the
// run with that message.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { scriptProblem, fakeScriptProblem } = require('../lib/plant/fake-script.js');
const strands = require('../../plugins/strands/harness.js');

const write = (dir, name, text) => { const f = path.join(dir, name); fs.writeFileSync(f, text); return f; };

test('scriptProblem: a good script passes; a mixed turn, no turns, a last turn that is not text and a tool with no name are named', () => {
  assert.equal(scriptProblem({ turns: [{ tools: [{ name: 'get_state', input: {} }] }, { text: 'done' }] }), null);
  assert.match(scriptProblem({ turns: [{ tools: [{ name: 'a' }], text: 'x' }, { text: 'done' }] }), /turn 1 has both tools and text/);
  assert.match(scriptProblem({ turns: [] }), /at least one turn/);
  assert.match(scriptProblem({ turns: [{ tools: [{ name: 'a' }] }] }), /last turn/);
  assert.match(scriptProblem({ turns: [{ tools: [{ input: {} }] }, { text: 'done' }] }), /turn 1: every tool needs a "name"/);
  assert.match(scriptProblem({ turns: [{}, { text: 'done' }] }), /turn 1 needs "tools" or "text"/);
  assert.match(scriptProblem(null), /turns/);
});

test('fakeScriptProblem: names the file for a missing file, bad JSON and a bad shape, and is null for a good script', () => {
  const dir = mkScratch('fake-script-');
  assert.match(fakeScriptProblem(path.join(dir, 'nope.json')), /nope\.json.*cannot be read/);
  assert.match(fakeScriptProblem(write(dir, 'bad.json', '{not json')), /bad\.json is not JSON/);
  assert.match(fakeScriptProblem(write(dir, 'mixed.json', JSON.stringify({ turns: [{ tools: [{ name: 'a' }], text: 'x' }, { text: 'done' }] }))), /mixed\.json: turn 1 has both tools and text/);
  assert.equal(fakeScriptProblem(write(dir, 'ok.json', JSON.stringify({ turns: [{ text: 'done' }] }))), null);
});

test('the Strands harness refuses a run whose fake: script would end every trial as a stream mismatch, before it asks for Python', () => {
  const dir = mkScratch('fake-script-run-');
  const bad = write(dir, 'mixed.json', JSON.stringify({ turns: [{ tools: [{ name: 'a' }], text: 'x' }, { text: 'done' }] }));
  const call = (model) => strands.setUpRun({}, { opts: { 'strands-python': '/no/such/python' }, config: { model }, stModel: null, stCreds: null, budgetCredits: 0, state: {}, log: () => {} });
  assert.throws(() => call(`fake:${bad}`), /--model fake:.*mixed\.json: turn 1 has both tools and text/);
  assert.throws(() => call(`fake:${path.join(dir, 'gone.json')}`), /gone\.json.*cannot be read/);
});
