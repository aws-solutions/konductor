// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-420: the trim driver of the keep-or-prune pilot (bench/cap/pilot/run-pilot.sh --trim). It reads the unit's pieces of
// 500 bytes or more from `cap units --sections --json` on the unit's tree (KP_UNIT_TREE), then runs `cap unit-stage
// --drop-piece ID` once per piece, in order, with one run id, ledger and cap; --dry-run does the same with --dry-run on each.
// A paid --trim needs --cap and stops on the first failed piece. A stub bench.js (KP_BENCH_JS) stands in. No model, no credits.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const SCRIPT = path.join(__dirname, '..', '..', 'cap', 'pilot', 'run-pilot.sh');

function rig({ failPiece = '' } = {}) {
  const dir = mkScratch('kp-trim-');
  const log = path.join(dir, 'bench.log');
  const units = [{ kind: 'context', units: [{ name: 'k-orchestrator-shared', trim: [{ id: 'small', bytes: 120 }, { id: 'routing', bytes: 900 }, { id: 'review#p1', bytes: 2400 }] }, { name: 'other', trim: [{ id: 'x', bytes: 5000 }] }] }];
  const bench = path.join(dir, 'bench.js');
  fs.writeFileSync(bench, `const fs=require('fs');const a=process.argv.slice(2);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(a)+'\\n');
if(a[0]==='cap'&&a[1]==='units'){console.log(${JSON.stringify(JSON.stringify(units))});process.exit(0)}
const i=a.indexOf('--drop-piece');if(i>=0&&a[i+1]===${JSON.stringify(failPiece)})process.exit(3);console.log('stage ok');\n`);
  const kiro = path.join(dir, 'kiro-cli');
  fs.writeFileSync(kiro, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const sha = crypto.createHash('sha256').update(fs.readFileSync(kiro)).digest('hex');
  const env = { PATH: process.env.PATH, HOME: dir, KP_BENCH_JS: bench, KP_UNIT_TREE: path.join(dir, 'tree'), KP_PILOT_WORK: path.join(dir, 'work'), KP_PILOT_LOCK: path.join(dir, 'lock'), KP_KIRO_BIN: kiro, KP_KIRO_SHA: sha };
  const run = (args) => { const r = spawnSync('bash', [SCRIPT, ...args], { env, encoding: 'utf8' }); return { code: r.status, out: `${r.stdout}${r.stderr}` }; };
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { run, calls, dir };
}

const stageCalls = (calls) => calls.filter((c) => c[1] === 'unit-stage');
const arg = (c, f) => c[c.indexOf(f) + 1];

test('--trim --dry-run plans one trim arm per piece of 500 bytes or more, on the unit tree, with no call', () => {
  const r = rig();
  const d = r.run(['--kind', 'context', '--unit', 'k-orchestrator-shared', '--trim', '--dry-run', '--cap', '7200']);
  assert.equal(d.code, 0, d.out);
  const st = stageCalls(r.calls());
  assert.deepEqual(st.map((c) => arg(c, '--drop-piece')), ['routing', 'review#p1']);
  assert.ok(st.every((c) => c.includes('--dry-run') && arg(c, '--repo-root') === path.join(r.dir, 'tree') && arg(c, '--cap') === '7200'));
  assert.equal(new Set(st.map((c) => arg(c, '--run'))).size, 1, 'one run id, so controls and drop-arm replies are shared');
  assert.match(d.out, /trim pieces of context:k-orchestrator-shared \(500 bytes or more\): routing, review#p1/);
  const units = r.calls().find((c) => c[1] === 'units');
  assert.equal(arg(units, '--repo-root'), path.join(r.dir, 'tree'));
});

test('a paid --trim needs --cap, runs each piece in order and stops on the first that fails', () => {
  assert.equal(rig().run(['--kind', 'context', '--unit', 'k-orchestrator-shared', '--trim']).code, 64);
  const ok = rig();
  assert.equal(ok.run(['--kind', 'context', '--unit', 'k-orchestrator-shared', '--trim', '--cap', '7200']).code, 0);
  assert.deepEqual(stageCalls(ok.calls()).map((c) => [arg(c, '--drop-piece'), c.includes('--dry-run')]), [['routing', false], ['review#p1', false]]);
  const bad = rig({ failPiece: 'routing' });
  const b = bad.run(['--kind', 'context', '--unit', 'k-orchestrator-shared', '--trim', '--cap', '7200']);
  assert.notEqual(b.code, 0);
  assert.deepEqual(stageCalls(bad.calls()).map((c) => arg(c, '--drop-piece')), ['routing']);
  assert.match(b.out, /trim piece routing failed/);
});

test('a unit with no piece of 500 bytes or more stops with a message', () => {
  const r = rig();
  const d = r.run(['--kind', 'context', '--unit', 'nope', '--trim', '--dry-run', '--cap', '7200']);
  assert.notEqual(d.code, 0);
  assert.match(d.out, /no trim piece of 500 bytes or more/);
});
