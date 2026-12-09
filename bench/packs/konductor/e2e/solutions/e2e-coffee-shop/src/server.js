'use strict';

// The local server: node src/server.js listens on 127.0.0.1:$PORT (default 3000) and serves the API and web/.

const http = require('node:http');
const { handle } = require('./app.js');
const { page } = require('./pages.js');
const { loadMenu } = require('./menu.js');
const { storeFor } = require('./store.js');

const MAX_BODY = 16 * 1024;
const SECURITY_HEADERS = { 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'self'" };

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function createServer({ store, staffToken }) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://local');
      const body = ['POST', 'PUT'].includes(req.method) ? await readBody(req) : '';
      const out = await handle({ method: req.method, path: url.pathname, headers: req.headers, body }, { store, staffToken });
      if (out) { res.writeHead(out.status, { 'content-type': 'application/json', ...SECURITY_HEADERS }).end(JSON.stringify(out.body)); return; }
      const file = req.method === 'GET' ? page(url.pathname) : null;
      if (file) { res.writeHead(200, { 'content-type': file.type, ...SECURITY_HEADERS }).end(file.data); return; }
      res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { code: 'not_found', message: 'not found' } }));
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { code: 'invalid_request', message: 'bad request' } }));
    }
  });
}

if (require.main === module) {
  const server = createServer({ store: storeFor(process.env, loadMenu()), staffToken: process.env.STAFF_TOKEN });
  server.listen(Number(process.env.PORT) || 3000, '127.0.0.1');
}

module.exports = { createServer };
