'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Shop, route } = require('../../src/shop.js');

const ORDER = { customerName: 'Sam', pickupTime: '08:30', lines: [{ itemId: 'latte', size: 'medium', quantity: 2 }] };
const shop = () => Shop.fromFile('tok');
const call = (s, method, path, { headers = {}, body } = {}) => route(s, { method, path, headers, body: body === undefined ? '' : JSON.stringify(body) });

test('the menu has 12 items', () => assert.equal(shop().listMenu().items.length, 12));
test('an order is priced from the menu', () => assert.equal(shop().place(ORDER, 'k').subtotalCents, 1000));
test('tax is 8.25% half up', () => assert.equal(shop().place(ORDER, 'k').taxCents, 83));
test('client prices are ignored', () => assert.equal(shop().place({ ...ORDER, lines: [{ ...ORDER.lines[0], unitPriceCents: 1 }] }, 'k').lines[0].unitPriceCents, 500));
test('a retry returns the same order', () => { const s = shop(); assert.equal(s.place(ORDER, 'k').id, s.place(ORDER, 'k').id); });
test('a reused key with another body is 409', () => { const s = shop(); s.place(ORDER, 'k'); assert.equal(call(s, 'POST', '/orders', { headers: { 'idempotency-key': 'k' }, body: { ...ORDER, customerName: 'Al' } })[0], 409); });
test('a missing key is 400', () => assert.equal(call(shop(), 'POST', '/orders', { body: ORDER })[0], 400));
test('a sold-out item is 409', () => assert.equal(call(shop(), 'POST', '/orders', { headers: { 'idempotency-key': 'k' }, body: { ...ORDER, lines: [{ itemId: 'chai-latte', size: 'small', quantity: 1 }] } })[0], 409));
test('an unknown item is unknown_item', () => assert.equal(call(shop(), 'POST', '/orders', { headers: { 'idempotency-key': 'k' }, body: { ...ORDER, lines: [{ itemId: 'x', size: 'small', quantity: 1 }] } })[1].error.code, 'unknown_item'));
test('a quantity of 0 is 400', () => assert.equal(call(shop(), 'POST', '/orders', { headers: { 'idempotency-key': 'k' }, body: { ...ORDER, lines: [{ itemId: 'latte', size: 'small', quantity: 0 }] } })[0], 400));
test('pickups are 07:00 to 17:45', () => { const s = shop(); assert.equal(call(s, 'POST', '/orders', { headers: { 'idempotency-key': 'a' }, body: { ...ORDER, pickupTime: '17:50' } })[0], 422); assert.equal(s.place({ ...ORDER, pickupTime: '17:45' }, 'b').status, 'received'); });
test('ten drinks at most', () => assert.equal(call(shop(), 'POST', '/orders', { headers: { 'idempotency-key': 'k' }, body: { ...ORDER, lines: [{ itemId: 'latte', size: 'small', quantity: 11 }] } })[0], 422));
test('an order is read only with its token', () => { const s = shop(); const o = s.place(ORDER, 'k'); assert.equal(s.find(o.id, o.token).id, o.id); assert.equal(call(s, 'GET', `/orders/${o.id}`)[0], 404); });
test('orders move along the allowed states', () => { const s = shop(); const o = s.place(ORDER, 'k'); assert.equal(s.move(o.id, 'preparing').status, 'preparing'); assert.equal(call(s, 'POST', `/orders/${o.id}/status`, { headers: { authorization: 'Bearer tok' }, body: { status: 'collected' } })[0], 409); });
test('staff routes need the token', () => { const s = shop(); assert.equal(call(s, 'PUT', '/menu/items/latte', { body: { soldOut: true } })[0], 401); assert.equal(call(s, 'PUT', '/menu/items/latte', { headers: { authorization: 'Bearer no' }, body: { soldOut: true } })[0], 403); });
test('staff edit prices', () => { const s = shop(); assert.equal(call(s, 'PUT', '/menu/items/latte', { headers: { authorization: 'Bearer tok' }, body: { sizes: { small: 475 } } })[1].sizes.small, 475); });
test('a bad price is 400 and an unknown item 404', () => { const s = shop(); assert.equal(call(s, 'PUT', '/menu/items/latte', { headers: { authorization: 'Bearer tok' }, body: { sizes: { small: 0 } } })[0], 400); assert.equal(call(s, 'PUT', '/menu/items/x', { headers: { authorization: 'Bearer tok' }, body: {} })[0], 404); });
test('a body that is not JSON is 400', () => assert.equal(route(shop(), { method: 'POST', path: '/orders', headers: { 'idempotency-key': 'k' }, body: '{' })[0], 400));
