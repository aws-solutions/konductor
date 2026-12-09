// SPDX-License-Identifier: Apache-2.0
'use strict';

// judge/pool-cli.js end to end with a fake `bench.js`: the passes are real child processes, the spend is the fake's own ledger rows.
// No model call. A restart reads the .judged markers and the ledgers the first pass left.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { main, parse } = require('../../judge/pool-cli.js');
const { panelSpentSince } = require('../../judge/panel-cli.js');

const FAKE = `'use strict';
const fs = require('node:fs'); const path = require('node:path');
const a = process.argv.slice(2); const v = (k) => a[a.indexOf(k) + 1];
const run = v('--run');
if (run.endsWith('bad')) process.exit(3);
fs.mkdirSync(path.join(run, 'judge'), { recursive: true });
const at = new Date().toISOString();
fs.appendFileSync(path.join(run, 'judge', 'panel-ledger.jsonl'), JSON.stringify({ type: 'settle', id: run, unit: 'credits', judge: 'amazon-ergo', credits: 8, at }) + '\\n');
fs.appendFileSync(path.join(run, 'judge.args'), JSON.stringify({ cc: v('--cap-credits'), conc: v('--concurrency'), backend: v('--judge-backend') }));
`;

function setup(names) {
  const dir = mkScratch('pool-cli');
  const bench = path.join(dir, 'fake-bench.js');
  fs.writeFileSync(bench, FAKE);
  const runs = names.map((n) => path.join(dir, 'root', n));
  for (const r of runs) fs.mkdirSync(r, { recursive: true });
  const manifest = path.join(dir, 'm.tsv');
  fs.writeFileSync(manifest, `${runs.map((r) => `${r}\textra`).join('\n')}\n`);
  const argv = ['--manifest', manifest, '--parallel', '2', '--judges', 'gpt-5.6-luna,amazon-ergo,grok-4.7', '--bench', bench, '--profile', 'p', '--cap-usd', '16', '--cap-credits', '3500', '--spent-dir', path.join(dir, 'root'), '--since', ''];
  return { dir, runs, argv };
}

test('every bundle is judged by a routed panel pass with all three judges at once, and a restart skips them', async () => {
  const s = setup(['a', 'b', 'c']);
  try {
    assert.equal(await main(s.argv), 0);
    for (const r of s.runs) assert.ok(fs.existsSync(`${r}.judged`));
    const args = JSON.parse(fs.readFileSync(path.join(s.runs[0], 'judge.args'), 'utf8'));
    assert.deepEqual([args.conc, args.backend], ['3', 'panel']);
    assert.equal(panelSpentSince(path.join(s.dir, 'root')).credits, 24);
    assert.equal(await main(s.argv), 0);   // restart: nothing left, nothing spent
    assert.equal(panelSpentSince(path.join(s.dir, 'root')).credits, 24);
  } finally { fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('a failing pass exits 1 and the others still finish', async () => {
  const s = setup(['a', 'bad', 'c']);
  try {
    assert.equal(await main(s.argv), 1);
    assert.ok(fs.existsSync(`${s.runs[0]}.judged`));
    assert.ok(!fs.existsSync(`${s.runs[1]}.judged`));
  } finally { fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('a flag with no value, or a value with no flag, is refused instead of shifting the later pairs (D-438)', () => {
  const s = setup(['a']);
  try {
    assert.throws(() => parse([...s.argv, '--parallel']), /no value|odd/);
    assert.throws(() => parse(['stray', ...s.argv]), /--flag|odd|not a flag/);
    assert.throws(() => parse([...s.argv, 'cap', '5']), /not a flag/);
  } finally { fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('JUDGE_PARALLEL below 1 or not a whole number is refused', () => {
  const s = setup(['a']);
  try {
    for (const bad of ['0', 'x', '1.5']) assert.throws(() => parse([...s.argv, '--parallel', bad]), /whole number/);
  } finally { fs.rmSync(s.dir, { recursive: true, force: true }); }
});
