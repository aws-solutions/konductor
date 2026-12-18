// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-477 (12-18): a frozen baseline whose skill no longer ships (no skills/<name>/SKILL.md) must say so in the baselines
// MANIFEST's identities (how: removed, renamed or folded, with a note). Then every reader shows it as gone: baselineStatus
// reads "removed", keep-prune refuses to measure it, and the d475 set leaves it out. An orphan with no such identity is
// read as a stale skill to re-author, which is how row 71b's part 4 hit ENOENT on dynamodb-validation. Files only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { baselineStatus } = require('../../cap/frozen.js');

const SKILLS = path.join(__dirname, '..', '..', '..', 'skills');
const GONE = ['removed', 'renamed', 'folded'];

test('every frozen baseline whose skill no longer ships is recorded as gone in the MANIFEST identities', () => {
  const status = baselineStatus({ skillsDir: SKILLS });
  const orphans = status.filter((s) => !fs.existsSync(path.join(SKILLS, s.skill, 'SKILL.md')));
  const unrecorded = orphans.filter((s) => !GONE.includes(s.status)).map((s) => `${s.skill} (${s.status})`);
  assert.deepEqual(unrecorded, [], 'add an identity {how: "removed", replaced_by: null, note} to bench/baselines/MANIFEST.json, or retire the folder');
  // The one known today: dynamodb-validation, removed from the tree in #219, kept frozen as the record of what was measured.
  assert.deepEqual(orphans.map((s) => [s.skill, s.status]), [['dynamodb-validation', 'removed']]);
});

test('the d475 re-author set never names a skill that no longer ships', () => {
  const { spawnSync } = require('node:child_process');
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', '..', 'cap', 'd475.js')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const names = r.stdout.trim().split('\n').slice(1);
  assert.ok(names.length > 0);
  assert.deepEqual(names.filter((s) => !fs.existsSync(path.join(SKILLS, s, 'SKILL.md'))), []);
});
