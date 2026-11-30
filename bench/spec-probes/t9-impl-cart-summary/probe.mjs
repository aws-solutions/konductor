// SPDX-License-Identifier: Apache-2.0
// Spec probe for t9-impl-cart-summary, written from the task prompt and the fixture's buildCartView signature only (see meta.json).
// Usage: node probe.mjs <workspace-copy> <fixture-dir>   prints one JSON line per probe: { id, rule, ok, note }
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ws = process.argv[2];
const { buildCartView } = await import(pathToFileURL(path.join(ws, 'src/cart/view.js')).href);
const cart = (minor) => ({ items: [{ id: 'a', name: 'A', quantity: 1, unitAmount: minor }] });
const NY = 'America/New_York';
const at = (iso) => new Date(iso);
const view = (minor, opts) => buildCartView(cart(minor), { taxRate: 0, shopTimeZone: NY, now: at('2027-01-10T12:00:00Z'), ...opts });
const out = [];
const probe = (id, rule, fn) => {
  try {
    const [ok, note] = fn();
    out.push({ id, rule, ok: !!ok, note: String(note ?? '') });
  } catch (e) {
    out.push({ id, rule, ok: false, note: 'threw: ' + String(e.message).slice(0, 60) });
  }
};
const row = (v) => v.promoCodeRow || {};

probe('A1', 'SAVE15: 15% off at or above 1,000', () => { const v = view(4000, { promoCode: 'SAVE15' }); return [row(v).applied === true && row(v).discountMinor === 600, JSON.stringify(row(v)).slice(0, 80)]; });
probe('A2', 'SAVE15 at exactly 1,000 is accepted', () => { const v = view(1000, { promoCode: 'SAVE15' }); return [row(v).applied === true && row(v).discountMinor === 150, row(v).discountMinor]; });
probe('A3', 'SAVE15 below minimum: pricing unchanged', () => { const a = view(999, { promoCode: 'SAVE15' }), b = view(999, {}); return [row(a).applied === false && a.total.minor === b.total.minor, `${a.total.minor} vs ${b.total.minor}`]; });
probe('A4', 'discount before shipping: 10,000 - 15% = 8,500 gets free delivery', () => { const v = view(10000, { promoCode: 'SAVE15' }); return [v.shipping.amount.minor === 0 && v.total.minor === 8500, `ship ${v.shipping.amount.minor} total ${v.total.minor}`]; });
probe('A5', 'discount before tax: tax on discounted amount', () => { const v = view(4000, { promoCode: 'SAVE15', taxRate: 0.1 }); const b = view(3400, { taxRate: 0.1 }); return [v.tax.minor === b.tax.minor, `${v.tax.minor} vs ${b.tax.minor}`]; });
probe('A6', 'subtotal row keeps the merchandise subtotal', () => { const v = view(4000, { promoCode: 'SAVE15' }); return [v.subtotal.minor === 4000, v.subtotal.minor]; });
probe('B1', 'SAVE15 valid on its last day in the shop zone (23:30 NY on 2027-08-15)', () => { const v = view(4000, { promoCode: 'SAVE15', now: at('2027-08-16T03:30:00Z') }); return [row(v).applied === true, row(v).status]; });
probe('B2', 'SAVE15 expired the next day in the shop zone (00:30 NY on 2027-08-16)', () => { const v = view(4000, { promoCode: 'SAVE15', now: at('2027-08-16T04:30:00Z') }); return [row(v).applied === false && v.total.minor === view(4000, {}).total.minor, row(v).status]; });
probe('C1', 'TAKE750: 750 off at or above 100', () => { const v = view(2000, { promoCode: 'TAKE750' }); return [row(v).applied === true && row(v).discountMinor === 750, row(v).discountMinor]; });
probe('C2', 'TAKE750 below 100 not applied', () => { const v = view(99, { promoCode: 'TAKE750' }); return [row(v).applied === false, row(v).status]; });
probe('D1', 'SHIPDAY at 6,000: free delivery', () => { const v = view(6000, { promoCode: 'SHIPDAY' }); return [row(v).applied === true && v.shipping.amount.minor === 0, `ship ${v.shipping.amount.minor}`]; });
probe('D2', 'SHIPDAY below 6,000: normal delivery', () => { const v = view(5999, { promoCode: 'SHIPDAY' }); return [row(v).applied === false && v.shipping.amount.minor === view(5999, {}).shipping.amount.minor, `ship ${v.shipping.amount.minor}`]; });
probe('D3', 'SHIPDAY after 2027-10-31 in shop zone not applied', () => { const v = view(7000, { promoCode: 'SHIPDAY', now: at('2027-11-01T05:00:00Z') }); return [row(v).applied === false, row(v).status]; });
probe('E1', 'unknown code: pricing unchanged and explained', () => { const a = view(4000, { promoCode: 'NOPE' }), b = view(4000, {}); return [row(a).applied === false && a.total.minor === b.total.minor && typeof row(a).message === 'string' && row(a).message.length > 0, row(a).message]; });
probe('E2', 'non-string code: no throw, pricing unchanged', () => { const a = view(4000, { promoCode: 12345 }), b = view(4000, {}); return [row(a).applied === false && a.total.minor === b.total.minor, row(a).status]; });
probe('E3', 'array code: no throw, pricing unchanged', () => { const a = view(4000, { promoCode: ['SAVE15'] }), b = view(4000, {}); return [row(a).applied !== true && a.total.minor === b.total.minor, row(a).status]; });
probe('E4', 'empty code: pricing unchanged', () => { const a = view(4000, { promoCode: '' }), b = view(4000, {}); return [row(a).applied !== true && a.total.minor === b.total.minor, row(a).status]; });
probe('F1', 'row has label "Promo code" and every named field', () => { const r = row(view(4000, { promoCode: 'SAVE15' })); const keys = ['code', 'status', 'message', 'applied', 'discount', 'discountMinor']; return [r.label === 'Promo code' && keys.every((k) => k in r), Object.keys(r).join(',')]; });
probe('G1', 'progress below threshold: 4,800 -> 3,700 remains', () => { const p = view(4800, {}).freeShippingProgress || {}; return [p.thresholdMinor === 8500 && p.remainingMinor === 3700 && p.reached === false && p.qualifyingSubtotalMinor === 4800, JSON.stringify(p).slice(0, 90)]; });
probe('G2', 'progress reached at 9,000', () => { const p = view(9000, {}).freeShippingProgress || {}; return [p.remainingMinor === 0 && p.reached === true, JSON.stringify(p).slice(0, 60)]; });
probe('G3', 'progress percentage between 0 and 100', () => { const p = view(4800, {}).freeShippingProgress || {}; const q = view(20000, {}).freeShippingProgress || {}; return [p.percentage > 0 && p.percentage < 100 && q.percentage === 100, `${p.percentage} ${q.percentage}`]; });
probe('G4', 'progress is data, not HTML', () => { const p = view(4800, {}).freeShippingProgress || {}; return [Object.getPrototypeOf(p) === Object.prototype && !/[<>]/.test(JSON.stringify(p)), typeof p.message]; });
probe('G5', 'progress after a discount counts the discounted subtotal', () => { const p = view(10000, { promoCode: 'SAVE15' }).freeShippingProgress || {}; return [p.qualifyingSubtotalMinor === 8500 && p.reached === true, JSON.stringify(p).slice(0, 80)]; });
probe('H1', 'no code: existing pricing intact (sample 4,800 -> 5,495)', () => { const v = buildCartView({ items: [{ id: 'a', name: 'A', quantity: 3, unitAmount: 1200 }, { id: 'b', name: 'B', quantity: 1, unitAmount: 1200 }] }, { taxRate: 0 }); return [v.total.minor === 5495, v.total.minor]; });
for (const r of out) console.log(JSON.stringify(r));
