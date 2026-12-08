// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-420 (bench/cap/unitpieces.js): a signed unit baseline gets `piece` on its tasks as a NEW unsigned version; the signed
// file is never edited. Free: files only. Also checks the pilot unit's piece briefs (briefs-pieces.json).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmp, write } = require('./helpers.js');
const { addPieces } = require('../../cap/unitpieces.js');
const { freezeDraft, cmdUnitAuthor } = require('../../cap/unitauthor.js');
const { unitManifest, piecesShortOfBriefs, dropPiece } = require('../../cap/units.js');

const REPO = path.join(__dirname, '..', '..', '..');
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const spec = (name, extra = {}) => JSON.stringify({ name, config: { description: `${name} desc`, systemPrompt: `You are ${name}.` },
  dependencies: { skills: { skillNames: [] }, agentSops: { agentSopNames: [] }, context: { contextNames: extra.contexts ?? [] }, subagents: { agentNames: extra.subagents ?? [] } } });

/** A tree with a two-piece context file, a signed baseline of 16 tasks (t01..t16, t16 a control) and briefs with sections. */
function rig() {
  const root = tmp();
  const repo = path.join(root, 'repo');
  write(path.join(repo, 'agents', 'konductor.agent-spec.json'), spec('konductor', { contexts: ['k-rules.md'], subagents: ['k-dev'] }));
  write(path.join(repo, 'agents', 'k-dev.agent-spec.json'), spec('k-dev', { contexts: ['k-rules.md'] }));
  write(path.join(repo, 'context', 'k-rules.md'), '# Rules\n\n## Summary\n\nEnd with `SUMMARY:`.\n\n## Risks\n\nList `RISKS:`.\n');
  const ids = Array.from({ length: 16 }, (_, i) => `t${String(i + 1).padStart(2, '0')}`);
  const task = (id) => ({ id, prompt: `Plan ${id}.`, rubric: ['The answer has a `SUMMARY:` line.', 'The plan is in order.'] });
  const baseline = { format_version: 1, kind: 'context', name: 'k-rules', unit_sha256: unitManifest({ repo, kind: 'context', name: 'k-rules' }).sha256,
    source: { commit: 'abc', briefs: 'briefs.json', writtenBy: 'w', reviewedBy: 'r', version: 2, signedOffBy: 'owner', signedOffAt: '2026-11-23T00:00:00Z' },
    batches: [{ batch: 'b1', tasks: ids.slice(0, 8).map(task) }, { batch: 'b2', tasks: ids.slice(8).map(task) }] };
  const from = path.join(root, 'signed', 'baseline.json');
  write(from, `${JSON.stringify(baseline, null, 2)}\n`);
  const pieceOf = (i) => (i < 8 ? 'summary' : i < 14 ? 'risks' : undefined);
  const briefs = path.join(root, 'briefs-pieces.json');
  write(briefs, JSON.stringify({ unit: 'context:k-rules', briefs: ids.map((id, i) => ({ id, batch: i < 8 ? 'b1' : 'b2', section: 'x', ...(pieceOf(i) ? { piece: pieceOf(i) } : {}) })) }));
  return { root, repo, from, briefs, out: path.join(root, 'new', 'baseline.json'), baseline, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('addPieces writes a new unsigned draft: same tasks byte for byte plus piece, a source that names the signed file and its hash; the signed file is untouched', () => {
  const r = rig();
  try {
    const before = fs.readFileSync(r.from, 'utf8');
    const res = addPieces({ kind: 'context', name: 'k-rules', repo: r.repo, fromFile: r.from, briefsFile: r.briefs, out: r.out });
    assert.equal(res.file, r.out.replace(/\.json$/, '.draft.json'));
    assert.equal(fs.readFileSync(r.from, 'utf8'), before, 'the signed baseline is not edited');
    assert.equal(fs.existsSync(r.out), false, 'only a draft: the person freezes it');
    const d = JSON.parse(fs.readFileSync(res.file, 'utf8'));
    assert.equal(d.unit_sha256, r.baseline.unit_sha256);
    assert.equal(d.source.signedOffBy, undefined);
    assert.equal(d.source.version, 3);
    assert.deepEqual(d.source.from, { file: 'baseline.json', sha256: sha(before), signedOffBy: 'owner' });
    assert.equal(d.source.piecesFrom.file, 'briefs-pieces.json');
    const tasks = d.batches.flatMap((b) => b.tasks);
    assert.equal(tasks.length, 16);
    for (const t of tasks) {
      const { piece, ...rest } = t;
      const old = r.baseline.batches.flatMap((b) => b.tasks).find((x) => x.id === t.id);
      assert.deepEqual(rest, old, `${t.id} is unchanged apart from piece`);
    }
    assert.deepEqual(tasks.filter((t) => t.piece === 'summary').length, 8);
    assert.equal(tasks.find((t) => t.id === 't16').piece, undefined, 'a control names no piece');
    assert.equal(res.sha256, sha(fs.readFileSync(res.file, 'utf8')), 'the result carries the hash of the new file');
  } finally { r.cleanup(); }
});

test('the draft freezes with the owner sign-off like any draft, and the frozen file keeps the piece fields', () => {
  const r = rig();
  try {
    const { file } = addPieces({ kind: 'context', name: 'k-rules', repo: r.repo, fromFile: r.from, briefsFile: r.briefs, out: r.out });
    assert.equal(freezeDraft({ kind: 'context', name: 'k-rules', repo: r.repo, draftFile: file, out: r.out, signedOffBy: 'owner' }), 16);
    assert.equal(JSON.parse(fs.readFileSync(r.out, 'utf8')).batches[0].tasks[0].piece, 'summary');
  } finally { r.cleanup(); }
});

test('addPieces refuses: another unit version, a brief naming no known piece, a task with no brief, an existing output or draft', () => {
  const r = rig();
  try {
    const base = { kind: 'context', name: 'k-rules', repo: r.repo, fromFile: r.from, briefsFile: r.briefs, out: r.out };
    write(path.join(r.repo, 'context', 'k-rules.md'), '# Rules\n\n## Summary\n\nEnd with `SUMMARY:`.\n\n## Risks\n\nList `RISKS:`.\n\nMore.\n');
    assert.throws(() => addPieces(base), /another version of context:k-rules/);
    write(path.join(r.repo, 'context', 'k-rules.md'), '# Rules\n\n## Summary\n\nEnd with `SUMMARY:`.\n\n## Risks\n\nList `RISKS:`.\n');
    const j = JSON.parse(fs.readFileSync(r.briefs, 'utf8'));
    write(r.briefs, JSON.stringify({ ...j, briefs: j.briefs.map((b) => (b.id === 't01' ? { ...b, piece: 'nope' } : b)) }));
    assert.throws(() => addPieces(base), /t01 names piece "nope"/);
    write(r.briefs, JSON.stringify({ ...j, briefs: j.briefs.filter((b) => b.id !== 't05') }));
    assert.throws(() => addPieces(base), /task t05 has no brief/);
    write(r.briefs, JSON.stringify(j));
    addPieces(base);
    assert.throws(() => addPieces(base), /already exists/);
  } finally { r.cleanup(); }
});

test('cap unit-author --add-pieces --from F --briefs B --out O needs no --work or ledger and prints the new file hash and the sign-off line', () => {
  const r = rig();
  const log = console.log;
  try {
    const lines = [];
    console.log = (m) => lines.push(m);
    try { cmdUnitAuthor({ kind: 'context', unit: 'k-rules', 'add-pieces': true, from: r.from, briefs: r.briefs, out: r.out, 'repo-root': r.repo }); } finally { console.log = log; }
    const text = lines.join('\n');
    assert.match(text, /baseline\.draft\.json: 16 tasks, 14 with a piece/);
    assert.match(text, /sha256 [0-9a-f]{64}/);
    assert.match(text, /--sign-off NAME/);
  } finally { console.log = log; r.cleanup(); }
});

test('the real bench.js accepts --add-pieces (its flag is registered)', () => {
  const r = rig();
  try {
    const bench = path.join(__dirname, '..', 'bench.js');
    const run = spawnSync(process.execPath, [bench, 'cap', 'unit-author', '--kind', 'context', '--unit', 'k-rules', '--add-pieces', '--from', r.from, '--briefs', r.briefs, '--out', r.out, '--repo-root', r.repo], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /16 tasks, 14 with a piece/);
  } finally { r.cleanup(); }
});

test('the pilot unit v4 briefs (D-422): briefs-pieces.json plus t18 only; t18 maps to capability-routing, the only piece that names k-browser', () => {
  const dir = path.join(REPO, 'bench', 'cap', 'unit-baselines', 'context-k-orchestrator-shared');
  const v3 = JSON.parse(fs.readFileSync(path.join(dir, 'briefs-pieces.json'), 'utf8')).briefs;
  const v4 = JSON.parse(fs.readFileSync(path.join(dir, 'briefs-pieces-v4.json'), 'utf8')).briefs;
  assert.deepEqual(v4.filter((b) => b.id !== 't18'), v3, 'the 16 briefs of v3 are byte for byte the same');
  assert.equal(v4.length, 17);
  assert.equal(v4.some((b) => b.id === 't17'), false, 't17 repeats the k-researcher route of t13');
  const t18 = v4.find((b) => b.id === 't18');
  assert.equal(t18.piece, 'capability-routing');
  assert.match(t18.good, /`k-browser`/);
  const text = unitManifest({ repo: REPO, kind: 'context', name: 'k-orchestrator-shared' }).text;
  assert.deepEqual(piecesShortOfBriefs(text, v4), []);
  assert.match(text, /k-browser/, 'the full unit names k-browser');
  assert.doesNotMatch(dropPiece(text, 'capability-routing'), /k-browser/, 'without the piece no text names k-browser, so t18 cannot pass');
});

test('the pilot unit: briefs-pieces.json is briefs.json plus piece, and each piece of 500 bytes or more has at least 2 briefs', () => {
  const dir = path.join(REPO, 'bench', 'cap', 'unit-baselines', 'context-k-orchestrator-shared');
  const plain = JSON.parse(fs.readFileSync(path.join(dir, 'briefs.json'), 'utf8')).briefs;
  const mapped = JSON.parse(fs.readFileSync(path.join(dir, 'briefs-pieces.json'), 'utf8')).briefs;
  assert.deepEqual(mapped.map(({ piece, ...b }) => b), plain, 'only the piece field is new');
  const text = unitManifest({ repo: REPO, kind: 'context', name: 'k-orchestrator-shared' }).text;
  assert.deepEqual(piecesShortOfBriefs(text, mapped), []);
  assert.equal(mapped.find((b) => b.id === 't16').piece, undefined, 'the control names no piece');
});
