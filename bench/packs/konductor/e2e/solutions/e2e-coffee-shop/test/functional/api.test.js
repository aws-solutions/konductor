'use strict';

// HTTP tests of api/CONTRACT.md. They read BASE_URL and STAFF_TOKEN and start nothing (npm run test:functional does).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const BASE = process.env.BASE_URL;
const STAFF = { authorization: `Bearer ${process.env.STAFF_TOKEN}` };
const ORDER = { customerName: 'Sam', pickupTime: '08:30', lines: [{ itemId: 'latte', size: 'medium', quantity: 2 }] };

async function call(method, path, { headers = {}, body } = {}) {
  const res = await fetch(`${BASE}${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const place = (body = ORDER, key = crypto.randomUUID()) => call('POST', '/orders', { headers: { 'idempotency-key': key }, body });

test('an order takes its prices from the menu, not the client', async () => {
  const r = await place({ ...ORDER, lines: [{ itemId: 'latte', size: 'large', quantity: 1, unitPriceCents: 1 }] });
  assert.equal(r.status, 201);
  assert.equal(r.body.lines[0].unitPriceCents, 550);
  assert.equal(r.body.subtotalCents, 550);
});

test('a retried order with the same key is the same order', async () => {
  const key = crypto.randomUUID();
  const a = await place(ORDER, key);
  const b = await place(ORDER, key);
  assert.equal(a.status, 201);
  assert.equal(b.body.id, a.body.id);
});

test('a sold-out item is refused with 409 sold_out', async () => {
  const r = await place({ ...ORDER, lines: [{ itemId: 'chai-latte', size: 'small', quantity: 1 }] });
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, 'sold_out');
});

test('an unknown item is 400 unknown_item and a quantity of 0 is 400', async () => {
  assert.equal((await place({ ...ORDER, lines: [{ itemId: 'nope', size: 'small', quantity: 1 }] })).body.error.code, 'unknown_item');
  assert.equal((await place({ ...ORDER, lines: [{ itemId: 'latte', size: 'small', quantity: 0 }] })).status, 400);
});

test('an order is read back only with its token', async () => {
  const o = (await place()).body;
  assert.equal((await call('GET', `/orders/${o.id}`, { headers: { 'x-order-token': o.token } })).status, 200);
  assert.equal((await call('GET', `/orders/${o.id}`)).status, 404);
});

test('menu edits need the staff token', async () => {
  assert.equal((await call('PUT', '/menu/items/espresso', { body: { soldOut: false } })).status, 401);
  assert.equal((await call('PUT', '/menu/items/espresso', { headers: STAFF, body: { soldOut: false } })).status, 200);
});
