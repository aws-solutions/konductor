// SPDX-License-Identifier: Apache-2.0
// B-038: `bench run --arms mine=agent:<manifest>,<prefix>b=vanilla` runs an outside agent end to end (a stub agent, no
// model), records it in run-config.json, pairs its A/A repeat, and the platform verdict names the agent's family.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { parseJsonOutput } = require('./schema-validate.js');

const BENCH = path.join(__dirname, '..', '..');
const BENCH_JS = path.join(BENCH, 'runner', 'bench.js');
const PACK = path.join(BENCH, 'docs', 'examples', 'task-packs', 'word-count');
const EXAMPLE = path.join(BENCH, 'docs', 'examples', 'own-agent');

function bench(args, env = {}) {
  return spawnSync(process.execPath, [BENCH_JS, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 180000 });
}

/** One run of the worked example (docs/examples/own-agent) with an A/A repeat; returns the out dir. */
function runExample(t, extra = []) {
  const root = mkScratch('outside-run-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = path.join(root, 'out');
  const r = bench(['run', '--suite', 'lite', '--extra-tasks', PACK, '--tasks', 'word-count', '--arms', `mine=agent:${path.join(EXAMPLE, 'agent.json')},own-agent-b=vanilla`,
    '--budget-usd', '0.01', '--model', 'fake', '--isolate', 'none', '--allow-unisolated', '--out', out, ...extra]);
  return { r, out, root };
}

test('an outside agent runs, its A/A repeat is recorded, and run-config names both', (t) => {
  const { r, out } = runExample(t);
  assert.ok([0, 5].includes(r.status), r.stdout + r.stderr);
  assert.match(r.stderr, /done own-agent-vanilla \/ word-count \/ #1: success/);
  assert.match(r.stderr, /done own-agent-b \/ word-count \/ #1: success/);
  const cfg = JSON.parse(fs.readFileSync(path.join(out, 'run-config.json'), 'utf8'));
  assert.deepEqual(cfg.armIds, ["own-agent-vanilla", "own-agent-b=vanilla"]);
  assert.equal(cfg.arms.find((a) => a.id === 'own-agent-b').repeatOf, 'vanilla');
  assert.equal(cfg.agentFamily, 'gpt');
  assert.equal(cfg.outsideArms[0].kind, 'agent');
  assert.match(cfg.outsideArms[0].sha256, /^[0-9a-f]{64}$/);
});

test('the platform verdict carries the outside agent family and the A/A pairing', (t) => {
  const { r, out, root } = runExample(t);
  assert.ok([0, 5].includes(r.status), r.stdout + r.stderr);
  const v = bench(['report', '--run', out, '--extra-tasks', PACK, '--verdict', 'platform', '--baseline', 'own-agent-vanilla', '--out', path.join(root, 'verdict'), '--json']);
  const printed = parseJsonOutput(v.stdout);
  assert.equal(printed.dirs[0].agentFamily, 'gpt');
  const repeat = printed.arms.find((a) => a.armId === 'own-agent-b' || a.label === 'own-agent-b');
  assert.ok(repeat, JSON.stringify(printed.arms));
  assert.equal(repeat.aaRepeatOf, 'own-agent-vanilla');
});

test('report refuses a run whose outside agent file changed after the run', (t) => {
  const root = mkScratch('outside-run-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manifest = path.join(root, 'agent.json');
  fs.cpSync(EXAMPLE, root, { recursive: true });
  const out = path.join(root, 'out');
  const r = bench(['run', '--suite', 'lite', '--extra-tasks', PACK, '--tasks', 'word-count', '--arms', `mine=agent:${manifest}`, '--budget-usd', '0.01', '--model', 'fake', '--isolate', 'none', '--allow-unisolated', '--out', out]);
  assert.ok([0, 5].includes(r.status), r.stdout + r.stderr);
  fs.writeFileSync(manifest, `${fs.readFileSync(manifest, 'utf8')}\n`);
  const rep = bench(['report', '--run', out, '--extra-tasks', PACK, '--out', path.join(root, 'rep')]);
  assert.notEqual(rep.status, 0);
  assert.match(rep.stderr, /changed since the run/);
});

test('the judge rule refuses a judge of the outside agent family', () => {
  const { checkJudgeModel } = require('../../judge/config.js');
  assert.throws(() => checkJudgeModel('gpt-5', 'fake', 'gpt'), /same family/);
  assert.doesNotThrow(() => checkJudgeModel('deepseek-3.2', 'fake', 'gpt'));
});

test('a bad manifest stops the run before any trial, naming the fault', (t) => {
  const root = mkScratch('outside-run-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'm.json'), JSON.stringify({ name: 'x', family: 'nope', command: ['node'] }));
  const r = bench(['run', '--suite', 'lite', '--extra-tasks', PACK, '--tasks', 'word-count', '--arms', `x=agent:${path.join(root, 'm.json')}`, '--out', path.join(root, 'out')]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /family/);
});
