// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/ops/workspace/run-skill-review.sh: stage 1 step A of the skill keep-or-prune pilot (10 paid deepseek-3.2 calls).
// Free checks only: the dry run lists the 5 skills and the worst case and creates nothing, and a paid run needs a cap.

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
