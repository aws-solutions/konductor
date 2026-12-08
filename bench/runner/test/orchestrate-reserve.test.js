// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-369: a run reserves its worst case before it starts. A run that could pass the credit cap is never launched.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runAll } = require('../lib/orchestrate.js');
const { loadTasks } = require('../lib/tasks.js');
const { readLedger } = require('../lib/credit-ledger.js');
const { tmp, makeBench } = require('./helpers.js');
const { makeFakeKiro } = require('./fake-kiro.js');

const ARM = { id: 'vanilla', label: 'vanilla', ref: null, commitSha: null, harness: 'none', agent: null, vanilla: true };
const launched = (probe) => fs.readdirSync(probe).filter((f) => /^started-\d+\.json$/.test(f)).length;

/** One runAll of 2 replicates against a fake kiro-cli under `budgetCredits`; returns the results, the ledger and the launch count. */
async function runUnder(budgetCredits) {
  const root = tmp();
  try {
    const bench = makeBench(path.join(root, 'bench'));
    const bin = path.join(root, 'bin');
    const probe = path.join(root, 'probe');
    fs.mkdirSync(probe);
    makeFakeKiro(bin, { dir: probe, delayMs: 1100 });
    const authDb = path.join(root, 'data.sqlite3');
    fs.writeFileSync(authDb, 'fake-auth');
    const scratchDir = path.join(root, 'scratch');
    const watch = path.join(root, 'watch');
    for (const d of [scratchDir, watch]) fs.mkdirSync(d);
    const outDir = path.join(root, 'out');
    const ctx = {
      config: { model: 'claude-sonnet-5.5', effort: 'high', agentEngine: 'v2' }, scratchDir, authDb, envKeep: [], envInfo: { kiroCliVersion: 'fake', modelListSnapshotPath: null },
      isolation: { mode: 'none' }, tripwire: { roots: [{ dir: watch, depth: 2 }], extraExcludes: [], absExclude: [scratchDir, outDir] },
    };
    const prev = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${prev}`;
    try {
      const out = await runAll({ tasks: [...loadTasks(bench).values()], arms: [ARM], prepared: new Map(), prepErrors: new Map(), replicates: 2, parallel: 1, budgetCredits, censoredFloor: 1, seed: 1, outDir, ctx, state: { results: [], spent: 0, charged: 0 }, log: () => {} });
      return { out, started: launched(probe), ledger: readLedger(outDir) };
    } finally { process.env.PATH = prev; }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('a cap below one run worst case (15 credits): no model call is made and the ledger holds nothing', async () => {
  const { out, started, ledger } = await runUnder(10);
  assert.equal(started, 0);
  assert.ok(out.results.every((r) => r.status === 'budget_skipped'));
  assert.match(out.results[0].error, /could cost 15 credits/);
  assert.equal(ledger.entries.length, 0);
});

test('a cap with room: each run is a reserve row then a settle row, and the settle replaces the reserve in the totals', async () => {
  const { out, started, ledger } = await runUnder(1000);
  assert.equal(started, 2);
  assert.equal(out.results.length, 2);
  assert.deepEqual(ledger.entries.map((e) => e.type), ['reserve', 'settle', 'reserve', 'settle']);
  assert.equal(ledger.totals.calls, 2);
  assert.ok(ledger.totals.total < 15, `settled at the real cost, not the 15-credit reserve (${ledger.totals.total})`);
});
