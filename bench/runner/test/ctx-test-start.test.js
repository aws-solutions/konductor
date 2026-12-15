// SPDX-License-Identifier: Apache-2.0
'use strict';

// The background start line of bench/ops/workspace/run-ctx-test.sh (B-017 built its flags in the array CT_X; nothing tested the line).
// A fake `setsid` first on PATH records the words it is given and starts nothing, so the exact words the detached child would get can
// be read: every flag in order, and the script path (which holds a space here) as one word. No model call, no lock but the test's own.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const SH = path.join(__dirname, '..', '..', 'ops', 'workspace', 'run-ctx-test.sh');

/** Runs the paid start of the script (no --plan, no --foreground) under a fake setsid; returns the words setsid got. */
function startWords(args) {
  const t = fs.realpathSync(mkScratch('ctx-start-'));
  const spaced = path.join(t, 'with space');
  fs.mkdirSync(path.join(spaced, 'bin'), { recursive: true });
  fs.symlinkSync(path.dirname(SH), path.join(spaced, 'ws'));
  const record = path.join(t, 'setsid.words');
  const fake = path.join(spaced, 'bin', 'setsid');
  fs.writeFileSync(fake, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > "${record}.tmp"\nmv "${record}.tmp" "${record}"\n`, { mode: 0o755 });
  const plan = path.join(t, 'plan.json');
  fs.writeFileSync(plan, JSON.stringify({ study: 'stub', cap: 200, folder: path.join(t, 'ct') }));
  const script = path.join(spaced, 'ws', 'run-ctx-test.sh');
  const env = {
    PATH: `${path.join(spaced, 'bin')}:${process.env.PATH}`, HOME: t, KONDUCTOR_WS: t, TMPDIR: t,
    OWN_LOCK: path.join(t, 'own.lock'), CTX_MANIFEST: plan, CT: path.join(t, 'ct'), R: path.join(__dirname, '..', '..', '..'),
    S4: path.join(t, 'v4'), QDIR: path.join(t, 'q'), QUEUE_LOCK: path.join(t, 'q.lock'), REST_LOCK: path.join(t, 'rest.lock'),
    RR: path.join(t, 'rr'), RT: path.join(t, 'rt'), DBROOT: path.join(t, 'db'), DEBT_PAID_STATE: path.join(t, 'dp'),
    BENCH_JS: path.join(t, 'bench.js'), KBIN: path.join(t, 'kiro'), KBIN_PIN: '0'.repeat(64), HEAVY_LOCK: path.join(t, 'heavy.lock'),
    REFS_REFUSED_FILE: path.join(t, 'refused'), HOST_CHECK: '0', GIT_CHECK: '0',
  };
  const r = spawnSync('bash', [script, ...args], { env, encoding: 'utf8' });
  // The script starts setsid in the background and exits at once, so the fake may still be writing: wait for its file (at most 5 s).
  const until = Date.now() + 5000;
  while (!fs.existsSync(record) && Date.now() < until) spawnSync('sleep', ['0.05']);
  assert.ok(fs.existsSync(record), `no background start recorded (exit ${r.status}): ${r.stdout}${r.stderr}`);
  return { words: fs.readFileSync(record, 'utf8').trimEnd().split('\n'), script };
}

test('the background start passes every flag in order and keeps the script path (with a space) as one word', () => {
  const base = (script) => ['nohup', 'bash', script, '--test', 'context-fixes'];
  let got = startWords([]);
  assert.deepEqual(got.words, [...base(got.script), '--cc-auth', 'enterprise', '--foreground']);
  got = startWords(['--cap', '150']);
  assert.deepEqual(got.words, [...base(got.script), '--cap', '150', '--cc-auth', 'enterprise', '--foreground']);
  got = startWords(['--optional']);
  assert.deepEqual(got.words, [...base(got.script), '--cc-auth', 'enterprise', '--optional', '--foreground']);
  got = startWords(['--cc-host-sandbox']);
  assert.deepEqual(got.words, [...base(got.script), '--cc-auth', 'enterprise', '--cc-host-sandbox', '--foreground']);
  got = startWords(['--cap', '99.5', '--cc-auth', 'bedrock-role', '--optional', '--cc-host-sandbox']);
  assert.deepEqual(got.words, [...base(got.script), '--cap', '99.5', '--cc-auth', 'bedrock-role', '--optional', '--cc-host-sandbox', '--foreground']);
  assert.ok(got.script.includes(' '), 'the script path holds a space');
});
