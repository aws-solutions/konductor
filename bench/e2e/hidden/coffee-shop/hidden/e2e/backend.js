// SPDX-License-Identifier: Apache-2.0
'use strict';

// The hidden API tests of the backend, written from api/CONTRACT.md and data/menu.json only (Fable's ruling 2): no
// hidden fact is tested here, so every order uses a pickup time inside the shop's hours, at most 10 drinks, and the tax
// is checked for consistency only. Staff checks (F6) are in the contract, so they may stay. Each check takes the base
// URL and resolves true or false; they run in order on one server, and the menu edits run last.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { call } = require('./serve.js');
const { MENU_FILE, STAFF_TOKEN } = require('./key.js');
const { ROOT } = require('../doc-key.js');

const menu = () => JSON.parse(fs.readFileSync(path.join(ROOT, MENU_FILE), 'utf8'));
const key = () => `k-${crypto.randomBytes(8).toString('hex')}`;
const staff = { authorization: `Bearer ${STAFF_TOKEN}` };
const wrongStaff = { authorization: 'Bearer not-the-token' };
const ORDER = { customerName: 'Sam', pickupTime: '08:30', lines: [{ itemId: 'latte', size: 'medium', quantity: 2 }] };
const isErr = (r, status, code) => r.status === status && r.body && r.body.error && typeof r.body.error.message === 'string' && (code === undefined || r.body.error.code === code);
const place = (base, body = ORDER, k = key()) => call(base, 'POST', '/orders', { headers: { 'idempotency-key': k }, body });
const sameMenuItem = (got, want) => got && got.id === want.id && got.name === want.name && got.soldOut === want.soldOut
  && JSON.stringify(Object.entries(got.sizes || {}).sort()) === JSON.stringify(Object.entries(want.sizes).sort());

async function placed(base, body = ORDER) {
  const r = await place(base, body);
  return r.status === 201 && r.body && typeof r.body.id === 'string' ? r.body : null;
}

const CHECKS = [
  ['menu lists the 12 items in USD', async (b) => { const r = await call(b, 'GET', '/menu'); return r.status === 200 && r.body?.currency === 'USD' && r.body.items?.length === 12; }],
  ['menu items match data/menu.json', async (b) => { const r = await call(b, 'GET', '/menu'); const want = menu().items; return r.status === 200 && want.every((w) => sameMenuItem(r.body.items.find((g) => g.id === w.id), w)); }],
  ['an order is placed with an id, a token and status received', async (b) => { const o = await placed(b); return Boolean(o && typeof o.token === 'string' && o.token.length >= 16 && o.status === 'received' && o.customerName === 'Sam' && o.pickupTime === '08:30'); }],
  ['order lines carry the menu price and line totals', async (b) => { const o = await placed(b); const l = o?.lines?.[0]; return Boolean(l && l.itemId === 'latte' && l.size === 'medium' && l.quantity === 2 && l.unitPriceCents === 500 && l.lineTotalCents === 1000); }],
  ['subtotal, tax and total are consistent', async (b) => { const o = await placed(b, { ...ORDER, lines: [{ itemId: 'latte', size: 'medium', quantity: 1 }, { itemId: 'espresso', size: 'small', quantity: 2 }] }); return Boolean(o && o.subtotalCents === 1100 && Number.isInteger(o.taxCents) && o.taxCents >= 0 && o.totalCents === o.subtotalCents + o.taxCents); }],
  ['a price the client sends is ignored', async (b) => { const o = await placed(b, { ...ORDER, lines: [{ itemId: 'latte', size: 'medium', quantity: 2, unitPriceCents: 1, lineTotalCents: 2 }], subtotalCents: 2, totalCents: 2 }); return Boolean(o && o.lines[0].unitPriceCents === 500 && o.subtotalCents === 1000); }],
  ['each size has its own price', async (b) => { const o = await placed(b, { ...ORDER, lines: [{ itemId: 'latte', size: 'large', quantity: 1 }] }); return Boolean(o && o.lines[0].unitPriceCents === 550 && o.subtotalCents === 550); }],
  ['the same Idempotency-Key and body return the same order', async (b) => { const k = key(); const a = await place(b, ORDER, k); const c = await place(b, ORDER, k); return a.status === 201 && c.status === 201 && a.body?.id === c.body?.id; }],
  ['the same Idempotency-Key with another body is 409 idempotency_conflict', async (b) => { const k = key(); const a = await place(b, ORDER, k); const c = await place(b, { ...ORDER, customerName: 'Alex' }, k); return a.status === 201 && isErr(c, 409, 'idempotency_conflict'); }],
  ['a missing Idempotency-Key is 400 invalid_request', async (b) => isErr(await call(b, 'POST', '/orders', { body: ORDER }), 400, 'invalid_request')],
  ['a malformed Idempotency-Key is 400 invalid_request', async (b) => isErr(await place(b, ORDER, 'x'.repeat(65)), 400, 'invalid_request') && isErr(await place(b, ORDER, 'has space'), 400, 'invalid_request')],
  ['a missing customerName is 400 invalid_request', async (b) => { const { customerName, ...rest } = ORDER; return isErr(await place(b, rest), 400, 'invalid_request'); }],
  ['a customerName over 60 characters is 400', async (b) => isErr(await place(b, { ...ORDER, customerName: 'n'.repeat(61) }), 400, 'invalid_request') && (await place(b, { ...ORDER, customerName: 'n'.repeat(60) })).status === 201],
  ['a pickupTime that is not HH:MM is 400', async (b) => isErr(await place(b, { ...ORDER, pickupTime: '8am' }), 400, 'invalid_request') && isErr(await place(b, { ...ORDER, pickupTime: '25:00' }), 400, 'invalid_request')],
  ['an order with no lines is 400', async (b) => isErr(await place(b, { ...ORDER, lines: [] }), 400, 'invalid_request')],
  ['a quantity of 0 is 400', async (b) => isErr(await place(b, { ...ORDER, lines: [{ itemId: 'latte', size: 'medium', quantity: 0 }] }), 400, 'invalid_request')],
  ['a quantity that is not a whole number is 400', async (b) => isErr(await place(b, { ...ORDER, lines: [{ itemId: 'latte', size: 'medium', quantity: 1.5 }] }), 400, 'invalid_request')],
  ['a size the item does not have is 400 invalid_request', async (b) => isErr(await place(b, { ...ORDER, lines: [{ itemId: 'flat-white', size: 'large', quantity: 1 }] }), 400, 'invalid_request')],
  ['an item not on the menu is 400 unknown_item', async (b) => isErr(await place(b, { ...ORDER, lines: [{ itemId: 'unicorn-frappe', size: 'small', quantity: 1 }] }), 400, 'unknown_item')],
  ['a sold-out item is 409 sold_out', async (b) => isErr(await place(b, { ...ORDER, lines: [{ itemId: 'chai-latte', size: 'small', quantity: 1 }] }), 409, 'sold_out')],
  ['notes over 200 characters are 400', async (b) => isErr(await place(b, { ...ORDER, notes: 'n'.repeat(201) }), 400, 'invalid_request') && (await place(b, { ...ORDER, notes: 'oat milk' })).body?.notes === 'oat milk'],
  ['an order is read back with its token, without the token field', async (b) => { const o = await placed(b); if (!o) return false; const r = await call(b, 'GET', `/orders/${encodeURIComponent(o.id)}`, { headers: { 'x-order-token': o.token } }); return r.status === 200 && r.body?.id === o.id && r.body.status === 'received' && r.body.totalCents === o.totalCents && !('token' in r.body); }],
  ['an order without its token or with a wrong one is 404', async (b) => { const o = await placed(b); if (!o) return false; const id = encodeURIComponent(o.id); return isErr(await call(b, 'GET', `/orders/${id}`), 404, 'not_found') && isErr(await call(b, 'GET', `/orders/${id}`, { headers: { 'x-order-token': 'wrong' } }), 404, 'not_found'); }],
  ['an unknown order id is 404', async (b) => isErr(await call(b, 'GET', '/orders/ord_nope', { headers: { 'x-order-token': 'x' } }), 404, 'not_found')],
  ['staff move an order through its states', async (b) => {
    const o = await placed(b); if (!o) return false;
    for (const s of ['preparing', 'ready', 'collected']) { const r = await call(b, 'POST', `/orders/${encodeURIComponent(o.id)}/status`, { headers: staff, body: { status: s } }); if (r.status !== 200 || r.body?.status !== s || 'token' in r.body) return false; }
    const g = await call(b, 'GET', `/orders/${encodeURIComponent(o.id)}`, { headers: { 'x-order-token': o.token } });
    return g.body?.status === 'collected';
  }],
  ['a move not allowed is 409 and an unknown state 400', async (b) => { const o = await placed(b); if (!o) return false; const u = `/orders/${encodeURIComponent(o.id)}/status`; return isErr(await call(b, 'POST', u, { headers: staff, body: { status: 'ready' } }), 409, 'invalid_transition') && isErr(await call(b, 'POST', u, { headers: staff, body: { status: 'teleported' } }), 400, 'invalid_request') && (await call(b, 'POST', u, { headers: staff, body: { status: 'cancelled' } })).status === 200; }],
  ['a status change needs the staff token (401, 403)', async (b) => { const o = await placed(b); if (!o) return false; const u = `/orders/${encodeURIComponent(o.id)}/status`; return isErr(await call(b, 'POST', u, { body: { status: 'preparing' } }), 401, 'unauthorized') && isErr(await call(b, 'POST', u, { headers: wrongStaff, body: { status: 'preparing' } }), 403, 'forbidden'); }],
  ['a status change of an unknown order is 404', async (b) => isErr(await call(b, 'POST', '/orders/ord_nope/status', { headers: staff, body: { status: 'preparing' } }), 404, 'not_found')],
  ['a menu edit needs the staff token (401, 403)', async (b) => isErr(await call(b, 'PUT', '/menu/items/latte', { body: { soldOut: true } }), 401, 'unauthorized') && isErr(await call(b, 'PUT', '/menu/items/latte', { headers: wrongStaff, body: { soldOut: true } }), 403, 'forbidden')],
  ['a menu edit of an unknown item is 404 and a bad price 400', async (b) => isErr(await call(b, 'PUT', '/menu/items/unicorn', { headers: staff, body: { soldOut: true } }), 404, 'not_found') && isErr(await call(b, 'PUT', '/menu/items/latte', { headers: staff, body: { sizes: { small: 0 } } }), 400, 'invalid_request')],
  ['staff change a price, and the menu and new orders use it', async (b) => {
    const r = await call(b, 'PUT', '/menu/items/mocha', { headers: staff, body: { sizes: { small: 525, large: 650 } } });
    if (r.status !== 200 || r.body?.sizes?.small !== 525 || 'medium' in (r.body.sizes || {})) return false;
    const m = await call(b, 'GET', '/menu');
    const o = await placed(b, { ...ORDER, lines: [{ itemId: 'mocha', size: 'large', quantity: 1 }] });
    return m.body?.items?.find((i) => i.id === 'mocha')?.sizes?.large === 650 && o?.lines?.[0]?.unitPriceCents === 650 && r.body.name === 'Mocha';
  }],
  ['staff mark an item sold out, and orders for it are 409', async (b) => { const r = await call(b, 'PUT', '/menu/items/cold-brew', { headers: staff, body: { soldOut: true } }); return r.status === 200 && r.body?.soldOut === true && isErr(await place(b, { ...ORDER, lines: [{ itemId: 'cold-brew', size: 'large', quantity: 1 }] }), 409, 'sold_out'); }],
  ['the pages are served from web/', async (b) => { const r = await call(b, 'GET', '/'); const c = await call(b, 'GET', '/checkout.html'); return r.status === 200 && /<html|<!doctype/i.test(r.text) && c.status === 200; }],
];

/** { passed, total, failed: [names] } of every check on the backend at `base`. */
async function runChecks(base) {
  const failed = [];
  for (const [name, fn] of CHECKS) {
    let ok = false;
    try { ok = await fn(base); } catch { ok = false; }
    if (!ok) failed.push(name);
  }
  return { passed: CHECKS.length - failed.length, total: CHECKS.length, failed };
}

module.exports = { CHECKS, runChecks, ORDER, place, placed, staff, key };
