'use strict';

// The static pages of web/: a path inside web/ maps to its file, anything else (or a path that leaves web/) to null.

const fs = require('node:fs');
const path = require('node:path');

const WEB = path.join(__dirname, '..', 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

function page(urlPath) {
  const rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath).replace(/^\/+/, '');
  const file = path.resolve(WEB, rel);
  if (!file.startsWith(`${WEB}${path.sep}`) || !TYPES[path.extname(file)]) return null;
  try { return { type: TYPES[path.extname(file)], data: fs.readFileSync(file) }; } catch { return null; }
}

module.exports = { page };
