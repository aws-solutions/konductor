// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-451: the cap commands that call a model through kiro-cli (cap trigger --mode proxy, cap draft, cap scenarios) stop unless the
// kiro-cli file is the pinned build (sha256 from bench/ops/lib.sh, the pin every paid path uses; cap/creditledger.js assertPinned).
// The check runs before any call, and the dry run prints it.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { makeCapCaller, pinOfOpts, pinLine } = require('../../cap/model.js');
const { kiroPin, PaidCallRefused } = require('../../cap/creditledger.js');

const REPO = path.join(__dirname, '..', '..', '..');
const BENCH_JS = path.join(REPO, 'bench', 'runner', 'bench.js');
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const WRONG = 'a'.repeat(64);

/** A stand-in kiro-cli that records that it was started, so a test can see that no call began. */
function stubKiro(dir) {
  const marker = path.join(dir, 'started');
  const bin = path.join(dir, 'kiro-cli');
  fs.writeFileSync(bin, `#!/bin/sh\ntouch "${marker}"\nexit 1\n`, { mode: 0o755 });
  return { bin, marker, sha: sha256(bin) };
}

test('makeCapCaller refuses a kiro-cli file with another sha256, before it reads the sign-in or starts anything', () => {
  const dir = mkScratch('cap-kiro-pin-');
  const k = stubKiro(dir);
  assert.throws(() => makeCapCaller({ 'kiro-bin': k.bin, 'kiro-sha': WRONG, 'auth-db': path.join(dir, 'none.sqlite3') }), PaidCallRefused);
  assert.equal(fs.existsSync(k.marker), false);
});

test('makeCapCaller passes the pin when the sha256 matches, and then goes on to the next check (the sign-in file)', () => {
  const dir = mkScratch('cap-kiro-pin-ok-');
  const k = stubKiro(dir);
  assert.throws(() => makeCapCaller({ 'kiro-bin': k.bin, 'kiro-sha': k.sha, 'auth-db': path.join(dir, 'none.sqlite3') }), /auth database not found/);
});

test('a name on PATH is refused: the file must be given by path, as in every paid call', () => {
  assert.throws(() => makeCapCaller({ 'kiro-bin': 'kiro-cli', 'kiro-sha': WRONG }), /no kiro-cli file at kiro-cli/);
});

test('without --kiro-bin the pinned build from bench/ops/lib.sh is the one checked, and --kiro-sha must be 64 hex characters', () => {
  const pin = kiroPin();
  assert.deepEqual(pinOfOpts({}), pin);
  assert.deepEqual(pinOfOpts({ 'kiro-bin': '/x/kiro-cli', 'kiro-sha': WRONG }), { bin: '/x/kiro-cli', sha: WRONG });
  assert.throws(() => pinOfOpts({ 'kiro-sha': 'abc' }), /--kiro-sha takes 64 lowercase hex characters/);
});

test('a --model-cmd run calls no kiro-cli, so it has no pin to check', () => {
  const { caller, cleanup } = makeCapCaller({ 'model-cmd': 'true' });
  assert.equal(typeof caller, 'function');
  cleanup();
});

test('pinLine says ok or NO for the file and sha, for the dry run', () => {
  const dir = mkScratch('cap-kiro-pin-line-');
  const k = stubKiro(dir);
  assert.match(pinLine({ 'kiro-bin': k.bin, 'kiro-sha': k.sha }), /^check: kiro-cli pin: ok \(sha256 [0-9a-f]{12}\)$/);
  assert.match(pinLine({ 'kiro-bin': k.bin, 'kiro-sha': WRONG }), /^check: kiro-cli pin: NO .*is not the pinned kiro-cli.*a paid start would stop\)$/);
  assert.match(pinLine({ 'model-cmd': 'true' }), /^check: kiro-cli pin: not needed \(--model-cmd\)$/);
});

/** Args of `cap trigger --mode proxy` on the code-review queries (skill-creator format), at this checkout's own commit. */
function triggerArgs(out, extra) {
  const sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).stdout.trim();
  return ['cap', 'trigger', '--cap', 'skill:code-review', '--mode', 'proxy', '--queries', path.join(REPO, 'bench', 'skill-evals', 'skills', 'code-review', 'queries.json'),
    '--base', sha, '--repo-root', REPO, '--out', out, '--reps', '1', ...extra];
}

test('cap trigger --mode proxy --dry-run shows the pin check in its plan and calls nothing', () => {
  const dir = mkScratch('cap-kiro-pin-plan-');
  const k = stubKiro(dir);
  const ok = spawnSync(process.execPath, [BENCH_JS, ...triggerArgs(path.join(dir, 'o1'), ['--dry-run', '--kiro-bin', k.bin, '--kiro-sha', k.sha])], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /check: kiro-cli pin: ok/);
  const bad = spawnSync(process.execPath, [BENCH_JS, ...triggerArgs(path.join(dir, 'o2'), ['--dry-run', '--kiro-bin', k.bin, '--kiro-sha', WRONG])], { encoding: 'utf8' });
  assert.equal(bad.status, 0, bad.stderr);
  assert.match(bad.stdout, /check: kiro-cli pin: NO/);
  assert.equal(fs.existsSync(k.marker), false);
});

test('cap trigger --mode proxy with a wrong --kiro-sha stops before any call and says why', () => {
  const dir = mkScratch('cap-kiro-pin-stop-');
  const k = stubKiro(dir);
  const r = spawnSync(process.execPath, [BENCH_JS, ...triggerArgs(path.join(dir, 'o'), ['--kiro-bin', k.bin, '--kiro-sha', WRONG, '--budget-credits', '1'])], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /is not the pinned kiro-cli/);
  assert.equal(fs.existsSync(k.marker), false, 'a kiro-cli was started although the pin did not match');
});
