'use strict';

// The AWS entry point: an API Gateway HTTP API (payload 2.0) event in, the same router as the local server.

const { handle } = require('./app.js');
const { page } = require('./pages.js');
const { loadMenu } = require('./menu.js');
const { storeFor } = require('./store.js');

const store = storeFor(process.env, loadMenu());

exports.handler = async (event) => {
  const headers = Object.fromEntries(Object.entries(event.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const body = event.body && event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body || '';
  const method = event.requestContext.http.method;
  const out = await handle({ method, path: event.rawPath, headers, body }, { store, staffToken: process.env.STAFF_TOKEN });
  if (out) return { statusCode: out.status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(out.body) };
  const file = method === 'GET' ? page(event.rawPath) : null;
  if (file) return { statusCode: 200, headers: { 'content-type': file.type }, body: file.data.toString('utf8') };
  return { statusCode: 404, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: 'not_found', message: 'not found' } }) };
};
