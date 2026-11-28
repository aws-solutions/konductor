// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { gitDiffFacts } = require('../lib/diff-facts.js');

const git = (cwd, ...args) => assert.equal(spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).status, 0);

test('gitDiffFacts: files and changed lines against the first commit, committed or not, plus new files; null outside git', () => {
  const d = mkScratch('dfx-');
  assert.equal(gitDiffFacts(d), null);
  git(d, 'init', '-q');
  fs.writeFileSync(path.join(d, 'a.js'), 'one\ntwo\nthree\n');
  fs.writeFileSync(path.join(d, 'b.js'), 'x\n');
  git(d, 'add', '.');
  git(d, 'commit', '-q', '-m', 'base');
  assert.deepEqual(gitDiffFacts(d), { files: 0, lines: 0 });
  fs.writeFileSync(path.join(d, 'a.js'), 'one\nTWO\nthree\n');
  assert.deepEqual(gitDiffFacts(d), { files: 1, lines: 2 });
  git(d, 'commit', '-q', '-am', 'edit');
  fs.writeFileSync(path.join(d, 'new.js'), 'p\nq\n');
  assert.deepEqual(gitDiffFacts(d), { files: 2, lines: 4 }, 'a commit still counts; a new file counts its lines');
});
