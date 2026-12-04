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
  assert.deepEqual(out, { replace: { 'context:k-a': 'context/k-a.md', 'skill:t': 'skills/t/SKILL.md' }, overlay: ['s'], skipped: [] });
  assert.equal(files.get('context/k-a.md'), 'a2\n');
  assert.equal(files.get('skills/s/references/x.md'), 'x\n');
  assert.equal(files.get('skills/s/SKILL.md'), '---\nname: s\n---\ns2\n');
});

test('layDraft (skill PR #436): a new scripts/ file makes an overlay; an overlay carries only new files, an unchanged one stays at the base', () => {
  const base0 = { ...BASE_FILES, 'skills/u/SKILL.md': '---\nname: u\n---\nu\n', 'skills/u/references/kept.md': 'kept\n' };
  const { dir, base, draft } = repoWith(base0, (d) => write(d, { 'skills/s/scripts/score.py': '# SPDX-License-Identifier: Apache-2.0\nprint(1)\n', 'skills/u/references/new.md': 'new\n', 'skills/u/SKILL.md': '---\nname: u\n---\nu2\n' }));
  const files = new Map();
  const out = layDraft(dir, draft, files, show(dir, base), base);
  assert.deepEqual(out.overlay, ['s', 'u']);
  assert.equal(files.get('skills/s/scripts/score.py'), '# SPDX-License-Identifier: Apache-2.0\nprint(1)\n');
  assert.equal(files.get('skills/s/SKILL.md'), '---\nname: s\n---\ns\n', 'an unchanged SKILL.md of an overlay skill comes along');
  assert.equal(files.has('skills/u/references/kept.md'), false, 'an unchanged reference stays in the base tree (cap variant refuses to overwrite it)');
  assert.equal(files.get('skills/u/references/new.md'), 'new\n');
  assert.equal(files.get('skills/u/SKILL.md'), '---\nname: u\n---\nu2\n');
});

test('layDraft stops when the arm\'s file is not the draft base\'s, and on a change it does not carry (an agent spec, a removed file)', () => {
  const { dir, base, draft } = repoWith(BASE_FILES, (d) => write(d, { 'context/k-a.md': 'a2\n' }));
  assert.throws(() => layDraft(dir, draft, new Map([['context/k-a.md', 'edited by the set\n']]), show(dir, base), base), /is not the one at .*only difference/);
  const extra = repoWith(BASE_FILES, (d) => write(d, { 'context/k-new.md': 'n\n' }));
  assert.throws(() => layDraft(extra.dir, extra.draft, new Map(), show(extra.dir, extra.base), extra.base), /adds context\/k-new\.md/);
  const gone = repoWith(BASE_FILES, (d) => fs.rmSync(path.join(d, 'skills/t/SKILL.md')));
  assert.throws(() => layDraft(gone.dir, gone.draft, new Map(), show(gone.dir, gone.base), gone.base), /removes skills\/t\/SKILL\.md/);
});

// #427 and #446 (2026-12-02): an agent spec or an SOP is replaced (a spec compares as JSON), and #446's new context file goes in as the
// cap variant's add, so a specialist spec whose only change is listing that file is not replaced.
test('layDraft: an agent spec and an SOP are replaced (a spec compared as JSON); a spec that only lists the added context file is left to the add', () => {
  const files0 = { ...BASE_FILES, 'agents/konductor.agent-spec.json': '{"name":"konductor","p":"x"}\n', 'agents/k-developer.agent-spec.json': '{"name":"k-developer","dependencies":{"context":{"contextNames":["k-core-rules.md"]}}}\n', 'agent-sops/k-light.sop.md': 's\n' };
  const { dir, base, draft } = repoWith(files0, (d) => write(d, {
    'agents/konductor.agent-spec.json': '{"name":"konductor","p":"y"}\n', 'agent-sops/k-light.sop.md': 's2\n', 'context/k-specialist-rules.md': 'rules\n',
    'agents/k-developer.agent-spec.json': '{"name":"k-developer","dependencies":{"context":{"contextNames":["k-core-rules.md","k-specialist-rules.md"]}}}\n',
  }));
  // the edit set wrote the konductor spec in its own 2-space layout: equal as JSON to the base's
  const files = new Map([['agents/konductor.agent-spec.json', `${JSON.stringify({ name: 'konductor', p: 'x' }, null, 2)}\n`]]);
  const out = layDraft(dir, draft, files, show(dir, base), base);
  assert.deepEqual(out.replace, { 'agent:konductor': 'agents/konductor.agent-spec.json', 'sop:k-light': 'agent-sops/k-light.sop.md' });
  assert.equal(files.get('context/k-specialist-rules.md'), 'rules\n');
  assert.ok(!files.has('agents/k-developer.agent-spec.json'), 'the add lists the file in the specialist spec');
  const a = variantArgs('/o', [...files.keys()], out);
  assert.equal(a[a.indexOf('--add') + 1], 'context:k-specialist-rules=/o/context/k-specialist-rules.md');
  assert.match(a[a.indexOf('--to-agent') + 1], /k-developer/);
  const moved = repoWith(files0, (d) => write(d, { 'agents/k-developer.agent-spec.json': '{"name":"k-developer","dependencies":{"context":{"contextNames":["k-core-rules.md"]}},"x":1}\n' }));
  assert.throws(() => layDraft(moved.dir, moved.draft, new Map([['agents/k-developer.agent-spec.json', '{"name":"k-developer"}\n']]), show(moved.dir, moved.base), moved.base), /is not the one at/);
});

// S6 (2026-12-02) also edits the mux and cmux orchestrator prompts, which a konductor arm installs but never runs.
test('layDraft: a change to the mux or cmux orchestrator spec is skipped and listed, not laid on', () => {
  const files0 = { ...BASE_FILES, 'agents/konductor-mux-orchestrator.agent-spec.json': '{"name":"konductor-mux-orchestrator","p":"x"}\n' };
  const { dir, base, draft } = repoWith(files0, (d) => write(d, { 'agents/konductor-mux-orchestrator.agent-spec.json': '{"name":"konductor-mux-orchestrator","p":"y"}\n', 'context/k-a.md': 'a2\n' }));
  const files = new Map();
  const out = layDraft(dir, draft, files, show(dir, base), base);
  assert.deepEqual(out.skipped, ['agents/konductor-mux-orchestrator.agent-spec.json']);
  assert.ok(!files.has('agents/konductor-mux-orchestrator.agent-spec.json'));
  assert.deepEqual(out.replace, { 'context:k-a': 'context/k-a.md' });
});

const PR427 = 'f172e1d27bf9f72357eff5a1a601cfbf2cd02ae3';
const PR446 = '68622fbe13491c5b59070c366a79979abd0b1fac';
const repoPR = path.resolve(__dirname, '../../..');
const hasPR = (sha) => spawnSync('git', ['-C', repoPR, 'cat-file', '-e', `${sha}^{commit}`]).status === 0;
const draftOps = (ref) => {
  const d = mkScratch('pfd-pr-');
  const logs = [];
  const quiet = console.log;
  console.log = (x) => logs.push(x);
  try { assert.equal(main(['--repo', repoPR, '--out', d, '--with', 'v5q', '--draft', ref, '--json']), 0); } finally { console.log = quiet; }
  return { d, j: JSON.parse(logs.join('\n')) };
};
test('build-candidates --with v5q --draft PR 427 head: only k-direct-work.md is the draft\'s', { skip: !hasPR(PR427) && 'no PR 427 head in this clone' }, () => {
  const { d } = draftOps(PR427);
  assert.equal(fs.readFileSync(path.join(d, 'context/k-direct-work.md'), 'utf8'), spawnSync('git', ['-C', repoPR, 'show', `${PR427}:context/k-direct-work.md`], { encoding: 'utf8' }).stdout);
});
test('build-candidates --with v5q --draft PR 446 head: the specialist rules file is added to the 8 specialists; the prompt, two context files and an SOP are replaced', { skip: !hasPR(PR446) && 'no PR 446 head in this clone' }, () => {
  const { j } = draftOps(PR446);
  const ids = j.variantArgs[j.variantArgs.indexOf('--replace') + 1].split(',').map((x) => x.split('=')[0]);
  for (const id of ['agent:konductor', 'context:k-core-rules', 'context:k-orchestrator-routing-rules', 'sop:k-light-ui-testing']) assert.ok(ids.includes(id), id);
  assert.ok(!ids.some((id) => /^agent:k-/.test(id)), 'no specialist spec is replaced');
  assert.equal(j.variantArgs[j.variantArgs.indexOf('--add') + 1].split('=')[0], 'context:k-specialist-rules');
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
