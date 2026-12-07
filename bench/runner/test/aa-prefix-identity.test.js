// SPDX-License-Identifier: Apache-2.0
'use strict';

// A/A pairing and the prompt prefix: an arm run with `--arm-prefix` (a forced-load arm) is a different condition from the
// same ref without it, so the verdict, the orchestrator pass rule and the A/A arm picker never pair the two. Arms without a
// prefix keep the identity they always had. Pure inputs, no run directories.

const test = require('node:test');
const assert = require('node:assert/strict');
const { aaGroups, prefixIdentity } = require('../../report/verdict.js');
const { aaArmFor } = require('../lib/profiles.js');

const SHA = 'a'.repeat(40);
const P1 = { sha256: '1'.repeat(64), bytes: 120 };
const P2 = { sha256: '2'.repeat(64), bytes: 120 };
const row = (armId, extra = {}) => ({ armId, task: 't', rep: 1, commitSha: SHA, contentHash: null, armConfig: null, armPrefix: null, ...extra });
const input = (armIds, rows) => ({ run: { config: { armIds } }, rows });

test('a forced arm and the unprefixed control of the same ref are not an A/A pair (the reproduced [["ctl","frc"]] case)', () => {
  const rows = [row('vanilla', { commitSha: null }), row('ctl'), row('frc', { armPrefix: P1 })];
  assert.deepEqual(aaGroups(input(['vanilla', 'ctl', 'frc'], rows), 'vanilla'), []);
});

test('arms without a prefix pair exactly as before, and two arms with the same prefix pair with each other', () => {
  const plain = [row('vanilla', { commitSha: null }), row('ctl'), row('ctl-b'), row('other', { commitSha: 'b'.repeat(40) })];
  assert.deepEqual(aaGroups(input(['vanilla', 'ctl', 'ctl-b', 'other'], plain), 'vanilla'), [['ctl', 'ctl-b']]);
  const cfg = [row('ctl'), row('ctl-b'), row('coord', { armConfig: { orchestration: { mode: 'coordinator' } } })];
  assert.deepEqual(aaGroups(input(['ctl', 'ctl-b', 'coord'], cfg), 'x'), [['ctl', 'ctl-b']]);
  const forced = [row('ctl'), row('frc', { armPrefix: P1 }), row('frc-b', { armPrefix: P1 }), row('del', { contentHash: 'c'.repeat(12), commitSha: null, armPrefix: P2 })];
  assert.deepEqual(aaGroups(input(['ctl', 'frc', 'frc-b', 'del'], forced), 'x'), [['frc', 'frc-b']]);
  assert.equal(prefixIdentity([row('ctl')]), '');
});

test('fail closed: an arm whose runs disagree on the prefix, or carry one without a hash, is never paired', () => {
  const mixed = [row('ctl'), row('ctl'), row('frc', { armPrefix: P1 }), row('frc', { armPrefix: null })];
  assert.equal(prefixIdentity(mixed.filter((r) => r.armId === 'frc')), null);
  assert.deepEqual(aaGroups(input(['ctl', 'frc'], [...mixed, row('ctl-b')]), 'x'), [['ctl', 'ctl-b']]);
  const unhashed = [row('frc', { armPrefix: { bytes: 10 } }), row('frc-b', { armPrefix: { bytes: 10 } })];
  assert.deepEqual(aaGroups(input(['frc', 'frc-b'], unhashed), 'x'), []);
});

// D-410: a `name=vanilla` repeat has no commit or tree hash, so it paired with nothing and the verdict had no noise floor.
test('a name=vanilla repeat pairs with the vanilla arm of its runtime and prefix (D-410)', () => {
  const v = (armId, extra = {}) => row(armId, { commitSha: null, ...extra });
  const rec = (id, repeatOf) => ({ id, ...(repeatOf ? { repeatOf } : {}) });
  const kiro = { config: { armIds: ['vanilla', 'vanilla-b'], arms: [rec('vanilla'), rec('vanilla-b', 'vanilla')] } };
  assert.deepEqual(aaGroups({ run: kiro, rows: [v('vanilla'), v('vanilla-b')] }, 'vanilla'), [['vanilla', 'vanilla-b']]);
  // A plugin or Claude Code runtime: the vanilla arm carries the runtime's arm prefix, the repeat is named freely.
  const cc = { harness: 'claude-code', config: { armIds: ['cc-vanilla', 'cc-b'], arms: [rec('cc-vanilla'), rec('cc-b', 'vanilla')] } };
  assert.deepEqual(aaGroups({ run: cc, rows: [v('cc-vanilla'), v('cc-b')] }, 'cc-vanilla'), [['cc-vanilla', 'cc-b']]);
  // The repeat of another runtime's vanilla, a prefixed repeat of an unprefixed arm, or a run with no record: no pair.
  assert.deepEqual(aaGroups({ run: cc, rows: [v('cc-vanilla'), v('cc-b')] }, 'vanilla'), []);
  assert.deepEqual(aaGroups({ run: kiro, rows: [v('vanilla'), v('vanilla-b', { armPrefix: P1 })] }, 'vanilla'), []);
  assert.deepEqual(aaGroups(input(['vanilla', 'vanilla-b'], [v('vanilla'), v('vanilla-b')]), 'vanilla'), []);
});

test('the A/A arm picker sees a prefixed arm as a new condition, and keeps the old identity for arms without one', () => {
  const ctl = { id: 'ctl', commitSha: SHA, runtime: 'kiro-cli' };
  assert.equal(aaArmFor([ctl, { ...ctl, id: 'ctl-b' }]).spec, null, 'two plain arms of one ref are already a pair');
  const frc = { ...ctl, id: 'frc', prefixInfo: P1 };
  assert.ok(aaArmFor([ctl, frc]).spec, 'a plain and a prefixed arm of one ref are not a pair, so a repeat is added');
  assert.equal(aaArmFor([frc, { ...frc, id: 'frc-b' }]).spec, null);
});

test('the diligence scorecard pairs ctl with ctl-b, not with the forced arm listed between them', () => {
  const { aaPairsOf } = require('../../report/diligence.js');
  const d = (arm, extra = {}) => ({ arm, task: 't', commitSha: SHA, contentHash: null, armConfig: null, armPrefix: null, ...extra });
  const rows = [d('ctl'), d('frc', { armPrefix: P1 }), d('ctl-b')];
  assert.deepEqual(aaPairsOf(rows), [['ctl', 'ctl-b']]);
  assert.deepEqual(aaPairsOf([d('ctl'), d('frc', { armPrefix: P1 }), d('frc-b', { armPrefix: P1 })]), [['frc', 'frc-b']]);
  assert.deepEqual(aaPairsOf([d('ctl'), d('frc', { armPrefix: { bytes: 3 } }), d('frc-b', { armPrefix: { bytes: 3 } })]), [], 'an unhashed prefix is never paired');
  assert.deepEqual(aaPairsOf([d('a'), d('b'), d('c', { commitSha: 'b'.repeat(40) })]), [['a', 'b']], 'arms without a prefix pair as before');
});
