// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-422 (bench/cap/unitrepin.js): a signed unit baseline whose unit text changed gets a NEW unsigned draft with the head
// hash and a record of who reviewed which tasks against the text change. The signed file is never edited. Free: files only.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmp, write } = require('./helpers.js');
const { repinBaseline } = require('../../cap/unitrepin.js');
const { freezeDraft } = require('../../cap/unitauthor.js');
const { unitManifest } = require('../../cap/units.js');

const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const spec = (name, extra = {}) => JSON.stringify({ name, config: { description: `${name} desc`, systemPrompt: `You are ${name}.` },
  dependencies: { skills: { skillNames: [] }, agentSops: { agentSopNames: [] }, context: { contextNames: extra.contexts ?? [] }, subagents: { agentNames: extra.subagents ?? [] } } });
const OLD = '# Rules\n\n## Summary\n\nEnd with `SUMMARY:`.\n';
const NEW = `${OLD}\nAlso list \`RISKS:\`.\n`;
const IDS = Array.from({ length: 16 }, (_, i) => `t${String(i + 1).padStart(2, '0')}`);

/** A tree whose context file is OLD, a signed baseline for it, then the file changes to NEW (the head). */
function rig() {
  const root = tmp();
  const repo = path.join(root, 'repo');
  write(path.join(repo, 'agents', 'konductor.agent-spec.json'), spec('konductor', { contexts: ['k-rules.md'] }));
  write(path.join(repo, 'context', 'k-rules.md'), OLD);
  const oldSha = unitManifest({ repo, kind: 'context', name: 'k-rules' }).sha256;
  const task = (id) => ({ id, prompt: `Plan ${id}.`, rubric: ['The answer has a `SUMMARY:` line.', 'The plan is in order.'] });
  const baseline = { format_version: 1, kind: 'context', name: 'k-rules', unit_sha256: oldSha,
    source: { commit: 'abc', briefs: 'briefs.json', writtenBy: 'w', reviewedBy: 'r', version: 2, signedOffBy: 'owner', signedOffAt: '2026-11-23T00:00:00Z' },
    batches: [{ batch: 'b1', tasks: IDS.slice(0, 8).map(task) }, { batch: 'b2', tasks: IDS.slice(8).map(task) }] };
  const from = path.join(root, 'signed', 'baseline.json');
  write(from, `${JSON.stringify(baseline, null, 2)}\n`);
  write(path.join(repo, 'context', 'k-rules.md'), NEW);
  const headSha = unitManifest({ repo, kind: 'context', name: 'k-rules' }).sha256;
  const base = { kind: 'context', name: 'k-rules', repo, fromFile: from, out: path.join(root, 'new', 'baseline.json'), reviewedBy: 'Fable', reviewed: IDS.slice(0, 15) };
  return { root, repo, from, oldSha, headSha, base, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('repinBaseline writes an unsigned draft with the head hash, the same tasks, and who reviewed which tasks; the signed file is untouched', () => {
  const r = rig();
  try {
    const before = fs.readFileSync(r.from, 'utf8');
    const res = repinBaseline(r.base);
    assert.equal(fs.readFileSync(r.from, 'utf8'), before);
    assert.equal(res.file, r.base.out.replace(/\.json$/, '.draft.json'));
    assert.equal(fs.existsSync(r.base.out), false, 'only a draft: a person freezes it');
    const d = JSON.parse(fs.readFileSync(res.file, 'utf8'));
    assert.equal(d.unit_sha256, r.headSha);
    assert.equal(d.source.signedOffBy, undefined);
    assert.equal(d.source.version, 3);
    assert.deepEqual(d.source.repin, { fromUnitSha256: r.oldSha, toUnitSha256: r.headSha, reviewedBy: 'Fable', tasksReviewed: IDS.slice(0, 15), tasksNotReviewed: ['t16'] });
    assert.deepEqual(d.source.from, { file: 'baseline.json', sha256: sha(before), signedOffBy: 'owner' });
    assert.deepEqual(d.batches, JSON.parse(before).batches, 'tasks are byte for byte the signed ones');
    assert.equal(res.sha256, sha(fs.readFileSync(res.file, 'utf8')));
  } finally { r.cleanup(); }
});

test('the repin draft freezes with a sign-off at the head, which the signed baseline could not', () => {
  const r = rig();
  try {
    const { file } = repinBaseline(r.base);
    assert.equal(freezeDraft({ kind: 'context', name: 'k-rules', repo: r.repo, draftFile: file, out: r.base.out, signedOffBy: 'owner' }), 16);
    assert.throws(() => freezeDraft({ kind: 'context', name: 'k-rules', repo: r.repo, draftFile: r.from, out: path.join(r.root, 'x.json'), signedOffBy: 'owner' }), /another version/);
  } finally { r.cleanup(); }
});

test('repinBaseline refuses: nothing changed, no reviewer, no reviewed task, an unknown task id, an existing output', () => {
  const r = rig();
  try {
    assert.throws(() => repinBaseline({ ...r.base, reviewedBy: ' ' }), /needs the name of the person/);
    assert.throws(() => repinBaseline({ ...r.base, reviewed: [] }), /at least one reviewed task/);
    assert.throws(() => repinBaseline({ ...r.base, reviewed: ['t01', 'zz'] }), /no task zz/);
    repinBaseline(r.base);
    assert.throws(() => repinBaseline(r.base), /already exists/);
    write(path.join(r.repo, 'context', 'k-rules.md'), OLD);
    assert.throws(() => repinBaseline({ ...r.base, out: path.join(r.root, 'o2', 'baseline.json') }), /unit did not change/);
  } finally { r.cleanup(); }
});

test('the real bench.js accepts --repin --reviewer NAME --reviewed IDS and prints the sign-off line', () => {
  const r = rig();
  try {
    const bench = path.join(__dirname, '..', 'bench.js');
    const run = spawnSync(process.execPath, [bench, 'cap', 'unit-author', '--kind', 'context', '--unit', 'k-rules', '--repin', '--from', r.from, '--reviewer', 'Fable', '--reviewed', IDS.slice(0, 15).join(','), '--out', r.base.out, '--repo-root', r.repo], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /16 tasks, 15 reviewed/);
    assert.match(run.stdout, /--sign-off NAME/);
  } finally { r.cleanup(); }
});
