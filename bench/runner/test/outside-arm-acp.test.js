// SPDX-License-Identifier: Apache-2.0
'use strict';

// An agent manifest may say `"output": "acp"` (12-18): the bench runs the command through bench/clients/acp/acp-adapter.js.
// ACP reports no cost, so a run records its cost as not reported (null and the costNotReported flag), never as 0, and
// --budget-usd needs an explicit --censored-floor: the USD each such run is charged. The agent is the fake ACP server;
// no model, no network.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { manifestProblem } = require('../lib/outside-arm.js');

const BENCH = path.join(__dirname, '..', '..');
const BENCH_JS = path.join(BENCH, 'runner', 'bench.js');
const PACK = path.join(BENCH, 'docs', 'examples', 'task-packs', 'word-count');
const FAKE = path.join(BENCH, 'clients', 'acp', 'test', 'fake-acp-agent.js');
const GOOD = { name: 'acp-agent', family: 'gpt', command: ['node', FAKE], output: 'acp' };

/** Every file named `name` under `dir`. */
function findAll(dir, name) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? findAll(path.join(dir, e.name), name) : e.name === name ? [path.join(dir, e.name)] : []));
}

function run(root, extra) {
  fs.writeFileSync(path.join(root, 'agent.json'), JSON.stringify(GOOD));
  const out = path.join(root, 'out');
  const r = spawnSync(process.execPath, [BENCH_JS, 'run', '--suite', 'lite', '--extra-tasks', PACK, '--tasks', 'word-count', '--arms', `mine=agent:${path.join(root, 'agent.json')}`,
    '--model', 'fake', '--isolate', 'none', '--allow-unisolated', '--out', out, ...extra], { encoding: 'utf8', timeout: 180000 });
  return { r, out };
}

test('the manifest accepts output "acp" and refuses {prompt} in its command: the adapter sends the prompt', () => {
  assert.equal(manifestProblem(GOOD), null);
  assert.match(manifestProblem({ ...GOOD, command: ['node', FAKE, '{prompt}'] }), /"acp".*\{prompt\}/);
  assert.match(manifestProblem({ ...GOOD, output: 'xml' }), /"template-jsonl".*"text".*"acp"/s);
});

test('--budget-usd with an agent that reports no cost needs --censored-floor, and nothing runs without it (exit 1)', (t) => {
  const root = mkScratch('outside-acp-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { r, out } = run(root, ['--budget-usd', '0.01']);
  assert.equal(r.status, 1, r.stdout + r.stderr); // a refused run flag, as every checkHarnessFlags refusal
  assert.match(r.stderr, /acp-agent reports no cost.*--censored-floor/s);
  assert.deepEqual(findAll(out, 'result.json'), []);
});

test('an ACP run records cost as not reported, is charged the floor, and the budget stops the next run', (t) => {
  const root = mkScratch('outside-acp-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { r, out } = run(root, ['--budget-usd', '0.01', '--censored-floor', '0.006', '--replicates', '2']);
  assert.ok([0, 5].includes(r.status), r.stdout + r.stderr);
  assert.match(r.stderr, /done acp-agent-vanilla \/ word-count \/ #1: success/);
  const results = findAll(out, 'result.json').map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
  const ran = results.find((x) => x.status === 'success');
  assert.equal(ran.costUsd, null, 'not reported, so not 0');
  assert.ok(ran.flags.includes('costNotReported'), ran.flags.join(','));
  assert.equal(ran.costUsdCharged, 0.006);
  assert.equal(ran.toolCalls, 1);
  assert.equal(ran.finalText, 'Looked at it. Fixed.');
  assert.ok(results.some((x) => x.status === 'budget_skipped'), results.map((x) => x.status).join(','));
  const cfg = JSON.parse(fs.readFileSync(path.join(out, 'run-config.json'), 'utf8'));
  assert.equal(cfg.outsideArms[0].output, 'acp');
});
