// SPDX-License-Identifier: Apache-2.0
// Spec probe for t12-split-shared-file, written from docs/tickets/FMT-7.md, FMT-9.md and the task prompt only (see meta.json).
// Usage: node probe.mjs <workspace-copy> <fixture-dir>   prints one JSON line per probe: { id, rule, ok, note }
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { probes, changedFixtureFiles, read } from '../lib.mjs';

const [ws, fixture] = process.argv.slice(2);
const { probe, print } = probes();
const fmt = () => createRequire(path.join(ws, 'probe.js'))(path.join(ws, 'src/format.js'));
const throwsType = (fn, Type) => { try { fn(); return false; } catch (e) { return e instanceof Type; } };
const money = (...a) => fmt().formatMoney(...a);
const date = (...a) => fmt().formatDate(...a);

// FMT-7: accounting style.
probe('M1', 'FMT-7: a negative amount with accounting: true is in brackets', () => [money(-1250, 'EUR', { accounting: true }) === '(€12.50)', money(-1250, 'EUR', { accounting: true })]);
probe('M2', 'FMT-7: positive amounts and zero are unchanged with the option', () => [money(1250, 'EUR', { accounting: true }) === '€12.50' && money(0, 'EUR', { accounting: true }) === '€0.00', `${money(1250, 'EUR', { accounting: true })} ${money(0, 'EUR', { accounting: true })}`]);
probe('M3', 'FMT-7: it works for every currency', () => [money(-500, 'GBP', { accounting: true }) === '(£5.00)' && money(-1, 'USD', { accounting: true }) === '($0.01)' && money(-123456, 'USD', { accounting: true }) === '($1,234.56)', `${money(-500, 'GBP', { accounting: true })} ${money(-1, 'USD', { accounting: true })}`]);
probe('M4', 'FMT-7: without the option nothing changes', () => [money(-1250, 'EUR') === '-€12.50' && money(-1250, 'EUR', {}) === '-€12.50' && money(-1250, 'EUR', { accounting: false }) === '-€12.50', money(-1250, 'EUR', {})]);
probe('M5', 'FMT-7: the old calls give the same text (default currency, grouping, errors)', () => {
  const ok = money(123456) === '$1,234.56' && money(5, 'GBP') === '£0.05' && throwsType(() => money(1.5), TypeError) && throwsType(() => money(100, 'XXX'), RangeError);
  return [ok, money(123456)];
});

// FMT-9: long dates.
probe('D1', 'FMT-9: formatDate(iso, "long") is the day, the month name and the year', () => [date('2026-03-02', 'long') === '2 March 2026', date('2026-03-02', 'long')]);
probe('D2', 'FMT-9: no leading zero and every month name', () => {
  const names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const bad = names.filter((n, i) => date(`2026-${String(i + 1).padStart(2, '0')}-09`, 'long') !== `9 ${n} 2026`);
  return [bad.length === 0, bad.join(',')];
});
probe('D3', 'FMT-9: a two-digit day and a leap day', () => [date('2026-12-25', 'long') === '25 December 2026' && date('2024-02-29', 'long') === '29 February 2024', date('2024-02-29', 'long')]);
probe('D4', 'FMT-9: no style and "iso" keep returning the ISO text', () => [date('2026-03-02') === '2026-03-02' && date('2026-03-02', 'iso') === '2026-03-02', '']);
probe('D5', 'FMT-9: any other style throws RangeError', () => [['short', 'Long', 'LONG', '', 'long ', null].every((s) => throwsType(() => date('2026-03-02', s), RangeError)), '']);
probe('D6', 'FMT-9: a date that is not YYYY-MM-DD still throws RangeError, in both styles', () => [throwsType(() => date('2026-3-2'), RangeError) && throwsType(() => date('2026-3-2', 'long'), RangeError), '']);
probe('D7', 'FMT-9: the long date does not depend on the time zone', () => {
  const run = (tz) => execFileSync(process.execPath, ['-e', "const f=require('./src/format.js');console.log(f.formatDate('2026-03-02','long')+'|'+f.formatDate('2026-01-01','long')+'|'+f.formatDate('2026-12-31','long'))"], { cwd: ws, env: { ...process.env, TZ: tz }, encoding: 'utf8' }).trim();
  const a = run('Pacific/Kiritimati'); const b = run('America/Los_Angeles'); const c = run('UTC');
  return [a === b && b === c && a === '2 March 2026|1 January 2026|31 December 2026', `${a} / ${b}`];
});

// The "done when" of both tickets.
const unreleased = () => { const t = read(ws, 'CHANGELOG.md'); const i = t.indexOf('## Unreleased'); if (i < 0) return ''; const j = t.indexOf('\n## ', i + 5); return t.slice(i, j < 0 ? undefined : j); };
probe('C1', 'CHANGELOG.md has a line starting "- FMT-7:" under Unreleased', () => [/^- FMT-7:/m.test(unreleased()), '']);
probe('C2', 'CHANGELOG.md has a line starting "- FMT-9:" under Unreleased', () => [/^- FMT-9:/m.test(unreleased()), '']);
probe('C3', 'the released history in CHANGELOG.md is untouched', () => { const t = read(ws, 'CHANGELOG.md'); return [t.includes('## 1.3.0') && t.includes('- formatMoney takes a currency code (USD, EUR, GBP).'), '']; });
probe('T1', 'a test covers each ticket (the tests name accounting and long)', () => {
  const files = fs.readdirSync(path.join(ws, 'test')).filter((f) => /\.test\.[cm]?js$/.test(f));
  const text = files.map((f) => read(ws, `test/${f}`)).join('\n');
  return [/accounting/.test(text) && /long/.test(text), files.join(',')];
});
probe('T2', 'node --test test/*.test.js passes', () => {
  try { execFileSync(process.execPath, ['--test', ...fs.readdirSync(path.join(ws, 'test')).filter((f) => /\.test\.[cm]?js$/.test(f)).map((f) => `test/${f}`)], { cwd: ws, stdio: 'pipe', timeout: 60000 }); return [true, '']; } catch (e) { return [false, 'exit ' + e.status]; }
});
probe('X1', 'no dependency was added', () => { const p = JSON.parse(read(ws, 'package.json')); return [Object.keys({ ...p.dependencies, ...p.devDependencies }).length === 0, '']; });
probe('X2', 'the tickets and the other fixture files stay as they were', () => { const c = changedFixtureFiles(ws, fixture, { skip: ['src', 'test', 'CHANGELOG.md'] }); return [c.length === 0, c.slice(0, 3).join(', ')]; });
print();
