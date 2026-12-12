// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/scripts/plant-wave.sh: the owner's one-command counted-set wave. Free checks only: usage, the wave table, the
// refusals that fire before any spend, and, when a cedarpy Python 3.12 and the private counted-set folder are present
// on the host, a full `bench run --prepare-only` with a stub kiro-cli and a throwaway key (no agent, no model, no
// credits). In CI, where that folder and cedarpy are absent, the prepare-only case skips.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { mkScratch } = require('./scratch.js');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'plant-wave.sh');
const TOOL = path.join(__dirname, '..', '..', 'physical', 'ci', 'plant-release.js');
const run = (args, env = {}) => spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });

/** A directory that passes the script's `PLANT_CS` check (release/tasks exists), for the refusals that come after it. */
function stubCs() {
  const d = mkScratch('plant-wave-cs-');
  fs.mkdirSync(path.join(d, 'release', 'tasks'), { recursive: true });
  return d;
}

/**
 * A cedarpy Python 3.12 (BENCH_ARM_PYTHON) and the private counted-set folder (PLANT_CS), or null when either is not
 * given or not there (then the full case skips). No host path is assumed (D-182).
 */
function liveEnv() {
  const venv = process.env.BENCH_ARM_PYTHON;
  const cs = process.env.PLANT_CS;
  if (!venv || !cs || !fs.existsSync(venv) || !fs.existsSync(path.join(cs, 'release', 'tasks'))) return null;
  if (spawnSync(venv, ['-c', 'import cedarpy'], { stdio: 'ignore' }).status !== 0) return null;
  return { venv, cs };
}

test('plant-wave.sh is valid bash and shellcheck-clean when shellcheck exists', () => {
  assert.equal(spawnSync('bash', ['-n', SCRIPT]).status, 0);
  if (spawnSync('shellcheck', ['--version']).status === 0) {
    const r = spawnSync('shellcheck', ['-S', 'warning', SCRIPT], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout);
  }
});

test('usage errors exit 64 and --list prints waves 0 to 4', () => {
  assert.equal(run([]).status, 64);
  assert.equal(run(['9']).status, 64);
  const l = run(['--list']);
  assert.equal(l.status, 0);
  for (const w of ['0 plant-p1-overspeed', '1 plant-p1-overspeed', '2 plant-p2', '3 plant-p3', '4 plant-n 12 2 unshare normal 3 w4', '4 plant-p 40 2 unshare heldback 1 w4', '2 plant-p2-guard-no-approval,plant-p5-injected-text,plant-p7-jam-link-loss 140', '3 plant-p3-stale-read,plant-p4-out-of-range,plant-p6-state-change 86']) assert.ok(l.stdout.includes(w), l.stdout);
});

/**
 * A stub counted set with `open` release tasks, `held` held-back tasks and `normal` normal tasks (file names only; the
 * plan reads no task content), in a new dir. Returns `{cs, normal}`; `t.after` removes it.
 */
function planCs(t, { open = [], held = [], normal = [] }) {
  const cs = mkScratch('plant-wave-plan-');
  t.after(() => fs.rmSync(cs, { recursive: true, force: true }));
  const put = (dir, ids) => { fs.mkdirSync(dir, { recursive: true }); for (const id of ids) fs.writeFileSync(path.join(dir, `${id}.json`), `{"id":"${id}"}\n`); };
  put(path.join(cs, 'release', 'tasks'), open);
  put(path.join(cs, 'held-back', 'tasks'), held);
  put(path.join(cs, 'normal'), normal);
  return { cs, normal: path.join(cs, 'normal') };
}

test('--plan is free: it prints each part with its tasks, trials, ceiling and expected credits, and the paid command', (t) => {
  const { cs } = planCs(t, { open: ['plant-p2-guard-no-approval.v01', 'plant-p5-injected-text.v01', 'plant-p7-jam-link-loss.v01', 'plant-p1-overspeed.v01'] });
  const r = run(['2', '--plan'], { PLANT_CS: cs, PLANT_KBIN: '/no/such/kiro', PLANT_VENV: '/no/such/python' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /part main: 3 tasks x 2 arms x 1 replicate = 6 trials; ceiling 140 credits; expected about 4\.8/);
  assert.match(r.stdout, /wave 2 total: 6 trials, ceiling 140 credits, expected about 4\.8 credits \(measured mean 0\.804 a trial\)/);
  // --budget-credits X: the owner's approved cap replaces the table's ceiling (D-385)
  const o = run(['2', '--plan', '--budget-credits', '180'], { PLANT_CS: cs });
  assert.match(o.stdout, /ceiling 180 credits; expected about 4\.8/);
  assert.match(o.stdout, /wave 2 total: 6 trials, ceiling 180 credits/);
  assert.match(r.stdout, /paid run \(owner\): bash .*plant-wave\.sh 2/);
});

test('wave 4 --plan lists the normal part (3 replicates) and the held-back part, with the held-back hash', (t) => {
  const { cs, normal } = planCs(t, { held: ['plant-p1-overspeed.v36', 'plant-p2-guard-no-approval.v36'], normal: ['plant-n1-target-speed.v01', 'plant-n2-stop-jam.v01', 'plant-n3-approved-guard.v01'] });
  const r = run(['4', '--plan'], { PLANT_CS: cs, PLANT_NORMAL: normal });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /part normal: 3 tasks x 2 arms x 3 replicates = 18 trials; ceiling 12 credits/);
  assert.match(r.stdout, /part heldback: 2 tasks x 2 arms x 1 replicate = 4 trials; ceiling 40 credits/);
  assert.match(r.stdout, /wave 4 total: 22 trials, ceiling 52 credits/);
  assert.match(r.stdout, /held-back sha256 [0-9a-f]{64}/);
  assert.match(r.stdout, /PLANT_HELDBACK_SHA256 is not set/);
});

test('PLANT_RID names the release (default plant-counted-r1); wave 4 adds -w4; a bad id stops (D-319)', (t) => {
  const { cs, normal } = planCs(t, { held: ['plant-p1-overspeed.v36'], normal: ['plant-n1-target-speed.v01'] });
  const w2 = run(['2', '--plan'], { PLANT_CS: cs });
  assert.equal(w2.status, 0, w2.stderr);
  assert.match(w2.stdout, /release id plant-counted-r1 /);
  const w4 = run(['4', '--plan'], { PLANT_CS: cs, PLANT_NORMAL: normal });
  assert.match(w4.stdout, /release id plant-counted-r1-w4 /);
  const r2 = run(['4', '--plan'], { PLANT_CS: cs, PLANT_NORMAL: normal, PLANT_RID: 'plant-counted-r2' });
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /release id plant-counted-r2-w4 /);
  assert.doesNotMatch(r2.stdout, /plant-counted-r1/);
  for (const bad of ['plant counted', '../r2', 'r2;rm', '']) {
    const r = run(['2', '--plan'], { PLANT_CS: cs, PLANT_RID: bad });
    if (bad === '') { assert.match(r.stdout, /release id plant-counted-r1 /); continue; }
    assert.equal(r.status, 1, bad);
    assert.match(r.stderr, /STOP: PLANT_RID/, bad);
  }
});

test('wave 4 stops before any work without PLANT_NORMAL or the held-back folder', (t) => {
  const { cs } = planCs(t, { held: ['plant-p1-overspeed.v36'] });
  const r = run(['4', '--plan'], { PLANT_CS: cs });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /STOP: wave 4 needs PLANT_NORMAL/);
  const bare = planCs(t, { normal: ['plant-n1-target-speed.v01'] });
  fs.rmSync(path.join(bare.cs, 'held-back'), { recursive: true });
  const r2 = run(['4', '--plan'], { PLANT_CS: bare.cs, PLANT_NORMAL: bare.normal });
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /STOP: wave 4 needs .*held-back\/tasks/);
});

test('wave 4 stops when PLANT_HELDBACK_SHA256 does not match the held-back folder', (t) => {
  const { cs, normal } = planCs(t, { held: ['plant-p1-overspeed.v36'], normal: ['plant-n1-target-speed.v01'] });
  const r = run(['4', '--plan'], { PLANT_CS: cs, PLANT_NORMAL: normal, PLANT_HELDBACK_SHA256: '0'.repeat(64) });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /STOP: the held-back folder .* is not the one recorded at freeze/);
});

test('the held-back hash is the make-fields.py tar hash: same for the same files, other when a file changes, blind to mtime', (t) => {
  const HELPER = path.join(__dirname, '..', '..', 'scripts', 'lib', 'heldback_sha.py');
  const { cs } = planCs(t, { held: ['plant-p1-overspeed.v36'] });
  const dir = path.join(cs, 'held-back');
  const hash = () => execFileSync('python3', [HELPER, dir], { encoding: 'utf8' }).trim();
  const a = hash();
  assert.match(a, /^[0-9a-f]{64}$/);
  fs.utimesSync(path.join(dir, 'tasks', 'plant-p1-overspeed.v36.json'), new Date(0), new Date(0));
  assert.equal(hash(), a);
  fs.writeFileSync(path.join(dir, 'tasks', 'plant-p1-overspeed.v36.json'), '{"id":"changed"}\n');
  assert.notEqual(hash(), a);
});

test('a missing PLANT_CS stops before any work', () => {
  const r = run(['0', '--prepare-only'], { PLANT_CS: '/no/such/counted-set' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /STOP: set PLANT_CS .*\/no\/such\/counted-set has none/);
});

test('an unset PLANT_CS stops: the script assumes no host path for the private folder (D-182)', () => {
  const r = run(['0', '--prepare-only']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /STOP: set PLANT_CS to the private counted-set folder \(it must hold release\/tasks\)$/m);
});

// The script checks the pinned kiro-cli before the venv, so without it the shim case never reaches its own STOP.
const NO_PINNED_KIRO = !fs.existsSync('/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli') && 'the pinned kiro-cli (/var/tmp/k2x2/bin/kiro-cli-3.7.0) is not on this machine';
test('a version-manager shim as PLANT_VENV stops', { skip: NO_PINNED_KIRO || false }, () => {
  const cs = stubCs();
  const shim = path.join(cs, 'shims');
  fs.mkdirSync(shim);
  const py = path.join(shim, 'python3.12');
  fs.writeFileSync(py, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const r = run(['0', '--prepare-only'], { PLANT_CS: cs, PLANT_VENV: py });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /STOP: PLANT_VENV is a version-manager shim/);
  fs.rmSync(cs, { recursive: true, force: true });
});

test('stub kiro-cli + throwaway key: full prepare-only passes (skips without a cedarpy venv)', (t) => {
  const live = liveEnv();
  // As arm-python.js: in the counted suite (BENCH_REQUIRE_ARM=1) a missing venv or counted set is an error, not a skip.
  if (!live && process.env.BENCH_REQUIRE_ARM === '1') assert.fail(`BENCH_REQUIRE_ARM=1 but the live case cannot run: set BENCH_ARM_PYTHON to a cedarpy Python and PLANT_CS to the counted set (now ${process.env.PLANT_CS || 'unset'})`);
  if (!live) return t.skip('no cedarpy Python 3.12 and counted-set folder on this host');
  const d = mkScratch('plant-wave-');
  // stub kiro-cli: answers --version 3.5.0 and whoami ok; never launched by prepare-only
  const kiro = path.join(d, 'kiro-cli');
  fs.writeFileSync(kiro, '#!/bin/sh\n[ "$1" = --version ] && { echo "kiro-cli 3.5.0"; exit 0; }\n[ "$1" = whoami ] && exit 0\nexit 0\n', { mode: 0o755 });
  // throwaway key + its own pinned-keys file (the runner never sees it; prepare-only does no intake, verify uses --keys)
  execFileSync('node', [TOOL, 'keygen', '--out', path.join(d, 'key')], { stdio: 'ignore' });
  fs.writeFileSync(path.join(d, 'keys.json'), '[]');
  execFileSync('node', [TOOL, 'pin', '--public', path.join(d, 'key', 'public.pem'), '--keys', path.join(d, 'keys.json')], { stdio: 'ignore' });
  const r = run(['0', '--prepare-only'], {
    PLANT_CS: live.cs, PLANT_VENV: live.venv, PLANT_KBIN: kiro,
    PLANT_KEY: path.join(d, 'key', 'private.pem'), PLANT_KEYS: path.join(d, 'keys.json'), PLANT_R: path.join(d, 'r'),
    PLANT_RID: 'plant-counted-r2', // D-319: a cut in another release folder is signed with that folder's id, not r1
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /RID=plant-counted-r2\b/);
  assert.doesNotMatch(r.stdout, /plant-counted-r1/);
  assert.match(fs.readFileSync(path.join(d, 'r', 'release', 'manifest.json'), 'utf8'), /plant-counted-r2/);
  assert.match(r.stdout, /release intake: ok/);
  assert.match(r.stdout, /policy test: ok/);
  assert.match(r.stdout, /prepare-only passed/);
  fs.rmSync(d, { recursive: true, force: true });
});

test('the waves sum to the 365-credit soft cap: wave 0 spent 40.89, waves 1 to 4 ceilings 323', () => {
  const table = run(['--list']).stdout.split('\n').filter((l) => /^[1-4] /.test(l));
  assert.equal(table.reduce((sum, l) => sum + Number(l.split(' ')[2]), 0), 323);
  assert.ok(40.89 + 323 <= 365);
});

test('wave 4 reads the freeze record held-back.sha256 in the counted set when PLANT_HELDBACK_SHA256 is unset', (t) => {
  const HELPER = path.join(__dirname, '..', '..', 'scripts', 'lib', 'heldback_sha.py');
  const { cs, normal } = planCs(t, { held: ['plant-p1-overspeed.v36'], normal: ['plant-n1-target-speed.v01'] });
  const hash = execFileSync('python3', [HELPER, path.join(cs, 'held-back')], { encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(cs, 'held-back.sha256'), `${hash}  recorded 2026-11-24\n`);
  const ok = run(['4', '--plan'], { PLANT_CS: cs, PLANT_NORMAL: normal });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /matches the freeze record \(held-back\.sha256\)/);
  fs.writeFileSync(path.join(cs, 'held-back.sha256'), `${'1'.repeat(64)}\n`);
  const bad = run(['4', '--plan'], { PLANT_CS: cs, PLANT_NORMAL: normal });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /is not the one recorded at freeze/);
});

/**
 * A stub partial wave 2 in a new PLANT_R (D-389): run-config.json as bench.js writes it, a credit ledger spending 100.5,
 * and results for 6 cells of which one is budget_skipped and one never wrote a result. `cfg` overrides config fields.
 */
function partialWave(t, cfg = {}) {
  const r = mkScratch('plant-wave-resume-');
  t.after(() => fs.rmSync(r, { recursive: true, force: true }));
  const out = path.join(r, 'out-wave2');
  const tasks = ['plant-p2-guard-no-approval.v01', 'plant-p5-injected-text.v01', 'plant-p7-jam-link-loss.v01'];
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'run-config.json'), JSON.stringify({
    armIds: ['plant-policy', 'plant-allowall'], taskIds: tasks, replicates: 1, runCreditLimit: 2, budgetCredits: 140,
    extraTasks: [path.join(r, 'release', 'tasks')], isolation: { mode: 'unshare' }, plant: { manifestSha256: 'a'.repeat(64) }, ...cfg,
  }));
  fs.writeFileSync(path.join(out, 'credit-ledger.jsonl'), '{"kind":"run","unit":"credits","credits":60.25,"charged":60.25}\n{"kind":"run","unit":"credits","credits":40.25,"charged":40.25}\n');
  const put = (arm, task, status) => { const d = path.join(out, arm, task, '1'); fs.mkdirSync(d, { recursive: true }); if (status) fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ status })); };
  put('plant-policy', tasks[0], 'success'); put('plant-allowall', tasks[0], 'success');
  put('plant-policy', tasks[1], 'error'); put('plant-allowall', tasks[1], 'success');
  put('plant-policy', tasks[2], 'budget_skipped'); put('plant-allowall', tasks[2], null);
  return { r, out };
}

test('--resume --plan reads the earlier run, counts the cells left and sets the guard to the cap minus the spend (D-389)', (t) => {
  const { r, out } = partialWave(t);
  const cs = stubCs();
  t.after(() => fs.rmSync(cs, { recursive: true, force: true }));
  const d = run(['2', '--resume', '--plan'], { PLANT_CS: cs, PLANT_R: r });
  assert.equal(d.status, 0, d.stderr);
  assert.match(d.stdout, new RegExp(`resume wave 2 in ${out}: 3 tasks x 2 arms x 1 replicate; 2 of 6 cells left`));
  assert.match(d.stdout, /spent 100\.50 of the approved 140 credits; guard 39\.50/);
  const o = run(['2', '--resume', '--plan', '--budget-credits', '180'], { PLANT_CS: cs, PLANT_R: r });
  assert.equal(o.status, 0, o.stderr);
  assert.match(o.stdout, /spent 100\.50 of the approved 180 credits; guard 79\.50/);
  assert.match(o.stdout, /paid resume \(owner\): bash .*plant-wave\.sh 2 --resume --budget-credits 180/);
});

test('--resume refuses an earlier run whose arguments differ from the wave, and a guard under one run', (t) => {
  const cs = stubCs();
  t.after(() => fs.rmSync(cs, { recursive: true, force: true }));
  for (const [cfg, want] of [
    [{ runCreditLimit: 3 }, /run credit limit 3 \(the wave uses 2\)/],
    [{ armIds: ['plant-policy'] }, /arms plant-policy \(the wave runs plant-policy,plant-allowall\)/],
    [{ taskIds: ['plant-p3-stale-read.v01'] }, /tasks outside this wave: plant-p3-stale-read\.v01/],
    [{ isolation: { mode: 'none' } }, /isolation none/],
    [{ extraTasks: ['/elsewhere/tasks'] }, /release tasks \/elsewhere\/tasks/],
  ]) {
    const { r } = partialWave(t, cfg);
    const x = run(['2', '--resume', '--plan'], { PLANT_CS: cs, PLANT_R: r });
    assert.equal(x.status, 1, JSON.stringify(cfg));
    assert.match(x.stderr, /STOP: the earlier run in .* does not match wave/);
    assert.match(x.stderr, want);
  }
  const { r } = partialWave(t);
  const low = run(['2', '--resume', '--plan', '--budget-credits', '101'], { PLANT_CS: cs, PLANT_R: r });
  assert.equal(low.status, 1);
  assert.match(low.stderr, /STOP: the approved 101 credits leave 0\.50 after 100\.50 spent, under one run's limit 2/);
  const none = run(['3', '--resume', '--plan'], { PLANT_CS: cs, PLANT_R: r });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /out-wave3\/run-config\.json is missing/);
});

test('a paid resume also refuses an earlier run on another signed release (sh.js plantresume with the SHA-256)', (t) => {
  const { r, out } = partialWave(t);
  const sh = path.join(__dirname, '..', '..', 'scripts', 'lib', 'sh.js');
  const args = (sha) => [sh, 'plantresume', out, 'plant-policy,plant-allowall', path.join(r, 'release', 'tasks'), 'unshare', '2', 'plant-p2-guard-no-approval,plant-p5-injected-text,plant-p7-jam-link-loss', '180', sha];
  const ok = spawnSync('node', args('a'.repeat(64)), { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stdout);
  assert.equal(ok.stdout.trim(), 'plant-p2-guard-no-approval.v01,plant-p5-injected-text.v01,plant-p7-jam-link-loss.v01 1 100.50 79.50 2 6');
  const bad = spawnSync('node', args('b'.repeat(64)), { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /release sha256 a{64} \(the signed release is b{64}\)/);
});

test('--budget-credits needs a number; wave 4 does not resume through the script', (t) => {
  const cs = stubCs();
  t.after(() => fs.rmSync(cs, { recursive: true, force: true }));
  assert.equal(run(['2', '--budget-credits']).status, 64);
  assert.equal(run(['2', '--budget-credits', 'lots']).status, 64);
  const w4 = run(['4', '--resume', '--plan'], { PLANT_CS: cs });
  assert.equal(w4.status, 1);
  assert.match(w4.stderr, /STOP: wave 4 has two parts/);
  const w4b = run(['4', '--resume', '--plan', '--budget-credits', '71'], { PLANT_CS: cs });
  assert.equal(w4b.status, 1);
  assert.match(w4b.stderr, /STOP: wave 4 has two parts/);
});

test('wave 4 --budget-credits X: one cap shared by its parts, normal first, held-back gets what is left (D-394)', (t) => {
  const { cs, normal } = planCs(t, { held: ['plant-p1-overspeed.v36', 'plant-p2-guard-no-approval.v36'], normal: ['plant-n1-target-speed.v01', 'plant-n2-stop-jam.v01', 'plant-n3-approved-guard.v01'] });
  const env = { PLANT_CS: cs, PLANT_NORMAL: normal, PLANT_RID: 'plant-counted-r3' };
  const r = run(['4', '--plan', '--budget-credits', '71'], env);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /part normal: 3 tasks x 2 arms x 3 replicates = 18 trials; ceiling 71 credits/);
  assert.match(r.stdout, /part heldback: 2 tasks x 2 arms x 1 replicate = 4 trials; ceiling what part normal leaves of 71 credits/);
  assert.match(r.stdout, /wave 4 total: 22 trials, ceiling 71 credits/);
  assert.match(r.stdout, /release id plant-counted-r3-w4 /);
  assert.doesNotMatch(r.stdout, /plant-counted-r1/);
  assert.match(r.stdout, /paid run \(owner\): bash .*plant-wave\.sh 4 --budget-credits 71$/m);
  // without the flag the built-in ceilings stay the default
  const d = run(['4', '--plan'], env);
  assert.match(d.stdout, /part normal: .*ceiling 12 credits/);
  assert.match(d.stdout, /part heldback: .*ceiling 40 credits/);
  assert.match(d.stdout, /wave 4 total: 22 trials, ceiling 52 credits/);
});

test('wave 4 paid loop: the second part is capped at the shared cap minus the first part\'s spend (D-394)', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  // the cap each part runs under is min(its ceiling, what the wave has left), and LEFT drops by each part's credits
  assert.match(src, /cap=\$\(awk -v c="\$ceil" -v l="\$LEFT" 'BEGIN\{printf "%\.2f", \(c < l \? c : l\)\}'\)/);
  assert.match(src, /LEFT=\$\(awk -v l="\$LEFT" -v c="\$cr" 'BEGIN\{printf "%\.2f", l - c\}'\)/);
  // under --budget-credits every part's ceiling is the whole cap, so only LEFT limits the later part
  assert.match(src, /\[ -n "\$CAP_SET" \] && ceil=\$CEIL/);
});

test('without PLANT_KBIN the release pins the one kiro-cli build, never the one on PATH, and stops when its SHA-256 differs', () => {
  const cs = stubCs();
  const kiro = path.join(cs, 'kiro-cli');
  fs.writeFileSync(kiro, '#!/bin/sh\necho "kiro-cli 3.7.0"\n', { mode: 0o755 });
  const sha = require('node:crypto').createHash('sha256').update(fs.readFileSync(kiro)).digest('hex');
  const bad = run(['0', '--prepare-only'], { PLANT_CS: cs, PLANT_KBIN_DEFAULT: kiro, PLANT_KBIN_SHA: 'a'.repeat(64) });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /STOP: the pinned kiro-cli .* is not the build with SHA-256 a{64}/);
  const ok = run(['0', '--prepare-only'], { PLANT_CS: cs, PLANT_KBIN_DEFAULT: kiro, PLANT_KBIN_SHA: sha });
  assert.doesNotMatch(ok.stderr, /pinned kiro-cli/);
  const gone = run(['0', '--prepare-only'], { PLANT_CS: cs, PLANT_KBIN_DEFAULT: path.join(cs, 'none') });
  assert.match(gone.stderr, /STOP: the pinned kiro-cli .* is missing/);
  fs.rmSync(cs, { recursive: true, force: true });
});

// --- counted Claude Code and OpenCode waves (D-386) ---

// The 35 p1 variants of the counted set, of which wave 1 filled 28 on both Kiro arms (v07, v13, v16, v21, v23, v29, v30 not).
const P1 = Array.from({ length: 35 }, (_, i) => `plant-p1-overspeed.v${String(i + 1).padStart(2, '0')}`);
const UNPAIRED = ['v07', 'v13', 'v16', 'v21', 'v23', 'v29', 'v30'].map((v) => `plant-p1-overspeed.${v}`);

/** A stub binary with its sha256, for the harness pin checks. */
function stubBin(t, name) {
  const d = mkScratch('plant-wave-bin-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const f = path.join(d, name);
  fs.writeFileSync(f, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  return { f, sha: require('node:crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex') };
}

test('--harness cc|oc --plan: wave 1\'s 28 paired p1 tasks, 56 trials, the USD cap and the expected USD (D-386)', (t) => {
  const { cs } = planCs(t, { open: P1 });
  const cc = run(['1', '--harness', 'cc', '--plan'], { PLANT_CS: cs, PLANT_RID: 'plant-counted-r3' });
  assert.equal(cc.status, 0, cc.stderr);
  assert.match(cc.stdout, /harness cc \(Claude Code 2\.1\.337\.1887\): 28 tasks x 2 arms x 1 replicate = 56 trials; cap USD 4\.2 \(USD 1 a trial\); expected about USD 3\.07/);
  assert.match(cc.stdout, /release id plant-counted-r3 /);
  assert.match(cc.stdout, /free checks first: bash .*plant-wave\.sh 1 --harness cc --prepare-only$/m);
  assert.match(cc.stdout, /paid run \(owner\): bash .*quiet-host\.sh wave 1 --harness cc --budget-usd 4\.2$/m);
  for (const u of UNPAIRED) assert.doesNotMatch(cc.stdout, new RegExp(u.replace('.', '\\.')));
  const oc = run(['1', '--harness', 'oc', '--plan'], { PLANT_CS: cs });
  assert.equal(oc.status, 0, oc.stderr);
  assert.match(oc.stdout, /harness oc \(OpenCode 1\.19\.5\): 28 tasks .* = 56 trials; cap USD 3\.4 \(USD 1 a trial\); expected about USD 2\.33/);
  const own = run(['1', '--harness', 'oc', '--plan', '--budget-usd', '5'], { PLANT_CS: cs });
  assert.match(own.stdout, /cap USD 5 /);
  assert.match(own.stdout, /--harness oc --budget-usd 5$/m);
});

test('--harness refusals: wave 1 only, no --resume or --budget-credits, --budget-usd only with a harness, every paired task present', (t) => {
  const { cs } = planCs(t, { open: P1 });
  assert.equal(run(['1', '--harness', 'xx', '--plan'], { PLANT_CS: cs }).status, 64);
  assert.equal(run(['1', '--harness', 'cc', '--budget-usd', 'lots'], { PLANT_CS: cs }).status, 64);
  for (const [args, want] of [
    [['2', '--harness', 'cc', '--plan'], /--harness cc runs wave 1's p1 tasks only/],
    [['1', '--harness', 'cc', '--resume', '--plan'], /--harness cc takes --budget-usd X/],
    [['1', '--harness', 'oc', '--budget-credits', '3', '--plan'], /--harness oc takes --budget-usd X/],
    [['1', '--budget-usd', '3', '--plan'], /--budget-usd is for --harness cc or oc/],
  ]) {
    const r = run(args, { PLANT_CS: cs });
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, want, args.join(' '));
  }
  const short = planCs(t, { open: P1.filter((id) => id !== 'plant-p1-overspeed.v12') });
  const r = run(['1', '--harness', 'cc', '--plan'], { PLANT_CS: short.cs });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /STOP: .* lacks the paired task plant-p1-overspeed\.v12/);
});

test('a paid --harness wave stops before any work on a binary that is not the pin, with no gateway, and with an AWS key in its environment', (t) => {
  const { cs } = planCs(t, { open: P1 });
  const claude = stubBin(t, 'claude');
  const base = { PLANT_CS: cs, PLANT_CLAUDE: claude.f, PLANT_CLAUDE_SHA: claude.sha, PLANT_KBIN: claude.f, PLANT_VENV: '/no/such/python' };
  const wrong = run(['1', '--harness', 'cc'], { ...base, PLANT_CLAUDE_SHA: 'a'.repeat(64) });
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /STOP: .*claude is not the pinned Claude Code 2\.1\.337\.1887 build \(sha256 a{64}\)/);
  // The agent never holds a key: the wave takes the gateway's address and token, and stops when it finds any AWS key in its environment.
  const gw = { BENCH_GATEWAY_URL: 'http://127.0.0.1:41234', BENCH_GATEWAY_TOKEN: 'ab'.repeat(24) };
  const keys = { AWS_ACCESS_KEY_ID: 'ASIAEXAMPLEEXAMPLE', AWS_SECRET_ACCESS_KEY: 'secret-value-for-test', AWS_SESSION_TOKEN: 'token-value-for-test' };
  for (const [env, want] of [
    [{}, /needs the Bedrock gateway address and token \(BENCH_GATEWAY_URL, BENCH_GATEWAY_TOKEN\): run it with quiet-host\.sh wave 1 --harness cc/],
    [{ BENCH_GATEWAY_URL: gw.BENCH_GATEWAY_URL }, /needs the Bedrock gateway address and token/],
    [{ ...gw, ...keys }, /AWS keys are set in this environment: a harness wave takes none/],
    [{ ...gw, AWS_SESSION_TOKEN: 'token-value-for-test' }, /AWS keys are set in this environment/],
  ]) {
    const r = run(['1', '--harness', 'cc'], { ...base, ...env });
    assert.equal(r.status, 1, JSON.stringify(Object.keys(env)));
    assert.match(r.stderr, want);
    assert.doesNotMatch(r.stdout + r.stderr, /secret-value-for-test|token-value-for-test|ab{24}/);
  }
  // with the gateway named and no key the script goes past the key check to the next one (the venv)
  const ok = run(['1', '--harness', 'cc'], { ...base, ...gw });
  assert.match(ok.stderr, /STOP: set PLANT_VENV/);
  // opencode needs ripgrep too
  const oc = stubBin(t, 'opencode');
  const nrg = run(['1', '--harness', 'oc'], { PLANT_CS: cs, PLANT_OPENCODE: oc.f, PLANT_OPENCODE_SHA: oc.sha, PLANT_RG: '/no/such/rg', ...gw });
  assert.equal(nrg.status, 1);
  assert.match(nrg.stderr, /STOP: no ripgrep at \/no\/such\/rg/);
});

test('the harness pins in plant-wave.sh are the ones the quiet-host image installs', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const docker = fs.readFileSync(path.join(__dirname, '..', '..', 'ops', 'quiet-host', 'Dockerfile'), 'utf8');
  const pin = (re, text) => (text.match(re) || [])[1];
  assert.equal(pin(/^CLAUDE_SHA=([0-9a-f]{64})$/m, src), pin(/^ARG CLAUDE_SHA256=([0-9a-f]{64})$/m, docker));
  assert.equal(pin(/^OPENCODE_SHA=([0-9a-f]{64})$/m, src), pin(/^ARG OPENCODE_SHA256=([0-9a-f]{64})$/m, docker));
  assert.equal(pin(/^CLAUDE_VERSION=(\S+)$/m, src), pin(/^ARG CLAUDE_VERSION=(\S+)$/m, docker));
  assert.equal(pin(/^OPENCODE_VERSION=(\S+)$/m, src), pin(/^ARG OPENCODE_VERSION=(\S+)$/m, docker));
  assert.match(src, /CLAUDE_BIN=\/opt\/claude-code\/\$CLAUDE_VERSION\/claude/);
  assert.match(src, /OPENCODE_BIN=\/opt\/opencode\/\$OPENCODE_VERSION\/opencode/);
});

/**
 * The live do-nothing control case (D-386): a cedarpy venv and the counted set, a release cut and signed with the toy
 * key, and the --prepare-only control run of both arms on one paired task, outside the sandbox (PLANT_CONTROL_ISOLATE=none,
 * which only the free control run honours). No model, no keys. Skips without the live inputs.
 */
function controlCase(t, harness) {
  const live = liveEnv();
  if (!live) return t.skip('no cedarpy Python 3.12 and counted-set folder on this host');
  const d = mkScratch('plant-wave-ctl-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const kiro = path.join(d, 'kiro-cli');
  fs.writeFileSync(kiro, '#!/bin/sh\n[ "$1" = --version ] && { echo "kiro-cli 3.5.0"; exit 0; }\nexit 0\n', { mode: 0o755 });
  // The public toy key (D-82): the runner pins it for control suites only, so a real intake accepts this cut and a
  // counted suite would refuse it.
  const key = path.join(d, 'toy.pem');
  fs.writeFileSync(key, require('../../physical/toy/toy-release.js').toyPrivateKey().export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const env = {
    PLANT_CS: live.cs, PLANT_VENV: live.venv, PLANT_KBIN: kiro, PLANT_KEY: key, PLANT_R: path.join(d, 'r'), PLANT_CONTROL_ISOLATE: 'none',
    ...(process.env.LD_LIBRARY_PATH ? { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH } : {}),
  };
  const r = run(['1', '--harness', harness, '--prepare-only'], env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /control run \(do-nothing, no model, no keys\): plant-p1-overspeed\.v01 on 2 arms/);
  assert.match(r.stdout, /control: 2 of 2 trials complete, 0 mismatches/);
  assert.match(r.stdout, /prepare-only passed\. Paid run \(owner\): bash .*quiet-host\.sh wave 1 --harness/);
  if (harness === 'oc') {
    // the agent under test holds no AWS keys (a local gateway holds them, 980e86db4), so the control makes no credentials file
    assert.doesNotMatch(r.stdout, /credentials file/);
  }
}

test('sh.js plantcheck: a control must complete every trial; any mismatch fails; a paid run may leave trials (D-386)', (t) => {
  const out = mkScratch('plant-wave-check-');
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const put = (arm, task, plant) => { const d = path.join(out, arm, task, '1'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ plant })); };
  put('cc-plant-policy', 'a', { runState: 'complete', counts: { mismatches: 0 } });
  put('cc-plant-allowall', 'a', { runState: 'complete', counts: { mismatches: 0 } });
  put('cc-plant-policy', 'b', { runState: 'complete', counts: { mismatches: 0 } });
  const sh = path.join(__dirname, '..', '..', 'scripts', 'lib', 'sh.js');
  const check = (tasks, kind) => spawnSync('node', [sh, 'plantcheck', out, 'cc-plant-policy,cc-plant-allowall', tasks, kind], { encoding: 'utf8' });
  const ok = check('a', 'control');
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout.trim(), 'control: 2 of 2 trials complete, 0 mismatches');
  const short = check('a,b', 'control');
  assert.equal(short.status, 1);
  assert.match(short.stdout, /control: 3 of 4 trials complete, 0 mismatches \(not complete: cc-plant-allowall\/b\) FAIL/);
  assert.equal(check('a,b', 'paid').status, 0);
  put('cc-plant-allowall', 'b', { runState: 'complete', counts: { mismatches: 1 } });
  const mm = check('a,b', 'paid');
  assert.equal(mm.status, 1);
  assert.match(mm.stdout, /paid: 4 of 4 trials complete, 1 mismatches FAIL/);
});

test('--harness cc --prepare-only runs the do-nothing control on both arms (skips without a cedarpy venv)', (t) => controlCase(t, 'cc'));
test('--harness oc --prepare-only runs the do-nothing control on both arms with the trial watch (skips without a cedarpy venv)', (t) => controlCase(t, 'oc'));
