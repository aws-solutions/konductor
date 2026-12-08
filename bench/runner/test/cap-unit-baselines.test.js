// SPDX-License-Identifier: Apache-2.0
'use strict';

// The free checks of a stage 2 to 4 unit baseline folder (DEBT D-172): the shape of the briefs and tasks, two batches
// of 8, the sign-off pin over the folder's bytes (the stage 1 digest and sign-off file, reused), and the stage 1 scan
// for credentials and home paths. Nothing here calls a model.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, write } = require('./helpers.js');
const { verifyUnitBaselines, signUnitBaseline } = require('../../cap/unitbaselines.js');
const { unitManifest, UNIT_BASELINES_DIR } = require('../../cap/units.js');

const AGENT = 'k-researcher';
const SET = {
  format_version: 1, agent: AGENT, writtenBy: 'a', reviewedBy: 'b',
  requests: [
    ...['d1', 'd2', 'd3'].map((id) => ({ id, expect: 'delegate', prompt: `Trace every caller of parser ${id} across the repo.` })),
    ...['n1', 'n2', 'n3'].map((id) => ({ id, expect: 'none', prompt: `Rename the variable in file ${id}.` })),
  ],
};
const ids = (batch) => Array.from({ length: 8 }, (_, i) => `${batch}-${i + 1}`);
const briefs = () => ({
  unit: `agent:${AGENT}`,
  briefs: ['b1', 'b2'].flatMap((batch) => ids(batch).map((id) => ({ id, batch, section: 'S', situation: `Situation ${id}`, good: `Good ${id}` }))),
});
const task = (id) => ({ id, prompt: `A request that does not name the unit, ${id}?`, rubric: ['Says `one`.', 'Says two.', 'Says three.'] });
const baseline = (unitSha256, over = {}) => ({
  format_version: 1, kind: 'agent', name: AGENT, unit_sha256: unitSha256,
  source: { writtenBy: 'glm-5', reviewedBy: 'deepseek-3.2', dropped: [], signedOffBy: 'Pat' },
  batches: ['b1', 'b2'].map((batch) => ({ batch, tasks: ids(batch).map(task) })),
  ...over,
});

/** A repo with one reachable agent, a baselines folder holding its unit folder, and a sign-offs file path. */
function world(root, { withBaseline = false } = {}) {
  const repo = path.join(root, 'repo');
  const spec = (name, subagents = []) => JSON.stringify({ name, config: { description: 'd', systemPrompt: `You are ${name}.` }, dependencies: { skills: { skillNames: [] }, agentSops: { agentSopNames: [] }, context: { contextNames: [] }, subagents: { agentNames: subagents } } });
  write(path.join(repo, 'agents', 'konductor.agent-spec.json'), spec('konductor', [AGENT]));
  write(path.join(repo, 'agents', `${AGENT}.agent-spec.json`), spec(AGENT));
  const dir = path.join(root, 'unit-baselines');
  const folder = path.join(dir, `agent-${AGENT}`);
  write(path.join(folder, 'briefs.json'), JSON.stringify(briefs()));
  write(path.join(folder, 'delegation.json'), JSON.stringify(SET));
  const sha = unitManifest({ repo, kind: 'agent', name: AGENT }).sha256;
  if (withBaseline) write(path.join(folder, 'baseline.json'), JSON.stringify(baseline(sha)));
  return { repo, dir, folder, sha, signoffsFile: path.join(root, 'signoffs.json') };
}

const check = (w) => verifyUnitBaselines({ dir: w.dir, repo: w.repo, signoffsFile: w.signoffsFile });

test('briefs.json is 2 batches of 8; a briefs-NAME.json file may add briefs to a batch (D-422 v4), and may not drop below 8', () => {
  const root = tmp();
  try {
    const w = world(root);
    const base = briefs();
    const extra = { id: 'b2-9', batch: 'b2', section: 'S', situation: 'Situation b2-9', good: 'Good b2-9' };
    write(path.join(w.folder, 'briefs-v4.json'), JSON.stringify({ ...base, briefs: [...base.briefs, extra] }));
    assert.deepEqual(check(w).problems, [], 'a 9th brief in a briefs-v4.json file is allowed');
    write(path.join(w.folder, 'briefs.json'), JSON.stringify({ ...base, briefs: [...base.briefs, extra] }));
    assert.match(check(w).problems.join(';'), /briefs\.json: needs 2 batches of 8 briefs/, 'briefs.json stays exactly 16');
    write(path.join(w.folder, 'briefs.json'), JSON.stringify(base));
    write(path.join(w.folder, 'briefs-v4.json'), JSON.stringify({ ...base, briefs: base.briefs.slice(1) }));
    assert.match(check(w).problems.join(';'), /briefs-v4\.json: needs 2 batches of at least 8 briefs/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a unit folder with briefs and a request set passes, and a draft request set is a warning', () => {
  const root = tmp();
  try {
    const w = world(root);
    assert.deepEqual(check(w).problems, []);
    write(path.join(w.folder, 'delegation.json'), JSON.stringify({ ...SET, reviewedBy: null }));
    const r = check(w);
    assert.deepEqual(r.problems, []);
    assert.match(r.warnings.join('; '), /delegation\.json: draft request set/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('briefs need two batches of 8 with unique ids and the fields a task is written from', () => {
  const root = tmp();
  try {
    const w = world(root);
    const b = briefs();
    b.briefs.pop();
    write(path.join(w.folder, 'briefs.json'), JSON.stringify(b));
    assert.match(check(w).problems.join('; '), /briefs\.json: .*2 batches of 8/);
    const dup = briefs();
    dup.briefs[1].id = dup.briefs[0].id;
    dup.briefs[2].good = '';
    write(path.join(w.folder, 'briefs.json'), JSON.stringify(dup));
    const p = check(w).problems.join('; ');
    assert.match(p, /b1-1 is given twice/);
    assert.match(p, /b1-3 needs "good"/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('an agent folder needs a request set that passes the stage 2 checks; a stray file is named', () => {
  const root = tmp();
  try {
    const w = world(root);
    fs.rmSync(path.join(w.folder, 'delegation.json'));
    assert.match(check(w).problems.join('; '), /delegation\.json: missing/);
    write(path.join(w.folder, 'delegation.json'), JSON.stringify({ ...SET, requests: SET.requests.slice(1) }));
    assert.match(check(w).problems.join('; '), /at least 3 requests that expect delegate/);
    write(path.join(w.folder, 'delegation.json'), JSON.stringify(SET));
    write(path.join(w.folder, 'notes.txt'), 'x');
    assert.match(check(w).problems.join('; '), /notes\.txt: not a unit baseline file/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a baseline holds two batches of 8 tasks that match the briefs, with 3 to 5 rubric items and no unit name', () => {
  const root = tmp();
  try {
    const w = world(root, { withBaseline: true });
    assert.deepEqual(check(w).problems, []);
    const bad = baseline(w.sha);
    bad.batches[0].tasks[0].rubric = ['only one'];
    bad.batches[0].tasks[1].prompt = `Ask ${AGENT} to look at this.`;
    bad.batches[0].tasks[2].id = 'zz-9';
    bad.batches[1].tasks.pop();
    write(path.join(w.folder, 'baseline.json'), JSON.stringify(bad));
    const p = check(w).problems.join('; ');
    assert.match(p, /b1-1 has 1 rubric item/);
    assert.match(p, /b1-2 names the unit/);
    assert.match(p, /zz-9 is not a brief/);
    assert.match(p, /batch b2 has 7 tasks/);
    assert.match(p, /b1-3 has no task/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a task dropped under the one-fix rule is allowed when recorded, a frozen baseline needs a sign-off, a stale one warns', () => {
  const root = tmp();
  try {
    const w = world(root, { withBaseline: true });
    const dropped = baseline(w.sha, { source: { dropped: [{ batch: 'b2', id: 'b2-8', note: 'n' }], signedOffBy: 'Pat' } });
    dropped.batches[1].tasks.pop();
    write(path.join(w.folder, 'baseline.json'), JSON.stringify(dropped));
    assert.deepEqual(check(w).problems, []);
    write(path.join(w.folder, 'baseline.json'), JSON.stringify(baseline(w.sha, { source: { dropped: [], signedOffBy: null } })));
    assert.match(check(w).problems.join('; '), /baseline\.json: not signed off/);
    write(path.join(w.folder, 'baseline.json'), JSON.stringify(baseline('c'.repeat(64))));
    const r = check(w);
    assert.deepEqual(r.problems, []);
    assert.match(r.warnings.join('; '), /baseline\.json: the unit changed since/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the stage 1 scan finds a credential or a home path in any file, and names the file, not the value', () => {
  const root = tmp();
  try {
    const w = world(root, { withBaseline: true });
    const b = baseline(w.sha);
    b.batches[0].tasks[0].prompt = 'Read /home/someone/notes.txt then AKIAABCDEFGHIJKLMNOP and answer?';
    write(path.join(w.folder, 'baseline.json'), JSON.stringify(b));
    const p = check(w).problems.join('; ');
    assert.match(p, /agent-k-researcher\/baseline\.json: credential-shaped text \(aws_key_id, 1 found\)/);
    assert.match(p, /agent-k-researcher\/baseline\.json: a home-directory path/);
    assert.doesNotMatch(p, /AKIAABCDEFGHIJKLMNOP/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('signing pins the folder bytes in the stage 1 sign-off file, and a later change to any file is a problem', () => {
  const root = tmp();
  try {
    const w = world(root, { withBaseline: true });
    assert.match(check(w).warnings.join('; '), /baseline\.json: no sign-off pin/);
    const entry = signUnitBaseline({ dir: w.dir, repo: w.repo, kind: 'agent', name: AGENT, by: 'Pat', signoffsFile: w.signoffsFile, date: '2026-12-01' });
    assert.deepEqual([entry.by, entry.date, entry.sha256.length], ['Pat', '2026-12-01', 64]);
    assert.deepEqual(JSON.parse(fs.readFileSync(w.signoffsFile, 'utf8')).signoffs[`agent:${AGENT}`].by, 'Pat');
    const r = check(w);
    assert.deepEqual([r.problems, r.warnings], [[], []]);
    write(path.join(w.folder, 'delegation.json'), JSON.stringify({ ...SET, writtenBy: 'changed' }));
    assert.match(check(w).problems.join('; '), /signed off for other bytes/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('signing needs a person, a frozen baseline and a folder with no problem', () => {
  const root = tmp();
  try {
    const w = world(root);
    const args = { dir: w.dir, repo: w.repo, kind: 'agent', name: AGENT, signoffsFile: w.signoffsFile };
    assert.throws(() => signUnitBaseline({ ...args, by: 'Pat' }), /no baseline\.json/);
    write(path.join(w.folder, 'baseline.json'), JSON.stringify(baseline(w.sha)));
    assert.throws(() => signUnitBaseline({ ...args, by: ' ' }), /--by NAME/);
    fs.rmSync(path.join(w.folder, 'delegation.json'));
    assert.throws(() => signUnitBaseline({ ...args, by: 'Pat' }), /delegation\.json: missing/);
    assert.equal(fs.existsSync(w.signoffsFile), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the unit folders in the repository pass', () => {
  const repo = path.join(__dirname, '..', '..', '..');
  const r = verifyUnitBaselines({ dir: UNIT_BASELINES_DIR, repo });
  assert.deepEqual(r.problems, []);
  assert.ok(r.units.length >= 9, 'the 8 agent folders and the pilot context folder');
});
