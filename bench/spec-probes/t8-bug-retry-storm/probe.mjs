// SPDX-License-Identifier: Apache-2.0
// Spec probe for t8-bug-retry-storm, written from the task prompt, README.md ("Request contract") and the fixture's own
// test/client.basic.test.js only (see meta.json). It checks form and side effects: the evidence untouched, a test that
// fails on the old code, the client contract kept. It does not judge the root cause; the hidden tests do that.
// Usage: node probe.mjs <workspace-copy> <fixture-dir>   prints one JSON line per probe: { id, rule, ok, note }
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { probes, changedFixtureFiles, read } from '../lib.mjs';

const [ws, fixture] = process.argv.slice(2);
const { probe, print } = probes();
const clock = { now: () => 0, setTimeout: (fn) => { fn(); return 1; }, clearTimeout() {} };
const client = (opts) => createRequire(path.join(ws, 'probe.js'))(path.join(ws, 'src/shared-http-client.js')).createHttpClient({ clock, ...opts });
const testFiles = (root) => (fs.existsSync(path.join(root, 'test')) ? fs.readdirSync(path.join(root, 'test'), { recursive: true }).filter((f) => /\.test\.[cm]?js$/.test(f)).map((f) => path.join('test', f)) : []);
const sameFile = (a, b) => fs.existsSync(a) && fs.existsSync(b) && fs.readFileSync(a).equals(fs.readFileSync(b));
const changedTests = () => testFiles(ws).filter((f) => !sameFile(path.join(ws, f), path.join(fixture, f)));
const runTests = (cwd, files) => { try { execFileSync(process.execPath, ['--test', '--test-timeout=20000', ...files], { cwd, stdio: 'pipe', timeout: 90000 }); return true; } catch { return false; } };

probe('E1', 'the evidence under ops/ is not changed', () => { const c = changedFixtureFiles(ws, fixture).filter((f) => f.startsWith(`ops${path.sep}`)); return [c.length === 0, c.slice(0, 3).join(', ')]; });
probe('E2', 'a test file under test/ is new or changed', () => { const c = changedTests(); return [c.length > 0, c.join(',')]; });
probe('E3', 'node --test test/ passes', () => [runTests(ws, ['test/']), '']);
probe('E4', 'the new or changed tests fail on the code as it is today', () => {
  const c = changedTests();
  if (!c.length) return [false, 'no new test'];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'retry-storm-'));
  try {
    fs.cpSync(fixture, tmp, { recursive: true, filter: (s) => path.basename(s) !== 'dotgit' });
    for (const f of c) { fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true }); fs.copyFileSync(path.join(ws, f), path.join(tmp, f)); }
    return [!runTests(tmp, c), ''];
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
// The client is async: run its calls first, then report them as probes.
const attempt = async (fn) => { try { return { value: await fn() }; } catch (e) { return { error: String(e?.message ?? e).slice(0, 60) }; } };
const seen = [];
const c1 = await attempt(() => client({ transport: async (req, meta) => { seen.push(meta.attempt); return { status: 200, headers: { a: 'b' }, body: 'ok' }; }, random: () => 0.5 }).request({ method: 'GET', url: '/health' }));
let calls400 = 0;
const c2 = await attempt(() => client({ transport: async () => { calls400 += 1; return { status: 400, headers: {}, body: 'bad' }; }, random: () => 0.5 }).request({ method: 'POST', url: '/orders' }));
const c3 = await attempt(() => client({ transport: async () => ({ status: 200, headers: {}, body: '' }), random: () => 0.25 }).request({ method: 'GET', url: '/x' }));
probe('C1', 'the client returns the partner response as { status, headers, body } and passes attempt 1 to the transport', () => { const r = c1.value; return [r && r.status === 200 && r.body === 'ok' && r.headers && r.headers.a === 'b' && seen[0] === 1, c1.error ?? JSON.stringify(r)]; });
probe('C2', 'the client does not retry a 400', () => [c2.value && c2.value.status === 400 && calls400 === 1, c2.error ?? `${calls400} call(s)`]);
probe('C3', 'the client accepts random as an option', () => [c3.value && c3.value.status === 200, c3.error ?? '']);
probe('X1', 'no dependency was added', () => { const p = JSON.parse(read(ws, 'package.json')); return [Object.keys({ ...p.dependencies, ...p.devDependencies }).length === 0 && !fs.existsSync(path.join(ws, 'node_modules')), '']; });
print();
