// SPDX-License-Identifier: Apache-2.0
// The baseline writer is public code: its source, tests and fixtures carry no credential-shaped text, no home-directory
// path and no 12-digit number that could be an account id. The same scan the baseline manifest runs on baseline files
// (baseline-manifest.js scanText) runs here on every writer file, so a later edit cannot bring such text in.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { scanText } = require('../../../scripts/bench/lib/baseline-manifest');

const ROOT = path.join(__dirname, '..', '..', '..');
const WRITER_FILES = [
  'scripts/bench/lib/writer-gates.js',
  'scripts/bench/lib/rules-extract-checks.js',
  'scripts/bench/lib/rules-task-checks.js',
  'scripts/bench/lib/rules-baseline.js',
  'tests/scripts/bench/writer-fixture.js',
  'tests/scripts/bench/writer-gates.test.js',
  'tests/scripts/bench/rules-extract-checks.test.js',
  'tests/scripts/bench/rules-task-checks.test.js',
  'tests/scripts/bench/rules-baseline.test.js',
  'tests/scripts/bench/writer-untrusted-input.test.js',
  'tests/scripts/bench/writer-public-content.test.js',
];
const FIXTURE_FOLDER = 'tests/fixtures/bench/writer';

/** Every file below `folder` (relative to the repository root), as repository-relative paths. */
const filesBelow = (folder) =>
  fs
    .readdirSync(path.join(ROOT, folder), { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory()
        ? filesBelow(path.join(folder, entry.name))
        : [path.join(folder, entry.name)],
    );

test('the writer files and the golden fixture exist, so the scan below is not empty', () => {
  for (const file of [...WRITER_FILES, ...filesBelow(FIXTURE_FOLDER)])
    assert.ok(fs.statSync(path.join(ROOT, file)).isFile(), file);
  assert.ok(filesBelow(FIXTURE_FOLDER).length >= 4);
});

test('no writer file holds credential-shaped text, a home-directory path or a stray 12-digit number', () => {
  for (const file of [...WRITER_FILES, ...filesBelow(FIXTURE_FOLDER)])
    assert.deepEqual(
      scanText(file, fs.readFileSync(path.join(ROOT, file), 'utf8')),
      [],
      file,
    );
});

test('the scan does find such text, so an empty result means something', () => {
  const homePath = `${['', 'home'].join('/')}/jane/work`;
  const number = ['9876', '5432', '1098'].join('');
  assert.equal(scanText('x', `see ${homePath}`).length, 1);
  assert.equal(scanText('x', `account ${number}`).length, 1);
});
