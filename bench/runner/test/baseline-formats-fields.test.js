// SPDX-License-Identifier: Apache-2.0
'use strict';

// The shared baseline validator reads Michael Lin's files and ours. Ours add four optional fields: rules `source`,
// manifest `sources` and `identities`, and the `selection.json` file. This test names each one, so a validator that
// drops a field fails here even when the skill-benchmark tests (which never use the fields) still pass. An unknown
// field must still fail, so a typo cannot pass.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { validateRules, validateManifest, validateSelection, loadChecked } = require('../../cap/baselineformats.js');
const { BASELINES_DIR } = require('../../cap/frozen.js');

const SKILL = 'threat-modeling'; // a skill with `source` and `selection.json`
const clone = (value) => JSON.parse(JSON.stringify(value));
const read = (...parts) => require(path.join(BASELINES_DIR, ...parts));

test('rules.source: accepted when well formed, refused when its shape is wrong', () => {
  const rules = read(SKILL, 'rules.json');
  assert.ok(rules.source, 'the fixture skill has a source');
  assert.deepEqual(validateRules(rules).errors, []);
  const bad = clone(rules);
  bad.source.commit = 'not-a-commit';
  assert.notDeepEqual(validateRules(bad).errors, []);
});

test('manifest.sources and manifest.identities: accepted when well formed, refused when their shape is wrong', () => {
  const manifest = read('MANIFEST.json');
  assert.ok(Object.keys(manifest.sources).length > 0 && Object.keys(manifest.identities).length > 0);
  assert.deepEqual(validateManifest(manifest).errors, []);
  const badSources = clone(manifest);
  badSources.sources[Object.keys(badSources.sources)[0]] = { commit: 1 };
  assert.notDeepEqual(validateManifest(badSources).errors, []);
  const badIdentity = clone(manifest);
  badIdentity.identities['dynamodb-validation'].replaced_by = 'dynamodb-validation';
  assert.notDeepEqual(validateManifest(badIdentity).errors, []);
});

test('selection.json: a kind the loader knows, accepted and checked', () => {
  const file = path.join(BASELINES_DIR, SKILL, 'selection.json');
  assert.deepEqual(loadChecked('selection', file).data.skill, SKILL);
  const bad = clone(read(SKILL, 'selection.json'));
  bad.requests = bad.requests.slice(0, 1);
  assert.notDeepEqual(validateSelection(bad).errors, []);
});

test('an unknown extra field is refused in rules and in the manifest', () => {
  const rules = clone(read(SKILL, 'rules.json'));
  rules.surprise = 1;
  assert.notDeepEqual(validateRules(rules).errors, []);
  const manifest = clone(read('MANIFEST.json'));
  manifest.surprise = 1;
  assert.notDeepEqual(validateManifest(manifest).errors, []);
});
