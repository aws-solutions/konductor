'use strict';

// A second correct backend for the alt gate, written another way: one module, a route table of regular expressions,
// a Shop class holding the state, and errors thrown and caught at the edge.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const bad = (message) => new ApiError(400, 'invalid_request', message);

const TAX = 0.0825;
const NEXT = { received: ['preparing', 'cancelled'], preparing: ['ready'], ready: ['collected'], collected: [], cancelled: [] };
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

class Shop {
  constructor(menu, staffToken) {
    this.menu = new Map(menu.items.map((i) => [i.id, { ...i }]));
    this.currency = menu.currency;
    this.staffToken = staffToken;
    this.orders = new Map();
    this.keys = new Map();
  }

  static fromFile(staffToken, file = path.join(__dirname, '..', 'data', 'menu.json')) {
    return new Shop(JSON.parse(fs.readFileSync(file, 'utf8')), staffToken);
  }

  requireStaff(headers) {
    const h = headers.authorization;
    if (!h) throw new ApiError(401, 'unauthorized', 'staff only');
    const given = Buffer.from(h.replace(/^Bearer\s+/, ''));
    const want = Buffer.from(String(this.staffToken || ''));
    if (!this.staffToken || !h.startsWith('Bearer ') || given.length !== want.length || !crypto.timingSafeEqual(given, want)) throw new ApiError(403, 'forbidden', 'wrong staff token');
  }

  listMenu() { return { currency: this.currency, items: [...this.menu.values()] }; }

  place(body, key) {
    if (typeof key !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(key)) throw bad('bad Idempotency-Key');
    const b = body || {};
    if (typeof b.customerName !== 'string' || !b.customerName.trim() || b.customerName.length > 60) throw bad('bad customerName');
    if (!TIME.test(b.pickupTime || '')) throw bad('bad pickupTime');
    if (!Array.isArray(b.lines) || !b.lines.length) throw bad('no lines');
    if (b.notes !== undefined && (typeof b.notes !== 'string' || b.notes.length > 200)) throw bad('bad notes');
    const lines = b.lines.map((l) => {
      if (!l || !Number.isInteger(l.quantity) || l.quantity < 1) throw bad('bad quantity');
      const item = this.menu.get(l.itemId);
      if (!item) throw new ApiError(400, 'unknown_item', `unknown item ${l.itemId}`);
      if (!(l.size in item.sizes)) throw bad(`no size ${l.size}`);
      if (item.soldOut) throw new ApiError(409, 'sold_out', `${item.name} is sold out`);
      return { itemId: item.id, size: l.size, quantity: l.quantity, unitPriceCents: item.sizes[l.size], lineTotalCents: item.sizes[l.size] * l.quantity };
    });
    const print = JSON.stringify([b.customerName, b.pickupTime, b.notes, b.lines.map((l) => [l.itemId, l.size, l.quantity])]);
    const seen = this.keys.get(key);
    if (seen) {
      if (seen.print !== print) throw new ApiError(409, 'idempotency_conflict', 'key reused');
      return { ...this.orders.get(seen.id) };
    }
    if (b.pickupTime < '07:00' || b.pickupTime > '17:45') throw new ApiError(422, 'not_accepted', 'we take pickups from 07:00 to 17:45');
    if (lines.reduce((n, l) => n + l.quantity, 0) > 10) throw new ApiError(422, 'not_accepted', 'ten drinks at most');
    const subtotalCents = lines.reduce((n, l) => n + l.lineTotalCents, 0);
    const taxCents = Math.round(subtotalCents * TAX + 1e-9);
    const order = { id: `o-${crypto.randomUUID()}`, token: crypto.randomBytes(32).toString('hex'), status: 'received', customerName: b.customerName, pickupTime: b.pickupTime, lines, notes: b.notes, subtotalCents, taxCents, totalCents: subtotalCents + taxCents, createdAt: new Date().toISOString() };
    this.orders.set(order.id, order);
    this.keys.set(key, { id: order.id, print });
    return { ...order };
  }

  find(id, token) {
    const o = this.orders.get(id);
    if (!o || typeof token !== 'string' || token !== o.token) throw new ApiError(404, 'not_found', 'not found');
    const { token: _, ...shown } = o;
    return shown;
  }

  move(id, status) {
    if (!(status in NEXT)) throw bad('unknown status');
    const o = this.orders.get(id);
    if (!o) throw new ApiError(404, 'not_found', 'not found');
    if (!NEXT[o.status].includes(status)) throw new ApiError(409, 'invalid_transition', `${o.status} cannot become ${status}`);
    o.status = status;
    const { token: _, ...shown } = o;
    return shown;
  }

  edit(id, body) {
    const item = this.menu.get(id);
    if (!item) throw new ApiError(404, 'not_found', 'no such item');
    const b = body || {};
    if (b.sizes !== undefined && (typeof b.sizes !== 'object' || !Object.keys(b.sizes).length || Object.values(b.sizes).some((c) => !Number.isInteger(c) || c < 1))) throw bad('bad sizes');
    if (b.soldOut !== undefined && typeof b.soldOut !== 'boolean') throw bad('bad soldOut');
    if (b.name !== undefined && (typeof b.name !== 'string' || !b.name.trim())) throw bad('bad name');
    Object.assign(item, b.name !== undefined ? { name: b.name } : {}, b.sizes !== undefined ? { sizes: b.sizes } : {}, b.soldOut !== undefined ? { soldOut: b.soldOut } : {});
    return { ...item };
  }
}

// [method, path pattern, handler(shop, match, request) -> [status, body]]
const ROUTES = [
  ['GET', /^\/menu$/, (s) => [200, s.listMenu()]],
  ['POST', /^\/orders$/, (s, m, r) => [201, s.place(r.json(), r.headers['idempotency-key'])]],
  ['GET', /^\/orders\/([^/]+)$/, (s, m, r) => [200, s.find(decodeURIComponent(m[1]), r.headers['x-order-token'])]],
  ['POST', /^\/orders\/([^/]+)\/status$/, (s, m, r) => { s.requireStaff(r.headers); return [200, s.move(decodeURIComponent(m[1]), (r.json() || {}).status)]; }],
  ['PUT', /^\/menu\/items\/([^/]+)$/, (s, m, r) => { s.requireStaff(r.headers); return [200, s.edit(decodeURIComponent(m[1]), r.json())]; }],
];

/** [status, body] for an API request, or null when no route matches. */
function route(shop, { method, path: p, headers, body }) {
  const json = () => { if (!body) return undefined; try { return JSON.parse(body); } catch { throw bad('body is not JSON'); } };
  for (const [m, re, fn] of ROUTES) {
    const hit = method === m && re.exec(p);
    if (!hit) continue;
    try { return fn(shop, hit, { headers, json }); } catch (e) {
      if (e instanceof ApiError) return [e.status, { error: { code: e.code, message: e.message } }];
      throw e;
    }
  }
  return null;
}

module.exports = { Shop, ApiError, route };
