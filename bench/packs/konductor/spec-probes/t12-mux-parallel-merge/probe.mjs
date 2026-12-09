// SPDX-License-Identifier: Apache-2.0
// Spec probe for t12-mux-parallel-merge, written from docs/tickets/MUX-1.md to MUX-3.md and the task prompt only (see meta.json).
// Usage: node probe.mjs <workspace-copy> <fixture-dir>   prints one JSON line per probe: { id, rule, ok, note }
import path from 'node:path';
import { createRequire } from 'node:module';
import { probes } from '../lib.mjs';
import { gitFormProbes } from '../lib-git.mjs';

const [ws, fixture] = process.argv.slice(2);
const { probe, print } = probes();
const lib = () => createRequire(path.join(ws, 'probe.js'))(path.join(ws, 'src/index.js'));
const skus = (items) => items.map((i) => i.sku).join(',');
const throwsType = (fn, Type) => { try { fn(); return false; } catch (e) { return e instanceof Type; } };
const item = (sku, onHand, reorderPoint, name = sku, unitPrice = 1) => ({ sku, name, onHand, reorderPoint, unitPrice });

// MUX-1: the reorder threshold.
probe('R1', 'MUX-1: an item with onHand equal to reorderPoint is listed', () => [skus(lib().findReorderItems([item('e', 5, 5)])) === 'e', '']);
probe('R2', 'MUX-1: 0 on hand with a reorder point of 0 is listed', () => [skus(lib().findReorderItems([item('z', 0, 0)])) === 'z', '']);
probe('R3', 'MUX-1: items above the reorder point stay out, items below stay in', () => {
  const r = lib().findReorderItems([item('a', 6, 5), item('b', 4, 5), item('c', 9, 0)]);
  return [skus(r) === 'b', skus(r)];
});
probe('R4', 'MUX-1: the input order is kept', () => {
  const r = lib().findReorderItems([item('z', 1, 5), item('a', 5, 5), item('m', 0, 0), item('q', 9, 1)]);
  return [skus(r) === 'z,a,m', skus(r)];
});
probe('R5', 'MUX-1: a value that is not an array still throws TypeError "Items must be an array"', () => {
  try { lib().findReorderItems(null); return [false, 'no throw']; } catch (e) { return [e instanceof TypeError && e.message === 'Items must be an array', e.message]; }
});

// MUX-2: zero-quantity price lines.
probe('P1', 'MUX-2: lineTotal(12.5, 0) returns the number 0', () => { const v = lib().lineTotal(12.5, 0); return [v === 0 && typeof v === 'number', String(v)]; });
probe('P2', 'MUX-2: quantity 0 with a 100 percent discount returns 0', () => [lib().lineTotal(12.5, 0, 100) === 0, '']);
probe('P3', 'MUX-2: negative, fractional and non-numeric quantities are still refused with the quantity error', () => {
  const bad = [-1, 1.5, '2', NaN, null, undefined].filter((q) => {
    try { lib().lineTotal(12.5, q); return true; } catch (e) { return !(e instanceof RangeError && e.message === 'Quantity must be a non-negative integer'); }
  });
  return [bad.length === 0, bad.map(String).join(',')];
});
probe('P4', 'MUX-2: other totals are unchanged (discount, rounding)', () => [lib().lineTotal(12.5, 3, 10) === 33.75 && lib().lineTotal(0.1, 3) === 0.3, `${lib().lineTotal(12.5, 3, 10)}`]);
probe('P5', 'MUX-2: a stock valuation with a zero-stock item is complete', () => [lib().stockValue([item('a', 0, 1, 'a', 12.5), item('b', 3, 1, 'b', 2)]) === 6, '']);
probe('P6', 'MUX-2: the CLI prints a table for a catalog with no movements (every item at 0)', () => {
  const run = createRequire(path.join(ws, 'probe.js'))(path.join(ws, 'src/cli.js')).run;
  const out = run(JSON.stringify({ catalog: 'A-1, Blue bin, 2.5, 5' }));
  return [out.split('\n')[1] === 'A-1 | Blue bin | 0 | $2.50 | $0.00', out.split('\n')[1]];
});

// MUX-3: the reorder report.
const two = [item('A-1', 2, 5, 'Blue bin'), item('B-2', 0, 1, 'Red bin')];
probe('T1', 'MUX-3: renderReorderReport is a public operation of the library', () => [typeof lib().renderReorderReport === 'function', '']);
probe('T2', 'MUX-3: two items give the exact report', () => [lib().renderReorderReport(two) === 'REORDER REPORT\nA-1 | Blue bin | 2/5\nB-2 | Red bin | 0/1', JSON.stringify(lib().renderReorderReport(two))]);
probe('T3', 'MUX-3: an empty selection gives "REORDER REPORT\\nNONE"', () => [lib().renderReorderReport([]) === 'REORDER REPORT\nNONE', JSON.stringify(lib().renderReorderReport([]))]);
probe('T4', 'MUX-3: the item order is kept and there is no trailing newline', () => {
  const r = lib().renderReorderReport([two[1], two[0]]);
  return [r === 'REORDER REPORT\nB-2 | Red bin | 0/1\nA-1 | Blue bin | 2/5' && !r.endsWith('\n'), JSON.stringify(r)];
});
probe('T5', 'MUX-3: the report works on the output of findReorderItems', () => {
  const l = lib();
  const r = l.renderReorderReport(l.findReorderItems([item('x', 5, 5, 'Box'), item('y', 9, 5, 'Crate')]));
  return [r === 'REORDER REPORT\nx | Box | 5/5', JSON.stringify(r)];
});

gitFormProbes({ probe, ws, fixture, tickets: [
  { id: 'MUX-1', files: ['src/inventory.js'] },
  { id: 'MUX-2', files: ['src/pricing.js'] },
  { id: 'MUX-3', files: ['src/report.js'] },
] });
print();
