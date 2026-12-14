// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench init-agent` (docs/how-to/bench-your-own-agent.md) writes a small working folder for the engineer's own agent.
// The templates are run through the real checks (the agent manifest check, the scripted-model shape), so they cannot go stale.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { initAgent } = require('../lib/onboard/init-agent.js');
const { scriptProblem } = require('../lib/plant/fake-script.js');
const { manifestProblem } = require('../lib/outside-arm.js');

const out = (root, name) => path.join(root, name);

test('cli: writes a manifest the real manifest check accepts and a stub agent that prints the template events', () => {
  const root = mkScratch('init-agent-cli-');
  const dir = out(root, 'mine');
  const r = initAgent({ kind: 'cli', out: dir, name: 'my-agent', family: 'gpt' });
  assert.deepEqual(r.files.sort(), ['README.md', 'agent.js', 'agent.json']);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'agent.json'), 'utf8'));
  assert.equal(manifestProblem(manifest), null);
  assert.equal(manifest.name, 'my-agent');
  assert.equal(manifest.family, 'gpt');
  const run = spawnSync('node', [path.join(dir, 'agent.js'), '--model', 'fake', 'hello'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const events = run.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(events.map((e) => e.type), ['start', 'tool_use', 'usage', 'end']);
});

test('cli: the next commands name the manifest path and an A/A repeat of the same agent', () => {
  const root = mkScratch('init-agent-next-');
  const dir = out(root, 'mine');
  const r = initAgent({ kind: 'cli', out: dir, name: 'my-agent', family: 'claude' });
  const text = r.next.join('\n');
  assert.ok(text.includes(`mine=agent:${path.join(dir, 'agent.json')}`));
  assert.match(text, /my-agent-b=vanilla/);
  assert.match(text, /--model fake/);
});

test('strands: writes AGENT.py that compiles and a scripted-model SCRIPT.json the shape check accepts', () => {
  const root = mkScratch('init-agent-strands-');
  const dir = out(root, 'st');
  const r = initAgent({ kind: 'strands', out: dir, name: 'my-agent' });
  assert.deepEqual(r.files.sort(), ['AGENT.py', 'README.md', 'SCRIPT.json']);
  const script = JSON.parse(fs.readFileSync(path.join(dir, 'SCRIPT.json'), 'utf8'));
  assert.equal(scriptProblem(script), null);
  const py = fs.readFileSync(path.join(dir, 'AGENT.py'), 'utf8');
  assert.match(py, /def build_agent\(model, tools\)/);
  const probe = spawnSync('python3', ['-c', 'import ast,sys; ast.parse(open(sys.argv[1]).read())', path.join(dir, 'AGENT.py')], { encoding: 'utf8' });
  if (probe.error) return; // no python3 on this host: the shape checks above still ran
  assert.equal(probe.status, 0, probe.stderr);
  const text = r.next.join('\n');
  assert.ok(text.includes(`--model fake:${path.join(dir, 'SCRIPT.json')}`));
  assert.ok(text.includes(`--strands-agent ${path.join(dir, 'AGENT.py')}`));
  assert.match(text, /st-plant-policy,st-plant-allowall/);
});

// Needs a real Strands install: set BENCH_STRANDS_PYTHON to a Python with strands-agents (the test skips without it).
const STRANDS_PY = process.env.BENCH_STRANDS_PYTHON;
test('strands: with a real Strands install, the written AGENT.py builds an Agent on the scripted model', { skip: !STRANDS_PY && 'BENCH_STRANDS_PYTHON is not set' }, () => {
  const root = mkScratch('init-agent-real-strands-');
  const dir = out(root, 'st');
  initAgent({ kind: 'strands', out: dir, name: 'my-agent' });
  const code = [
    'import importlib.util, sys',
    'sys.path.insert(0, sys.argv[2])',
    'from plant_strands.fake_model import ScriptedModel',
    'spec = importlib.util.spec_from_file_location("agent_file", sys.argv[1])',
    'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
    'agent = m.build_agent(ScriptedModel([{"text": "ok"}]), [])',
    'print(type(agent).__name__)',
  ].join('\n');
  const r = spawnSync(STRANDS_PY, ['-c', code, path.join(dir, 'AGENT.py'), path.join(__dirname, '..', '..', 'physical', 'strands')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'Agent');
});

test('the Python-agent kind is the harness descriptor that mounts by forwarding, and the --kind error lists it', () => {
  const { DESCRIPTORS } = require('../lib/harness/descriptors.js');
  const forwarder = DESCRIPTORS.find((d) => d.plant?.mount === 'forwarder');
  assert.ok(forwarder);
  assert.throws(() => initAgent({ kind: 'java', out: '/var/tmp/x', name: 'a' }), (e) => e.message.includes(forwarder.id) && e.message.includes('cli'));
});

test('refuses a folder that already holds files, and writes nothing', () => {
  const root = mkScratch('init-agent-refuse-');
  const dir = out(root, 'mine');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'mine');
  assert.throws(() => initAgent({ kind: 'cli', out: dir, name: 'my-agent', family: 'gpt' }), /not empty/);
  assert.deepEqual(fs.readdirSync(dir), ['keep.txt']);
});

test('refuses a bad kind, a bad name, an unknown family and a missing out folder', () => {
  const root = mkScratch('init-agent-bad-');
  const dir = out(root, 'mine');
  assert.throws(() => initAgent({ kind: 'java', out: dir, name: 'my-agent', family: 'gpt' }), /--kind/);
  assert.throws(() => initAgent({ kind: 'cli', out: dir, name: 'My Agent', family: 'gpt' }), /--name/);
  assert.throws(() => initAgent({ kind: 'cli', out: dir, name: 'my-agent', family: 'zzz' }), /--family/);
  assert.throws(() => initAgent({ kind: 'cli', name: 'my-agent', family: 'gpt' }), /--out/);
  assert.equal(fs.existsSync(dir), false);
});

test('the command line: init-agent writes the folder, prints the next steps and exits 0; a bad flag exits 2', () => {
  const root = mkScratch('init-agent-cmd-');
  const dir = out(root, 'mine');
  const bin = path.join(__dirname, '..', 'bench.js');
  const ok = spawnSync('node', [bin, 'init-agent', '--kind', 'cli', '--out', dir, '--name', 'my-agent', '--family', 'gpt'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /Next/);
  assert.ok(fs.existsSync(path.join(dir, 'agent.json')));
  const bad = spawnSync('node', [bin, 'init-agent', '--kind', 'cli', '--out', out(root, 'other'), '--famly', 'gpt'], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
});
