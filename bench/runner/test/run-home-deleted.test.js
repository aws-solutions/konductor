// SPDX-License-Identifier: Apache-2.0
'use strict';

// An agent command that removes its own run HOME (pr427-more r5, 2026-12-05: `cd $(ls /tmp/tmp.* | head -1)` found
// nothing, so `cd` went to HOME, and a later `rm -rf $OLDPWD` removed it) stops the CLI with "agent not found". The run
// must say so: flagged runHomeDeleted, the missing paths listed, and infraError set, so it is a gap and not judged.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { tmp } = require('./helpers.js');
const { runT1WithShell } = require('./run-t1-with-shell.js');
const { notJudgedReason } = require('../../judge/run.js');

test('a run whose agent removes its own HOME is flagged runHomeDeleted, carries infraError and is not judged', async () => {
  const root = tmp();
  try {
    const { r, saved, outDir } = await runT1WithShell(root, 'cd "$HOME" && cd / && rm -rf "$OLDPWD"');
    assert.ok(r.flags.includes('runHomeDeleted'), r.flags.join(','));
    assert.deepEqual(saved.lostHomePaths, ['.']);
    assert.match(saved.infraError, /run HOME was removed during the run/);
    assert.doesNotMatch(saved.error ?? '', /schema:/);
    assert.equal(notJudgedReason({ result: saved, dir: outDir }), 'infraError');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a run that keeps its HOME is not flagged', async () => {
  const root = tmp();
  try {
    const { r, saved } = await runT1WithShell(root, 'true');
    assert.ok(!r.flags.includes('runHomeDeleted'));
    assert.equal(saved.lostHomePaths, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
