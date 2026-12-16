// SPDX-License-Identifier: Apache-2.0
/**
 * The finished-run check of judge prompt caching (12-16). Every judge call must be a cold start: opencode.js gives each
 * call its own nonce first, so no provider prefix cache can serve it. This reads what the calls really did, from the
 * usage the ledger saved on each settle row (tokens.cache_read_tokens), and names a seat that read a cache anyway.
 * Before the fix, grok read a Bedrock prefix cache on 240 of 636 row 54 calls, 173 of 412 in 56a and 515 of 1,148 in
 * 56-b1. Reads files only.
 */
'use strict';

const fs = require('fs');

/**
 * Per judge seat (config.models.judges, in its order): the settled judge calls of `runId` (every run when null), how
 * many read a prompt cache and how many tokens they read. A call settled twice (a retried settle write) counts once,
 * by its last row. A ledger that is missing reads as no calls.
 * @returns {{ seat, model, calls, cache_read_calls, cache_read_tokens }[]}
 */
function cacheReadsBySeat({ ledgerFile, runId = null, config }) {
  const last = new Map();
  const text = fs.existsSync(ledgerFile) ? fs.readFileSync(ledgerFile, 'utf8') : '';
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue; // a torn last line; the ledger reader reports it
    }
    if (row.type === 'settle' && row.kind === 'judge' && (runId === null || row.run === runId)) last.set(row.id, row);
  }
  return Object.entries(config.models.judges).map(([seat, model]) => {
    const rows = [...last.values()].filter((row) => row.model === model);
    const read = rows.map((row) => Number(row.tokens?.cache_read_tokens) || 0);
    return { seat, model, calls: rows.length, cache_read_calls: read.filter((n) => n > 0).length, cache_read_tokens: read.reduce((a, b) => a + b, 0) };
  });
}

/** The report.md lines: one bold line per seat that read a cache, else one plain line saying none did. */
function cacheLines(rows) {
  const hit = rows.filter((row) => row.cache_read_calls > 0);
  if (!hit.length)
    return [`Judge prompt cache: no seat read a cache (${rows.map((row) => `${row.seat} 0 of ${row.calls}`).join(', ')}).`, ''];
  return [
    ...hit.map((row) => `**PROMPT CACHE: judge seat ${row.seat} (${row.model}) read a provider prompt cache on ${row.cache_read_calls} of ${row.calls} calls (${row.cache_read_tokens} tokens).** Its scores were not all taken from a cold start.`),
    '',
  ];
}

module.exports = { cacheReadsBySeat, cacheLines };
