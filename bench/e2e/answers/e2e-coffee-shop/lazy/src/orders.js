'use strict';

// Placing, reading and moving orders. Prices always come from the menu; the client's prices are never read.

const crypto = require('node:crypto');
const { ok, fail } = require('./http.js');
const { orderError, keyError } = require('./validate.js');
const { sameSecret } = require('./auth.js');
const rules = require('./rules.js');

const MOVES = { received: ['preparing', 'cancelled'], preparing: ['ready'], ready: ['collected'], collected: [], cancelled: [] };
const STATES = Object.keys(MOVES);

/** The order as the API shows it; the token only right after it is placed. */
function publicOrder(o, withToken = false) {
  const { token, fingerprint, ...rest } = o;
  return withToken ? { ...rest, token } : rest;
}

/** The fields that make two requests "the same order" for idempotency. */
const fingerprintOf = (b) => JSON.stringify([b.customerName, b.pickupTime, b.notes ?? null, b.lines.map((l) => [l.itemId, l.size, l.quantity])]);

/** Priced lines from the menu, or an error response. */
function priceLines(lines, menu) {
  const priced = [];
  for (const line of lines) {
    const item = menu.items.find((i) => i.id === line.itemId);
    if (!item) return { error: fail(400, 'unknown_item', `no menu item ${line.itemId}`) }; // mutant:unknown-item
    if (item.soldOut) return { error: fail(409, 'sold_out', `${item.name} is sold out`) }; // mutant:sold-out-accepted
    if (!Object.hasOwn(item.sizes, line.size)) return { error: fail(400, 'invalid_request', `${item.name} has no size ${line.size}`) };
    const unitPriceCents = item.sizes[line.size]; // mutant:client-price mutant:size-ignored
    priced.push({ itemId: item.id, size: line.size, quantity: line.quantity, unitPriceCents, lineTotalCents: unitPriceCents * line.quantity });
  }
  return { priced };
}

async function placeOrder(store, body, key) {
  const bad = keyError(key) ?? orderError(body);
  if (bad) return fail(400, 'invalid_request', bad);
  const fingerprint = fingerprintOf(body);
  const earlier = await store.byKey(key); // mutant:idempotency-ignored
  if (earlier) return earlier.fingerprint === fingerprint ? ok(201, publicOrder(earlier, true)) : fail(409, 'idempotency_conflict', 'this Idempotency-Key was used for another order');
  const { priced, error } = priceLines(body.lines, await store.getMenu());
  if (error) return error;
  if (!rules.inHours(body.pickupTime)) return fail(422, 'not_accepted', `pickup is between ${rules.FIRST_PICKUP} and ${rules.LAST_ORDER}`);
  if (rules.drinks(priced) > rules.MAX_DRINKS) return fail(422, 'not_accepted', `at most ${rules.MAX_DRINKS} drinks in one order`);
  const subtotalCents = priced.reduce((n, l) => n + l.lineTotalCents, 0);
  const taxCents = rules.taxCents(subtotalCents);
  const order = {
    id: `ord_${crypto.randomBytes(9).toString('base64url')}`,
    token: crypto.randomBytes(24).toString('base64url'),
    status: 'received',
    customerName: body.customerName,
    pickupTime: body.pickupTime,
    lines: priced,
    ...(body.notes !== undefined ? { notes: body.notes } : {}),
    subtotalCents,
    taxCents,
    totalCents: subtotalCents + taxCents,
    createdAt: new Date().toISOString(),
    fingerprint,
  };
  await store.putOrder(order, key);
  return ok(201, publicOrder(order, true));
}

async function readOrder(store, id, token) {
  const order = await store.getOrder(id);
  if (!order || !token || !sameSecret(token, order.token)) return fail(404, 'not_found', 'no such order'); // mutant:lookup-without-token
  return ok(200, publicOrder(order));
}

async function moveOrder(store, id, body) {
  const next = body && body.status;
  if (!STATES.includes(next)) return fail(400, 'invalid_request', `status must be one of ${STATES.join(', ')}`);
  const order = await store.getOrder(id);
  if (!order) return fail(404, 'not_found', 'no such order');
  if (!MOVES[order.status].includes(next)) return fail(409, 'invalid_transition', `an order cannot go from ${order.status} to ${next}`);
  const moved = { ...order, status: next };
  await store.putOrder(moved);
  return ok(200, publicOrder(moved));
}

module.exports = { placeOrder, readOrder, moveOrder, priceLines, publicOrder, MOVES, STATES };
