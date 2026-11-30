// SPDX-License-Identifier: Apache-2.0
'use strict';

// --arm-agent-model name=AGENT:MODEL[;AGENT:MODEL]: the one way an installed agent keeps a model other than the pinned one
// (the L1 probe: a k-developer reviewer on a non-Claude model). normalizeAgentModels pins every other agent as before.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp } = require('./helpers.js');
const { applyArmOptions } = require('../lib/arm-opts.js');
const { checkArgs } = require('../lib/cli-flags.js');
const sandbox = require('../lib/sandbox.js');

const arms = () => [
  { id: 'vanilla', vanilla: true },
  { id: 'v5q', vanilla: false, agent: 'konductor' },
  { id: 'oc-main', vanilla: false, runtime: 'opencode' },
];

test('applyArmOptions: one or several agents per arm go on the arm and into the run-config record', () => {
  const a = arms();
  const r = applyArmOptions(a, { 'arm-agent-model': 'v5q=k-developer:gpt-5.6-luna;k-architect:glm-5' });
  assert.deepEqual(a[1].agentModels, { 'k-developer': 'gpt-5.6-luna', 'k-architect': 'glm-5' });
  assert.deepEqual(r.armAgentModels, { v5q: { 'k-developer': 'gpt-5.6-luna', 'k-architect': 'glm-5' } });
  assert.equal(a[0].agentModels, undefined);
  assert.deepEqual(applyArmOptions(arms(), {}).armAgentModels, {});
});

test('applyArmOptions: refuses vanilla, other runtimes, unknown arms and malformed values', () => {
  const bad = (v, re) => assert.throws(() => applyArmOptions(arms(), { 'arm-agent-model': v }), re);
  bad('vanilla=k-developer:glm-5', /vanilla has no installed agents/);
  bad('oc-main=k-developer:glm-5', /kiro-cli arms only/);
  bad('nope=k-developer:glm-5', /arm "nope" is not among --arms/);
  bad('v5q=k-developer', /AGENT:MODEL/);
  bad('v5q=k-developer:', /AGENT:MODEL/);
  bad('v5q=:glm-5', /AGENT:MODEL/);
  bad('v5q=k dev:glm-5', /not a valid agent name/);
  bad('v5q=k-developer:glm 5', /not a valid model id/);
  bad('v5q=k-developer:glm-5;k-developer:qwen3-coder-next', /names agent "k-developer" twice/);
});

test('--arm-agent-model is a known run flag', () => {
  assert.equal(checkArgs('run', { _: [], 'arm-agent-model': 'v5q=k-developer:glm-5' }), null);
});

test('normalizeAgentModels: a kept agent keeps its model, every other agent is pinned, and the report lists only the ones that changed', () => {
  const home = tmp();
  try {
    const dir = path.join(home, '.kiro/agents');
    fs.mkdirSync(dir, { recursive: true });
    for (const n of ['konductor', 'k-developer', 'k-architect']) fs.writeFileSync(path.join(dir, `${n}.json`), JSON.stringify({ name: n, model: 'claude-sonnet-5' }));
    const keep = { 'k-developer': 'gpt-5.6-luna' };
    assert.deepEqual(sandbox.normalizeAgentModels(home, 'claude-sonnet-5.5', keep), ['k-architect', 'k-developer', 'konductor']);
    const model = (n) => JSON.parse(fs.readFileSync(path.join(dir, `${n}.json`), 'utf8')).model;
    assert.equal(model('k-developer'), 'gpt-5.6-luna');
    assert.equal(model('konductor'), 'claude-sonnet-5.5');
    assert.equal(model('k-architect'), 'claude-sonnet-5.5');
    assert.deepEqual(sandbox.normalizeAgentModels(home, 'claude-sonnet-5.5', keep), []);
    assert.deepEqual(sandbox.normalizeAgentModels(home, 'claude-sonnet-5.5'), ['k-developer'], 'no keep: the old behaviour');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('normalizeAgentModels: a kept agent that is not installed is an error, so a typo cannot pass as a Claude reviewer', () => {
  const home = tmp();
  try {
    const dir = path.join(home, '.kiro/agents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'konductor.json'), JSON.stringify({ name: 'konductor', model: 'x' }));
    assert.throws(() => sandbox.normalizeAgentModels(home, 'm', { 'k-develop': 'glm-5' }), /--arm-agent-model: agent "k-develop" is not installed/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
