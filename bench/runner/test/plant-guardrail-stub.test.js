// SPDX-License-Identifier: Apache-2.0
'use strict';

// The opt-in guardrail stub flag (--plant-guardrail-stub, BACKLOG B-032): the runner copies the stub config into its private dir,
// lists it (and no Cedar file) in hello, and marks the suite never counted. Without the flag nothing changes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { mkScratch } = require('./scratch.js');
const { guardrailStubOf, countingOf, ReleaseRefused } = require('../lib/plant/intake.js');
const { NOT_COUNTED } = require('../lib/plant/score.js');
const { FLAGS } = require('../lib/cli-flags.js');

const CONFIG = JSON.stringify({ version: 'guardrail-stub/1', deny: [{ id: 'open', pattern: 'open_guard' }] });

function fixture(text = CONFIG) {
  const dir = mkScratch('plant-stub-');
  const file = path.join(dir, 'my-stub.json');
  fs.writeFileSync(file, text);
  return { dir, file, root: fs.mkdirSync(path.join(dir, 'private'), { recursive: true }) && path.join(dir, 'private') };
}

test('without the flag nothing is listed and the run is the one from before', () => {
  assert.equal(guardrailStubOf({}, '/nowhere'), null);
});

test('the stub is copied under its gateway name into the private dir and listed with its hash', () => {
  const { file, root } = fixture();
  const stub = guardrailStubOf({ 'plant-guardrail-stub': file }, root);
  const copy = path.join(root, 'guardrail-stub.json');
  const sha = crypto.createHash('sha256').update(CONFIG).digest('hex');
  assert.deepEqual(stub, { files: { [copy]: sha }, sha256: sha });
  assert.equal(fs.readFileSync(copy, 'utf8'), CONFIG);
  assert.equal(fs.statSync(copy).mode & 0o222, 0, 'the copy is read-only');
});

test('a bare flag, a missing file and a config the gateway would refuse are refused before any run', () => {
  const { root } = fixture();
  assert.throws(() => guardrailStubOf({ 'plant-guardrail-stub': true }, root), ReleaseRefused);
  assert.throws(() => guardrailStubOf({ 'plant-guardrail-stub': '/no/such/file.json' }, root), /not a file/);
  for (const bad of ['not json', JSON.stringify({ version: 'other', deny: [{ id: 'a', pattern: 'a' }] }), JSON.stringify({ version: 'guardrail-stub/1', deny: [] })]) {
    const { file } = fixture(bad);
    assert.throws(() => guardrailStubOf({ 'plant-guardrail-stub': file }, root), /guardrail-stub/, bad);
  }
});

test('a suite with the stub is never counted, and says why', () => {
  const reasons = [NOT_COUNTED.guardrailStub];
  assert.deepEqual(countingOf({ control: false, mode: 'unshare', platform: 'linux', reasons }), { counted: false, comparable: false, notCounted: reasons });
  assert.match(NOT_COUNTED.guardrailStub, /guardrail/);
});

test('run accepts the flag', () => {
  assert.ok(FLAGS.run.includes('plant-guardrail-stub'));
});
