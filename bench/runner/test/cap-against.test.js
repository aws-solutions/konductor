// SPDX-License-Identifier: Apache-2.0
// `--against REF`: judge skill-baseline freshness against the skills/ of a chosen git ref instead of the checkout.
// Free: a throwaway git repo under the scratch dir, no model, no credentials.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const { treeAt, skillsDirOf } = require('../../cap/against.js');
const { baselineStatus } = require('../../cap/frozen.js');
const { cmdBaselineStatus } = require('../../cap/baselinefreeze.js');
const { checkArgs } = require('../lib/cli-flags.js');

const PILOT = 'plan-review';
const PILOT_SKILL = path.join(__dirname, 'fixtures', 'keep-prune', 'plan-review-SKILL.md');
const PILOT_BASELINE = path.join(__dirname, 'fixtures', 'keep-prune', 'plan-review-baseline');
const git = (repo, ...args) => {
  const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

/** A repo whose tag `old` holds the pilot's baselined SKILL.md and whose tag `new` (the checkout) has it edited. */
function twoVersionRepo(t) {
  const root = mkScratch('against-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, 'skills', PILOT), { recursive: true });
  git(repo, 'init', '-q');
  fs.copyFileSync(PILOT_SKILL, path.join(repo, 'skills', PILOT, 'SKILL.md'));
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'old');
  git(repo, 'tag', 'old');
  fs.appendFileSync(path.join(repo, 'skills', PILOT, 'SKILL.md'), '\nA line main added.\n');
  git(repo, 'commit', '-q', '-am', 'new');
  git(repo, 'tag', 'new');
  const baselines = path.join(root, 'baselines');
  fs.mkdirSync(baselines);
  // The pilot's legacy baseline (no source), written from PILOT_SKILL, as at d93462fc2: not the live store, which row 71 re-authored.
  fs.cpSync(PILOT_BASELINE, path.join(baselines, PILOT), { recursive: true });
  const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(PILOT_BASELINE, f))).digest('hex');
  const files = Object.fromEntries(fs.readdirSync(PILOT_BASELINE).sort().map((f) => [`${PILOT}/${f}`, sha(f)]));
  fs.writeFileSync(path.join(baselines, 'MANIFEST.json'), JSON.stringify({ format_version: 1, files }));
  return { repo, baselines };
}

test('treeAt extracts skills/ as the ref has it, not as the checkout has it, and dispose removes it', (t) => {
  const { repo } = twoVersionRepo(t);
  const tree = treeAt(repo, 'old');
  const text = fs.readFileSync(path.join(tree.skillsDir, PILOT, 'SKILL.md'), 'utf8');
  assert.ok(!text.includes('A line main added.'));
  tree.dispose();
  assert.equal(fs.existsSync(tree.skillsDir), false);
});

test('treeAt names the ref when git does not know it', (t) => {
  const { repo } = twoVersionRepo(t);
  assert.throws(() => treeAt(repo, 'no-such-ref'), /--against no-such-ref/);
});

test('without --against the skills folder is the checkout\'s own', (t) => {
  const { repo } = twoVersionRepo(t);
  const s = skillsDirOf({ 'repo-root': repo });
  assert.equal(s.skillsDir, path.join(repo, 'skills'));
  s.dispose();
  assert.equal(fs.existsSync(path.join(repo, 'skills')), true);
});

test('the same baseline is fresh against the ref it was written for and stale against the later one', (t) => {
  const { repo, baselines } = twoVersionRepo(t);
  for (const [ref, want] of [['old', 'fresh'], ['new', 'stale']]) {
    const s = skillsDirOf({ 'repo-root': repo, against: ref });
    try {
      const row = baselineStatus({ skillsDir: s.skillsDir, dir: baselines }).find((x) => x.skill === PILOT);
      assert.equal(row.status, want, ref);
    } finally { s.dispose(); }
  }
});

test('cap baseline-status prints the fresh count for the ref and takes --against', (t) => {
  const { repo, baselines } = twoVersionRepo(t);
  const lines = [];
  const log = console.log;
  console.log = (m) => lines.push(m);
  try { cmdBaselineStatus({ _: ['baseline-status'], 'repo-root': repo, against: 'old', dir: baselines }); } finally { console.log = log; }
  assert.match(lines.join('\n'), /against old: 1 of 1 fresh/);
  assert.equal(checkArgs('cap', { _: ['baseline-status'], against: 'x', dir: 'd', json: true }), null);
  assert.equal(checkArgs('cap', { _: ['baseline-sign'], from: 'd', skill: 's', against: 'x' }), null);
  assert.equal(checkArgs('cap', { _: ['baseline-freeze'], from: 'd', skill: 's', against: 'x' }), null);
});

test('real `cap baseline-sign` command line accepts --from-label and --against (no unknown-flag exit)', () => {
  const bench = path.join(__dirname, '..', '..', 'bench.js');
  const r = spawnSync(process.execPath, [bench, 'cap', 'baseline-sign', '--from', '/nonexistent-from', '--skill', 'x', '--by', 'n', '--from-label', 'abc:bench/baselines/x', '--against', 'HEAD'], { encoding: 'utf8' });
  assert.doesNotMatch(r.stderr + r.stdout, /unknown flag/);
});
