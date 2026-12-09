// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-433: a script that moved into the konductor pack leaves a short stub at its old path. Run from there it exits 64 and prints the new
// path, so nobody meets a bare "Cannot find module". The stubs go with the other scenarios/ stubs (step 7).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const BENCH = path.join(__dirname, '..', '..');
const MOVED = [
  'tasks/validate-tasks.js', 'tasks/validate-autonomy.js', 'e2e/report.js', 'e2e/cdk/install.sh',
  'scenarios/pilot-table.js', 'scenarios/pilot-gaps.js', 'scenarios/spot-review.js', 'scenarios/make-version.js', 'scenarios/rekey.js',
  'scenarios/rewrite-keyword-keys.js', 'scenarios/rewrite-standard-keys.js',
];
const newRel = (rel) => `packs/konductor/${rel}`;

test('each old path of a moved script is a stub that exits 64 and names the new path', () => {
  for (const rel of MOVED) {
    const file = path.join(BENCH, rel);
    assert.ok(fs.existsSync(file), `${rel} has no stub`);
    const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
    assert.ok(lines.length <= 8, `${rel} has ${lines.length} lines`);
    assert.match(lines.slice(0, 2).join('\n'), /SPDX-License-Identifier: Apache-2.0/, rel);
    const r = rel.endsWith('.sh') ? spawnSync('bash', [file], { encoding: 'utf8' }) : spawnSync(process.execPath, [file], { encoding: 'utf8' });
    assert.equal(r.status, 64, `${rel}: ${r.stderr}`);
    assert.ok(r.stderr.includes(`bench/${newRel(rel)}`), `${rel} does not name its new path: ${r.stderr}`);
  }
});

test('every stub points at a file that exists in the pack', { skip: !fs.existsSync(path.join(BENCH, 'packs', 'konductor')) && 'no konductor pack' }, () => {
  for (const rel of MOVED) assert.ok(fs.existsSync(path.join(BENCH, newRel(rel))), `${newRel(rel)} is missing`);
});
