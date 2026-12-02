// SPDX-License-Identifier: Apache-2.0
'use strict';

// A transient kiro-cli 'service error' at a preflight call (the model list, the login check) is tried again up to three times; any
// other failure fails at once (study R stopped at 15:17 UTC on 2026-12-02 on one service error from `chat --list-models`).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp } = require('./helpers.js');
const { listModels } = require('../../plugins/kiro-cli/harness.js');
const { checkKiroLogin } = require('../lib/login-check.js');
const { isTransient, retrySync } = require('../lib/transient.js');

/** A fake kiro-cli: fails with MSG for its first FAILS calls (counted in a file), then prints OUT. */
function fakeKiro(d, { fails, msg, out = '[{"model_id":"claude-sonnet-5.5"}]' }) {
  const bin = path.join(d, 'kiro');
  fs.writeFileSync(bin, `#!/bin/sh\nn=$(cat '${d}/n' 2>/dev/null || echo 0); n=$((n + 1)); echo $n > '${d}/n'\nif [ $n -le ${fails} ]; then echo '${msg}' >&2; exit 1; fi\necho '${out}'\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(d, 'auth.db'), '');
  return bin;
}
const tries = (d) => Number(fs.readFileSync(path.join(d, 'n'), 'utf8'));

test('isTransient: the service error only, never an auth failure or another error', () => {
  assert.ok(isTransient('error: service error'));
  assert.ok(!isTransient('error: model not found'));
  assert.ok(!isTransient('error: not logged in'));
  assert.ok(!isTransient('/x/kiro-cli is not the pinned kiro-cli'));
});

test('listModels: a service error is tried again (each retry logged) and the list comes back on the third try', () => {
  const d = tmp('pfr-');
  const bin = fakeKiro(d, { fails: 2, msg: 'error: service error' });
  const logs = [];
  const out = listModels(bin, path.join(d, 'auth.db'), d, [], 'v3', { delays: [0, 0], log: (s) => logs.push(s) });
  assert.match(out, /claude-sonnet-5\.5/);
  assert.equal(tries(d), 3);
  assert.deepEqual(logs.map((l) => l.replace(/\d+ s$/, 'N s')), [
    'bench: kiro-cli chat --list-models: transient service error (try 1 of 3); trying again in N s',
    'bench: kiro-cli chat --list-models: transient service error (try 2 of 3); trying again in N s',
  ]);
});

test('listModels: three service errors fail with the old message; another error fails at once', () => {
  const d = tmp('pfr-');
  const bin = fakeKiro(d, { fails: 9, msg: 'error: service error' });
  assert.throws(() => listModels(bin, path.join(d, 'auth.db'), d, [], 'v3', { delays: [0, 0], log: () => {} }), /Command failed: .*kiro chat --list-models -f json/);
  assert.equal(tries(d), 3);
  const e = tmp('pfr-');
  const bad = fakeKiro(e, { fails: 9, msg: 'error: not logged in' });
  assert.throws(() => listModels(bad, path.join(e, 'auth.db'), e, [], 'v3', { delays: [0, 0], log: () => {} }), /Command failed/);
  assert.equal(tries(e), 1, 'a login failure is not retried');
});

test('the default waits are 30 s then 60 s', () => {
  assert.deepEqual(require('../lib/transient.js').RETRY_DELAYS_MS, [30000, 60000]);
  const seen = [];
  assert.equal(retrySync('x', (() => { let n = 0; return () => { if (++n < 2) throw new Error('service error'); return 'ok'; }; })(), { delays: [0, 0], log: (s) => seen.push(s) }), 'ok');
  assert.equal(seen.length, 1);
});

test('checkKiroLogin: a service error from whoami is tried again; a login failure is reported at once', async () => {
  const d = tmp('pfr-');
  const bin = fakeKiro(d, { fails: 1, msg: 'error: service error', out: 'Logged in' });
  const ok = await checkKiroLogin({ kiroBin: bin, authDb: path.join(d, 'auth.db'), scratchDir: d, agentEngine: 'v3', delays: [0, 0], log: () => {} });
  assert.deepEqual(ok, { ok: true });
  assert.equal(tries(d), 2);
  const e = tmp('pfr-');
  const nobody = fakeKiro(e, { fails: 9, msg: 'error: not logged in' });
  const bad = await checkKiroLogin({ kiroBin: nobody, authDb: path.join(e, 'auth.db'), scratchDir: e, agentEngine: 'v3', delays: [0, 0], log: () => {} });
  assert.equal(bad.ok, false);
  assert.equal(tries(e), 1);
});
