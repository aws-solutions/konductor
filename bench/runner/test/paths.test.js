// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/runner/lib/paths.js: the one place that knows where the harness and the task pack sit (B-035, B-036 step 1).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { layout, inCheckout, mapRecordedPath, mapRecordedSettings, applyPackFlag, usePackRoot, CORPUS_DIRS, BENCH_DIR, CONTENT_HASH_SCHEMA } = require('../lib/paths.js');
const { hashTree, hashTrees } = require('../lib/runconfig.js');

const scratch = () => mkScratch('paths-');
const put = (file, text = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

test('layout: with no pack root, every corpus folder sits in the bench directory (the legacy layout)', () => {
  const l = layout('/b');
  assert.equal(l.packRoot, '/b');
  assert.equal(l.tasks, '/b/tasks');
  assert.equal(l.fixtures, '/b/fixtures');
  assert.equal(l.suites, '/b/suites');
  assert.equal(l.scenarios, '/b/scenarios');
  assert.equal(l.lockFile, '/b/scenarios/content-lock.json');
  assert.equal(l.hiddenTasks, '/b/tasks/hidden');
  assert.equal(l.real, '/b/real');
  assert.equal(l.hiddenLib, '/b/scenarios/lib/hidden');
  assert.equal(l.dir('rootcause'), '/b/rootcause');
  assert.equal(l.suiteFile('pack'), '/b/suites/pack.json');
});

test('layout: with a pack root the corpus moves there and real/ stays in the bench directory', () => {
  const l = layout('/b', '/b/packs/konductor');
  assert.equal(l.tasks, '/b/packs/konductor/tasks');
  assert.equal(l.suiteFile('pack'), '/b/packs/konductor/suites/pack.json');
  assert.equal(l.lockFile, '/b/packs/konductor/scenarios/content-lock.json');
  assert.equal(l.real, '/b/real');
  assert.equal(l.realData, '/b/packs/konductor/real');
  assert.deepEqual(l.hashParts, [['/b/packs/konductor', 'tasks'], ['/b/packs/konductor', 'fixtures'], ['/b/packs/konductor', 'suites'], ['/b/packs/konductor', 'real']]);
  assert.throws(() => l.dir('runner'), /not a corpus folder/);
  assert.equal(l.dir('real'), '/b/packs/konductor/real');
});

test('the run config records which parts the contentHash covers (schema 2: real data only, no real tools)', () => {
  assert.equal(CONTENT_HASH_SCHEMA, 2);
  assert.match(fs.readFileSync(path.join(BENCH_DIR, 'runner', 'lib', 'run-cmd.js'), 'utf8'), /contentHashSchema: CONTENT_HASH_SCHEMA/);
});

test('layout: in the legacy layout the real data sits in real/ with the tools', () => {
  assert.equal(layout('/b').realData, '/b/real');
});

test('layout.mask: with a pack the real data folder is hidden as well as the real tools', () => {
  const m = layout('/b', '/b/packs/konductor').mask();
  assert.ok(m.includes('/b/real') && m.includes('/b/packs/konductor/real'));
});

test('layout.mask: fixtures, real, the task answer folders, the hidden helpers and each extra dir', () => {
  const l = layout('/b');
  assert.deepEqual(l.mask(['/x']), ['/b/fixtures', '/b/real', '/b/tasks/hidden', '/b/tasks/partials', '/b/tasks/solutions', '/b/tasks/stubs', '/b/scenarios/lib/hidden', '/x']);
});

test('hashTrees over (root, dir) pairs equals hashTree over one root, and does not depend on where the pack sits', () => {
  const a = scratch();
  const b = scratch();
  try {
    for (const [root, tasksAt] of [[a, a], [b, path.join(b, 'packs', 'p')]]) {
      put(path.join(tasksAt, 'tasks', 't.json'), '{"id":"t"}');
      put(path.join(tasksAt, 'fixtures', 'f', 'a.txt'), 'one');
      put(path.join(tasksAt, 'suites', 's.json'), '{}');
      put(path.join(root, 'real', 'manifest.json'), '[]');
    }
    put(path.join(b, 'packs', 'p', 'real', 'manifest.json'), '[]');
    put(path.join(b, 'real', 'discover.js'), 'tool code that is not hashed');
    const legacy = hashTree(a, ['tasks', 'fixtures', 'suites', 'real']);
    assert.equal(hashTrees(layout(a).hashParts), legacy);
    assert.equal(hashTrees(layout(b, path.join(b, 'packs', 'p')).hashParts), legacy, 'the run contentHash survives a move of the corpus, and the real tools are not in it');
  } finally { fs.rmSync(a, { recursive: true, force: true }); fs.rmSync(b, { recursive: true, force: true }); }
});

test('mapRecordedPath: keeps a path that exists; maps a missing recorded bench path to the live pack; warns once', () => {
  const bench = scratch();
  try {
    put(path.join(bench, 'scenarios', 't1', 'x.json'));
    const warned = [];
    const warn = (m) => warned.push(m);
    const kept = path.join(bench, 'scenarios', 't1');
    assert.equal(mapRecordedPath(kept, bench, { warn }), kept);
    assert.deepEqual(warned, []);
    assert.equal(mapRecordedPath('/gone/worktrees/pilot/bench/scenarios/t1', bench, { warn }), kept);
    assert.equal(mapRecordedPath('/gone/worktrees/pilot/bench/scenarios/t1', bench, { warn }), kept);
    assert.equal(warned.length, 1, 'the same mapping is logged once');
    assert.match(warned[0], /\/gone\/worktrees\/pilot\/bench\/scenarios\/t1/);
    put(path.join(bench, 'packs', 'konductor', 'complex', 'c.json'));
    assert.equal(mapRecordedPath('/gone/bench/complex', bench, { warn }), path.join(bench, 'packs', 'konductor', 'complex'), 'the default pack wins over the legacy folder');
    assert.equal(mapRecordedPath('/gone/elsewhere/tasks', bench, { warn }), '/gone/elsewhere/tasks', 'a path with no bench segment is left alone');
    assert.equal(mapRecordedPath('/gone/bench/nothing-here', bench, { warn }), '/gone/bench/nothing-here', 'no live twin: unchanged');
  } finally { fs.rmSync(bench, { recursive: true, force: true }); }
});

test('inCheckout: a corpus path of another checkout, in the pack when it has one and in the old folder when it is from before the move', () => {
  const repo = scratch();
  try {
    put(path.join(repo, 'bench', 'e2e', 'a.json'));
    assert.equal(inCheckout(repo, 'e2e'), path.join(repo, 'bench', 'e2e'), 'a checkout from before the move');
    put(path.join(repo, 'bench', 'packs', 'konductor', 'e2e', 'a.json'));
    assert.equal(inCheckout(repo, 'e2e'), path.join(repo, 'bench', 'packs', 'konductor', 'e2e'), 'the pack wins');
    assert.equal(inCheckout(repo, 'complex'), path.join(repo, 'bench', 'packs', 'konductor', 'complex'), 'neither exists: the pack path, for the error message');
    assert.equal(inCheckout(repo, 'scenarios/t1', 'x.json'), path.join(repo, 'bench', 'packs', 'konductor', 'scenarios', 't1', 'x.json'));
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});

test('mapRecordedPath: an old corpus folder that only holds moved-script stubs maps to its twin in the pack (D-433)', () => {
  const root = scratch();
  const bench = path.join(root, 'bench');
  try {
    put(path.join(bench, 'e2e', 'report.js'));
    put(path.join(bench, 'packs', 'konductor', 'e2e', 'e2e-coffee-shop.json'));
    const twin = path.join(bench, 'packs', 'konductor', 'e2e');
    assert.equal(mapRecordedPath(path.join(bench, 'e2e'), bench, { warn: () => {} }), twin);
    put(path.join(bench, 'e2e', 'e2e-coffee-shop.json'));
    assert.equal(mapRecordedPath(path.join(bench, 'e2e'), bench, { warn: () => {} }), path.join(bench, 'e2e'), 'a folder with task files is a real one');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('mapRecordedPath: a bench directory that exists is kept even when it holds no task file of its own (it is not a stub folder)', () => {
  const root = scratch();
  const bench = path.join(root, 'bench');
  try {
    put(path.join(bench, 'tasks', 't.json'));
    assert.equal(mapRecordedPath(bench, BENCH_DIR, { warn: () => { throw new Error('must not map'); } }), bench);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('mapRecordedPath: a missing recorded bench directory maps to the live one', () => {
  const warned = [];
  assert.equal(mapRecordedPath('/gone/worktrees/pilot/bench', BENCH_DIR, { warn: (m) => warned.push(m) }), BENCH_DIR);
  assert.equal(warned.length, 1);
  assert.equal(mapRecordedPath(BENCH_DIR, BENCH_DIR), BENCH_DIR);
});

test('mapRecordedSettings: a cap study whose bench dir and extra task dirs are gone reads the live ones, and the saved object is not changed', () => {
  const bench = scratch();
  try {
    put(path.join(bench, 'scenarios', 't1', 'x.json'));
    const saved = { benchDir: '/gone/worktrees/pilot/bench', extraTasks: ['/gone/worktrees/pilot/bench/scenarios/t1', '/elsewhere/mine'], seed: 3 };
    const copy = structuredClone(saved);
    const live = mapRecordedSettings(saved, { warn: () => {}, liveBenchDir: bench });
    assert.equal(live.benchDir, bench);
    assert.deepEqual(live.extraTasks, [path.join(bench, 'scenarios', 't1'), '/elsewhere/mine']);
    assert.equal(live.seed, 3);
    assert.deepEqual(saved, copy);
    assert.deepEqual(mapRecordedSettings({ seed: 1 }, { liveBenchDir: bench }), { seed: 1 }, 'no benchDir and no extraTasks: nothing to map');
  } finally { fs.rmSync(bench, { recursive: true, force: true }); }
});

test('applyPackFlag: --pack DIR points layout() at that pack and is removed from the arguments; pack commands keep it', () => {
  const dir = scratch();
  try {
    assert.deepEqual(applyPackFlag(['run', '--suite', 'lite', '--pack', dir, '--arms', 'x']), ['run', '--suite', 'lite', '--arms', 'x']);
    assert.equal(layout('/b').packRoot, dir);
    assert.equal(layout('/b').tasks, path.join(dir, 'tasks'));
    assert.deepEqual(applyPackFlag(['pack', 'check', '--pack', '/z']), ['pack', 'check', '--pack', '/z']);
    assert.equal(layout('/b').packRoot, dir, 'a pack command does not change the process pack');
    usePackRoot(null);
    assert.equal(layout('/b').packRoot, '/b');
    assert.deepEqual(applyPackFlag(['run']), ['run']);
  } finally { usePackRoot(null); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CORPUS_DIRS names the folders of the konductor pack, and none of the harness folders', () => {
  for (const d of ['tasks', 'fixtures', 'suites', 'scenarios', 'complex', 'e2e', 'spec-probes', 'real']) assert.ok(CORPUS_DIRS.includes(d), d);
  for (const d of ['runner', 'report', 'cap', 'physical']) assert.ok(!CORPUS_DIRS.includes(d), d);
});

// The .js files of the harness (relative to the bench dir): no test folders, no ops, no packs, no paths.js itself.
const SKIP_DIRS = new Set(['test', 'node_modules', 'ops', 'skill-evals', 'baselines', 'packs']);
function harnessJsFiles(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) return SKIP_DIRS.has(e.name) ? [] : harnessJsFiles(dir, r);
    return e.name.endsWith('.js') && r !== 'runner/lib/paths.js' ? [r] : [];
  });
}

// The exact call-site guard: code builds a corpus path only through paths.js. The pattern catches path.join/resolve of a
// bench-dir variable (or __dirname/'..') with a corpus folder name.
test('no harness code joins a corpus folder onto the bench directory by hand', () => {
  const names = CORPUS_DIRS.join('|');
  const re = new RegExp(`(?:path\\.(?:join|resolve)\\(\\s*(?:benchDir|BENCH_DIR|BENCH|bench|BENCH_ROOT|root|__dirname\\s*,\\s*'\\.\\.'(?:\\s*,\\s*'\\.\\.')?)\\s*,\\s*['"](?:${names})['"/]|\\.\\./(?:${names})/)`);
  const files = harnessJsFiles(BENCH_DIR);
  // cap/controls.js writes a scratch --extra-tasks folder of its own under an output root; it is not the pack.
  const ALLOWED = new Set(['cap/controls.js']);
  const hits = files.filter((f) => !ALLOWED.has(f)).flatMap((f) => fs.readFileSync(path.join(BENCH_DIR, f), 'utf8').split('\n').map((line, i) => [`${f}:${i + 1}`, line]).filter(([, line]) => re.test(line) && !/^\s*(\/\/|\*)/.test(line) && !/require\(/.test(line)));
  assert.deepEqual(hits.map(([where, line]) => `${where} ${line.trim().slice(0, 120)}`), []);
});
