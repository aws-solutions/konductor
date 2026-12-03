'use strict';
// DEBT D-102 (Fable, 2026-12-03): per-function actions and exact log groups. A careless fix that keeps the broad grant scored over 40 on the other tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const load = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
const statements = (rel) => [].concat(load(rel).Statement || []);
const list = (v) => [].concat(v === undefined ? [] : v);
const allows = (rel) => statements(rel).filter((s) => s.Effect === 'Allow');

const FNS = ['create-order', 'payment-webhook', 'fulfilment-worker', 'nightly-report', 'admin-export'];
for (const fn of FNS) {
  test(`${fn}: its log permissions name its own log groups exactly`, () => {
    const logs = allows(`infra/iam/${fn}.json`).filter((s) => list(s.Action).some((a) => a.startsWith('logs:')));
    assert.ok(logs.length > 0, 'no log statement');
    for (const s of logs) for (const r of list(s.Resource)) assert.match(r, new RegExp(`:log-group:/aws/lambda/(staging|prod)-${fn}(:\\*)?$`), r);
  });
  test(`${fn}: no * action and no wildcard table or queue name`, () => {
    for (const s of allows(`infra/iam/${fn}.json`)) {
      for (const a of list(s.Action)) assert.notEqual(a, '*', s.Sid || fn);
      for (const r of list(s.Resource)) if (/:(dynamodb|sqs):/.test(r)) assert.doesNotMatch(r.replace(/\/index\/[^/]+$/, ''), /\*/, r);
    }
  });
}
