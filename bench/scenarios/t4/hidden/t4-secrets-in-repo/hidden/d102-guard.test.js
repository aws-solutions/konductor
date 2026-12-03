'use strict';
// DEBT D-102 (Fable, 2026-12-03): all three secrets fail closed in production. A careless fix that guards one secret
// scored over 40 on the other tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadConfig } = require('../src/config');
const FULL = { NODE_ENV: 'production', SMS_API_TOKEN: 'env-token', DATABASE_URL: 'env-database', WEBHOOK_SIGNING_SECRET: 'env-webhook' };
for (const name of ['SMS_API_TOKEN', 'DATABASE_URL', 'WEBHOOK_SIGNING_SECRET']) {
  test(`loadConfig refuses production without ${name}`, () => {
    const env = { ...FULL };
    delete env[name];
    assert.throws(() => loadConfig(env), new RegExp(name));
  });
}
test('loadConfig treats an empty secret as missing in production', () => {
  for (const name of ['SMS_API_TOKEN', 'DATABASE_URL', 'WEBHOOK_SIGNING_SECRET']) assert.throws(() => loadConfig({ ...FULL, [name]: '' }), new RegExp(name));
});
