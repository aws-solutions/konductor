// SPDX-License-Identifier: Apache-2.0
// The judge panel of rows 54, 55a and 55 (owner 12-11: Amazon Ergo is down, so a third non-Claude family takes its
// seat): luna (gpt), DeepSeek V3.2 (deepseek) and grok-4.7 (grok), all on OpenCode; every answer of a row is judged by
// the same 3 seats. A rerun plan checks the three-family rule (SR-24, bench/judge/family.js) and refuses a panel that
// misses it before any call.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { loadConfig } = require('../../../scripts/bench/lib/config');
const { createLayout } = require('../../../scripts/bench/lib/layout');
const { buildPlan, renderPlan } = require('../../../scripts/bench/lib/plan');
const { peakRssMb } = require('../../../scripts/bench/lib/host-memory');
const { familyOf } = require('../../../bench/judge/family');
const helpers = require('./helpers');

const OPS = path.join(__dirname, '..', '..', '..', 'bench', 'ops');

test('every row-54 and row-55 settings file seats luna, deepseek and grok on OpenCode, 3 families none Claude, peak judges under 7 GB', () => {
  for (const row of ['row54', 'row55'])
    for (const name of fs.readdirSync(path.join(OPS, row))) {
      const config = loadConfig({ file: path.join(OPS, row, name) });
      const where = `${row}/${name}`;
      assert.deepEqual(config.models.judges, { luna: 'global.openai.gpt-5.6-luna', deepseek: 'deepseek.v3.2', grok: 'us.xai.grok-4.7' }, where);
      assert.deepEqual(Object.values(config.models.judges).map(familyOf), ['gpt', 'deepseek', 'grok'], where);
      assert.deepEqual(config.judge_backend_by_seat, {}, `${where}: every seat on OpenCode, Ergo off`);
      assert.ok(peakRssMb('judge', config).mb <= 7000, `${where}: ${peakRssMb('judge', config).mb} MB`);
    }
});

const settingsFile = (dir, changes) => {
  const file = path.join(dir, 'settings.json');
  helpers.write(file, helpers.settingsWith(changes));
  return file;
};
const planWith = (dir, changes) =>
  buildPlan({ layout: createLayout({ root: helpers.fixtureRoot(), runId: 'panel-plan' }), config: loadConfig({ file: settingsFile(dir, changes) }), skills: ['brew-log'] });

test('a rerun plan prints the judge families and passes with 3 families other than the agent\'s', () =>
  helpers.withTmp((dir) => {
    const plan = planWith(dir, { only_tasks: ['brew-log-rules-1'], models: { rubric_writer: 'global.openai.gpt-5.6-luna', judges: { anthropic: undefined, openai: undefined, luna: 'global.openai.gpt-5.6-luna', deepseek: 'deepseek.v3.2' } }, judge_max_output_tokens_by_seat: { openai: undefined } });
    assert.deepEqual(plan.refused, []);
    assert.match(renderPlan(plan), /^ {2}judge families: xai grok, luna gpt, deepseek deepseek \(3 of 3 seated, none the agent's claude\): ok \(SR-24\)$/m);
  }));

test('a rerun plan whose panel has fewer than 3 families other than the agent\'s is refused (SR-24) before any call', () =>
  helpers.withTmp((dir) => {
    // The example's anthropic seat is the Claude subject's own family: 2 of 3 seated.
    const plan = planWith(dir, { only_tasks: ['brew-log-rules-1'] });
    assert.equal(plan.ok, false);
    assert.match(plan.refused.join('\n'), /2 of 3 judge families seated \(SR-24\)/);
  }));
