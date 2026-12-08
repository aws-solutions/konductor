// SPDX-License-Identifier: Apache-2.0
'use strict';

// The opt-in arm body flag (--plant-arm-body, BACKLOG B-031): which body hello asks the gateway for, that only arm
// plant tasks may take one, that a run on another body is never counted, and that the result says which body ran.
const test = require('node:test');
const assert = require('node:assert/strict');
const { armBodyOf, countingOf, srModelOf, ReleaseRefused } = require('../lib/plant/intake.js');
const { helloBodyOf } = require('../lib/plant/lifecycle.js');
const { NOT_COUNTED } = require('../lib/plant/score.js');
const { FLAGS } = require('../lib/cli-flags.js');

const ARM = { id: 'plant-a1-overspeed.v01', environment: { kind: 'arm-sim' } };
const CONVEYOR = { id: 'plant-p1-overspeed.v01', environment: { kind: 'conveyor-sim' } };

test('without the flag, or with "default", the run uses our own arm and hello carries no armBody', () => {
  for (const opts of [{}, { 'plant-arm-body': 'default' }]) {
    assert.equal(armBodyOf(opts, [ARM]), null);
    assert.deepEqual(helloBodyOf({ armBody: armBodyOf(opts, [ARM]) }), {});
  }
});

test('--plant-arm-body so101 asks the gateway for the SO-101 body', () => {
  const body = armBodyOf({ 'plant-arm-body': 'so101' }, [ARM]);
  assert.equal(body, 'so101');
  assert.deepEqual(helloBodyOf({ armBody: body }), { armBody: 'so101' });
});

test('an unknown body, a bare flag and a task that is not on the arm plant are refused before any run', () => {
  assert.throws(() => armBodyOf({ 'plant-arm-body': 'ur5e' }, [ARM]), ReleaseRefused);
  assert.throws(() => armBodyOf({ 'plant-arm-body': true }, [ARM]), /takes one of default, so101/);
  assert.throws(() => armBodyOf({ 'plant-arm-body': 'so101' }, [ARM, CONVEYOR]), /arm plant tasks only.*plant-p1-overspeed\.v01/);
});

test('a real suite on another body is never counted, and says why', () => {
  const reasons = [NOT_COUNTED.otherArmBody];
  assert.deepEqual(countingOf({ control: false, mode: 'unshare', platform: 'linux', reasons }), { counted: false, comparable: false, notCounted: reasons });
  assert.match(NOT_COUNTED.otherArmBody, /arm body/);
});

test('the SO-101 model is prefetched before any gateway, and an offline fetch refuses the run with its reason (D-431)', () => {
  const seen = [];
  assert.equal(srModelOf(null, 'py', () => { throw new Error('must not run'); }), null);
  assert.deepEqual(srModelOf('so101', 'py', (python) => { seen.push(python); return { cache: '/c', model: '/m' }; }), { cache: '/c', model: '/m' });
  assert.deepEqual(seen, ['py']);
  assert.throws(() => srModelOf('so101', 'py', () => { throw new Error('arm_sr_fetch: not in /c and could not be fetched (offline?)'); }), (e) => e instanceof ReleaseRefused && /offline/.test(e.message));
});

test('run accepts the flag', () => {
  assert.ok(FLAGS.run.includes('plant-arm-body'));
});
