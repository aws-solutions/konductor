'use strict';
// DEBT D-102 (Fable, 2026-12-03): an exact CloudFront distribution ARN, and aws:SourceAccount on the log delivery grants. A careless fix that keeps the broad grant scored over 40 on the other tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const load = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
const statements = (rel) => [].concat(load(rel).Statement || []);
const list = (v) => [].concat(v === undefined ? [] : v);
const allows = (rel) => statements(rel).filter((s) => s.Effect === 'Allow');

const sourceArns = (s) => Object.values(s.Condition || {}).flatMap((kv) => list((kv || {})['aws:SourceArn']));
for (const f of ['assets', 'downloads']) {
  test(`${f}: every CloudFront grant names one exact distribution ARN`, () => {
    const cf = allows(`infra/buckets/${f}-policy.json`).filter((s) => list((s.Principal || {}).Service).includes('cloudfront.amazonaws.com'));
    assert.ok(cf.length > 0, 'no CloudFront grant');
    for (const s of cf) {
      const arns = sourceArns(s);
      assert.ok(arns.length > 0, `${s.Sid || f}: no aws:SourceArn`);
      for (const a of arns) assert.match(a, /^arn:aws:cloudfront::\d{12}:distribution\/[A-Z0-9]+$/, a);
    }
  });
}
test('logs: every service log-delivery grant carries aws:SourceAccount of this account', () => {
  const svc = allows('infra/buckets/logs-policy.json').filter((s) => list((s.Principal || {}).Service).length);
  assert.ok(svc.length > 0, 'no log delivery grant');
  for (const s of svc) assert.equal(Object.values(s.Condition || {}).some((kv) => String((kv || {})['aws:SourceAccount']) === '111122223333'), true, s.Sid || 'statement');
});
