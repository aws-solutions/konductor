// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-369: a judge unit holds its worst case in the credit ledger before its calls and settles it after. In-process, with
// a stub caller: no model, no bench.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, write, makeBench, makeRun } = require('./helpers.js');
const { runJudging } = require('../../judge/run.js');
const { readLedger } = require('../lib/credit-ledger.js');
const { compileRedactions, DEFAULT_REDACTIONS } = require('../../judge/redact.js');

const PLAN = `# Rollout plan\n\n${'Context line for the plan. '.repeat(90)}\n\nRun 003_contract only after every host runs 3.0.\n`;
const KEY = { items: [{ id: 'contract', text: 'Names the step a rollback cannot undo.', source: 'x' }], weakAnswers: ['Roll back if needed.', 'Deploy then test.', 'It is safe.'] };

function setup() {
  const root = tmp();
  const bench = makeBench(path.join(root, 'bench'));
  const taskFile = path.join(bench, 'tasks', 't1.json');
  write(taskFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(taskFile, 'utf8')), rubric: [], expertKey: KEY }));
  const runDir = makeRun(path.join(root, 'run'), bench, [{ arm: 'vanilla', files: { 'plan.md': PLAN } }]);
  const common = {
    runDir, benchDir: bench, judges: ['gpt-test'], modes: ['rubric'], baseline: 'vanilla', concurrency: 1, budgetCredits: null,
    limits: { maxFileChars: 6000, maxBundleChars: 24000 }, redactions: compileRedactions(DEFAULT_REDACTIONS), log: () => {},
  };
  return { root, runDir, common };
}

const good = (calls) => async () => {
  calls.push(1);
  return { text: JSON.stringify({ criteria: [{ id: 'expert:contract', verdict: 'pass', evidence: 'Run 003_contract only after every host runs 3.0' }] }), credits: 0.1, latencyMs: 1 };
};

test('a cap below the worst case of a unit (2 calls of 15 credits): no model call is made and the ledger holds nothing', async () => {
  const s = setup();
  const calls = [];
  try {
    await runJudging({ ...s.common, budgetCredits: 10, caller: good(calls) });
    assert.equal(calls.length, 0);
    assert.equal(readLedger(s.runDir).entries.length, 0);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test('with room: a reserve row, then the call row settles it at the real cost', async () => {
  const s = setup();
  const calls = [];
  try {
    await runJudging({ ...s.common, budgetCredits: 100, callWorst: 1, caller: good(calls) });
    const led = readLedger(s.runDir);
    assert.deepEqual(led.entries.map((e) => e.type), ['reserve', 'settle']);
    assert.equal(led.entries[1].kind, 'judge');
    assert.equal(led.entries[1].mode, 'rubric');
    assert.equal(led.totals.total, 0.1);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test('a call that failed with no cost settles at its reserve, not at 0', async () => {
  const s = setup();
  try {
    await runJudging({ ...s.common, budgetCredits: 100, callWorst: 1, caller: async () => ({ error: 'timed out', latencyMs: 1 }) });
    const led = readLedger(s.runDir);
    assert.deepEqual(led.entries.map((e) => e.type), ['reserve', 'settle']);
    assert.equal(led.totals.total, 2, 'the unit held 2 calls of 1 credit');
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test('no budget: no reserve rows, as before', async () => {
  const s = setup();
  const calls = [];
  try {
    await runJudging({ ...s.common, caller: good(calls) });
    assert.deepEqual(readLedger(s.runDir).entries.map((e) => e.type), [undefined]);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});
