// SPDX-License-Identifier: Apache-2.0
'use strict';

// The counted full-suite script's own stub test (bench/ops/workspace/test-run-full-suite-twice-v2.sh) runs here, so a
// change to the script or to the env it needs breaks the suite at once. It went unrun after the move into bench/ops and
// failed on the new KONDUCTOR_WS rule with nobody seeing it (2026-11-23).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', '..', 'ops', 'workspace', 'test-run-full-suite-twice-v2.sh');

test('run-full-suite-twice-v2.sh: every stub case passes (reading, arm skips, counted set, settled leaks)', { timeout: 300000 }, () => {
  const env = { ...process.env };
  for (const k of ['KONDUCTOR_WS', 'PLANT_CS', 'R', 'SUITE_CMD', 'LEAK_DIR', 'LEAK_SETTLE']) delete env[k];
  const r = spawnSync('bash', [SCRIPT], { encoding: 'utf8', env, timeout: 280000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /all cases pass/);
});

test('run-overnight.sh: the stub cases pass (step order, stop at a failing step, give-up after the wait limit)', { timeout: 120000 }, () => {
  const env = { ...process.env };
  for (const k of ['KONDUCTOR_WS', 'OVERNIGHT_WAIT_PAT', 'OVERNIGHT_POLL_S', 'MAX_WAIT_MIN']) delete env[k];
  const r = spawnSync('bash', [path.join(__dirname, '..', '..', 'ops', 'workspace', 'test-run-overnight-stub.sh')], { encoding: 'utf8', env, timeout: 110000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /all cases pass/);
});

test('run-standard-quality-pack.sh: the stub cases pass (no bench stops, plan passes --plan, unjudged unit left out, no credentials stops)', { timeout: 60000 }, () => {
  const env = { ...process.env };
  for (const k of ['STANDARD_DIR', 'CAP_USD', 'AWS_PROFILE_NAME']) delete env[k];
  const r = spawnSync('bash', [path.join(__dirname, '..', '..', 'ops', 'workspace', 'test-run-standard-quality-pack.sh')], { encoding: 'utf8', env, timeout: 55000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ALL PASS/);
});

test('run-prompt-fix-arms.sh: the stub cases pass (plan runs nothing, smoke gate, coordinator config, run limit, resume, cap)', { timeout: 120000 }, () => {
  const env = { ...process.env };
  for (const k of ['S', 'R', 'CACHE', 'BENCH_JS', 'ADAPTIVE_ARM', 'STUB_PLAN', 'STUB_CREDITS', 'KONDUCTOR_OPS']) delete env[k];
  const r = spawnSync('bash', [path.join(__dirname, '..', '..', 'ops', 'workspace', 'test-run-prompt-fix-arms.sh')], { encoding: 'utf8', env, timeout: 115000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ALL PASS/);
});

test('run-rejudge-v4.sh: the stub cases pass (plan, pick, resume, fewer than two readers, caps, refusals, old outputs unchanged)', { timeout: 60000 }, () => {
  const env = { ...process.env };
  for (const k of ['S', 'BENCH_JS', 'KONDUCTOR_WS', 'PROBE_RUNS', 'PROBE_CAP', 'REJUDGE_CAP', 'PROBE_RESERVE', 'REST_LOG', 'OWN_LOCK', 'CACHE', 'FAKE_MODES', 'FAKE_USD']) delete env[k];
  const r = spawnSync('bash', [path.join(__dirname, '..', '..', 'ops', 'workspace', 'test-run-rejudge-v4.sh')], { encoding: 'utf8', env, timeout: 55000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ALL PASS/);
});

// 34 stub cases (v5q, l1probe and pairwise added on 2026-11-30) take about 130 s on the bench host, so the limit is 200 s.
test('run-v4-followups.sh: the stub cases pass (plans write nothing, blind rejudge scope and resume, arm and carddemo cells, caps, kiro-cli pin, lock, v5q, l1probe, pairwise)', { timeout: 200000 }, () => {
  const env = { ...process.env };
  for (const k of ['S', 'R', 'BENCH_JS', 'BLIND_CAP', 'PAIR_CAP', 'ARMS_CAP', 'LOCK_TRACE', 'RESERVE', 'RUN_LIMIT', 'KBIN', 'KBIN_PIN', 'OWN_LOCK', 'CACHE', 'FAKE_USD', 'FAKE_CREDITS']) delete env[k];
  const r = spawnSync('bash', [path.join(__dirname, '..', '..', 'ops', 'workspace', 'test-run-v4-followups.sh')], { encoding: 'utf8', env, timeout: 195000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ALL PASS/);
});

test('run-rerun-v5.sh: the stub cases pass (plans write nothing, pair order, hard limits, caps, pin, lock, no-cap refusal, stage check, claude flags, judge)', { timeout: 200000 }, () => {
  const env = { ...process.env };
  for (const k of ['S', 'R', 'BENCH_JS', 'CAP', 'JUDGE_CAP', 'CC_AWS_PROFILE', 'KBIN', 'KBIN_PIN', 'OWN_LOCK', 'CACHE', 'CALLS', 'GATE_LITE', 'GATE_STD', 'STAGE_JS', 'CLAUDE_BIN']) delete env[k];
  const r = spawnSync('bash', [path.join(__dirname, '..', '..', 'ops', 'workspace', 'test-run-rerun-v5.sh')], { encoding: 'utf8', env, timeout: 195000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ALL PASS/);
});

test('run-refs-split.sh: the stub cases pass (plan writes nothing, the queue wait holds no lock, 19 runs in order with the hard limit, cap, pin, frozen hash, changed arm, refused read stops, prepare-only)', { timeout: 200000 }, () => {
  const env = { ...process.env };
  for (const k of ['R', 'RR', 'S4', 'QDIR', 'QUEUE_LOCK', 'REST_LOCK', 'OWN_LOCK', 'HEAVY_LOCK', 'BENCH_JS', 'KBIN', 'KBIN_PIN', 'CACHE', 'MANIFEST', 'CALLS', 'POLL_S', 'QWAIT_MAX', 'WAIT_MAX', 'WAIT_STEP', 'HOST_CHECK', 'GIT_CHECK']) delete env[k];
  const r = spawnSync('bash', [path.join(__dirname, '..', '..', 'ops', 'workspace', 'test-run-refs-split.sh')], { encoding: 'utf8', env, timeout: 195000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ALL PASS/);
});

test('run-refs-tail.sh: the stub cases pass (plan writes nothing, the gate refuses with the reason, the waits hold no lock, 40 runs in order with the hard limit and three locks held, frozen gate choice, cap, pin, frozen hash, changed tree, refused read)', { timeout: 280000 }, () => {
  const env = { ...process.env };
  for (const k of ['R', 'RT', 'RR', 'S4', 'QDIR', 'QUEUE_LOCK', 'REST_LOCK', 'OWN_LOCK', 'HEAVY_LOCK', 'BENCH_JS', 'KBIN', 'KBIN_PIN', 'CACHE', 'MANIFEST', 'RMANIFEST', 'CALLS', 'POLL_S', 'QWAIT_MAX', 'WAIT_MAX', 'WAIT_STEP', 'HOST_CHECK', 'GIT_CHECK', 'REFS_REFUSED_FILE', 'QLOCK', 'RLOCK', 'TM']) delete env[k];
  const r = spawnSync('bash', [path.join(__dirname, '..', '..', 'ops', 'workspace', 'test-run-refs-tail.sh')], { encoding: 'utf8', env, timeout: 275000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ALL PASS/);
});

test('run-skill-keep-prune.sh: the stub cases pass (plans make no paid call, stage commands, caps, kiro-cli pin, lock)', { timeout: 60000 }, () => {
  const env = { ...process.env };
  for (const k of ['KP_WORK', 'KP_RUN', 'OWN_LOCK', 'BENCH_JS', 'KBIN', 'KBIN_PIN', 'CALLS']) delete env[k];
  const r = spawnSync('bash', [path.join(__dirname, '..', '..', 'ops', 'workspace', 'test-run-skill-keep-prune.sh')], { encoding: 'utf8', env, timeout: 55000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ALL PASS/);
});

test('sign-spec-probes.sh: the stub cases pass (summary per set, y signs, n and end of input do not, --by, one lock write)', { timeout: 60000 }, () => {
  const env = { ...process.env };
  for (const k of ['BENCH_JS', 'CONTENT_LOCK_JS']) delete env[k];
  const r = spawnSync('bash', [path.join(__dirname, '..', '..', 'ops', 'workspace', 'test-sign-spec-probes.sh')], { encoding: 'utf8', env, timeout: 55000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ALL PASS/);
});

test('debt-paid/run.sh and its job wrappers: every stub case passes (plans, spend guard, cap, busy refusal, families)', { timeout: 300000 }, (t) => {
  const fs = require('node:fs');
  const ws = require('./scratch.js').mkScratch('debt-paid-ws-');
  t.after(() => fs.rmSync(ws, { recursive: true, force: true }));
  const env = { ...process.env, KONDUCTOR_WS: ws };
  for (const k of ['ROOT', 'JOBS', 'PIN_REPO', 'PAID_PAT', 'JOB_LOCK', 'HEAVY_LOCK', 'KIRO']) delete env[k];
  const r = spawnSync('bash', [path.join(__dirname, '..', '..', 'ops', 'workspace', 'debt-paid', 'test-run.sh')], { encoding: 'utf8', env, timeout: 280000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /ALL PASS/);
});

// Three stub tests read the owner workspace: the pilot pair add a throwaway worktree of its konductor-plant clone at
// this checkout's head, and the nudge test needs the frozen runner, the pinned kiro-cli and the built arms. They skip
// where the workspace or those parts are absent (CI), and run wherever the launcher sets KONDUCTOR_WS (DEBT D-274).
const OPS = path.join(__dirname, '..', '..', 'ops');
const hostStubs = [
  ['workspace/test-run-pilot-option-b.sh', 'bash', ['worktrees/konductor-plant'], /ALL PASS/],
  ['workspace/test-run-pilot-wrappers.sh', 'bash', ['worktrees/konductor-plant'], /ALL PASS/],
  ['next-experiment-2026-11-22/test-run-nudge-stub.sh', 'sh', ['worktrees/konductor-plant', 'worktrees/lite-frozen-69149846',
    '/var/tmp/k2x2/bin/kiro-cli-3.5.0/kiro-cli', '/var/tmp/konductor-nudge-arms/variants'], /all stub cases passed/],
];
for (const [rel, shell, needs, done] of hostStubs) {
  test(`${rel}: every stub case passes on the owner workspace (D-274)`, { timeout: 300000 }, (t) => {
    const fs = require('node:fs');
    const ws = process.env.KONDUCTOR_WS;
    const missing = ws ? needs.map((p) => path.resolve(ws, p)).find((p) => !fs.existsSync(p)) : 'KONDUCTOR_WS';
    if (missing) return t.skip(`needs ${missing}`);
    const r = spawnSync(shell, [path.join(OPS, rel)], { encoding: 'utf8', env: process.env, timeout: 280000 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, done);
  });
}
