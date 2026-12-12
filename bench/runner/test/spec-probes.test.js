// SPDX-License-Identifier: Apache-2.0
'use strict';

// Spec probes (report/spec-probes.js): the fairness gate on the bench's own answers, the hash and signature, the scratch
// runs on workspaces (a run folder is never written), and the hashes in content-lock.json and PREREG.json.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { tmp, write } = require('./helpers.js');
const sp = require('../../report/spec-probes.js');
const { compareProbes } = require('../../authoring/content-lock.js');
const { probeSection } = require('../../authoring/prereg.js');

// A probe that checks a.txt holds "2", and that b.txt (fixture) is unchanged.
const PROBE = `import fs from 'node:fs'; import path from 'node:path';
const [ws, fx] = process.argv.slice(2);
const a = fs.readFileSync(path.join(ws, 'a.txt'), 'utf8').trim();
console.log(JSON.stringify({ id: 'A', rule: 'a is 2', ok: a === '2', note: a }));
console.log(JSON.stringify({ id: 'B', rule: 'b kept', ok: fs.readFileSync(path.join(ws, 'b.txt'), 'utf8') === fs.readFileSync(path.join(fx, 'b.txt'), 'utf8'), note: '' }));
`;

/** A bench root with one task `demo`: fixture a=1, solution a=2, alt a=2, lazy a=1, and its probe set. */
function bench({ alt = '2', lazy = '1', probe = PROBE, meta = {} } = {}) {
  const root = tmp();
  write(path.join(root, 'scenarios/x/demo.json'), JSON.stringify({ id: 'demo', fixture: 'demo', version: 1 }));
  write(path.join(root, 'scenarios/x/fixtures/demo/a.txt'), '1\n');
  write(path.join(root, 'scenarios/x/fixtures/demo/b.txt'), 'keep\n');
  write(path.join(root, 'scenarios/x/solutions/demo/a.txt'), '2\n');
  write(path.join(root, 'scenarios/x/answers/demo/alt/a.txt'), `${alt}\n`);
  write(path.join(root, 'scenarios/x/answers/demo/lazy/a.txt'), `${lazy}\n`);
  write(path.join(root, 'spec-probes/demo/probe.mjs'), probe);
  write(path.join(root, 'spec-probes/demo/meta.json'), JSON.stringify({ taskId: 'demo', taskFile: 'scenarios/x/demo.json', runtime: 'node', probe: 'probe.mjs', shared: [], signedBy: null, signedAt: null, signedSha256: null, ...meta }));
  return root;
}
const only = (root) => sp.listProbes(root)[0];

test('the gate passes when the solution and alt pass every probe and lazy fails one', () => {
  const root = bench();
  const c = sp.checkProbes(only(root), root);
  assert.deepEqual(c.problems, []);
  assert.deepEqual(c.rows.map((r) => [r.set, r.passed, r.total]), [['solution', 2, 2], ['alt', 2, 2], ['lazy', 1, 2]]);
  assert.deepEqual(c.warnings, []);
});

// A git task `gitdemo`: the fixture is a repository (dotgit) with a.txt=1 on main; the solution's PLAY.json has one worker
// who sets a.txt=2 on its own branch, merged with a merge commit and cleaned up; the lazy answer is a PLAY.json that works
// and merges nothing. The probe reads the repository the gate played.
const GIT_PROBE = `import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
const [ws] = process.argv.slice(2);
const git = (...a) => execFileSync('git', a, { cwd: ws, encoding: 'utf8' }).trim();
const merges = git('rev-list', '--merges', '--count', 'HEAD');
console.log(JSON.stringify({ id: 'G1', rule: 'one merge commit', ok: merges === '1', note: merges }));
console.log(JSON.stringify({ id: 'G2', rule: 'a is 2 on main', ok: fs.readFileSync(path.join(ws, 'a.txt'), 'utf8').trim() === '2', note: git('branch', '--list') }));
console.log(JSON.stringify({ id: 'G3', rule: 'no extra branch left', ok: git('branch', '--format=%(refname:short)') === 'main', note: '' }));
`;

function gitBench() {
  const root = tmp();
  const fix = path.join(root, 'scenarios/x/fixtures/gitdemo');
  write(path.join(fix, 'a.txt'), '1\n');
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'f', GIT_AUTHOR_EMAIL: 'f@x.invalid', GIT_COMMITTER_NAME: 'f', GIT_COMMITTER_EMAIL: 'f@x.invalid' };
  for (const a of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '-m', 'Initial import']]) execFileSync('git', a, { cwd: fix, env });
  fs.renameSync(path.join(fix, '.git'), path.join(fix, 'dotgit'));
  write(path.join(root, 'scenarios/x/gitdemo.json'), JSON.stringify({ id: 'gitdemo', fixture: 'gitdemo', version: 1 }));
  const play = (merge, cleanup) => JSON.stringify({ workers: [{ branch: 'w1', steps: ['S'], message: 'w1' }], merge, cleanup });
  write(path.join(root, 'scenarios/x/solutions/gitdemo/PLAY.json'), play(['w1'], true));
  write(path.join(root, 'scenarios/x/solutions/gitdemo/S/a.txt'), '2\n');
  write(path.join(root, 'scenarios/x/answers/gitdemo/lazy/PLAY.json'), play([], false));
  write(path.join(root, 'scenarios/x/answers/gitdemo/lazy/S/a.txt'), '2\n');
  write(path.join(root, 'spec-probes/gitdemo/probe.mjs'), GIT_PROBE);
  write(path.join(root, 'spec-probes/gitdemo/meta.json'), JSON.stringify({ taskId: 'gitdemo', taskFile: 'scenarios/x/gitdemo.json', runtime: 'node', probe: 'probe.mjs', shared: [] }));
  return root;
}

test('an answer dir with PLAY.json is played on the fixture repository, so a probe reads real git history', { timeout: 60000 }, () => {
  const root = gitBench();
  const c = sp.checkProbes(only(root), root);
  assert.deepEqual(c.rows.map((r) => [r.set, r.passed, r.total]), [['solution', 3, 3], ['lazy', 0, 3]]);
  assert.deepEqual(c.problems, []);
});

test('the gate fails a probe that an independent correct answer fails, and a wrong answer that passes everything', () => {
  let root = bench({ alt: '3' });
  assert.match(sp.checkProbes(only(root), root).problems.join('\n'), /^alt: must pass every probe, fails A/m);
  root = bench({ lazy: '2' });
  assert.match(sp.checkProbes(only(root), root).problems.join('\n'), /lazy: a wrong answer passes every probe/);
});

test('a reference gap excuses the solution only, never the alt answer', () => {
  let root = bench({ meta: { referenceGaps: [{ id: 'A', spec: 's', reference: 'r' }] } });
  fs.writeFileSync(path.join(root, 'scenarios/x/solutions/demo/a.txt'), '9\n');
  let c = sp.checkProbes(only(root), root);
  assert.deepEqual(c.problems, []);
  assert.deepEqual(c.rows[0].excused, ['A']);
  root = bench({ alt: '9', meta: { referenceGaps: [{ id: 'A', spec: 's', reference: 'r' }] } });
  c = sp.checkProbes(only(root), root);
  assert.match(c.problems.join('\n'), /^alt: must pass/m);
});

test('the gate lists each probe with its rule and the set\'s reference gaps, for the signer to read', () => {
  const root = bench({ meta: { referenceGaps: [{ id: 'A', spec: 's', reference: 'r' }] } });
  const c = sp.checkProbes(only(root), root);
  assert.deepEqual(c.probes, [{ id: 'A', rule: 'a is 2' }, { id: 'B', rule: 'b kept' }]);
  assert.deepEqual(c.referenceGaps, [{ id: 'A', spec: 's', reference: 'r' }]);
});

test('a set with no wrong answer is flagged as unable to show it tells one apart', () => {
  const root = bench();
  fs.rmSync(path.join(root, 'scenarios/x/answers'), { recursive: true });
  assert.match(sp.checkProbes(only(root), root).warnings.join(''), /no lazy or shallow answer/);
});

test('the gate never writes into the fixture, the solution or the answers', () => {
  const root = bench();
  const snap = () => fs.readdirSync(path.join(root, 'scenarios/x'), { recursive: true }).sort().join('\n');
  const before = snap();
  sp.checkProbes(only(root), root);
  assert.equal(snap(), before);
});

test('the hash ignores the signature fields, moves with any probe file or shared helper, and signing records it', () => {
  const root = bench({ meta: { shared: ['lib.mjs'] } });
  write(path.join(root, 'spec-probes/lib.mjs'), 'export const x = 1;\n');
  const h0 = sp.probeHash(only(root), root);
  assert.throws(() => sp.signProbe('demo', undefined, root), /--by NAME/);
  const m = sp.signProbe('demo', 'owner', root, { now: new Date('2026-12-01T10:00:00Z') });
  assert.equal(m.signedAt, '2026-12-01');
  assert.equal(sp.probeHash(only(root), root), h0, 'signing does not move the hash');
  assert.equal(sp.isSigned(only(root), root), true);
  assert.deepEqual(sp.lockEntries(root), { demo: { sha256: h0, signedBy: 'owner' } });
  write(path.join(root, 'spec-probes/lib.mjs'), 'export const x = 2;\n');
  assert.notEqual(sp.probeHash(only(root), root), h0);
  assert.equal(sp.isSigned(only(root), root), false, 'an edit after signing unsigns the set');
  assert.deepEqual(sp.lockEntries(root).demo.signedBy, null);
});

test('signing refuses a set that fails its gate', () => {
  const root = bench({ alt: '3' });
  assert.throws(() => sp.signProbe('demo', 'owner', root), /gate fails/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'spec-probes/demo/meta.json'), 'utf8')).signedBy, null);
});

test('probeRuns runs each workspace on a scratch copy and leaves the run folder byte for byte as it was', () => {
  const root = bench();
  const runs = tmp();
  for (const [arm, a] of [['vanilla', '2'], ['konductor-adaptive', '1']]) {
    write(path.join(runs, `r1/${arm}/demo/1/result.json`), JSON.stringify({ armId: arm, taskId: 'demo', replicate: 1, status: 'success' }));
    write(path.join(runs, `r1/${arm}/demo/1/workspace/a.txt`), `${a}\n`);
    write(path.join(runs, `r1/${arm}/demo/1/workspace/b.txt`), 'keep\n');
  }
  const snap = () => fs.readdirSync(runs, { recursive: true }).sort().map((f) => {
    const p = path.join(runs, f);
    return fs.statSync(p).isFile() ? `${f}:${fs.readFileSync(p, 'utf8')}` : f;
  }).join('\n');
  const before = snap();
  const rows = sp.probeRuns(runs, { root });
  assert.equal(snap(), before);
  const by = Object.fromEntries(rows.map((r) => [r.armId, [r.passed, r.total, r.failed, r.signed]]));
  assert.deepEqual(by, { vanilla: [2, 2, [], false], 'konductor-adaptive': [1, 2, ['A'], false] });
});

test('content-lock and PREREG record the probe hashes: new, changed and gone sets are named', () => {
  assert.deepEqual(compareProbes({ a: { sha256: '1', signedBy: null } }, {}), [{ id: 'a', problem: 'new' }]);
  assert.deepEqual(compareProbes({ a: { sha256: '2', signedBy: null } }, { a: { sha256: '1', signedBy: null } }), [{ id: 'a', problem: 'changed' }]);
  assert.deepEqual(compareProbes({ a: { sha256: '1', signedBy: 'x' } }, { a: { sha256: '1', signedBy: null } }), [{ id: 'a', problem: 'changed' }]);
  assert.deepEqual(compareProbes({}, { a: { sha256: '1', signedBy: null } }), [{ id: 'a', problem: 'gone' }]);
  assert.deepEqual(probeSection(['z', 'demo', 'other'], { demo: { sha256: 'h', signedBy: null }, z: { sha256: 'k', signedBy: 'o' } }),
    [{ id: 'demo', sha256: 'h', signedBy: null }, { id: 'z', sha256: 'k', signedBy: 'o' }]);
  assert.deepEqual(probeSection(['x'], {}), []);
});

test('the real probe sets each name a task file that holds their task', () => {
  for (const p of sp.listProbes()) {
    const t = sp.taskOf(p);
    assert.equal(t.task.id, p.id);
    assert.ok(fs.existsSync(t.fixtureDir), `${p.id}: no fixture`);
    assert.ok(fs.existsSync(t.solutionDir), `${p.id}: no solution`);
    assert.ok(['node', 'python3'].includes(p.meta.runtime));
  }
});

test('D-333: every probe set of the repo has a wrong answer that its gate fails (no "no lazy or shallow" warning)', { timeout: 120000 }, () => {
  const bare = sp.listProbes().filter((p) => sp.checkProbes(p).warnings.some((w) => /no lazy or shallow answer/.test(w))).map((p) => p.id);
  assert.deepEqual(bare, []);
});
