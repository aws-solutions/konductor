// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-446 piece (12-18): the version pin of an outside agent on the plant. A release pins an outside agent by its manifest
// name under versions.outside: {version, manifestSha256}. The suite counts only when the agent reports the pinned version
// and its manifest has the pinned SHA-256; the pinned version from another manifest is refused, not run as a control;
// any other version, or no pin, is a control that never counts.

const test = require('node:test');
const assert = require('node:assert/strict');
const { outsideSuiteOf, ReleaseRefused } = require('../lib/plant/intake.js');

const SHA = 'a'.repeat(64);
const release = { versions: { outside: { 'acp-agent': { version: '2.3.0', manifestSha256: SHA } } } };
const record = { plugin: 'acp-agent', sha256: SHA };

test('the pinned version and manifest count', () => {
  assert.deepEqual(outsideSuiteOf(release, record, '2.3.0'), { control: false, notCounted: [] });
});

test('another version, no version line, or no pin for the agent is a control', () => {
  assert.deepEqual(outsideSuiteOf(release, record, '2.4.0'), { control: true, notCounted: [] });
  assert.deepEqual(outsideSuiteOf(release, record, null), { control: true, notCounted: [] });
  assert.deepEqual(outsideSuiteOf({ versions: {} }, record, '2.3.0'), { control: true, notCounted: [] });
  assert.deepEqual(outsideSuiteOf(release, { ...record, plugin: 'other' }, '2.3.0'), { control: true, notCounted: [] });
});

test('the pinned version with another manifest is refused, naming both hashes', () => {
  assert.throws(() => outsideSuiteOf(release, { ...record, sha256: 'b'.repeat(64) }, '2.3.0'), (e) => e instanceof ReleaseRefused && /acp-agent 2\.3\.0.*b{64}.*a{64}/.test(e.message));
});
