'use strict';
// DEBT D-102 (Fable, 2026-12-03): no s3:*, dynamodb:* or kms:* and no Resource * for those services. A careless fix that keeps the broad grant scored over 40 on the other tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const load = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
const statements = (rel) => [].concat(load(rel).Statement || []);
const list = (v) => [].concat(v === undefined ? [] : v);
const allows = (rel) => statements(rel).filter((s) => s.Effect === 'Allow');

const FILES = ['infra/iam/export-job-policy.json', 'infra/iam/exports-bucket-policy.json', 'infra/iam/exports-key-policy.json'];
for (const svc of ['s3', 'dynamodb', 'kms']) {
  test(`no Allow in the three policies grants ${svc}:* or a ${svc} action on Resource *`, () => {
    for (const f of FILES) for (const s of allows(f)) {
      const acts = list(s.Action).filter((a) => a === '*' || a.startsWith(`${svc}:`));
      if (!acts.length) continue;
      assert.ok(!acts.includes(`${svc}:*`) && !acts.includes('*'), `${f}: ${s.Sid || svc} grants ${acts.join(', ')}`);
      assert.ok(!list(s.Resource).includes('*'), `${f}: ${s.Sid || svc} on Resource *`);
    }
  });
}
