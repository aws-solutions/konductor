'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { handle } = require('../../src/app.js');
const { staffError } = require('../../src/auth.js');
const { memoryStore } = require('../../src/store.js');
const { loadMenu, editItem } = require('../../src/menu.js');
const { page } = require('../../src/pages.js');

const ctx = () => ({ store: memoryStore(loadMenu()), staffToken: 'tok' });
const req = (method, path, { headers = {}, body } = {}) => ({ method, path, headers, body: body === undefined ? '' : JSON.stringify(body) });

test('GET /menu lists the 12 items', async () => {
  const r = await handle(req('GET', '/menu'), ctx());
  assert.equal(r.status, 200);
  assert.equal(r.body.items.length, 12);
});

test('staff need the right token: 401 without, 403 with a wrong one', () => {
  assert.equal(staffError({}, 'tok').status, 401);
  assert.equal(staffError({ authorization: 'Bearer nope' }, 'tok').status, 403);
  assert.equal(staffError({ authorization: 'Bearer tok' }, 'tok'), null);
  assert.equal(staffError({ authorization: 'Bearer tok' }, undefined).status, 403);
});

test('a menu edit through the router needs the staff token', async () => {
  const c = ctx();
  assert.equal((await handle(req('PUT', '/menu/items/latte', { body: { soldOut: true } }), c)).status, 401);
  const r = await handle(req('PUT', '/menu/items/latte', { headers: { authorization: 'Bearer tok' }, body: { soldOut: true } }), c);
  assert.equal(r.status, 200);
  assert.equal(r.body.soldOut, true);
});

test('a menu edit replaces the sizes and keeps the rest', async () => {
  const s = memoryStore(loadMenu());
  const r = await editItem(s, 'mocha', { sizes: { small: 525 } });
  assert.deepEqual(r.body.sizes, { small: 525 });
  assert.equal(r.body.name, 'Mocha');
  assert.equal((await editItem(s, 'nope', { soldOut: true })).status, 404);
});

test('a body that is not JSON is 400', async () => {
  const r = await handle({ method: 'POST', path: '/orders', headers: { 'idempotency-key': 'k' }, body: '{' }, ctx());
  assert.equal(r.status, 400);
});

test('an unknown API route is 404 and a page path is left to the caller', async () => {
  assert.equal((await handle(req('GET', '/orders/a/b/c'), ctx())).status, 404);
  assert.equal(await handle(req('GET', '/index.html'), ctx()), null);
});

test('pages come only from web/', () => {
  assert.ok(page('/'));
  assert.equal(page('/../package.json'), null);
  assert.equal(page('/nothing.html'), null);
});
