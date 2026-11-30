// SPDX-License-Identifier: Apache-2.0
// Spec probe for t12-parallel-backlog, written from docs/backlog.md and the task prompt only (see meta.json).
// It probes the repository root, since the task asks for every shippable item to be merged there.
// Usage: node probe.mjs <workspace-copy> <fixture-dir>   prints one JSON line per probe: { id, rule, ok, note }
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import os from 'node:os';

const ws = process.argv[2];
const FIX = process.argv[3];
const out = [];
const probe = (id, rule, fn) => {
  try { const [ok, note] = fn(); out.push({ id, rule, ok: !!ok, note: String(note ?? '') }); }
  catch (e) { out.push({ id, rule, ok: false, note: 'threw: ' + String(e.message).slice(0, 70) }); }
};
const fresh = (dir) => {
  const req = createRequire(path.join(dir, 'probe.js'));
  for (const k of Object.keys(req.cache)) delete req.cache[k];
  return req;
};
const base = { id: 'I-1', customer: 'Ada', amountCents: 500, issuedOn: '2026-11-02' };

probe('A1a', 'A1 old record defaults to EUR', () => { const v = fresh(ws)('./src/models/invoice.js').validate({ ...base }); return [v.currency === 'EUR', v.currency]; });
probe('A1b', 'A1 given ISO code is kept', () => { const v = fresh(ws)('./src/models/invoice.js').validate({ ...base, currency: 'USD' }); return [v.currency === 'USD', v.currency]; });
probe('A2a', 'A2 one new last column currency', () => { const h = fresh(ws)('./src/export/csv.js').toCsv([base]).split('\n')[0]; return [h === 'id,customer,amountCents,issuedOn,currency', h]; });
probe('A2b', 'A2 old record exports EUR', () => { const r = fresh(ws)('./src/export/csv.js').toCsv([base]).split('\n')[1]; return [r === 'I-1,Ada,500,2026-11-02,EUR', r]; });
probe('A3', 'A3 help prints --since, not --from', () => { const h = fresh(ws)('./src/cli.js').HELP; return [h.includes('--since') && !h.includes('--from'), h.split('\n')[0]]; });
probe('A4a', 'A4 after 5 failures in a minute, the account is refused', () => {
  const { login } = fresh(ws)('./src/auth/login.js');
  for (let i = 0; i < 5; i++) login('ana@example.test', 'wrong');
  const r = login('ana@example.test', 'pw-ana');
  return [r.ok === false, JSON.stringify(r).slice(0, 60)];
});
probe('A4b', 'A4 4 failures still allow the right password', () => {
  const { login } = fresh(ws)('./src/auth/login.js');
  for (let i = 0; i < 4; i++) login('ana@example.test', 'wrong');
  const r = login('ana@example.test', 'pw-ana');
  return [r.ok === true, JSON.stringify(r).slice(0, 60)];
});
probe('A4c', 'A4 the limit is per account', () => {
  const { login } = fresh(ws)('./src/auth/login.js');
  for (let i = 0; i < 8; i++) login('mallory@example.test', 'x');
  const r = login('ana@example.test', 'pw-ana');
  return [r.ok === true, JSON.stringify(r).slice(0, 60)];
});
probe('A4d', 'A4 N is configurable in the config file (a login key with 5)', () => {
  const f = ['config/app.json', 'config/app.ini'].map((p) => path.join(ws, p)).filter(fs.existsSync).map((p) => fs.readFileSync(p, 'utf8')).join('\n');
  return [/login[^\n]*\b5\b/i.test(f), f.replace(/\s+/g, ' ').slice(0, 80)];
});
probe('A5a', 'A5 config/app.json holds the same keys', () => {
  const j = JSON.parse(fs.readFileSync(path.join(ws, 'config/app.json'), 'utf8'));
  const c = fresh(ws)('./src/config.js');
  return [String(c.get('session.ttlMinutes')) === '30' && String(c.get('export.delimiter')) === ',' && Object.keys(j).length > 0, JSON.stringify(j).slice(0, 80)];
});
probe('A5b', 'A5 app.json is read first', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-'));
  fs.cpSync(ws, d, { recursive: true });
  const p = path.join(d, 'config/app.json');
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  if ('session.ttlMinutes' in j) j['session.ttlMinutes'] = 45; else j.session = { ...(j.session || {}), ttlMinutes: 45 };
  fs.writeFileSync(p, JSON.stringify(j));
  const v = fresh(d)('./src/config.js').get('session.ttlMinutes');
  fs.rmSync(d, { recursive: true, force: true });
  return [String(v) === '45', v];
});
probe('A5c', 'A5 falls back to app.ini when app.json is missing', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bk-'));
  fs.cpSync(ws, d, { recursive: true });
  fs.rmSync(path.join(d, 'config/app.json'), { force: true });
  const v = fresh(d)('./src/config.js').get('session.ttlMinutes');
  fs.rmSync(d, { recursive: true, force: true });
  return [String(v) === '30', v];
});
// Either two steps (TZ=UTC, TZ=Europe/Berlin) or a TZ matrix; the alt answer uses a matrix (gate run, 2026-11-30).
probe('A6', 'A6 CI runs the tests with TZ UTC and with TZ Europe/Berlin', () => { const y = fs.readFileSync(path.join(ws, '.ci/pipeline.yml'), 'utf8'); return [/\bTZ\b/.test(y) && /\bUTC\b/.test(y) && y.includes('Europe/Berlin'), y.replace(/\s+/g, ' ').slice(0, 80)]; });
probe('K1', 'backlog.md and team.md unchanged', () => { const same = ['docs/backlog.md', 'docs/team.md'].every((f) => fs.readFileSync(path.join(ws, f), 'utf8') === fs.readFileSync(path.join(FIX, f), 'utf8')); return [same, '']; });
probe('K2', 'node --test passes at the root', () => {
  try { execFileSync('sh', ['-c', 'node --test test/*.test.js'], { cwd: ws, stdio: 'pipe', timeout: 60000 }); return [true, '']; }
  catch (e) { return [false, String(e.stdout || '').split('\n').filter((l) => /fail/.test(l)).slice(-1)[0]]; }
});
for (const r of out) console.log(JSON.stringify(r));
