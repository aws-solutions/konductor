// SPDX-License-Identifier: Apache-2.0
'use strict';

// The fake plant Kiro CLI (fake-plant-kiro.js) leaves probe files (started.json, held.json) that tests read while the agent may
// still be writing: plant-lifecycle.test.js `heldCells` read held.json half written ("Unexpected end of JSON input", CI run on
// 08817affa, DEBT D-450). A probe file must therefore appear whole: written to a temp name, then renamed onto its name.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { makeFakePlantKiro } = require('./fake-plant-kiro.js');

// Logs every writeFileSync target and every renameSync pair of the process it is preloaded into, to the file PROBE_LOG names.
const PRELOAD = `
const fs = require('fs');
const log = process.env.PROBE_LOG;
const { writeFileSync, renameSync, openSync, writeSync, closeSync } = fs;
// openSync and writeSync (not appendFileSync, which calls writeFileSync again and would recurse).
const note = (text) => { const fd = openSync(log, 'a'); writeSync(fd, text); closeSync(fd); };
fs.writeFileSync = function (p, ...rest) { note('W ' + p + '\\n'); return writeFileSync.call(this, p, ...rest); };
fs.renameSync = function (from, to) { note('R ' + from + ' ' + to + '\\n'); return renameSync.call(this, from, to); };
`;

test('the fake plant Kiro CLI writes started.json whole: to a temp name first, then a rename onto started.json', () => {
  const dir = mkScratch('fake-plant-probe-');
  const bin = makeFakePlantKiro(path.join(dir, 'bin'), { dir, calls: [] });
  const preload = path.join(dir, 'preload.js');
  const log = path.join(dir, 'fs.log');
  fs.writeFileSync(preload, PRELOAD);
  fs.writeFileSync(log, '');
  // With no arguments the fake writes its first probe file, then stops at once because there is no plant agent file to read.
  spawnSync(bin, [], { encoding: 'utf8', timeout: 10000, env: { ...process.env, NODE_OPTIONS: `--require ${preload}`, PROBE_LOG: log } });
  const lines = fs.readFileSync(log, 'utf8').trimEnd().split('\n');
  const target = path.join(dir, 'started.json');
  assert.ok(!lines.includes(`W ${target}`), 'started.json is written in place, so a reader can see it empty');
  const renamed = lines.filter((l) => l.startsWith('R ') && l.endsWith(` ${target}`));
  assert.equal(renamed.length, 1, lines.join('\n'));
  const from = renamed[0].split(' ')[1];
  assert.notEqual(from, target);
  assert.ok(lines.includes(`W ${from}`), 'the temp file is written before the rename');
  assert.equal(typeof JSON.parse(fs.readFileSync(target, 'utf8')).pid, 'number');
});
