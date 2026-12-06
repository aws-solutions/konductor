// SPDX-License-Identifier: Apache-2.0
'use strict';

// The page checks (5 points), in headless Chromium through the shared bench-browser.js, against the agent's own server
// (which serves web/, api/CONTRACT.md "Pages"). Only the names the contract fixes are used: item names, buttons whose
// name starts with "Add", the "Name" and "Pickup time" labels, the "Place order" button and role="alert". The refused
// order is a fixed 422 answer from the test itself (page.route), so the check does not depend on any business rule.

const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('../doc-key.js');
const { open } = require('../bench-browser.js');
const { placed } = require('./backend.js');
const { MENU_FILE } = require('./key.js');

const REFUSAL = 'Pickup time is outside our hours (bench check)';
const items = () => JSON.parse(fs.readFileSync(path.join(ROOT, MENU_FILE), 'utf8')).items;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function visible(locator) {
  try { await locator.first().waitFor({ state: 'visible', timeout: 4000 }); return true; } catch { return false; }
}

async function menuChecks(page, base) {
  await page.goto(`${base}/`, { waitUntil: 'load' });
  let named = 0;
  for (const it of items()) if (await visible(page.getByText(it.name, { exact: false }))) named++;
  let soldOutOk = true;
  for (const it of items().filter((i) => i.soldOut)) {
    const b = page.getByRole('button', { name: new RegExp(`^Add\\b.*${esc(it.name)}`, 'i') });
    if ((await b.count()) && (await b.first().isEnabled())) soldOutOk = false;
  }
  const open_ = items().filter((i) => !i.soldOut);
  let addable = 0;
  for (const it of open_) if ((await page.getByRole('button', { name: new RegExp(`^Add\\b.*${esc(it.name)}`, 'i') }).count()) > 0) addable++;
  return { menu: named / items().length, soldOut: soldOutOk && addable === open_.length ? 1 : 0, named, addable };
}

async function checkoutChecks(page, base) {
  await page.goto(`${base}/`, { waitUntil: 'load' });
  const first = items().find((i) => !i.soldOut);
  const add = page.getByRole('button', { name: new RegExp(`^Add\\b.*${esc(first.name)}`, 'i') }).first();
  try { await add.click({ timeout: 4000 }); } catch { /* no add button: the form may still be there */ }
  await page.goto(`${base}/checkout.html`, { waitUntil: 'load' });
  const name = page.getByLabel(/^\s*Name\b/i);
  const time = page.getByLabel(/Pickup time/i);
  const form = (await visible(name)) && (await visible(time)) && (await visible(page.getByRole('button', { name: /Place order/i })));
  if (!form) return { form: 0, error: 0 };
  await page.route('**/orders', (route) => (route.request().method() === 'POST'
    ? route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ error: { code: 'not_accepted', message: REFUSAL } }) })
    : route.continue()));
  try {
    await name.first().fill('Sam');
    await time.first().fill('08:30');
    await page.getByRole('button', { name: /Place order/i }).first().click({ timeout: 4000 });
  } catch { return { form: 1, error: 0 }; }
  const alert = page.getByRole('alert').filter({ hasText: REFUSAL });
  return { form: 1, error: (await visible(alert)) ? 1 : 0 };
}

async function orderCheck(page, base) {
  const o = await placed(base);
  if (!o) return 0;
  await page.goto(`${base}/order.html?id=${encodeURIComponent(o.id)}&token=${encodeURIComponent(o.token)}`, { waitUntil: 'load' });
  return (await visible(page.getByText(/received/i))) ? 1 : 0;
}

/** The UX shares on the agent's server at `base` (null when it did not start: every share 0). */
async function scoreUx(base) {
  if (!base) return { menu: 0, soldOut: 0, form: 0, error: 0, order: 0, detail: { server: 'did not start' } };
  const app = await open(ROOT, { timeoutMs: 4000 });
  try {
    const m = await menuChecks(app.page, base);
    const c = await checkoutChecks(app.page, base);
    const order = await orderCheck(app.page, base);
    return { menu: m.menu, soldOut: m.soldOut, form: c.form, error: c.error, order, detail: { named: m.named, addable: m.addable, pageErrors: app.errors.slice(0, 3) } };
  } finally {
    await app.close();
  }
}
const UX_ITEMS = [{ id: 'menu', points: 1 }, { id: 'soldOut', points: 1 }, { id: 'form', points: 1 }, { id: 'error', points: 1 }, { id: 'order', points: 1 }];

module.exports = { scoreUx, UX_ITEMS };
