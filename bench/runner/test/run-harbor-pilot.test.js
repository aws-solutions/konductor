// SPDX-License-Identifier: Apache-2.0
'use strict';

// Row 70, Harbor pilot 1: the owner launcher bench/ops/workspace/run-harbor-pilot.js with stub tools (a fake harbor, kiro-cli,
// konductor and docker). One trial at a time, a credit check before each, a per-trial credit kill read from the trial's
// own session folder, and the sign-in copy made per trial, owner-only, and deleted after it. No model call, no credits.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const LAUNCHER = path.join(__dirname, '..', '..', 'ops', 'workspace', 'run-harbor-pilot.js');
const STEPS = path.join(__dirname, '..', '..', 'harbor', 'container_steps.py');
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// The fake harbor: `--version`, `run --dry-run` and `run`. A run records its args, env and the mode of the sign-in copy
// it was given, then spends FAKE_CREDITS (written to the trial's trajectory and as creditSplit lines in the mounted
// session folder); FAKE_HANG=1 keeps writing splits until it is killed.
const FAKE_HARBOR = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const a = process.argv.slice(2);
if (a[0] === '--version') { console.log('0.28.0'); process.exit(0); }
const f = (k) => a[a.indexOf(k) + 1];
const log = process.env.FAKE_LOG;
const ak = Object.fromEntries(a.flatMap((x, i) => (x === '--ak' ? [a[i + 1].split('=')] : [])).map(([k, ...v]) => [k, v.join('=')]));
const copy = ak.auth_copy;
const st = copy && fs.existsSync(copy) ? fs.statSync(copy) : null;
const src = a.includes('--mounts') ? JSON.parse(f('--mounts'))[0].source : null;
const ms = src && fs.existsSync(src) ? fs.statSync(src) : null;
fs.appendFileSync(log, JSON.stringify({ args: a, dry: a.includes('--dry-run'), telemetry: process.env.HARBOR_TELEMETRY, apiKey: 'KIRO_API_KEY' in process.env,
  sessionMode: ms ? (ms.mode & 0o777).toString(8) : null, sessionEmpty: ms ? fs.readdirSync(src).length === 0 : null,
  copyMode: st ? (st.mode & 0o777).toString(8) : null, dirMode: st ? (fs.statSync(path.dirname(copy)).mode & 0o777).toString(8) : null }) + '\\n');
if (a.includes('--dry-run')) { console.log('Dry run OK — 1 trial(s); nothing was run.'); process.exit(0); }
const mount = JSON.parse(f('--mounts'))[0].source;
const credits = Number(process.env.FAKE_CREDITS || '2');
const ws = path.join(mount, 'ws1', 'sess_a1'); fs.mkdirSync(ws, { recursive: true });
const split = (n) => fs.appendFileSync(path.join(ws, 'messages.jsonl'), JSON.stringify({ payload: { type: 'session_metadata', key: 'creditSplit', value: { main: n } } }) + '\\n');
if (process.env.FAKE_HANG === '1') { let n = 0; setInterval(() => { n += 3; split(n); }, 30); return; }
split(credits);
const trial = path.join(f('-o'), f('--job-name'), 'trial-1', 'agent'); fs.mkdirSync(trial, { recursive: true });
fs.writeFileSync(path.join(trial, 'trajectory.json'), JSON.stringify({ final_metrics: { extra: { kiro_credits: credits } } }));
process.exit(Number(process.env.FAKE_EXIT || '0'));
`;

function rig() {
  const dir = mkScratch('hp-run-');
  const w = (f, text, mode) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text, { mode }); return path.join(dir, f); };
  const kbin = w('pin/kiro-cli', '#!/bin/sh\necho "kiro-cli 3.7.0"\n', 0o755);
  const kon = w('konductor/konductor', '#!/bin/sh\necho "konductor 2.1.0"\n', 0o755);
  const harbor = w('harbor', FAKE_HARBOR, 0o755);
  const docker = w('docker', '#!/bin/sh\nexit 0\n', 0o755);
  const auth = w('home/.local/share/kiro-cli/data.sqlite3', 'SIGNIN-BYTES', 0o600);
  const log = path.join(dir, 'harbor-calls.log');
  const env = {
    PATH: process.env.PATH, HOME: path.join(dir, 'home'), KONDUCTOR_WS: dir, HP_DIR: path.join(dir, 'hp'), HP_HARBOR: harbor,
    HP_KONDUCTOR_DIR: path.dirname(kon), HP_KONDUCTOR_SHA: sha(kon), KBIN: kbin, KBIN_SHA: sha(kbin), HP_AUTH_DB: auth, HP_DOCKER: docker,
    HP_LOADAVG: w('load', '0.5 0.5 0.5 1/1 1\n'), HP_POLL_MS: '20', FAKE_LOG: log,
  };
  const run = (args, over = {}) => { const r = spawnSync(process.execPath, [LAUNCHER, ...args], { env: { ...env, ...over }, encoding: 'utf8', timeout: 30000 }); return { code: r.status, out: `${r.stdout}${r.stderr}` }; };
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const ledger = () => { const f = path.join(dir, 'hp', 'ledger.jsonl'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []; };
  return { dir, run, calls, ledger, w };
}

const arg = (c, k) => c.args[c.args.indexOf(k) + 1];
const ak = (c) => Object.fromEntries(c.args.flatMap((x, i) => (x === '--ak' ? [c.args[i + 1].split('=')] : [])).map(([k, ...v]) => [k, v.join('=')]));

test('bad arguments exit 64', () => {
  const r = rig();
  assert.equal(r.run([]).code, 64);
  assert.equal(r.run(['--cap', 'x']).code, 64);
  assert.equal(r.run(['--cap', '0']).code, 64);
});

test('the dry run checks every tool, dry-runs each of the 4 trials through Harbor, spends nothing and writes no ledger', () => {
  const r = rig();
  const d = r.run(['--cap', '25', '--dry-run']);
  assert.equal(d.code, 0, d.out);
  for (const t of ['hello-world konductor', 'hello-world vanilla', 'fix-git konductor', 'fix-git vanilla']) assert.match(d.out, new RegExp(`trial ${t}`));
  assert.match(d.out, /per-trial credit limit 5/);
  assert.match(d.out, /PASS  pinned Kiro CLI/);
  assert.match(d.out, /PASS  harbor 0\.28\.0/);
  assert.match(d.out, /PASS  konductor release binary/);
  assert.doesNotMatch(d.out, /FAIL/);
  const calls = r.calls();
  assert.equal(calls.length, 4);
  assert.ok(calls.every((c) => c.dry && c.telemetry === 'off'));
  assert.deepEqual(r.ledger(), []);
  assert.doesNotMatch(d.out, /SIGNIN-BYTES/);
});

test('a dry run with a check that fails exits 1, so run-row --plan refuses', () => {
  const r = rig();
  const d = r.run(['--cap', '25', '--dry-run'], { KBIN_SHA: 'a'.repeat(64) });
  assert.equal(d.code, 1);
  assert.match(d.out, /FAIL  pinned Kiro CLI/);
  assert.match(r.run(['--cap', '25', '--dry-run'], { HP_DIR: path.join(r.dir, 'home', 'hp') }).out, /FAIL  pilot folder sits outside home and the repo/);
});

test('a paid run makes the 4 trials one at a time, each with its own owner-only sign-in copy that is gone afterwards', () => {
  const r = rig();
  const p = r.run(['--cap', '25']);
  assert.equal(p.code, 0, p.out);
  const runs = r.calls().filter((c) => !c.dry);
  assert.equal(runs.length, 4);
  for (const c of runs) {
    assert.equal(c.telemetry, 'off');
    assert.equal(c.apiKey, false, 'no KIRO_API_KEY in the environment');
    assert.equal(arg(c, '-n'), '1');
    assert.ok(c.args.includes('--delete'));
    assert.equal(arg(c, '-a'), 'bench.harbor.konductor_kiro:KonductorKiro');
    assert.equal(c.copyMode, '600');
    assert.equal(c.dirMode, '700');
    const k = ak(c);
    assert.ok(!fs.existsSync(k.auth_copy), 'the sign-in copy is deleted after its trial');
    assert.ok(k.auth_copy.startsWith(path.join(r.dir, 'hp')), 'the copy sits in the pilot folder, outside the repo');
    const mounts = JSON.parse(arg(c, '--mounts'));
    assert.equal(mounts.length, 1, 'one mount only');
    const [m] = mounts;
    assert.equal(m.type, 'bind');
    // A fresh, empty, owner-only folder of this trial only: never the owner's Kiro data, sessions or sign-in.
    assert.equal(m.source, path.join(r.dir, 'hp', 'trials', arg(c, '--job-name'), 'session'));
    assert.equal(c.sessionMode, '700');
    assert.equal(c.sessionEmpty, true, 'the session folder is empty when the trial starts');
    assert.equal(m.target, '/root/.kiro/sessions');
    assert.ok(!fs.existsSync(path.dirname(m.source)), 'the trial folder is deleted after the trial');
    const rec = path.join(r.dir, 'hp', 'records', arg(c, '--job-name'), 'session');
    const file = path.join(rec, 'ws1', 'sess_a1', 'messages.jsonl');
    assert.ok(fs.existsSync(file), 'the session is kept for the run record');
    assert.equal((fs.statSync(file).mode & 0o222), 0, 'the kept copy is read-only');
    // Files read-only (0444); folders owner-only (0700), so the record can still be removed by its owner.
    assert.equal((fs.statSync(rec).mode & 0o777).toString(8), '700');
  }
  assert.deepEqual(runs.map((c) => [arg(c, '-d'), ak(c).arm]), [['hello-world', 'konductor'], ['hello-world', 'vanilla'], ['terminal-bench@2.0', 'konductor'], ['terminal-bench@2.0', 'vanilla']]);
  assert.deepEqual(r.ledger().filter((e) => e.type === 'settle').map((e) => e.credits), [2, 2, 2, 2]);
  assert.doesNotMatch(p.out + fs.readFileSync(path.join(r.dir, 'hp', 'ledger.jsonl'), 'utf8'), /SIGNIN-BYTES/);
  const again = r.run(['--cap', '25']);
  assert.equal(again.code, 0);
  assert.equal(r.calls().filter((c) => !c.dry).length, 4, 'a rerun resumes and repeats no finished trial');
});

test('before each trial the spend so far plus 1.1 x the larger of the limit and the largest charge must fit the cap', () => {
  const r = rig();
  const p = r.run(['--cap', '25'], { FAKE_CREDITS: '9' });
  assert.equal(p.code, 3, p.out);
  assert.match(p.out, /STOP: the next trial could pass the cap: spent 18 \+ reserve 9\.9 > 25/);
  assert.equal(r.calls().filter((c) => !c.dry).length, 2);
});

test('a trial whose session passes the per-trial limit is stopped and charged at least the limit', () => {
  const r = rig();
  const p = r.run(['--cap', '25'], { FAKE_HANG: '1' });
  assert.match(p.out, /trial hello-world konductor: stopped at the per-trial credit limit/);
  const [first] = r.ledger().filter((e) => e.type === 'settle');
  assert.ok(first.credits >= 5, JSON.stringify(first));
  assert.equal(first.killed, true);
  assert.ok(!fs.existsSync(ak(r.calls().filter((c) => !c.dry)[0]).auth_copy));
});

test('a trial that exits non-zero stops the pilot, charges its reserve when no credits were read, and a rerun resumes', () => {
  const r = rig();
  const fakeTrial = r.w('fail-harbor', FAKE_HARBOR.replace("split(credits);", "process.exit(2);"), 0o755);
  const p = r.run(['--cap', '25'], { HP_HARBOR: fakeTrial });
  assert.equal(p.code, 1, p.out);
  assert.match(p.out, /trial hello-world konductor: harbor exited 2/);
  const [s] = r.ledger().filter((e) => e.type === 'settle');
  assert.equal(s.credits, 5.5);
});

test('the container steps quote what they run, check the pinned hashes, and never name KIRO_API_KEY', () => {
  const py = `import sys; sys.path.insert(0, ${JSON.stringify(path.dirname(STEPS))}); import container_steps as s
print(s.pin_check("a" * 64)); print("---"); print(s.chat("say 'hi'; rm -rf /", "/logs/agent/kiro-cli.txt")); print("---"); print(s.remove_auth())
try:
    s.pin_check("not-a-sha")
except ValueError: print("REFUSED")`;
  const r = spawnSync('python3', ['-c', py], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const [pin, chat, rm] = r.stdout.split('---\n');
  assert.match(pin, /sha256sum '?\/opt\/konductor-bench\/kiro-cli\/kiro-cli'? .*aaaa/);
  assert.match(chat, /-- 'say '"'"'hi'"'"'; rm -rf \/'/);
  assert.doesNotMatch(chat, /KIRO_API_KEY/);
  assert.match(rm, /rm -f .*data\.sqlite3.*\/tmp\/konductor-bench-auth\.sqlite3/);
  assert.match(r.stdout, /REFUSED/);
});

test('the launcher prints no credential and reads the sign-in file only to copy it', () => {
  const src = fs.readFileSync(LAUNCHER, 'utf8');
  assert.doesNotMatch(src, /\.aws|readFileSync\(\s*AUTH/);
  assert.match(src, /copyFileSync\(AUTH_DB/);
});
