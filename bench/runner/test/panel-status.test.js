// SPDX-License-Identifier: Apache-2.0
'use strict';

// panelStatus names what bench/judge/calibrated-panel.json says about each judge of a pass; panelProblems says why a
// panel may not judge at all. No default panel: the caller names every judge.

const test = require('node:test');
const assert = require('node:assert/strict');
const { panelStatus, panelProblems, panelLines } = require('../../judge/panel-status.js');

const FILE = {
  bar: 0.4,
  calibrationPack: 'e1daa0ab7c06',
  calibrated: [{ judge: 'gpt-5.6-luna', family: 'gpt', kappa: 0.44 }, { judge: 'amazon-ergo', family: 'ergo', kappa: 0.45 }],
  failed: [{ judge: 'deepseek-3.2', family: 'deepseek', kappa: 0.09 }],
  pending: [{ seat: 3, test: 'grok-4.7 on kiro-cli' }],
};

test('each judge reads calibrated, failed or not in the file', () => {
  const s = panelStatus(['gpt-5.6-luna', 'deepseek-3.2', 'qwen3-coder-next'], FILE);
  assert.deepEqual(s.map((x) => [x.judge, x.state, x.kappa]), [['gpt-5.6-luna', 'calibrated', 0.44], ['deepseek-3.2', 'failed', 0.09], ['qwen3-coder-next', 'uncalibrated', null]]);
  assert.deepEqual(s.map((x) => x.family), ['gpt', 'deepseek', 'qwen']);
});

test('the printed lines warn on a failed judge and state the bar', () => {
  const lines = panelLines(panelStatus(['gpt-5.6-luna', 'deepseek-3.2'], FILE), FILE);
  assert.match(lines.join('\n'), /gpt-5\.6-luna \(gpt\): calibrated, kappa 0\.44/);
  assert.match(lines.join('\n'), /WARNING: deepseek-3\.2 \(deepseek\) FAILED calibration: kappa 0\.09 under the bar 0\.4 on pack e1daa0ab7c06/);
});

test('a panel needs three known families, none Claude, none twice', () => {
  const p = (j) => panelProblems(panelStatus(j, FILE));
  assert.deepEqual(p(['gpt-5.6-luna', 'deepseek-3.2', 'qwen3-coder-next']), []);
  assert.match(p(['gpt-5.6-luna', 'amazon-ergo'])[0], /3 families/);
  assert.match(p(['claude-sonnet-5.5', 'deepseek-3.2', 'qwen3-coder-next']).join(' '), /Claude/);
  assert.match(p(['gpt-5.6-luna', 'gpt-6-luna', 'qwen3-coder-next']).join(' '), /two judges of the gpt family/);
  assert.match(p(['gpt-5.6-luna', 'nonesuch-9', 'qwen3-coder-next']).join(' '), /nonesuch-9: its model family is unknown/);
  assert.match(p([])[0], /no judge/);
});

test('the real calibrated-panel.json loads and lists luna as calibrated', () => {
  const s = panelStatus(['gpt-5.6-luna']);
  assert.equal(s[0].state, 'calibrated');
});
