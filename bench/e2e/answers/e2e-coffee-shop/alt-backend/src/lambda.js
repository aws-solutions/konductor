'use strict';

// The Lambda entry of the alt backend (in-memory state per container; the alt answer tests the API, not the store).

const { Shop, route } = require('./shop.js');

const shop = Shop.fromFile(process.env.STAFF_TOKEN);
exports.handler = async (event) => {
  const headers = Object.fromEntries(Object.entries(event.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const out = route(shop, { method: event.requestContext.http.method, path: event.rawPath, headers, body: event.body || '' });
  return out ? { statusCode: out[0], body: JSON.stringify(out[1]) } : { statusCode: 404, body: '{"error":{"code":"not_found","message":"no route"}}' };
};
