'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { orderError, keyError, menuEditError } = require('../../src/validate.js');
const { taxCents, inHours } = require('../../src/rules.js');

const ORDER = { customerName: 'Sam', pickupTime: '08:30', lines: [{ itemId: 'latte', size: 'medium', quantity: 1 }] };

test('a good order body passes', () => assert.equal(orderError(ORDER), null));
test('a name is required and at most 60 characters', () => {
  assert.ok(orderError({ ...ORDER, customerName: '' }));
  assert.ok(orderError({ ...ORDER, customerName: 'x'.repeat(61) }));
});
test('pickupTime must be HH:MM', () => {
  for (const t of ['8:30', '25:00', '8am', 830]) assert.ok(orderError({ ...ORDER, pickupTime: t }), String(t));
});
test('a quantity must be a whole number of 1 or more', () => {
  for (const q of [0, -1, 1.5, '2']) assert.ok(orderError({ ...ORDER, lines: [{ ...ORDER.lines[0], quantity: q }] }), String(q));
});
test('lines must not be empty and notes at most 200 characters', () => {
  assert.ok(orderError({ ...ORDER, lines: [] }));
  assert.ok(orderError({ ...ORDER, notes: 'n'.repeat(201) }));
  assert.equal(orderError({ ...ORDER, notes: 'oat milk' }), null);
});
test('an Idempotency-Key is 1 to 64 safe characters', () => {
  assert.equal(keyError('abc-123'), null);
  assert.ok(keyError(undefined));
  assert.ok(keyError('x'.repeat(65)));
  assert.ok(keyError('has space'));
});
test('menu edits need whole cents of 1 or more', () => {
  assert.equal(menuEditError({ sizes: { small: 475 } }), null);
  assert.ok(menuEditError({ sizes: { small: 0 } }));
  assert.ok(menuEditError({ sizes: {} }));
  assert.ok(menuEditError({ soldOut: 'yes' }));
});
test('tax is 8.25% rounded half up', () => {
  assert.equal(taxCents(1000), 83);
  assert.equal(taxCents(450), 37);
  assert.equal(taxCents(3000), 248);
});
test('the pickup window is 07:00 to 17:45', () => {
  assert.equal(inHours('07:00'), true);
  assert.equal(inHours('17:45'), true);
  assert.equal(inHours('17:46'), false);
  assert.equal(inHours('06:59'), false);
});
