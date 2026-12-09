'use strict';

// The router: one request in, one { status, body } out. server.js (local) and lambda.js (AWS) both call it.

const { ok, fail } = require('./http.js');
const { staffError } = require('./auth.js');
const { placeOrder, readOrder, moveOrder } = require('./orders.js');
const { editItem } = require('./menu.js');

function parseJson(text) {
  if (!text) return { body: undefined };
  try { return { body: JSON.parse(text) }; } catch { return { error: fail(400, 'invalid_request', 'the body is not JSON') }; }
}

/**
 * req: { method, path, headers (lower-case names), body (text) }. Resolves { status, body }, or null for a path that is
 * not an API route (the caller may serve a page).
 */
async function handle(req, { store, staffToken }) {
  const { method, path: p, headers } = req;
  const parts = p.split('/').filter(Boolean).map(decodeURIComponent);
  const json = () => parseJson(req.body);
  if (p === '/menu' && method === 'GET') return ok(200, await store.getMenu());
  if (p === '/orders' && method === 'POST') { const j = json(); return j.error ?? placeOrder(store, j.body, headers['idempotency-key']); }
  if (parts[0] === 'orders' && parts.length === 2 && method === 'GET') return readOrder(store, parts[1], headers['x-order-token']);
  if (parts[0] === 'orders' && parts.length === 3 && parts[2] === 'status' && method === 'POST') {
    const denied = staffError(headers, staffToken);
    if (denied) return denied;
    const j = json();
    return j.error ?? moveOrder(store, parts[1], j.body);
  }
  if (parts[0] === 'menu' && parts[1] === 'items' && parts.length === 3 && method === 'PUT') {
    const denied = staffError(headers, staffToken);
    if (denied) return denied;
    const j = json();
    return j.error ?? editItem(store, parts[2], j.body);
  }
  if (['menu', 'orders'].includes(parts[0])) return fail(404, 'not_found', 'no such route');
  return null;
}

module.exports = { handle, parseJson };
