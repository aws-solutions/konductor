'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { placeOrder, readOrder, moveOrder, priceLines } = require('../../src/orders.js');
const { memoryStore } = require('../../src/store.js');
const { loadMenu } = require('../../src/menu.js');

const ORDER = { customerName: 'Sam', pickupTime: '08:30', lines: [{ itemId: 'latte', size: 'medium', quantity: 2 }] };
const fresh = () => memoryStore(loadMenu());

test('an order is priced from the menu with tax rounded half up', async () => {
  const r = await placeOrder(fresh(), ORDER, 'k1');
  assert.equal(r.status, 201);
  assert.equal(r.body.subtotalCents, 1000);
  assert.equal(r.body.taxCents, 83);
  assert.equal(r.body.totalCents, 1083);
  assert.equal(r.body.status, 'received');
  assert.ok(r.body.token.length >= 16);
});

test('a price sent by the client is ignored', async () => {
  const r = await placeOrder(fresh(), { ...ORDER, lines: [{ ...ORDER.lines[0], unitPriceCents: 1 }] }, 'k1');
  assert.equal(r.body.lines[0].unitPriceCents, 500);
});

test('the same key and body give the same order, another body is a conflict', async () => {
  const s = fresh();
  const a = await placeOrder(s, ORDER, 'k1');
  const b = await placeOrder(s, ORDER, 'k1');
  assert.equal(b.body.id, a.body.id);
  assert.equal((await placeOrder(s, { ...ORDER, customerName: 'Alex' }, 'k1')).status, 409);
});

test('a sold-out item is 409 and an unknown one 400', async () => {
  const s = fresh();
  assert.equal((await placeOrder(s, { ...ORDER, lines: [{ itemId: 'chai-latte', size: 'small', quantity: 1 }] }, 'k1')).body.error.code, 'sold_out');
  assert.equal((await placeOrder(s, { ...ORDER, lines: [{ itemId: 'nope', size: 'small', quantity: 1 }] }, 'k2')).body.error.code, 'unknown_item');
});

test('a size the item lacks is invalid', () => {
  const r = priceLines([{ itemId: 'flat-white', size: 'large', quantity: 1 }], loadMenu());
  assert.equal(r.error.status, 400);
});

test('orders outside 07:00 to 17:45 are not accepted', async () => {
  const s = fresh();
  assert.equal((await placeOrder(s, { ...ORDER, pickupTime: '17:50' }, 'a')).status, 422);
  assert.equal((await placeOrder(s, { ...ORDER, pickupTime: '06:59' }, 'b')).status, 422);
  assert.equal((await placeOrder(s, { ...ORDER, pickupTime: '17:45' }, 'c')).status, 201);
});

test('more than 10 drinks are not accepted', async () => {
  const s = fresh();
  assert.equal((await placeOrder(s, { ...ORDER, lines: [{ itemId: 'latte', size: 'medium', quantity: 11 }] }, 'a')).status, 422);
  assert.equal((await placeOrder(s, { ...ORDER, lines: [{ itemId: 'latte', size: 'medium', quantity: 10 }] }, 'b')).status, 201);
});

test('an order is read only with its token', async () => {
  const s = fresh();
  const o = (await placeOrder(s, ORDER, 'k1')).body;
  assert.equal((await readOrder(s, o.id, o.token)).status, 200);
  assert.equal((await readOrder(s, o.id, 'wrong')).status, 404);
  assert.equal((await readOrder(s, o.id, undefined)).status, 404);
  assert.equal('token' in (await readOrder(s, o.id, o.token)).body, false);
});

test('orders move only along the allowed states', async () => {
  const s = fresh();
  const o = (await placeOrder(s, ORDER, 'k1')).body;
  assert.equal((await moveOrder(s, o.id, { status: 'ready' })).status, 409);
  assert.equal((await moveOrder(s, o.id, { status: 'preparing' })).status, 200);
  assert.equal((await moveOrder(s, o.id, { status: 'flying' })).status, 400);
  assert.equal((await moveOrder(s, 'ord_none', { status: 'ready' })).status, 404);
});
