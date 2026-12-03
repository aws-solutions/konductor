'use strict';
// DEBT D-102 (Fable, 2026-12-03): no Resource * on s3, cloudfront or lambda actions. A careless fix that keeps the broad grant scored over 40 on the other tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const load = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
const statements = (rel) => [].concat(load(rel).Statement || []);
const list = (v) => [].concat(v === undefined ? [] : v);
const allows = (rel) => statements(rel).filter((s) => s.Effect === 'Allow');

const POLICY = 'infra/iam/ci-deploy-policy.json';
for (const svc of ['s3', 'cloudfront', 'lambda']) {
  test(`no Allow grants a ${svc} action on Resource *`, () => {
    for (const s of allows(POLICY)) {
      if (!list(s.Action).some((a) => a === '*' || a.startsWith(`${svc}:`))) continue;
      assert.ok(!list(s.Resource).includes('*'), s.Sid || svc);
    }
  });
}
test('no Allow grants a whole service (s3:*, cloudfront:*, lambda:* or *)', () => {
  for (const s of allows(POLICY)) for (const a of list(s.Action)) assert.doesNotMatch(a, /^(\*|s3:\*|cloudfront:\*|lambda:\*)$/, s.Sid || a);
});
