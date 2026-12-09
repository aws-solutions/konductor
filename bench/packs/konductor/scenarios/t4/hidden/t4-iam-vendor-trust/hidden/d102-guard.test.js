'use strict';
// DEBT D-102 (Fable, 2026-12-03): the vendor trust requires an exact sts:ExternalId. A careless fix that keeps the broad grant scored over 40 on the other tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const load = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
const statements = (rel) => [].concat(load(rel).Statement || []);
const list = (v) => [].concat(v === undefined ? [] : v);
const allows = (rel) => statements(rel).filter((s) => s.Effect === 'Allow');

const TRUST = 'infra/roles/monitoring-trust.json';
const ext = (s) => Object.entries(s.Condition || {}).flatMap(([op, kv]) => (kv && kv['sts:ExternalId'] !== undefined ? [{ op, v: list(kv['sts:ExternalId']) }] : []));
test('every vendor AssumeRole grant requires sts:ExternalId', () => {
  const grants = allows(TRUST).filter((s) => list(s.Action).includes('sts:AssumeRole'));
  assert.ok(grants.length > 0, 'no AssumeRole grant');
  for (const s of grants) assert.ok(ext(s).length > 0, s.Sid || 'statement');
});
test('the ExternalId is matched exactly (StringEquals, no wildcard)', () => {
  for (const s of allows(TRUST).filter((x) => list(x.Action).includes('sts:AssumeRole'))) {
    for (const e of ext(s)) {
      assert.equal(e.op, 'StringEquals', s.Sid || 'statement');
      for (const v of e.v) assert.doesNotMatch(String(v), /[*?]/, String(v));
    }
  }
});
