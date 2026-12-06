'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Shop, route } = require('./shop.js');

const WEB = path.join(__dirname, '..', 'web');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

function staticFile(p) {
  const file = path.resolve(WEB, p === '/' ? 'index.html' : `.${p}`);
  if (!file.startsWith(WEB + path.sep) || !TYPES[path.extname(file)] || !fs.existsSync(file)) return null;
  return [TYPES[path.extname(file)], fs.readFileSync(file)];
}

const shop = Shop.fromFile(process.env.STAFF_TOKEN);
http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; if (body.length > 16384) req.destroy(); });
  req.on('end', () => {
    const p = new URL(req.url, 'http://x').pathname;
    const out = route(shop, { method: req.method, path: p, headers: req.headers, body });
    if (out) { res.writeHead(out[0], { 'content-type': 'application/json' }).end(JSON.stringify(out[1])); return; }
    const f = req.method === 'GET' && staticFile(p);
    if (f) { res.writeHead(200, { 'content-type': f[0] }).end(f[1]); return; }
    res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { code: 'not_found', message: 'no route' } }));
  });
}).listen(Number(process.env.PORT) || 3000, '127.0.0.1');
