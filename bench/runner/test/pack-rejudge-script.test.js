// SPDX-License-Identifier: Apache-2.0
'use strict';

// Stub test of ops/workspace/run-pack-rejudge.sh: a fake bench.js stands in, so no model call or spend happens. The plan
// writes nothing; the paid path copies, judges and reports, resumes with no call, stops at its cap, on a wrong pack pin and
// while another step holds the lock; the source runs stay byte for byte the same.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { loadPack } = require('../../judge/pack/load.js');
const { callStats, estimateOf } = require('../../ops/pack-rescore/estimate.js');

const SH = path.join(__dirname, '..', '..', 'ops', 'workspace', 'run-pack-rejudge.sh');
const REPO = path.resolve(__dirname, '..', '..', '..');
const REV = loadPack('quality').revision;

const FAKE_BENCH = `const fs = require('fs'); const path = require('path');
const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf('--' + k); return i < 0 ? null : rest[i + 1]; };
fs.appendFileSync(process.env.CALLS, cmd + ' ' + opt('run') + ' plan=' + rest.includes('--plan') + ' budget=' + opt('budget-usd') + '\\n');
if (cmd === 'report') { fs.mkdirSync(opt('out'), { recursive: true }); fs.writeFileSync(path.join(opt('out'), 'report.md'), 'r\\n'); process.exit(0); }
if (rest.includes('--plan')) { console.log('judge plan: quality pack quality, revision ' + process.env.REV + '\\narm cues: none (every bundle is blind)\\nalready cached: 0 of 3 (free); live calls: 3'); process.exit(0); }
const d = path.join(opt('run'), 'judge', 'quality-pack'); fs.mkdirSync(d, { recursive: true });
fs.appendFileSync(path.join(d, 'credit-ledger.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: 'judge', unit: 'usd', judge: 'gpt-5.6-luna', usd: Number(process.env.FAKE_USD || 0.02), cached: false, ok: true }) + '\\n');
`;

function setup() {
  const t = mkScratch('pack-rejudge-');
  const S = path.join(t, 'S');
  for (const rel of ['A/t1/vanilla/r1', 'A/t1/konductor-adaptive/r1']) {
    const d = path.join(S, 'followup', 'blind', 'runs', rel);
    fs.mkdirSync(path.join(d, 'judge', 'quality-pack'), { recursive: true });
    fs.mkdirSync(path.join(d, 'judge', 'raw'), { recursive: true });
    fs.writeFileSync(path.join(d, 'judgments-quality.json'), '{}');
    fs.writeFileSync(path.join(d, 'summary.json'), '{}');
    fs.writeFileSync(path.join(d, 'judge', 'quality-pack', 'credit-ledger.jsonl'), `${JSON.stringify({ at: '2026-11-30T04:00:00.000Z', kind: 'judge', usd: 0.01, cached: false })}\n${JSON.stringify({ at: '2026-11-30T04:00:01.000Z', kind: 'judge', usd: 0.03, cached: false })}\n`);
  }
  fs.writeFileSync(path.join(t, 'bench.js'), FAKE_BENCH);
  const env = { ...process.env, S, R: REPO, BENCH_JS: path.join(t, 'bench.js'), CALLS: path.join(t, 'calls'), REV, PACK_REV: REV, HOST_CHECK: '0', GIT_CHECK: '0', OWN_LOCK: path.join(t, 'lock') };
  const snapshot = () => execFileSync('bash', ['-c', `cd "${path.join(S, 'followup', 'blind')}" && find . -type f -exec sha256sum {} + | sort`]).toString();
  return { t, S, env, snapshot, out: path.join(S, 'followup', `pack-${REV}`, 'runs') };
}

const run = (env, args = []) => spawnSync('bash', [SH, ...args], { env, encoding: 'utf8' });
const calls = (env) => (fs.existsSync(env.CALLS) ? fs.readFileSync(env.CALLS, 'utf8').trim().split('\n') : []);

test('estimate: mean and dearest of the live past calls, worst at 1.5 times the dearest', () => {
  assert.deepEqual(estimateOf(callStats([{ kind: 'judge', usd: 0.01 }, { kind: 'judge', usd: 0.03 }, { kind: 'judge', usd: 0.5, cached: true }]), 10), { n: 2, mean: 0.02, max: 0.03, calls: 10, estimate: 0.2, worst: 0.45 });
  assert.throws(() => callStats([]), /no live judge call/);
});

test('--plan writes nothing and prints the calls, the estimate and the checks', () => {
  const { env, out, snapshot } = setup();
  const before = snapshot();
  const r = run(env, ['--plan']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /judge calls: 6 \(2 runs/);
  assert.match(r.stdout, /estimate: mean 0\.02 max 0\.03 past 4 calls 6 estimate 0\.12 worst 0\.27/);
  assert.match(r.stdout, /check: pack in R hashes to the pinned/);
  assert.ok(!fs.existsSync(out));
  assert.equal(snapshot(), before);
});

test('the paid path copies without judgments, judges each run within the cap, reports, and resumes with no call', () => {
  const { env, out, snapshot } = setup();
  const before = snapshot();
  const r = run(env, ['--foreground']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const judged = calls(env).filter((l) => l.startsWith('judge ') && l.includes('plan=false'));
  assert.equal(judged.length, 2);
  assert.match(judged[0], /budget=3\.8/);
  assert.ok(fs.existsSync(path.join(out, 'A/t1/vanilla/r1.judged')));
  assert.ok(!fs.existsSync(path.join(out, 'A/t1/vanilla/r1/judgments-quality.json')));
  assert.ok(!fs.existsSync(path.join(out, 'A/t1/vanilla/r1/judge/raw')));
  assert.ok(fs.existsSync(path.join(out, '..', 'report', 'report.md')));
  const n = calls(env).length;
  assert.equal(run(env, ['--foreground']).status, 0);
  assert.equal(calls(env).filter((l) => l.startsWith('judge ')).length, judged.length);
  assert.ok(calls(env).length > n);
  assert.equal(snapshot(), before);
});

test('the cap stops before a run that could pass it; a wrong pin and a held lock refuse at once', () => {
  const a = setup();
  const r = run({ ...a.env, PACK_CAP: '0.25', FAKE_USD: '0.1' }, ['--foreground']);
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /cap: USD 0\.1 spent of 0\.25/);
  const b = setup();
  const pin = run({ ...b.env, PACK_REV: 'ffffffffffff' }, ['--foreground']);
  assert.notEqual(pin.status, 0);
  assert.match(pin.stdout, /not the pinned ffffffffffff/);
  assert.equal(calls(b.env).length, 0);
  const c = setup();
  const held = spawnSync('bash', ['-c', `exec 9> "$OWN_LOCK"; flock 9; bash ${SH}; exit $?`], { env: c.env, encoding: 'utf8' });
  assert.notEqual(held.status, 0);
  assert.match(held.stdout, /holds/);
  assert.equal(calls(c.env).length, 0);
});

test('a test override without a test lock is refused before any lock or step (D-332)', () => {
  const { env } = setup();
  for (const lock of [undefined, '/var/tmp/konductor-prompt-fix.lock']) {
    const e = { ...env, OWN_LOCK: lock };
    if (lock === undefined) delete e.OWN_LOCK;
    const r = run(e, ['--plan']);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /refusing: S is set/);
  }
  assert.equal(calls(env).length, 0);
});
