#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The USD estimate of a quality-pack rejudge from the last pass's own ledgers: no model call, nothing written.
//   node estimate.js ROOT CALLS     prints "mean M max X calls N estimate E worst W" (USD; worst is every call at 1.5 x the dearest)
// ROOT holds run directories whose judge/quality-pack/credit-ledger.jsonl lines are the past pass; CALLS is the planned call count.

const fs = require('node:fs');
const path = require('node:path');

const round4 = (x) => Math.round(x * 10000) / 10000;

/** Mean and dearest USD of the live (not cached) judge lines in `lines`. */
function callStats(lines) {
  const usd = lines.filter((e) => e && e.kind === 'judge' && !e.cached && Number.isFinite(e.usd) && e.usd > 0).map((e) => e.usd);
  if (!usd.length) throw new Error('no live judge call in the ledgers to estimate from');
  return { n: usd.length, mean: round4(usd.reduce((a, b) => a + b, 0) / usd.length), max: round4(Math.max(...usd)) };
}

/** The estimate of `calls` calls: at the mean, and the worst case at 1.5 times the dearest past call. */
const estimateOf = (stats, calls) => ({ ...stats, calls, estimate: round4(stats.mean * calls), worst: round4(1.5 * stats.max * calls) });

function ledgerLines(root) {
  const out = [];
  const walk = (d, depth) => {
    const f = path.join(d, 'judge', 'quality-pack', 'credit-ledger.jsonl');
    if (fs.existsSync(f)) for (const l of fs.readFileSync(f, 'utf8').split('\n')) { try { out.push(JSON.parse(l)); } catch { /* a torn or empty line is not a call */ } }
    if (depth < 4) for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory() && e.name !== 'judge') walk(path.join(d, e.name), depth + 1);
  };
  walk(root, 0);
  return out;
}

if (require.main === module) {
  try {
    const e = estimateOf(callStats(ledgerLines(process.argv[2])), Number(process.argv[3]));
    console.log(`mean ${e.mean} max ${e.max} past ${e.n} calls ${e.calls} estimate ${e.estimate} worst ${e.worst}`);
  } catch (err) { console.error(`estimate: ${err.message}`); process.exit(1); }
}

module.exports = { callStats, estimateOf, ledgerLines };
