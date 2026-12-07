// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/ops/check-helper-reach.js with a stub helper: counts bytes, never shows them; reachable only when the sandbox lets the helper run and speak.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { helperReach } = require('../../ops/check-helper-reach.js');
const { probeUnshare } = require('../lib/isolate.js');
const { mkScratch } = require('./scratch.js');

const probe = probeUnshare();
const skip = probe.ok ? false : `unshare namespace unavailable: ${probe.reason}`;

function stub(body) {
  const dir = mkScratch('helper-reach-stub-');
  const f = path.join(dir, 'helper');
  fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return { dir, f };
}

test('a stub helper that prints a fake key set is reachable, and only its size is reported', { skip }, () => {
  const { dir, f } = stub('echo FAKE-KEYS-NOT-REAL');
  try {
    const r = helperReach(f);
    assert.equal(r.reachable, true);
    assert.equal(r.bytes, 'FAKE-KEYS-NOT-REAL\n'.length);
    assert.equal(JSON.stringify(r).includes('FAKE'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a stub helper that fails or prints nothing is not reachable', { skip }, () => {
  const { dir, f } = stub('exit 3');
  try { assert.equal(helperReach(f).reachable, false); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
