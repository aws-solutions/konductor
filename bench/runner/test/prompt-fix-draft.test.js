// SPDX-License-Identifier: Apache-2.0
'use strict';

// build-candidates.js --draft: a konductor draft commit laid over an edit set, for the context-fix test arms (run-ctx-test.sh).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { variantArgs, unmappedFiles, layDraft, main } = require('../../ops/prompt-fixes/build-candidates.js');

const git = (dir, ...a) => {
  const r = spawnSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const write = (dir, files) => { for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); } };
const show = (dir, sha) => (rel) => git(dir, 'show', `${sha}:${rel}`) + '\n';

/** A repo with a base commit and a draft commit on top; returns { dir, base, draft }. */
function repoWith(baseFiles, draftChange) {
  const dir = mkScratch('pfd-');
  git(dir, 'init', '-q');
  write(dir, baseFiles);
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'base');
  const base = git(dir, 'rev-parse', 'HEAD');
  draftChange(dir);
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'draft');
  return { dir, base, draft: git(dir, 'rev-parse', 'HEAD') };
}

const BASE_FILES = { 'context/k-a.md': 'a\n', 'skills/s/SKILL.md': '---\nname: s\n---\ns\n', 'skills/t/SKILL.md': '---\nname: t\n---\nt\n', 'agents/x.agent-spec.json': '{}\n' };

test('variantArgs with a draft: drafted ids are replaced, a skill with new references is an overlay and not replaced too', () => {
  const a = variantArgs('/o', ['skills/code-review/SKILL.md'], { replace: { 'skill:u': 'skills/u/SKILL.md' }, overlay: ['code-review'] });
  const replaced = a[a.indexOf('--replace') + 1].split(',').map((x) => x.split('=')[0]);
  assert.ok(replaced.includes('skill:u'));
  assert.ok(!replaced.includes('skill:code-review'), 'the overlay writes its SKILL.md');
  assert.equal(a[a.indexOf('--overlay') + 1], 'skill:code-review=/o/skills/code-review');
  assert.deepEqual(unmappedFiles(['skills/u/SKILL.md', 'skills/code-review/references/x.md'], { replace: { 'skill:u': 'skills/u/SKILL.md' }, overlay: ['code-review'] }), []);
  assert.ok(!variantArgs('/o').includes('--overlay'), 'no draft, no overlay');
});

test('layDraft: a changed context file and SKILL.md are replaced, new references make an overlay, and the draft text is written', () => {
  const { dir, base, draft } = repoWith(BASE_FILES, (d) => write(d, { 'context/k-a.md': 'a2\n', 'skills/s/SKILL.md': '---\nname: s\n---\ns2\n', 'skills/s/references/x.md': 'x\n', 'skills/t/SKILL.md': '---\nname: t\n---\nt2\n' }));
  const files = new Map([['context/k-a.md', 'a\n']]);
  const out = layDraft(dir, draft, files, show(dir, base), base);
  assert.deepEqual(out, { replace: { 'context:k-a': 'context/k-a.md', 'skill:t': 'skills/t/SKILL.md' }, overlay: ['s'] });
  assert.equal(files.get('context/k-a.md'), 'a2\n');
  assert.equal(files.get('skills/s/references/x.md'), 'x\n');
  assert.equal(files.get('skills/s/SKILL.md'), '---\nname: s\n---\ns2\n');
});

test('layDraft stops when the arm\'s file is not the draft base\'s, and on a change it does not carry (an agent spec, a removed file)', () => {
  const { dir, base, draft } = repoWith(BASE_FILES, (d) => write(d, { 'context/k-a.md': 'a2\n' }));
  assert.throws(() => layDraft(dir, draft, new Map([['context/k-a.md', 'edited by the set\n']]), show(dir, base), base), /is not the one at .*only difference/);
  const spec = repoWith(BASE_FILES, (d) => write(d, { 'agents/x.agent-spec.json': '{"a":1}\n' }));
  assert.throws(() => layDraft(spec.dir, spec.draft, new Map(), show(spec.dir, spec.base), spec.base), /changes agents\/x\.agent-spec\.json/);
  const gone = repoWith(BASE_FILES, (d) => fs.rmSync(path.join(d, 'skills/t/SKILL.md')));
  assert.throws(() => layDraft(gone.dir, gone.draft, new Map(), show(gone.dir, gone.base), gone.base), /removes skills\/t\/SKILL\.md/);
});

// The two context-fix arms (local konductor branches, 2026-12-02): built on the v5q set, each drafted file is the draft's, byte for byte.
const repo = path.resolve(__dirname, '../../..');
const ARM_ALL = 'd43b1e49a59906fc742effbf1ed2767e6237a3f4';
const has = (sha) => spawnSync('git', ['-C', repo, 'cat-file', '-e', `${sha}^{commit}`]).status === 0;
test('build-candidates --with v5q --draft (all five drafts) writes each drafted file as the draft has it and overlays the three split skills', { skip: !has(ARM_ALL) && 'no context-fix draft commit in this clone' }, () => {
  const d = mkScratch('pfd-arm-');
  const logs = [];
  const quiet = console.log;
  console.log = (s) => logs.push(s);
  try { assert.equal(main(['--repo', repo, '--out', d, '--with', 'v5q', '--draft', ARM_ALL, '--json']), 0); } finally { console.log = quiet; }
  const j = JSON.parse(logs.join('\n'));
  for (const rel of ['context/k-direct-work.md', 'context/k-core-rules.md', 'skills/code-review/SKILL.md', 'skills/delegation-protocol/references/agent-registry.md', 'skills/user-story-writing/SKILL.md']) {
    assert.equal(fs.readFileSync(path.join(d, rel), 'utf8'), spawnSync('git', ['-C', repo, 'show', `${ARM_ALL}:${rel}`], { encoding: 'utf8' }).stdout, rel);
  }
  assert.equal(j.variantArgs[j.variantArgs.indexOf('--overlay') + 1].split(',').map((x) => x.split('=')[0]).join(' '), 'skill:code-review skill:delegation-protocol skill:user-story-writing');
});
