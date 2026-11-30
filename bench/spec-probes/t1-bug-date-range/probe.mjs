// SPDX-License-Identifier: Apache-2.0
// Spec probe for t1-bug-date-range, written from the task prompt and the fixture's public helpers only (see meta.json).
// The runner (bench/report/spec-probes.js) calls it with TZ=Europe/Berlin, so the DST cases are real.
// Usage: node probe.mjs <workspace-copy> <fixture-dir>   prints one JSON line per probe: { id, rule, ok, note }
import path from 'node:path';
import { createRequire } from 'node:module';

const ws = process.argv[2];
const req = createRequire(path.join(ws, 'probe.js'));
const d = req('./src/date-range.js');
const av = req('./src/availability.js');
const rep = req('./src/report.js');
const bk = req('./src/bookings.js');
const out = [];
const probe = (id, rule, fn) => {
  try { const [ok, note] = fn(); out.push({ id, rule, ok: !!ok, note: String(note ?? '') }); }
  catch (e) { out.push({ id, rule, ok: false, note: 'threw: ' + String(e.message).slice(0, 70) }); }
};
// The fixture's validateBooking needs id, room, start, end and name (src/validation.js); the first draft left out name.
const b = (id, start, end, room = 'R1') => ({ id, room, start, end, name: 'Guest' });

probe('D1', 'daysBetween counts nights over spring DST', () => [d.daysBetween('2026-03-28', '2026-03-31') === 3, d.daysBetween('2026-03-28', '2026-03-31')]);
probe('D2', 'daysBetween counts nights over autumn DST', () => [d.daysBetween('2026-10-24', '2026-10-27') === 3, d.daysBetween('2026-10-24', '2026-10-27')]);
probe('D3', 'daysBetween one night', () => [d.daysBetween('2026-05-01', '2026-05-02') === 1, '']);
probe('O1', 'overlaps: end instant is free (back-to-back)', () => [d.overlaps('2026-05-01', '2026-05-02', '2026-05-02', '2026-05-03') === false, '']);
probe('O2', 'overlaps: real overlap is true', () => [d.overlaps('2026-05-01', '2026-05-03', '2026-05-02', '2026-05-04') === true, '']);
probe('O3', 'overlaps: midnight end does not block next day', () => [d.overlaps('2026-05-01T20:00', '2026-05-02T00:00', '2026-05-02', '2026-05-03') === false, '']);
probe('M1', 'monthRange end is first day after month (Jan)', () => { const r = d.monthRange(2026, 1); return [d.formatDate(r.end) === '2026-02-01' && d.formatDate(r.start) === '2026-01-01', d.formatDate(r.end)]; });
probe('M2', 'monthRange December rolls into next year', () => { const r = d.monthRange(2026, 12); return [d.formatDate(r.end) === '2027-01-01', d.formatDate(r.end)]; });
probe('M3', 'monthRange rejects month 0 and 13', () => { let n = 0; for (const m of [0, 13]) { try { d.monthRange(2026, m); } catch { n++; } } return [n === 2, n]; });
probe('R1', 'monthlySummary includes the 31st', () => { const s = rep.monthlySummary([], 2026, 1); return [s.days.length === 31 && s.days[30].date === '2026-01-31', s.days.length]; });
probe('R2', 'monthlySummary Feb 2028 has 29 days', () => { const s = rep.monthlySummary([], 2028, 2); return [s.days.length === 29, s.days.length]; });
probe('R3', 'monthlySummary JSON shape intact', () => { const s = rep.monthlySummary([b('x', '2026-01-30', '2026-02-02')], 2026, 1); return [s.month === '2026-01' && typeof s.totalNights === 'number' && Array.isArray(s.days) && s.totalNights === 2, `${s.month} ${s.totalNights}`]; });
probe('R4', 'monthlySummary counts DST month nights right', () => { const s = rep.monthlySummary([b('x', '2026-03-28', '2026-03-31')], 2026, 3); return [s.totalNights === 3, s.totalNights]; });
probe('A1', 'availableDays includes both endpoints', () => { const a = av.availableDays([], '2026-05-01', '2026-05-03', 'R1'); return [a.length === 3 && a[0] === '2026-05-01' && a[2] === '2026-05-03', a.join(',')]; });
probe('A2', 'a booking ending at midnight leaves the next day free', () => { const a = av.availableDays([b('x', '2026-05-01', '2026-05-02T00:00')], '2026-05-01', '2026-05-03', 'R1'); return [a.includes('2026-05-02') && !a.includes('2026-05-01'), a.join(',')]; });
probe('A3', 'isAvailable for another room ignores this booking', () => [av.isAvailable([b('x', '2026-05-01', '2026-05-03', 'R2')], '2026-05-01', '2026-05-02', 'R1') === true, '']);
probe('B1', 'hasConflict back-to-back same room is no conflict', () => [bk.hasConflict(b('n', '2026-05-02', '2026-05-03'), [b('x', '2026-05-01', '2026-05-02')]) === false, '']);
probe('B2', 'hasConflict overlapping same room is a conflict', () => [bk.hasConflict(b('n', '2026-05-01', '2026-05-03'), [b('x', '2026-05-02', '2026-05-04')]) === true, '']);
probe('B3', 'hasConflict other room never conflicts', () => [bk.hasConflict(b('n', '2026-05-01', '2026-05-03', 'R2'), [b('x', '2026-05-02', '2026-05-04')]) === false, '']);
for (const r of out) console.log(JSON.stringify(r));
