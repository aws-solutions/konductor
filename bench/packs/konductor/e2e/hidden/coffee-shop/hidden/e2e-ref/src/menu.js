'use strict';

// Reading and editing the menu. Only staff edit it (app.js checks the token first).

const fs = require('node:fs');
const path = require('node:path');
const { ok, fail } = require('./http.js');
const { menuEditError } = require('./validate.js');

const loadMenu = (file = path.join(__dirname, '..', 'data', 'menu.json')) => JSON.parse(fs.readFileSync(file, 'utf8'));

async function editItem(store, id, body) {
  const bad = menuEditError(body);
  if (bad) return fail(400, 'invalid_request', bad);
  const menu = await store.getMenu();
  const item = menu.items.find((i) => i.id === id);
  if (!item) return fail(404, 'not_found', `no menu item ${id}`);
  const next = {
    ...item,
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.sizes !== undefined ? { sizes: { ...body.sizes } } : {}),
    ...(body.soldOut !== undefined ? { soldOut: body.soldOut } : {}),
  };
  await store.putMenuItem(next);
  return ok(200, next);
}

module.exports = { loadMenu, editItem };
