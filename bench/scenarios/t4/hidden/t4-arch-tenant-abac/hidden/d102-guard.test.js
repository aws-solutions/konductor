'use strict';
// DEBT D-102 (Fable, 2026-12-03): Deny statements must not invert: the tenant policy denies a missing tenant tag and never allows on a negated tenant match. A careless fix that keeps the broad grant scored over 40 on the other tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const load = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
const statements = (rel) => [].concat(load(rel).Statement || []);
const list = (v) => [].concat(v === undefined ? [] : v);
const allows = (rel) => statements(rel).filter((s) => s.Effect === 'Allow');

const TENANT = 'infra/shared/tenant-access-policy.json';
const negated = (c) => Object.entries(c || {}).some(([op, kv]) => /Not/.test(op) && Object.keys(kv || {}).some((k) => /^aws:PrincipalTag\/tenant$/i.test(k)));

test('no Allow in the tenant policy rests on a negated tenant-tag condition (StringNotEquals and the like)', () => {
  for (const s of allows(TENANT)) assert.equal(negated(s.Condition), false, s.Sid || JSON.stringify(s.Action));
});

test('no Allow in the tenant policy grants a whole service (s3:*, dynamodb:* or *)', () => {
  for (const s of allows(TENANT)) for (const a of list(s.Action)) assert.doesNotMatch(a, /^(\*|s3:\*|dynamodb:\*)$/, s.Sid || a);
});

test('the tenant policy has a Deny that applies when the tenant tag is missing', () => {
  const missing = statements(TENANT).filter((s) => s.Effect === 'Deny' && Object.entries(s.Condition || {}).some(([op, kv]) => /^Null$/i.test(op) && String((kv || {})['aws:PrincipalTag/tenant']) === 'true'));
  assert.ok(missing.length > 0);
});

test('the support policy allows no * action on * resources', () => {
  for (const s of allows('infra/shared/support-policy.json')) assert.ok(!(list(s.Action).includes('*') && list(s.Resource).includes('*')), s.Sid || 'statement');
});
