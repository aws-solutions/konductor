// SPDX-License-Identifier: Apache-2.0
'use strict';

// The SO-101 model pre-fetch on the runner side (DEBT D-431): prefetchSrModel runs sim.arm_sr_fetch with the runner's own
// environment, then every gateway gets the same pinned cache (ROBOT_DESCRIPTIONS_CACHE) so it never fetches from its empty
// environment. A fake Python stands in for the real one, so this needs no network and no strands-robots.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { prefetchSrModel, srModelFor, CACHE_ENV } = require('../lib/plant/sr-model.js');
const { gatewayCommand } = require('../lib/plant/gateway-proc.js');

/** A fake Python: a shell script that prints `stdout`, `stderr` and exits with `code`, whatever it is asked to run. */
function fakePython(dir, { stdout = '', stderr = '', code = 0 }) {
  const file = path.join(dir, 'python');
  fs.writeFileSync(file, `#!/bin/sh\nprintf '%s' '${stdout}'\nprintf '%s' '${stderr}' >&2\nexit ${code}\n`, { mode: 0o755 });
  return file;
}

test('a prefetch that worked sets the pinned cache for every gateway the runner starts after it', () => {
  const dir = mkScratch('sr-model-');
  const env = {};
  const python = fakePython(dir, { stdout: JSON.stringify({ cache: '/c/rd', model: '/c/rd/so101.xml' }) });
  assert.deepEqual(prefetchSrModel(python, { env }), { cache: '/c/rd', model: '/c/rd/so101.xml' });
  assert.equal(env[CACHE_ENV], '/c/rd');
});

test('an offline prefetch throws the fetcher\'s own reason, and sets nothing', () => {
  const dir = mkScratch('sr-model-off-');
  const env = {};
  const python = fakePython(dir, { stderr: 'arm_sr_fetch: the SO-101 model files are not in /c/rd and could not be fetched (offline?)', code: 3 });
  assert.throws(() => prefetchSrModel(python, { env }), /SO-101 model files are not in \/c\/rd and could not be fetched \(offline\?\)/);
  assert.equal(env[CACHE_ENV], undefined);
  assert.throws(() => prefetchSrModel(path.join(dir, 'missing'), { env }), /could not run/);
});

test('only the SO-101 body is prefetched', () => {
  const calls = [];
  const fake = (python) => { calls.push(python); return { cache: '/c', model: '/m' }; };
  assert.equal(srModelFor(null, 'py', fake), null);
  assert.equal(srModelFor('default', 'py', fake), null);
  assert.deepEqual(srModelFor('so101', 'py', fake), { cache: '/c', model: '/m' });
  assert.deepEqual(calls, ['py']);
});

test('the gateway gets the pinned cache when it is set, and no such variable otherwise', () => {
  const before = process.env[CACHE_ENV];
  try {
    delete process.env[CACHE_ENV];
    assert.equal(CACHE_ENV in gatewayCommand('python3').env, false);
    process.env[CACHE_ENV] = '/c/rd';
    assert.equal(gatewayCommand('python3').env[CACHE_ENV], '/c/rd');
  } finally {
    if (before === undefined) delete process.env[CACHE_ENV]; else process.env[CACHE_ENV] = before;
  }
});
