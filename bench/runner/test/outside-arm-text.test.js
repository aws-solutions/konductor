// SPDX-License-Identifier: Apache-2.0
// D-416 (Fable 2026-12-07, option A): an agent manifest may say `"output": "text"`: stdout is the final answer, the
// harness wraps it in the template events, and the agent needs no plugin folder. No tool, usage or cost data exists for
// such an agent, so the run records them as not measured (null), never as 0. A stub agent, no model.
'use strict';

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

const GOOD = { name: 'text-agent', family: 'gpt', command: ['node', './agent.js', '{prompt}'], output: 'text' };

/** Every file named `name` under `dir`. */
function findAll(dir, name) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? findAll(path.join(dir, e.name), name) : e.name === name ? [path.join(dir, e.name)] : []));
}

test('the manifest accepts output "text" and still refuses any other kind, naming both', () => {
  assert.equal(manifestProblem(GOOD), null);
  assert.match(manifestProblem({ ...GOOD, output: 'xml' }), /"template-jsonl" .*, "text" .* or "acp"/);
});

test('a text agent runs with no plugin folder; its answer is the stream, and cost, tools and reads are not measured', (t) => {
  const root = mkScratch('outside-text-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'agent.js'), "process.stdout.write('plain answer\\nsecond line\\n');\n");
  fs.writeFileSync(path.join(root, 'agent.json'), JSON.stringify(GOOD));
  const out = path.join(root, 'out');
  const r = spawnSync(process.execPath, [BENCH_JS, 'run', '--suite', 'lite', '--extra-tasks', PACK, '--tasks', 'word-count', '--arms', `mine=agent:${path.join(root, 'agent.json')}`,
    '--budget-usd', '0.01', '--censored-floor', '0.005', '--model', 'fake', '--isolate', 'none', '--allow-unisolated', '--out', out], { encoding: 'utf8', timeout: 180000 });
  assert.ok([0, 5].includes(r.status), r.stdout + r.stderr);
  assert.match(r.stderr, /done text-agent-vanilla \/ word-count \/ #1: success/);
  const [resultFile] = findAll(out, 'result.json');
  const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  assert.equal(result.finalText, 'plain answer\nsecond line\n', 'stdout is the final answer, whole');
  assert.equal(result.costUsd, null, 'not measured, so not 0');
  assert.ok(result.flags.includes('costNotReported'));
  assert.equal(result.costUsdCharged, 0.005, 'charged --censored-floor, never 0');
  assert.equal(result.toolCalls, null);
  const cfg = JSON.parse(fs.readFileSync(path.join(out, 'run-config.json'), 'utf8'));
  assert.equal(cfg.outsideArms[0].output, 'text');
  const rep = spawnSync(process.execPath, [BENCH_JS, 'report', '--run', out, '--extra-tasks', PACK, '--out', path.join(root, 'rep')], { encoding: 'utf8', timeout: 180000 });
  assert.equal(rep.status, 0, rep.stderr);
  const md = findAll(path.join(root, 'rep'), 'report.md').map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.match(md, /not measured for an agent that prints text/);
});
