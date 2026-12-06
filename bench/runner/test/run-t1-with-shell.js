// SPDX-License-Identifier: Apache-2.0
'use strict';

// Runs task t1 once through executeRun with a stand-in kiro-cli that first runs a line of shell, for tests of what an agent
// command can do to its own run (remove its HOME, kill its engine) and how the run records it.

const fs = require('node:fs');
const path = require('node:path');
const { makeBench } = require('./helpers.js');
const { makeFakeKiro } = require('./fake-kiro.js');
const { executeRun } = require('../lib/run-one.js');
const { loadTasks } = require('../lib/tasks.js');

const ARM = { id: 'vanilla', label: 'vanilla', ref: null, commitSha: null, harness: 'none', agent: null, vanilla: true };

/**
 * Runs t1 under `root` (a fresh temp dir the caller removes). `before` is shell run ahead of the fake kiro-cli, with HOME set
 * to the run home; it can end the turn itself (`exit 1`) after printing a stream. Returns the result object, the saved
 * result.json and the run's out dir.
 */
async function runT1WithShell(root, before) {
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

module.exports = { runT1WithShell };
