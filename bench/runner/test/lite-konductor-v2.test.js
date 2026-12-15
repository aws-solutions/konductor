// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/ops/workspace/run-lite-konductor-v2.sh (B-017): the paid LITE run. Tested without a run: the usage refusal, and the money
// helpers (budget_for, run_batch's ceiling stop) sourced with LITE_LIB=1 against a fake lite-helper that reads credits from a file.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const SCRIPT = path.join(__dirname, '..', '..', 'ops', 'workspace', 'run-lite-konductor-v2.sh');

/** A workspace whose fake helper (H) prints {"credits": N} for `spent R DIR`, N read from DIR/credits (0 when missing). */
function setup(spent) {
  const ws = mkScratch('litev2-');
  const root = path.join(ws, 'lite');
  for (const [rel, credits] of Object.entries(spent)) {
    fs.mkdirSync(path.join(root, rel), { recursive: true });
    fs.writeFileSync(path.join(root, rel, 'credits'), String(credits));
  }
  const helper = path.join(ws, 'helper.js');
  fs.writeFileSync(helper, `const fs = require('fs'); const p = process.argv[4] + '/credits';\nconsole.log(JSON.stringify({ credits: fs.existsSync(p) ? Number(fs.readFileSync(p, 'utf8')) : 0 }));\n`);
  const env = { KONDUCTOR_WS: ws, ROOT: root, H: helper };
  const lib = (body) => spawnSync('bash', ['-c', `. '${SCRIPT}'; ${body}`, SCRIPT], { encoding: 'utf8', env: { ...process.env, ...env, LITE_LIB: '1' } });
  return { ws, root, env, lib };
}

test('an unknown argument exits 64 with the usage line; no KONDUCTOR_WS stops the script', () => {
  const s = setup({});
  const bad = spawnSync('bash', [SCRIPT, '--nope'], { encoding: 'utf8', env: { ...process.env, ...s.env } });
  assert.equal(bad.status, 64);
  assert.match(bad.stdout, /usage: bash .*run-lite-konductor-v2\.sh \[--foreground\|--prepare-only\]/);
  const none = spawnSync('bash', [SCRIPT], { encoding: 'utf8', env: { ...process.env, KONDUCTOR_WS: '' } });
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /set KONDUCTOR_WS to the owner workspace/);
});

test('budget_for: replicate 1 takes the tighter of the stage A and total caps, each less the margin and the spend counted so far', () => {
  const s = setup({ runs: 100, 'runs/r1': 100, 'runs/r1/t1': 40 });
  // total 1300 - 100 - 25 = 1175; stage A 450 - 100 - 25 = 325: the stage A cap binds. The rest of the line: spent here, all, r1.
  assert.equal(s.lib(`budget_for 1 '${s.root}/runs/r1/t1'`).stdout.trim(), '325 40 100 100');
});

test('budget_for: a later replicate is bound by the total cap only', () => {
  const s = setup({ runs: 600, 'runs/r1': 300, 'runs/r2/t1': 0 });
  assert.equal(s.lib(`budget_for 2 '${s.root}/runs/r2/t1'`).stdout.trim(), '675 0 600 0');
});

test('run_batch: when the caps leave no budget it sets STOPPED with the numbers and starts nothing', () => {
  const s = setup({ runs: 1290, 'runs/r1': 400 });
  const r = s.lib(`run_batch 2 t1; echo "STOPPED=$STOPPED"`);
  assert.match(r.stdout, /STOPPED=ceiling reached before r2 t1: 1290 real credits spent \(r1 0\), caps stage A 450, total 1300, margin 25/);
  assert.ok(!fs.existsSync(path.join(s.root, 'runs', 'r2', 't1.log')));
});

test('dirs_of: the unit folders of one replicate, or of all with no argument; never a .done mark or a .log file', () => {
  const s = setup({ 'runs/r1/t1': 0, 'runs/r1/t2': 0, 'runs/r2/t1': 0, 'runs/r12/t1': 0 });
  for (const f of ['runs/r1/t1.done', 'runs/r1/t1.log', 'runs/r2/t1.log']) fs.writeFileSync(path.join(s.root, f), '');
  const at = (...rels) => rels.map((rel) => path.join(s.root, 'runs', rel)).join('\n');
  assert.equal(s.lib('dirs_of 1').stdout.trim(), at('r1/t1', 'r1/t2'));
  // the glob order follows the locale, so the full list is compared as a set
  assert.equal(s.lib('dirs_of').stdout.trim().split('\n').sort().join('\n'), at('r1/t1', 'r1/t2', 'r12/t1', 'r2/t1').split('\n').sort().join('\n'));
  assert.equal(s.lib('dirs_of 3').stdout, '');
});
