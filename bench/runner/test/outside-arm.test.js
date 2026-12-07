// SPDX-License-Identifier: Apache-2.0
// B-038: an arm spec `name=plugin:<dir>` or `name=agent:<manifest.json>` brings an agent from outside this repository.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { parseOutsideSpec, stageOutsideArms, manifestProblem } = require('../lib/outside-arm.js');
const { readPlugin } = require('../../core/registry.js');

const BENCH = path.join(__dirname, '..', '..');
const GOOD = { name: 'their-agent', family: 'gpt', command: ['node', 'agent.js', '--model', '{model}', '{prompt}'], env: ['THEIR_KEY'], output: 'template-jsonl' };

test('parseOutsideSpec reads plugin: and agent: specs and leaves every other spec alone', () => {
  assert.deepEqual(parseOutsideSpec('x=plugin:/a/b'), { name: 'x', kind: 'plugin', target: '/a/b' });
  assert.deepEqual(parseOutsideSpec('x=agent:/a/m.json'), { name: 'x', kind: 'agent', target: '/a/m.json' });
  for (const s of ['vanilla', 'x=dir:/a', 'x=vanilla', 'pr-1=origin/main', 'X=plugin:/a']) assert.equal(parseOutsideSpec(s), null, s);
});

test('manifestProblem accepts the good manifest and names the first fault of a bad one', () => {
  assert.equal(manifestProblem(GOOD), null);
  assert.match(manifestProblem({ ...GOOD, family: 'not-a-family' }), /family/);
  assert.match(manifestProblem({ ...GOOD, name: 'Bad Name' }), /name/);
  assert.match(manifestProblem({ ...GOOD, command: [] }), /command/);
  assert.match(manifestProblem({ ...GOOD, output: 'xml' }), /output/);
  assert.match(manifestProblem({ ...GOOD, env: ['bad-name'] }), /env/);
});

test('an agent manifest is staged as a plugin the registry loads, with its family in the descriptor', (t) => {
  const dir = mkScratch('outside-arm-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const manifest = path.join(dir, 'agent.json');
  fs.writeFileSync(manifest, JSON.stringify(GOOD));
  const staged = stageOutsideArms([`mine=agent:${manifest}`, 'vanilla'], { benchDir: BENCH, stageDir: path.join(dir, 'stage') });
  assert.deepEqual(staged.specs, ['their-agent-vanilla', 'vanilla']);
  const r = readPlugin(path.join(staged.pluginRoot, 'their-agent'));
  assert.ok(r.plugin, JSON.stringify(r.refused));
  assert.equal(r.plugin.meta.agentFamily, 'gpt');
  assert.equal(r.plugin.meta.armPrefix, 'their-agent-');
  assert.equal(staged.records[0].kind, 'agent');
  assert.match(staged.records[0].sha256, /^[0-9a-f]{64}$/);
});

test('a plugin folder is copied and its arm is the plugin vanilla arm', (t) => {
  const dir = mkScratch('outside-arm-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, 'src', 'plugin-template');
  fs.cpSync(path.join(BENCH, 'kit', 'plugin-template'), src, { recursive: true });
  const staged = stageOutsideArms([`mine=plugin:${src}`], { benchDir: BENCH, stageDir: path.join(dir, 'stage') });
  assert.deepEqual(staged.specs, ['tpl-vanilla']);
  assert.ok(fs.existsSync(path.join(staged.pluginRoot, 'plugin-template', 'plugin.json')));
});

test('a missing target or a second outside arm for one plugin is refused', (t) => {
  const dir = mkScratch('outside-arm-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => stageOutsideArms(['a=agent:/nope/m.json'], { benchDir: BENCH, stageDir: path.join(dir, 's1') }), /not found|ENOENT|manifest/);
  const manifest = path.join(dir, 'agent.json');
  fs.writeFileSync(manifest, JSON.stringify(GOOD));
  assert.throws(() => stageOutsideArms([`a=agent:${manifest}`, `b=agent:${manifest}`], { benchDir: BENCH, stageDir: path.join(dir, 's2') }), /twice|once/);
});

test('a staged stub agent prints template events for the prompt it is given', (t) => {
  const dir = mkScratch('outside-arm-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'agent.json'), JSON.stringify({ ...GOOD, command: ['node', path.join(BENCH, 'kit', 'plugin-template', 'agent.js'), '--model', '{model}', '{prompt}'] }));
  const staged = stageOutsideArms([`mine=agent:${path.join(dir, 'agent.json')}`], { benchDir: BENCH, stageDir: path.join(dir, 'stage') });
  const harness = require(path.join(staged.pluginRoot, 'their-agent', 'harness.js'));
  const cmd = harness.buildCommand({ arm: { id: 'their-agent-vanilla' }, task: { prompt: 'say hi' }, config: { model: 'm1' } });
  assert.equal(cmd.file, process.execPath);
  assert.ok(cmd.args.includes('m1'));
  assert.ok(cmd.args.at(-1).includes('say hi'));
});

test('manifest env: a listed host variable reaches the agent and an unlisted one does not (D-417)', (t) => {
  const dir = mkScratch('outside-arm-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'agent.json'), JSON.stringify({ ...GOOD, env: ['MATE_D417_LISTED'] }));
  const staged = stageOutsideArms([`mine=agent:${path.join(dir, 'agent.json')}`], { benchDir: BENCH, stageDir: path.join(dir, 'stage') });
  const harness = require(path.join(staged.pluginRoot, 'their-agent', 'harness.js'));
  process.env.MATE_D417_LISTED = 'seen';
  process.env.MATE_D417_SECRET = 'hidden';
  t.after(() => { delete process.env.MATE_D417_LISTED; delete process.env.MATE_D417_SECRET; });
  const set = harness.env({ home: path.join(dir, 'home'), tmpdir: path.join(dir, 'tmp') });
  assert.equal(set.MATE_D417_LISTED, 'seen');
  assert.equal(set.MATE_D417_SECRET, undefined);
});
