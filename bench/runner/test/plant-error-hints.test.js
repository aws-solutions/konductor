// SPDX-License-Identifier: Apache-2.0
'use strict';

// The refusals an outside engineer meets first on a plant run (bench-your-own-agent.md): each one says what to pass and where to
// find it, not only what is wrong.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { rig, suiteOf } = require('./plant-run-rig.js');

test('no --plant-release: says the flag is required and where the toy release is', () => {
  const r = rig();
  try {
    assert.throws(() => suiteOf(r, { opts: { 'plant-release': undefined } }), /--plant-release DIR is required.*walkthrough\.sh/s);
  } finally { r.cleanup(); }
});

test('a --plant-release folder that does not exist is named', () => {
  const r = rig();
  try {
    const gone = path.join(r.root, 'nowhere');
    assert.throws(() => suiteOf(r, { opts: { 'plant-release': gone } }), (e) => e.message.includes(`--plant-release ${gone} does not exist`));
  } finally { r.cleanup(); }
});

test('no or a bad --plant-release-sha256 says where the hash is printed', () => {
  const r = rig();
  try {
    assert.throws(() => suiteOf(r, { opts: { 'plant-release-sha256': undefined } }), /--plant-release-sha256 HEX.*manifest SHA-256.*release\.txt/s);
    assert.throws(() => suiteOf(r, { opts: { 'plant-release-sha256': 'ABC' } }), /64 lowercase hex.*release\.txt/s);
  } finally { r.cleanup(); }
});

test('an unknown task id lists a few known ids, counts the rest, and says where a plant release lists its tasks', () => {
  const { unknownTaskMessage } = require('../lib/run-cmd.js');
  const many = Array.from({ length: 40 }, (_, i) => `task-${i}`);
  const m = unknownTaskMessage('nope', many);
  assert.match(m, /^unknown task "nope" \(known: task-0, task-1/);
  assert.match(m, /and 28 more/);
  assert.ok(!m.includes('task-39'));
  assert.match(m, /"tasks:" line of release\.txt/);
  assert.match(m, /--extra-tasks <release>\/tasks/);
  assert.match(unknownTaskMessage('x', []), /known: none/);
});

// D-448: the refusal comes before the runner makes the folder, so a refused run leaves nothing behind.
test('refuseInside works on a path that does not exist yet: it reads the nearest folder that does and keeps the rest', () => {
  const { refuseInside } = require('../lib/plant/intake.js');
  const r = rig();
  try {
    const later = path.join(r.root, 'not', 'made', 'yet');
    assert.throws(() => refuseInside('the out dir', later, { home: r.root }), /the out dir .* lies inside home/);
    assert.doesNotThrow(() => refuseInside('the out dir', later, { home: path.join(r.root, 'elsewhere') }));
    assert.equal(fs.existsSync(path.join(r.root, 'not')), false);
  } finally { r.cleanup(); }
});

test('a plant run with --out inside home is refused before its folder is made (D-448)', () => {
  const os = require('node:os');
  const { runPaths } = require('../lib/run-cmd.js');
  const out = path.join(os.homedir(), `mate-d448-${process.pid}`);
  assert.equal(fs.existsSync(out), false);
  assert.throws(() => runPaths({ opts: { out }, repo: path.join(__dirname, '..', '..', '..'), arms: [{ id: 'plant-policy', plant: { arm: 'policy' } }], isUsd: true, runtime: 'kiro-cli', log: () => {} }), /the out dir .* lies inside home/);
  assert.equal(fs.existsSync(out), false, 'the refused run left its folder in home');
});

test('an out dir inside home, scratch or the repo says to use a folder such as /var/tmp/<name>', () => {
  const r = rig();
  try {
    const inScratch = path.join(r.scratch, 'out');
    fs.mkdirSync(inScratch);
    assert.throws(() => suiteOf(r, { outDir: inScratch }), /lies inside scratch .*for example \/var\/tmp\/my-run/s);
  } finally { r.cleanup(); }
});
