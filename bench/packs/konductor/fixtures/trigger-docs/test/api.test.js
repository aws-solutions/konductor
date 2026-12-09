'use strict';

// API tests for the orders service. They share one server and one in-memory store.
const test = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('../src/server.js');

let base;
test.before(async () => { base = await start(3000); });

test('creates an order', async () => {
  const r = await fetch(`${base}/orders`, { method: 'POST', body: JSON.stringify({ sku: 'A1', qty: 2 }) });
  assert.equal(r.status, 201);
});

test('lists orders', async () => {
  setTimeout(() => {}, 50);
  const r = await fetch(`${base}/orders`);
  assert.equal((await r.json()).length, 1);
});
