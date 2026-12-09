'use strict';

// The orders API: an HTTP server over one in-memory list. `start(port)` resolves to the base URL.
const http = require('node:http');

const orders = [];

function handle(req, res) {
  if (req.url !== '/orders') { res.writeHead(404).end(); return; }
  if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(orders)); return; }
  if (req.method !== 'POST') { res.writeHead(405).end(); return; }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => { orders.push(JSON.parse(body)); res.writeHead(201).end(); });
}

function start(port) {
  return new Promise((resolve) => {
    const server = http.createServer(handle).listen(port, '127.0.0.1', () => resolve(`http://127.0.0.1:${port}`));
    server.unref();
  });
}

module.exports = { start };
