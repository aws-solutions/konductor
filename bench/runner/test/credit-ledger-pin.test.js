// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-443: the pinned kiro-cli file is hashed once per process, not on every paid call (about 600 calls in run-sheet row 54).

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { assertPinned, PaidCallRefused } = require('../../cap/creditledger.js');

const shaOf = (text) => crypto.createHash('sha256').update(text).digest('hex');

/** Runs `fn` and returns how many times `file` was read whole while it ran. */
function readsOf(file, fn) {
  const real = fs.readFileSync;
  let n = 0;
  fs.readFileSync = (p, ...rest) => { if (p === file) n += 1; return real(p, ...rest); };
  try { fn(); } finally { fs.readFileSync = real; }
  return n;
}

test('assertPinned reads and hashes a pinned file once; a second check of the same file is served from the first', () => {
  const dir = mkScratch('kbench-pin-');
  try {
    const bin = path.join(dir, 'kiro-cli');
    fs.writeFileSync(bin, 'build one');
    assert.equal(readsOf(bin, () => assertPinned(bin, shaOf('build one'))), 1);
    assert.equal(readsOf(bin, () => assertPinned(bin, shaOf('build one'))), 0, 'unchanged path, size and mtime: not hashed again');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('assertPinned hashes again when the file changes, and a wrong build is refused every time', () => {
  const dir = mkScratch('kbench-pin-');
  try {
    const bin = path.join(dir, 'kiro-cli');
    fs.writeFileSync(bin, 'build one');
    assertPinned(bin, shaOf('build one'));
    fs.writeFileSync(bin, 'build two!');
    assert.throws(() => assertPinned(bin, shaOf('build one')), PaidCallRefused, 'a changed file is not trusted from the cache');
    assert.throws(() => assertPinned(bin, shaOf('build one')), PaidCallRefused, 'a refusal is never cached as a pass');
    assert.equal(readsOf(bin, () => assert.throws(() => assertPinned(bin, shaOf('build one')))), 1, 'a refused file is hashed each time');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
