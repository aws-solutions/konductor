// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/runner/lib/pack.js: the task pack manifest (bench-pack.json), its hash, the version bump rule and pack resolution.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const pack = require('../lib/pack.js');
const { layout } = require('../lib/paths.js');
const { mkScratch } = require('./scratch.js');
const { danglingLink } = require('./helpers.js');

const scratch = () => mkScratch('pack-');
const put = (file, text = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const lock = (tasks) => JSON.stringify({ tasks });

function toyPack(root, tasks = { a: { version: 1, sha256: 'x' } }) {
  put(path.join(root, 'tasks', 'a.json'), '{"id":"a"}');
  put(path.join(root, 'fixtures', 'f', 'one.txt'), 'one');
  put(path.join(root, 'suites', 's.json'), '{}');
  put(path.join(root, 'scenarios', 'content-lock.json'), lock(tasks));
  return root;
}
const write = (root, version) => pack.writePack(root, { name: 'toy', version, include: ['tasks', 'fixtures', 'suites', 'scenarios'], contentLock: 'scenarios/content-lock.json' });

test('packSha256: depends on the bytes and names of the included folders, not on the manifest or on other folders', () => {
  const root = toyPack(scratch());
  try {
    const a = pack.packSha256(root, ['tasks', 'fixtures']);
    put(path.join(root, 'bench-pack.json'), '{}');
    put(path.join(root, 'outside', 'z.txt'));
    assert.equal(pack.packSha256(root, ['tasks', 'fixtures']), a);
    put(path.join(root, 'fixtures', 'f', 'one.txt'), 'two');
    assert.notEqual(pack.packSha256(root, ['tasks', 'fixtures']), a);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('writePack then checkPack: a fresh manifest passes; an edited task file fails with the pack write hint; a bad schema fails', () => {
  const root = toyPack(scratch());
  try {
    const m = write(root, '1.0.0');
    assert.equal(m.name, 'toy');
    assert.deepEqual(m.taskVersions, { a: 1 });
    assert.deepEqual(pack.checkPack(root), []);
    put(path.join(root, 'tasks', 'a.json'), '{"id":"a","x":1}');
    assert.match(pack.checkPack(root).join('\n'), /packSha256 .* differs from the folders.*pack write/);
    const bad = JSON.parse(fs.readFileSync(path.join(root, 'bench-pack.json'), 'utf8'));
    bad.version = 'one';
    put(path.join(root, 'bench-pack.json'), JSON.stringify(bad));
    assert.match(pack.checkPack(root).join('\n'), /version/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('writePack: a moved hash needs a higher version, and the kind of change sets how high', () => {
  const root = toyPack(scratch());
  try {
    write(root, '1.0.0');
    assert.deepEqual(write(root, '1.0.0').version, '1.0.0', 'nothing moved: the same version is fine');
    put(path.join(root, 'suites', 's.json'), '{"x":1}');
    assert.throws(() => write(root, '1.0.0'), /moved but the version did not/);
    assert.equal(write(root, '1.0.1').version, '1.0.1', 'bookkeeping or non-task files: a patch bump is enough');
    put(path.join(root, 'scenarios', 'content-lock.json'), lock({ a: { version: 2, sha256: 'y' } }));
    assert.throws(() => write(root, '1.0.2'), /needs a minor bump/);
    assert.equal(write(root, '1.1.0').version, '1.1.0', 'a task version bump: minor');
    put(path.join(root, 'scenarios', 'content-lock.json'), lock({ a: { version: 2, sha256: 'y' }, b: { version: 1, sha256: 'z' } }));
    assert.equal(write(root, '1.2.0').version, '1.2.0', 'a task added: minor');
    put(path.join(root, 'scenarios', 'content-lock.json'), lock({ b: { version: 1, sha256: 'z' } }));
    assert.throws(() => write(root, '1.3.0'), /needs a major bump/);
    assert.equal(write(root, '2.0.0').version, '2.0.0', 'a task removed: major');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('bumpKind: major for a removed task or a version that went down, minor for an added or bumped task, else patch', () => {
  assert.equal(pack.bumpKind({ a: 1 }, { a: 1 }), 'patch');
  assert.equal(pack.bumpKind({ a: 1 }, { a: 2 }), 'minor');
  assert.equal(pack.bumpKind({ a: 1 }, { a: 1, b: 1 }), 'minor');
  assert.equal(pack.bumpKind({ a: 1, b: 1 }, { a: 1 }), 'major');
  assert.equal(pack.bumpKind({ a: 2 }, { a: 1 }), 'major');
});

test('resolvePackRoot: --pack, then bench/packs/konductor, then the legacy bench directory', () => {
  const bench = scratch();
  const other = scratch();
  try {
    assert.equal(pack.resolvePackRoot(bench), bench, 'legacy');
    put(path.join(bench, 'packs', 'konductor', 'bench-pack.json'), '{}');
    assert.equal(pack.resolvePackRoot(bench), path.join(bench, 'packs', 'konductor'));
    assert.equal(pack.resolvePackRoot(bench, other), other, '--pack wins');
    assert.throws(() => pack.resolvePackRoot(bench, path.join(other, 'missing')), /--pack directory not found/);
  } finally { fs.rmSync(bench, { recursive: true, force: true }); fs.rmSync(other, { recursive: true, force: true }); }
});

test('packRecord: name, version and hash of a pack with a manifest; nulls for a pack without one', () => {
  const root = toyPack(scratch());
  try {
    assert.deepEqual(pack.packRecord(root), { packName: null, packVersion: null, packSha256: null });
    const m = write(root, '1.0.0');
    assert.deepEqual(pack.packRecord(root), { packName: 'toy', packVersion: '1.0.0', packSha256: m.packSha256 });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// A change to a task, a fixture, a suite or a scenario tool moves the pack hash. Fix: node bench/bench.js pack write --version <next>
// (a patch bump for bookkeeping or tool edits, minor for a new or bumped task, major for a removed one).
const PACK_ROOT = layout().packRoot;
const MANIFEST = pack.readManifest(PACK_ROOT);
const DANGLING = MANIFEST && danglingLink(PACK_ROOT, MANIFEST.include);
const NO_CHECK = (!MANIFEST && 'no bench-pack.json (an outside checkout)') || (DANGLING && `${DANGLING} is a link to a host path missing here, so the folder hash differs`);
test('the konductor pack manifest matches its folders', { skip: NO_CHECK || false }, () => {
  assert.deepEqual(pack.checkPack(layout().packRoot), []);
});
