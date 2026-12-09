'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { handleExport } = require('../src/handler.js');

test('a customer with invoices gets a CSV', () => {
  const r = handleExport('c1');
  assert.equal(r.status, 200);
  assert.match(r.body, /^id,date,total\n/);
});

test('an unknown customer gets 404', () => {
  assert.equal(handleExport('nobody').status, 404);
});
