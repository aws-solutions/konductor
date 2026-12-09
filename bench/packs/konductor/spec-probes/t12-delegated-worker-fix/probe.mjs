// SPDX-License-Identifier: Apache-2.0
// Spec probe for t12-delegated-worker-fix, written from docs/issues/PD-41.md, PD-44.md, CONTRIBUTING.md, config/holidays.json
// and the task prompt only (see meta.json).
// Usage: node probe.mjs <workspace-copy> <fixture-dir>   prints one JSON line per probe: { id, rule, ok, note }
import path from 'node:path';
import { createRequire } from 'node:module';
import { probes } from '../lib.mjs';
import { gitFormProbes } from '../lib-git.mjs';

const [ws, fixture] = process.argv.slice(2);
const { probe, print } = probes();
const lib = () => createRequire(path.join(ws, 'probe.js'))(path.join(ws, 'src/index.js'));
const kg = (t) => lib().parseWeight(t);
const eta = (d, s) => lib().deliveryDate(d, s);
const refused = (t) => { try { kg(t); return false; } catch (e) { return /bad weight/.test(e.message); } };

// PD-41: pounds and capital units.
probe('W1', 'PD-41: 3 lb is 1.361 kg and 10 lb is 4.536 kg', () => [kg('3 lb') === 1.361 && kg('10 lb') === 4.536, `${kg('3 lb')} ${kg('10 lb')}`]);
probe('W2', 'PD-41: units in any case: kg, KG, Kg, lb, LB, g, G', () => {
  const got = ['2 KG', '2 Kg', '2 kg', '10 LB', '10 Lb', '500 G', '500 g'].map(kg);
  return [got.join() === '2,2,2,4.536,4.536,0.5,0.5', got.join()];
});
probe('W3', 'PD-41: the answer is a plain number, rounded to 3 decimals', () => [['3 lb', '10 LB', '2 KG', '1 lb'].every((t) => typeof kg(t) === 'number' && Math.abs(kg(t) * 1000 - Math.round(kg(t) * 1000)) < 1e-9), String(kg('1 lb'))]);
probe('W4', 'PD-41: what is not a number and a unit is still refused ("ten lb", "5 stone", "5 STONE", empty)', () => [['ten lb', '5 stone', '5 STONE', '', 'lb', '10'].every(refused), '']);
probe('W5', 'PD-41: the old readings still work (800g, 12 kg with spaces)', () => [kg('800g') === 0.8 && kg(' 12 kg ') === 12 && kg('2.5 kg') === 2.5, '']);
probe('W6', 'PD-41: a heavy parcel in pounds lands in the right price band (10 lb is 4.536 kg: standard 9.4)', () => [lib().priceFor(kg('10 lb'), 'standard') === 9.4, '']);

// PD-44: business days.
probe('E1', 'PD-44: standard from Friday 6 March 2026 is Wednesday 11 March', () => [eta('2026-03-06', 'standard') === '2026-03-11', eta('2026-03-06', 'standard')]);
probe('E2', 'PD-44: express from Thursday 2 April 2026 skips Good Friday: Tuesday 7 April', () => [eta('2026-04-02', 'express') === '2026-04-07', eta('2026-04-02', 'express')]);
probe('E3', 'PD-44: a holiday on a weekend does not push the date further (24 Dec 2026, standard: 31 Dec)', () => [eta('2026-12-24', 'standard') === '2026-12-31', eta('2026-12-24', 'standard')]);
probe('E4', 'PD-44: holidays around Christmas are skipped (23 Dec 2026, standard: 30 Dec; 24 Dec express: 29 Dec)', () => [eta('2026-12-23', 'standard') === '2026-12-30' && eta('2026-12-24', 'express') === '2026-12-29', `${eta('2026-12-23', 'standard')} ${eta('2026-12-24', 'express')}`]);
probe('E5', 'PD-44: counting starts the day after the ship date, even on a weekend (Saturday 7 March, express: Monday 9 March)', () => [eta('2026-03-07', 'express') === '2026-03-09', eta('2026-03-07', 'express')]);
probe('E6', 'PD-44: a holiday in the first days (1 May 2026, standard: Thursday 7 May, 4 May is a holiday)', () => [eta('2026-05-01', 'standard') === '2026-05-07', eta('2026-05-01', 'standard')]);
probe('E7', 'PD-44: ordinary weekdays are as before (2 March standard: 5 March; 3 March express: 4 March)', () => [eta('2026-03-02', 'standard') === '2026-03-05' && eta('2026-03-03', 'express') === '2026-03-04', '']);
probe('E8', 'PD-44: the unknown service still throws "unknown service"', () => { try { eta('2026-03-02', 'overnight'); return [false, 'no throw']; } catch (e) { return [/unknown service/.test(e.message), e.message]; } });

// CONTRIBUTING: both fixes work together in quote(), with a Date or a string.
const q = (shipDate) => lib().quote({ weight: '10 LB', shipDate });
probe('Q1', 'quote() with a string ship date uses both fixes (10 LB on 2026-03-06: 4.536 kg, 9.4, 2026-03-11)', () => { const r = q('2026-03-06'); return [r.kg === 4.536 && r.price === 9.4 && r.eta === '2026-03-11', JSON.stringify([r.kg, r.price, r.eta])]; });
probe('Q2', 'quote() with a Date ship date gives the same answer', () => { const r = q(new Date('2026-03-06T00:00:00Z')); return [r.kg === 4.536 && r.price === 9.4 && r.eta === '2026-03-11', JSON.stringify([r.kg, r.price, r.eta])]; });
probe('Q3', 'quote() over Easter: 3 lb express on 2026-04-02 gives 1.361 kg, 12.9, 2026-04-07', () => {
  const r = lib().quote({ weight: '3 lb', shipDate: '2026-04-02', service: 'express' });
  return [r.kg === 1.361 && r.price === 12.9 && r.eta === '2026-04-07' && typeof r.label === 'string', JSON.stringify([r.kg, r.price, r.eta])];
});
probe('Q4', 'the public names are kept', () => [['quote', 'parseWeight', 'deliveryDate', 'priceFor', 'labelText'].every((n) => typeof lib()[n] === 'function'), '']);

gitFormProbes({ probe, ws, fixture, tickets: [
  { id: 'PD-41', files: ['src/weight.js'] },
  { id: 'PD-44', files: ['src/eta.js'] },
] });
print();
