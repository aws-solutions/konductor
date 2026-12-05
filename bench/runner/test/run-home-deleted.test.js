// SPDX-License-Identifier: Apache-2.0
'use strict';

// An agent command that removes its own run HOME (pr427-more r5, 2026-12-05: `cd $(ls /tmp/tmp.* | head -1)` found
// nothing, so `cd` went to HOME, and a later `rm -rf $OLDPWD` removed it) stops the CLI with "agent not found". The run
// must say so: flagged runHomeDeleted, the missing paths listed, and infraError set, so it is a gap and not judged.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, makeBench } = require('./helpers.js');
const { makeFakeKiro } = require('./fake-kiro.js');
const { executeRun } = require('../lib/run-one.js');
const { loadTasks } = require('../lib/tasks.js');
const { notJudgedReason } = require('../../judge/run.js');

const ARM = { id: 'vanilla', label: 'vanilla', ref: null, commitSha: null, harness: 'none', agent: null, vanilla: true };

/** Runs t1 once with a stand-in kiro-cli; `before` is shell run ahead of it (with HOME set to the run home). */
async function runWith(root, before) {
  const bench = makeBench(path.join(root, 'bench'));
  const bin = path.join(root, 'bin');
  const probe = path.join(root, 'probe');
  fs.mkdirSync(probe);
  const real = makeFakeKiro(bin, { dir: probe });
  fs.renameSync(real, path.join(bin, 'kiro-real'));
  fs.writeFileSync(real, `#!/bin/sh\n${before}\nexec "$(dirname "$0")/kiro-real" "$@"\n`, { mode: 0o755 });
  const authDb = path.join(root, 'data.sqlite3');
  fs.writeFileSync(authDb, 'fake-auth');
  const scratchDir = path.join(root, 'scratch'); const watch = path.join(root, 'watch');
  fs.mkdirSync(scratchDir); fs.mkdirSync(watch);
  const outDir = path.join(root, 'out', 't1');
  const ctx = {
    config: { model: 'claude-sonnet-5.5', effort: 'high', agentEngine: 'v2' }, scratchDir, authDb, envKeep: [], envInfo: { kiroCliVersion: 'fake', modelListSnapshotPath: null },
    isolation: { mode: 'none' }, tripwire: { roots: [{ dir: watch, depth: 2 }], extraExcludes: [], absExclude: [scratchDir, outDir] },
  };
  const prevPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${prevPath}`;
  try {
    const r = await executeRun({ arm: ARM, task: loadTasks(bench).get('t1'), replicate: 1, ctx, prepared: null, outDir, inFlightAtStart: 0 });
    return { r, saved: JSON.parse(fs.readFileSync(path.join(outDir, 'result.json'), 'utf8')), outDir };
  } finally {
    process.env.PATH = prevPath;
  }
}

test('a run whose agent removes its own HOME is flagged runHomeDeleted, carries infraError and is not judged', async () => {
  const root = tmp();
  try {
    const { r, saved, outDir } = await runWith(root, 'cd "$HOME" && cd / && rm -rf "$OLDPWD"');
    assert.ok(r.flags.includes('runHomeDeleted'), r.flags.join(','));
    assert.deepEqual(saved.lostHomePaths, ['.']);
    assert.match(saved.infraError, /run HOME was removed during the run/);
    assert.equal(notJudgedReason({ result: saved, dir: outDir }), 'infraError');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a run that keeps its HOME is not flagged', async () => {
  const root = tmp();
  try {
    const { r, saved } = await runWith(root, 'true');
    assert.ok(!r.flags.includes('runHomeDeleted'));
    assert.equal(saved.lostHomePaths, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
