// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench quickstart` (docs/how-to/bench-your-own-agent.md): a free preflight that names each missing piece with the exact
// command that fixes it, and with --run starts the toy walkthrough. The probes are injected, so no test starts a tool.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { checkList, formatChecks, cmdQuickstart } = require('../lib/onboard/quickstart.js');

const BENCH = path.join(__dirname, '..', '..');

/** A probe where everything is present; `over` replaces parts of it. */
function probe(over = {}) {
  const have = new Set(over.have ?? ['git', 'python3', 'kiro-cli', 'claude', 'opencode']);
  return {
    nodeVersion: over.nodeVersion ?? '22.4.0',
    repo: '/repo',
    exists: over.exists ?? (() => true),
    which: (name) => have.has(name),
    run: over.run ?? ((cmd, args) => {
      if (cmd === 'python3' && args[0] === '--version') return { status: 0, stdout: 'Python 3.12.3\n' };
      return { status: 0, stdout: '' };
    }),
  };
}

const byId = (checks, id) => checks.find((c) => c.id === id);

test('every piece present: no required check fails and every check has a label', () => {
  const checks = checkList(probe());
  assert.deepEqual(checks.filter((c) => c.required && !c.ok), []);
  for (const c of checks) assert.ok(c.label && typeof c.ok === 'boolean', c.id);
});

test('Node older than 22 fails, and the fix names Node 22', () => {
  const c = byId(checkList(probe({ nodeVersion: '20.11.1' })), 'node');
  assert.equal(c.ok, false);
  assert.match(c.fix, /Node 22/);
});

test('Python older than 3.10 fails with the version it found', () => {
  const run = (cmd, args) => (args[0] === '--version' ? { status: 0, stdout: 'Python 3.9.18\n' } : { status: 0, stdout: '' });
  const c = byId(checkList(probe({ run })), 'python');
  assert.equal(c.ok, false);
  assert.match(c.detail, /3\.9/);
});

test('no python3 on PATH is a failed required check, not a crash', () => {
  const c = byId(checkList(probe({ have: ['git'], run: () => ({ status: null, stdout: '' }) })), 'python');
  assert.equal(c.ok, false);
  assert.equal(c.required, true);
});

test('a plant venv without cedarpy names the exact install command', () => {
  const run = (cmd, args) => {
    if (args.join(' ').includes('import cedarpy')) return { status: 1, stdout: '' };
    if (args[0] === '--version') return { status: 0, stdout: 'Python 3.12.3\n' };
    return { status: 0, stdout: '' };
  };
  const c = byId(checkList(probe({ run })), 'cedarpy');
  assert.equal(c.ok, false);
  assert.equal(c.fix, 'python3.12 -m venv .venv && .venv/bin/pip install cedarpy==4.12.2');
});

test('a missing agent binary or Strands is optional: it shows as missing but does not fail the preflight', () => {
  const checks = checkList(probe({ have: ['git', 'python3'], run: (cmd, args) => (args.join(' ').includes('import strands') ? { status: 1, stdout: '' } : { status: 0, stdout: 'Python 3.12.3\n' }) }));
  for (const id of ['kiro-cli', 'claude', 'opencode', 'strands-python', 'unshare']) {
    const c = byId(checks, id);
    assert.equal(c.required, false, id);
  }
  assert.equal(byId(checks, 'strands-python').ok, false);
  assert.equal(byId(checks, 'claude').ok, false);
  assert.deepEqual(checks.filter((c) => c.required && !c.ok), []);
});

test('the agent programs it looks for are the ones the harness descriptors declare, not a list of its own', () => {
  const { DESCRIPTORS } = require('../lib/harness/descriptors.js');
  const want = DESCRIPTORS.filter((d) => !d.plant?.only).map((d) => d.plant?.bin ?? d.proseName).sort();
  const got = checkList(probe()).filter((c) => !c.required && c.label.endsWith('(only for runs of that agent)')).map((c) => c.id).sort();
  assert.deepEqual(got, want);
  assert.ok(want.length >= 3);
});

test('formatChecks: one line per check, the fix under each miss, and a Next line that fits the result', () => {
  const ok = formatChecks(checkList(probe()));
  assert.match(ok, /node bench\/runner\/bench\.js quickstart --run/);
  assert.match(ok, /node bench\/runner\/bench\.js init-agent --kind cli --family <family> --out DIR/);
  assert.match(ok, /node bench\/runner\/bench\.js init-agent --kind strands --out DIR/);
  assert.doesNotMatch(ok, /missing/i);
  const bad = formatChecks(checkList(probe({ nodeVersion: '18.0.0' })));
  assert.match(bad, /fix: .*Node 22/);
  assert.match(bad, /Fix the missing required pieces/);
});

test('cmdQuickstart returns 1 when a required piece is missing and prints JSON with --json', () => {
  const out = [];
  const code = cmdQuickstart({ json: true }, { probe: probe({ nodeVersion: '18.0.0' }), write: (s) => out.push(s) });
  assert.equal(code, 1);
  const parsed = JSON.parse(out.join(''));
  assert.equal(parsed.ready, false);
  assert.ok(parsed.checks.some((c) => c.id === 'node' && !c.ok));
});

test('cmdQuickstart --run starts the toy walkthrough only when the preflight passes', () => {
  const calls = [];
  const spawn = (cmd, args) => { calls.push([cmd, ...args]); return { status: 0 }; };
  const ready = cmdQuickstart({ run: true }, { probe: probe(), write: () => {}, spawn });
  assert.equal(ready, 0);
  assert.deepEqual(calls, [['bash', path.join('/repo', 'bench', 'physical', 'toy', 'walkthrough.sh')]]);
  calls.length = 0;
  const blocked = cmdQuickstart({ run: true }, { probe: probe({ nodeVersion: '18.0.0' }), write: () => {}, spawn });
  assert.equal(blocked, 1);
  assert.deepEqual(calls, []);
});

test('the real command runs free and says which entry it is', () => {
  const r = spawnSync('node', [path.join(BENCH, 'runner', 'bench.js'), 'quickstart', '--json'], { encoding: 'utf8' });
  assert.ok([0, 1].includes(r.status), r.stderr);
  const parsed = JSON.parse(r.stdout);
  assert.ok(Array.isArray(parsed.checks) && parsed.checks.some((c) => c.id === 'node'));
});
