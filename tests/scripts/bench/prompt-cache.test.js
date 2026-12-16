// SPDX-License-Identifier: Apache-2.0
// The finished-run check of judge prompt caching (lib/prompt-cache.js, 12-16): per judge seat, how many settled calls of
// a run read a provider prompt cache and how many tokens, from the usage the ledger saved; and the report's loud line.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { cacheReadsBySeat, cacheLines } = require('../../../scripts/bench/lib/prompt-cache');
const { headLines } = require('../../../scripts/bench/lib/report');
const helpers = require('./helpers');

const config = { models: { judges: { luna: 'global.openai.gpt-5.6-luna', grok: 'us.xai.grok-4.7' } } };
const settle = (id, run, model, read, kind = 'judge') =>
  JSON.stringify({ ts: '2026-12-16T10:00:00Z', run, type: 'settle', id, usd: 0.01, status: 'ok', kind, model,
    tokens: { input_tokens: 10, output_tokens: 5, cache_read_tokens: read, cache_write_tokens: 0 } });

test('counts, per judge seat of one run, the calls that read a prompt cache and their tokens; a repeated settle counts once', () =>
  helpers.withTmp((dir) => {
    const file = path.join(dir, 'ledger.jsonl');
    fs.writeFileSync(file, [
      settle('a', 'r1', 'us.xai.grok-4.7', 1700),
      settle('a', 'r1', 'us.xai.grok-4.7', 1700),
      settle('b', 'r1', 'us.xai.grok-4.7', 0),
      settle('c', 'r1', 'global.openai.gpt-5.6-luna', 0),
      settle('d', 'r2', 'us.xai.grok-4.7', 900),
      settle('e', 'r1', 'global.openai.gpt-5.6-luna', 50, 'writer'),
      JSON.stringify({ type: 'reserve', id: 'f', run: 'r1' }),
    ].join('\n'));
    assert.deepEqual(cacheReadsBySeat({ ledgerFile: file, runId: 'r1', config }), [
      { seat: 'luna', model: 'global.openai.gpt-5.6-luna', calls: 1, cache_read_calls: 0, cache_read_tokens: 0 },
      { seat: 'grok', model: 'us.xai.grok-4.7', calls: 2, cache_read_calls: 1, cache_read_tokens: 1700 },
    ]);
    assert.equal(cacheReadsBySeat({ ledgerFile: file, runId: null, config })[1].cache_read_tokens, 2600, 'no run id: every run');
  }));

test('a seat that read a cache is named loudly at the top of report.md; a clean run says so in one line', () => {
  const rows = [
    { seat: 'luna', model: 'm1', calls: 4, cache_read_calls: 0, cache_read_tokens: 0 },
    { seat: 'grok', model: 'm2', calls: 4, cache_read_calls: 3, cache_read_tokens: 5100 },
  ];
  const lines = cacheLines(rows).join('\n');
  assert.match(lines, /\*\*PROMPT CACHE: judge seat grok \(m2\) read a provider prompt cache on 3 of 4 calls \(5100 tokens\)\.\*\*/);
  assert.doesNotMatch(lines, /seat luna/);
  assert.match(cacheLines(rows.slice(0, 1)).join('\n'), /^Judge prompt cache: no seat read a cache \(luna 0 of 4\)\.$/m);
  const head = headLines({ run_id: 'r1', generated_at: 'now', label_rules_date: 'd', pass_rules_date: 'd', prompt_cache: rows }).join('\n');
  assert.match(head, /PROMPT CACHE: judge seat grok/);
});
