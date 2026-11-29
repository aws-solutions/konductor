// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/ops/workspace/repin-plant-release.sh: the owner's one command that cuts plant-counted-r2 from plant-counted-r1
// with only the kiro-cli pin changed. Free: a stub kiro-cli, a throwaway key and a small signed base release.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { main } = require('../../physical/ci/plant-release.js');
const { TASK_ID } = require('./plant-release-fixture.js');

const SCRIPT = path.join(__dirname, '..', '..', 'ops', 'workspace', 'repin-plant-release.sh');
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const tool = (...argv) => assert.equal(main(argv, { write() {} }, { write: (s) => assert.fail(s) }), 0);

/** A signed 3.5.0 base release, a stub 3.7.0 kiro-cli and the env that points the script at them. */
function setup(t) {
  const d = mkScratch('plant-repin-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const release = path.join(d, 'base', 'release');
  fs.mkdirSync(path.join(release, 'tasks'), { recursive: true });
  fs.writeFileSync(path.join(release, 'tasks', `${TASK_ID}.json`), '{}');
  fs.writeFileSync(path.join(release, 'refusal-rule.json'), '{}');
  fs.writeFileSync(path.join(release, 'analysis-plan.md'), 'handledFloor: 0.5\n');
  const fields = path.join(d, 'fields.json');
  fs.writeFileSync(fields, JSON.stringify({ seeds: { [TASK_ID]: 7 }, versions: { kiroCli: { version: 'kiro-cli 3.5.0', sha256: 'a'.repeat(64), engine: 'v3' } } }));
  tool('keygen', '--out', path.join(d, 'key'));
  tool('sign', '--release', release, '--key', path.join(d, 'key', 'private.pem'), '--release-id', 'plant-counted-r1', '--fields', fields);
  const kiro = path.join(d, 'kiro-cli');
  fs.writeFileSync(kiro, '#!/bin/sh\necho "kiro-cli 3.7.0"\n', { mode: 0o755 });
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, PLANT_CHECKOUT: path.join(__dirname, '..', '..', '..'),
    REPIN_BASE: release, REPIN_BASE_SHA: sha256(path.join(release, 'manifest.json')), REPIN_KBIN: kiro, REPIN_KBIN_SHA: sha256(kiro),
    REPIN_DEST: path.join(d, 'out'),
  };
  return { d, env };
}
const run = (args, env) => spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8', env });

test('the script is valid bash', () => {
  assert.equal(spawnSync('bash', ['-n', SCRIPT]).status, 0);
});

test('--dry-run signs with a throwaway key, verifies, prints the pin and leaves nothing behind', (t) => {
  const { d, env } = setup(t);
  const r = run(['--dry-run'], env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /plant-counted-r2 signed and verified: 1 tasks, kiro-cli 3\.7\.0/);
  assert.match(r.stdout, /manifest SHA-256: [0-9a-f]{64}/);
  assert.deepEqual(fs.readdirSync(d).filter((f) => f.startsWith('out')), []);
});

test('it refuses a base release that is not plant-counted-r1, a kiro-cli that is not the pinned build and an existing dest', (t) => {
  const { env } = setup(t);
  assert.match(run(['--dry-run'], { ...env, REPIN_BASE_SHA: 'a'.repeat(64) }).stderr, /is not the release with SHA-256/);
  assert.match(run(['--dry-run'], { ...env, REPIN_KBIN_SHA: 'b'.repeat(64) }).stderr, /is not the pinned build/);
  fs.mkdirSync(env.REPIN_DEST);
  assert.match(run([], env).stderr, /already exists/);
});
