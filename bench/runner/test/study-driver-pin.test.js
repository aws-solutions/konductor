// SPDX-License-Identifier: Apache-2.0
'use strict';

// Pins the exact text of the two generated study drivers (refs and probe), so the shared template cannot change them.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const refs = require('../../scripts/refs-study.js');
const probe = require('../../scripts/probe-study.js');

const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');

test('refs driver text is unchanged', () => {
  const t = refs.renderDriver({ base: '/b', repo: '/r' });
  assert.equal(sha(t), '3ec7f605c349b2aded8a397ab07d18e22824d9a1c412258878425b9624db96b9');
});

test('probe driver text is unchanged', () => {
  const t = probe.renderDriver({ base: '/b', repo: '/r' });
  assert.equal(sha(t), 'ab0598a246c72ebf51e29bbced4750e3ccd458638f128360f74984ebb24d6d4b');
});

test('default base shows in each driver', () => {
  assert.match(refs.renderDriver({ repo: '/r' }), /REFS_BASE:-\/var\/tmp\/refs-read\}/);
  assert.match(probe.renderDriver({ repo: '/r' }), /PROBE_BASE:-\/var\/tmp\/constraints-probe\}/);
});
