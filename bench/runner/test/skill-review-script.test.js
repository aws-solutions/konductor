// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/ops/workspace/run-skill-review.sh: stage 1 step A, the second-family check of a set of skill baselines (pilot:
// 10 deepseek-3.2 calls; michael9: 18 amazon-ergo calls). Free checks only: the dry run lists each set's skills and worst
// case and creates nothing, a paid run needs a cap, and a bad set or reviewer is refused.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const SCRIPT = path.join(__dirname, '..', '..', 'ops', 'workspace', 'run-skill-review.sh');
const run = (args, env = {}) => spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });

test('the script is valid bash', () => {
  assert.equal(spawnSync('bash', ['-n', SCRIPT]).status, 0);
});

test('a paid run without --cap-credits, or with a bad one, exits 64 before anything runs', () => {
  const work = path.join(mkScratch('skill-review-'), 'w');
  for (const args of [[], ['--cap-credits', '0'], ['--cap-credits', 'x'], ['--bogus']]) {
    const r = run(args, { KP_REVIEW_WORK: work });
    assert.equal(r.status, 64, args.join(' '));
  }
  assert.equal(fs.existsSync(work), false);
});

test('--dry-run lists 2 calls for each of the 5 pilot skills, worst case 30 credits each (150 in all), and writes nothing', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const work = path.join(d, 'w');
  const r = run(['--dry-run'], { KP_REVIEW_WORK: work });
  if (/no kiro-cli file|not the pinned kiro-cli/.test(r.stdout)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.split('\n').filter((l) => l.startsWith('review-only '));
  assert.equal(lines.length, 5);
  for (const l of lines) assert.match(l, /2 call\(s\) by deepseek-3\.2, worst 30 counted credits/);
  assert.match(r.stdout, /--cap-credits 150/);
  assert.equal(fs.existsSync(work), false);
});

test('--set michael9 --dry-run lists 2 amazon-ergo calls for each of the 9 re-freeze skills, 270 in all, and writes nothing', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const work = path.join(d, 'w');
  const r = run(['--set', 'michael9', '--dry-run'], { KP_REVIEW_WORK: work });
  if (/no kiro-cli file|not the pinned kiro-cli/.test(r.stdout)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.split('\n').filter((l) => l.startsWith('review-only '));
  assert.equal(lines.length, 9);
  for (const l of lines) assert.match(l, /2 call\(s\) by amazon-ergo, worst 30 counted credits/);
  assert.match(r.stdout, /--set michael9 --cap-credits 270/);
  assert.equal(fs.existsSync(work), false);
});

test('--set michael21 --dry-run lists 2 amazon-ergo calls for each of the 4 #485 skills that re-freeze for free, 120 in all, and writes nothing', (t) => {
  // D-428: the other 17 of the 21 have rule quotes gone from SKILL.md and need a paid rewrite before any review.
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const work = path.join(d, 'w');
  const r = run(['--set', 'michael21', '--dry-run'], { KP_REVIEW_WORK: work });
  if (/no kiro-cli file|not the pinned kiro-cli/.test(r.stdout)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.split('\n').filter((l) => l.startsWith('review-only '));
  assert.equal(lines.length, 4);
  for (const l of lines) assert.match(l, /2 call\(s\) by amazon-ergo, worst 30 counted credits/);
  assert.match(r.stdout, /--set michael21 --cap-credits 120/);
  assert.equal(fs.existsSync(work), false);
});

test('--skill picks one skill of the set, --redo needs it, and a dry run names the batches still to call', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const work = path.join(d, 'w');
  assert.equal(run(['--set', 'michael9', '--skill', 'bogus', '--dry-run'], { KP_REVIEW_WORK: work }).status, 64);
  assert.equal(run(['--set', 'michael9', '--redo', 'rules-b4', '--dry-run'], { KP_REVIEW_WORK: work }).status, 64);
  const r = run(['--set', 'michael9', '--skill', 'risk-management', '--redo', 'rules-b4', '--dry-run'], { KP_REVIEW_WORK: work });
  if (/no kiro-cli file|not the pinned kiro-cli/.test(r.stdout)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout.split('\n').filter((l) => l.startsWith('review-only ')).length, 1);
  assert.match(r.stdout, /--skill risk-management --redo rules-b4 --cap-credits 15/);
  assert.equal(fs.existsSync(work), false);
});

test('an unknown set, or a reviewer of the writers\' family, makes no call', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const work = path.join(d, 'w');
  assert.equal(run(['--set', 'bogus', '--dry-run'], { KP_REVIEW_WORK: work }).status, 64);
  const r = run(['--set', 'michael9', '--reviewer', 'claude-sonnet-5.5', '--dry-run'], { KP_REVIEW_WORK: work });
  if (/no kiro-cli file|not the pinned kiro-cli/.test(r.stdout)) return t.skip('the pinned kiro-cli is not on this host');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not a calibrated reviewer/);
  assert.equal(fs.existsSync(work), false);
});
