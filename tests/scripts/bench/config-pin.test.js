// SPDX-License-Identifier: Apache-2.0
// Pins what the settings check (scripts/bench/lib/config.js validateSettings, through loadConfig) says for one bad value
// of each setting it checks, and for the example as is, against tests/fixtures/bench/config-pin.json, written from the
// code before D-480 split the function. A split must not change a message or its order. UPDATE_GOLDEN=1 rewrites it.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { loadConfig, EXAMPLE_CONFIG_FILE } = require('../../../scripts/bench/lib/config');

const GOLDEN = path.join(__dirname, '..', '..', 'fixtures', 'bench', 'config-pin.json');
const CASES = {
  example: {},
  subject: { models: { subject: ' ' } },
  noSeats: { models: { judges: Object.fromEntries(Object.keys(JSON.parse(fs.readFileSync(EXAMPLE_CONFIG_FILE, 'utf8')).models.judges).map((k) => [k, null])) } },
  badSeat: { models: { judges: { 'Bad.Seat': 'm', other: '' } } },
  noWriter: { models: { rubric_writer: null, judges: { anthropic: null, gpt: 'm' } } },
  writerBlank: { models: { rubric_writer: '' } },
  spend: { max_usd: 0, total_cap_usd: -1 },
  spendOrder: { max_usd: 10, total_cap_usd: 5 },
  confirm: { confirm_above_usd: -1 },
  aws: { aws_profile: '', aws_region: '' },
  timeout: { judge_timeout_ms: 10, judge_timeout_ms_by_seat: { ghost: 5, gpt: 1.5 } },
  tokens: { judge_max_output_tokens: 1, judge_max_output_tokens_by_seat: { ghost: 1e9 } },
  concurrency: { judge_concurrency: 0, judge_concurrency_by_seat: { ghost: 99 } },
  concurrencyMap: { judge_concurrency_by_seat: null },
  prices: { estimate_usd_per_call: { judge: -1, subject: 'x' } },
  profile: { runner_profile: 'warp' },
  subjects: { subject_concurrency: 0 },
  checklists: { checklist_concurrency: 1e6 },
  many: { models: { subject: '' }, max_usd: 'x', aws_region: 7, subject_concurrency: 2.5, checklist_concurrency: 0 },
};

function verdict(overrides) {
  try { loadConfig({ file: EXAMPLE_CONFIG_FILE, overrides }); return 'ok'; } catch (e) { return e.message.split('\n').slice(1); }
}

test('the settings check gives the pinned messages, in order, for each bad value (D-480 splits it without a change)', () => {
  const got = Object.fromEntries(Object.entries(CASES).map(([k, o]) => [k, verdict(o)]));
  if (process.env.UPDATE_GOLDEN) fs.writeFileSync(GOLDEN, `${JSON.stringify(got, null, 2)}\n`);
  assert.deepEqual(got, JSON.parse(fs.readFileSync(GOLDEN, 'utf8')));
});
