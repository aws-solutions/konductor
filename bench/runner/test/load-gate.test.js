// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { waitForLoad, waitForLoadFromEnv } = require('../lib/load-gate.js');

test('waitForLoad: no wait under the limit; a wait while the load is at or over it, with one pause line at its start and one at its end', async () => {
  const loads = [5.2, 4.0, 3.1];
  const slept = [];
  const lines = [];
  await waitForLoad({ max: 4, readLoad: () => loads.shift(), sleep: async (ms) => { slept.push(ms); }, stepMs: 7, log: (l) => lines.push(l) });
  assert.deepEqual(slept, [7, 7]);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^judge call paused: load 5\.2 is 4 or more$/);
  assert.match(lines[1], /^judge call resumed: load 3\.1 after 2 checks$/);
  const quiet = [];
  await waitForLoad({ max: 4, readLoad: () => 1.5, sleep: async () => { throw new Error('no sleep'); }, log: (l) => quiet.push(l) });
  assert.deepEqual(quiet, []);
});

test('waitForLoadFromEnv: off without JUDGE_LOAD_MAX; with it, reads the load file and appends time-stamped pause lines to JUDGE_PAUSE_LOG', async () => {
  const d = mkScratch('lgate-');
  const loadFile = path.join(d, 'loadavg');
  const log = path.join(d, 'pause.log');
  fs.writeFileSync(loadFile, '0.50 0.4 0.3 1/2 3');
  await waitForLoadFromEnv({ env: {} });
  let n = 0;
  const sleep = async () => { n++; fs.writeFileSync(loadFile, '1.00 0.4 0.3 1/2 3'); };
  fs.writeFileSync(loadFile, '6.00 0.4 0.3 1/2 3');
  await waitForLoadFromEnv({ env: { JUDGE_LOAD_MAX: '4', JUDGE_PAUSE_LOG: log, JUDGE_LOADAVG_FILE: loadFile }, sleep });
  assert.equal(n, 1);
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^\[\d{4}-\d\d-\d\dT\d\d:\d\d\] judge call paused: load 6 is 4 or more$/);
  assert.match(lines[1], /judge call resumed: load 1 after 1 checks$/);
  await assert.rejects(waitForLoadFromEnv({ env: { JUDGE_LOAD_MAX: 'x' } }), /JUDGE_LOAD_MAX must be a number/);
});
