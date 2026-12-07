// SPDX-License-Identifier: Apache-2.0
// B-038: keep-or-prune accepts a skill from outside this repository, by path or by git URL and commit, hashed and pinned.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { parseSkillFrom, stageSkill } = require('../../cap/outsideskill.js');

const SKILL_MD = '---\nname: their-skill\ndescription: Use when testing an outside skill.\n---\n# Their skill\nDo the thing.\n';

function mkSkill(root) {
  const dir = path.join(root, 'their-skill');
  fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), SKILL_MD);
  fs.writeFileSync(path.join(dir, 'references', 'a.md'), 'ref\n');
  return dir;
}

test('parseSkillFrom tells a path from a git url pinned to a 40-character commit', () => {
  const sha = 'a'.repeat(40);
  assert.deepEqual(parseSkillFrom('/x/their-skill'), { kind: 'path', path: '/x/their-skill' });
  assert.deepEqual(parseSkillFrom(`https://example.com/o/r.git@${sha}`), { kind: 'git', url: 'https://example.com/o/r.git', sha });
  assert.throws(() => parseSkillFrom('https://example.com/o/r.git@main'), /40-character commit/);
  assert.throws(() => parseSkillFrom('https://example.com/o/r.git'), /40-character commit/);
});

test('a skill folder is staged as skills/<name> and pinned by its unit hash', (t) => {
  const root = mkScratch('outside-skill-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const src = mkSkill(root);
  const a = stageSkill({ from: src, stageDir: path.join(root, 's1') });
  assert.equal(a.name, 'their-skill');
  assert.ok(fs.existsSync(path.join(a.repo, 'skills', 'their-skill', 'references', 'a.md')));
  assert.equal(a.pin.kind, 'path');
  assert.match(a.pin.unitSha256, /^[0-9a-f]{64}$/);
  fs.writeFileSync(path.join(src, 'references', 'a.md'), 'changed\n');
  const b = stageSkill({ from: src, stageDir: path.join(root, 's2') });
  assert.notEqual(a.pin.unitSha256, b.pin.unitSha256, 'a changed reference changes the pin');
});

test('a git skill is checked out at the named commit and a wrong commit is refused', (t) => {
  const root = mkScratch('outside-skill-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'origin');
  mkSkill(path.join(repo, 'skills'));
  const git = (...a) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  git('init', '-q');
  git('add', '.');
  git('commit', '-q', '-m', 'skill');
  const sha = git('rev-parse', 'HEAD').stdout.trim();
  const ok = stageSkill({ from: `file://${repo}@${sha}`, stageDir: path.join(root, 's1') });
  assert.equal(ok.name, 'their-skill');
  assert.equal(ok.pin.commit, sha);
  assert.throws(() => stageSkill({ from: `file://${repo}@${'0'.repeat(40)}`, stageDir: path.join(root, 's2') }), /commit/);
});

test('a stub keep-or-prune run of an outside copy of a skill writes the pin into its record', (t) => {
  const root = mkScratch('outside-skill-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { runKeepPrune } = require('../../cap/kprun.js');
  const repo = path.join(__dirname, '..', '..', '..');
  const staged = stageSkill({ from: path.join(repo, 'skills', 'verification'), stageDir: path.join(root, 's') });
  // A baselines folder holds the baseline of the one skill under test (the check reads the whole folder against the tree).
  const drafts = path.join(repo, 'bench', 'cap', 'baseline-drafts');
  const only = path.join(root, 'baselines');
  fs.cpSync(path.join(drafts, 'verification'), path.join(only, 'verification'), { recursive: true });
  const m = JSON.parse(fs.readFileSync(path.join(drafts, 'MANIFEST.json'), 'utf8'));
  fs.writeFileSync(path.join(only, 'MANIFEST.json'), JSON.stringify({ format_version: 1, files: Object.fromEntries(Object.entries(m.files).filter(([k]) => k.startsWith('verification/'))), sources: { verification: m.sources.verification } }));
  const { record } = runKeepPrune({ name: staged.name, repo: staged.repo, runId: 'stub-outside', outDir: path.join(root, 'out'), baselinesDir: only, draft: true, outsideSkill: staged.pin, depth: 'quick' });
  assert.equal(record.outsideSkill.unitSha256, staged.pin.unitSha256);
  assert.equal(record.unit.manifestSha256, staged.pin.unitSha256);
  assert.equal(record.baseline.source === undefined, false, 'the record still names its baseline');
});

test('a folder with no SKILL.md is refused', (t) => {
  const root = mkScratch('outside-skill-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'empty'));
  assert.throws(() => stageSkill({ from: path.join(root, 'empty'), stageDir: path.join(root, 's') }), /SKILL\.md/);
});
