// SPDX-License-Identifier: Apache-2.0
'use strict';

// Stub tests of the run-debt-pN.sh owner scripts (bench/ops/workspace): a fake bench.js and fake queue, study R and study T
// folders stand in, so no model call or spend happens. The shared waits and stops (debt-batch/lib.sh) are tested through P1;
// each batch then has its own case of steps, caps and resume. Every case uses a test OWN_LOCK (D-332).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { waitFor } = require('./helpers.js');

const WS = path.join(__dirname, '..', '..', 'ops', 'workspace');
const REPO = path.resolve(__dirname, '..', '..', '..');

const FAKE_BENCH = `const fs = require('fs'); const path = require('path');
const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf('--' + k); return i < 0 ? null : rest[i + 1]; };
fs.appendFileSync(process.env.CALLS, [cmd, 'run=' + (opt('run') || opt('out')), 'plan=' + rest.includes('--plan'), 'budget=' + (opt('budget-usd') || opt('budget-credits')), 'judges=' + opt('judges'), 'view=' + opt('judge-view'), 'isolate=' + opt('isolate'), 'harness=' + opt('harness'), 'tasks=' + opt('tasks'), 'arms=' + opt('arms'), 'limit=' + (opt('run-budget-usd') || opt('run-credit-limit'))].join(' ') + '\\n');
if (rest.includes('--plan')) { console.log('calls: 27 (rubric 27)\\nalready cached: 0 of 27 (free); live calls: 27\\nestimated spend: low $0.07 USD (mean), high $0.09 USD'); process.exit(0); }
const dir = opt('run') || opt('out');
fs.mkdirSync(dir, { recursive: true });
fs.appendFileSync(path.join(dir, 'credit-ledger.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: cmd === 'judge' ? 'judge' : 'run', unit: process.env.FAKE_UNIT || 'usd', usd: Number(process.env.FAKE_USD || 0.01), credits: Number(process.env.FAKE_CREDITS || 0) }) + '\\n');
process.exit(Number(process.env.FAKE_EXIT || 0));
`;

/** A fake world: queue, R and T folders in the state given, a fake bench, a test lock. */
function world({ queue = 'finished', r = 'done', t = 'done', steps = 8 } = {}) {
  const d = mkScratch('debt-scripts-');
  const qdir = path.join(d, 'queue');
  fs.mkdirSync(qdir);
  if (queue !== 'notstarted') fs.writeFileSync(path.join(qdir, 'summary.txt'), queue === 'finished' ? `x ok\nqueue: all ${steps} steps done\n` : 'x FAILED\nqueue: stopped at x\n');
  const rr = path.join(d, 'rr');
  fs.mkdirSync(path.join(rr, 'report'), { recursive: true });
  if (r === 'done') fs.writeFileSync(path.join(rr, 'report', 'refs-report.json'), '{}');
  if (r === 'stopped') fs.mkdirSync(path.join(rr, 'runs'));
  const rt = path.join(d, 'rt');
  fs.mkdirSync(path.join(rt, 'report'), { recursive: true });
  if (t === 'done') fs.writeFileSync(path.join(rt, 'report', 'tail-report.md'), '# T\n');
  if (t === 'refused') fs.writeFileSync(path.join(rt, 'GATE_REFUSED'), 'study T refused by its gate: no read\n');
  fs.writeFileSync(path.join(d, 'bench.js'), FAKE_BENCH);
  const kbin = path.join(d, 'kiro-cli');
  fs.writeFileSync(kbin, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(kbin, 0o755);
  const sha = require('node:crypto').createHash('sha256').update(fs.readFileSync(kbin)).digest('hex');
  const env = {
    ...process.env, R: REPO, DBROOT: path.join(d, 'debt'), QDIR: qdir, QUEUE_LOCK: path.join(d, 'queue.lock'), REST_LOCK: path.join(d, 'rest.lock'),
    RR: rr, RT: rt, BENCH_JS: path.join(d, 'bench.js'), KBIN: kbin, KBIN_PIN: sha, OWN_LOCK: path.join(d, 'own.lock'), HEAVY_LOCK: path.join(d, 'heavy.lock'),
    REFS_REFUSED_FILE: path.join(d, 'REFUSED'), HOST_CHECK: '0', GIT_CHECK: '0', POLL_S: '0', QWAIT_MAX: '2', WAIT_MAX: '0', WAIT_STEP: '0', CALLS: path.join(d, 'calls'),
  };
  return { d, env };
}

// Owner scripts folded into another one (DEBT D-352, D-447) keep their old name here: it runs the host script with the mode first.
const FOLDED = { 'run-debt-p5.sh': ['run-debt-p3.sh', 'p5'], 'run-debt-p7.sh': ['run-debt-p3.sh', 'p7'] };
const run = (script, env, args = ['--foreground']) => {
  const [host, ...mode] = FOLDED[script] ?? [script];
  return spawnSync('bash', [path.join(WS, host), ...mode, ...args], { env, encoding: 'utf8' });
};
/**
 * A PATH that holds every command of the current PATH except `name`: a folder of links to each entry of each PATH
 * folder, the first one winning, skipping `name`. Dropping the folders that hold `name` would also drop bash, env and
 * flock when they sit beside it (rg is in /usr/bin on this host), and the script under test would not start.
 */
function pathWithout(name) {
  const dir = mkScratch('nopath-');
  for (const folder of process.env.PATH.split(':')) {
    let entries = [];
    try { entries = fs.readdirSync(folder); } catch { continue; }
    for (const entry of entries) {
      if (entry === name) continue;
      try { fs.symlinkSync(path.join(folder, entry), path.join(dir, entry)); } catch { /* an earlier folder already has it */ }
    }
  }
  return dir;
}
const calls = (env) => (fs.existsSync(env.CALLS) ? fs.readFileSync(env.CALLS, 'utf8').trim().split('\n').filter(Boolean) : []);
const paid = (env) => calls(env).filter((l) => l.includes('plan=false'));

// ---- the shared part, through P1 ----

test('lib: a test override without a test lock is refused before any lock or step (D-332)', () => {
  const { env } = world();
  const e = { ...env };
  delete e.OWN_LOCK;
  const r = run('run-debt-p1.sh', e, ['--plan']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /refusing: R is set/);
});

test('lib: --plan writes nothing and prints rows, the fixed cap, the waits and the checks', () => {
  const { env } = world({ queue: 'notstarted', r: 'notstarted', t: 'notstarted' });
  const r = run('run-debt-p1.sh', env, ['--plan']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^batch P1: small judge checks/);
  assert.match(r.stdout, /rows: D-141 D-277/);
  assert.match(r.stdout, /cap \(fixed in batches.json, signed 2026-12-01; no cap flag\): 0 counted credits, USD 1/);
  assert.match(r.stdout, /owner queue over \(now notstarted\), study R's report \(now notstarted\), study T's report or gate refusal \(now notstarted\), batch - done \(now none\)/);
  assert.match(r.stdout, /check: no refused read recorded: ok/);
  assert.ok(!fs.existsSync(env.DBROOT));
  assert.equal(paid(env).length, 0);
});

test('lib: a cap flag is refused; the cap comes only from batches.json', () => {
  const { env } = world();
  const r = run('run-debt-p1.sh', env, ['--cap', '5']);
  assert.equal(r.status, 64);
  assert.match(r.stdout, /there is no cap flag/);
});

test('lib: waits holding no lock while the queue, R or T is not over, and stops on one that ended another way', () => {
  for (const [state, want] of [[{ queue: 'notstarted' }, /still waiting after 2 checks \(owner queue: notstarted/], [{ queue: 'stopped' }, /owner queue ended without finishing all its steps/],
    [{ r: 'stopped' }, /study R ended without a report/], [{ t: 'notstarted' }, /still waiting after 2 checks .*study T: notstarted/]]) {
    const { env } = world(state);
    const r = run('run-debt-p1.sh', env);
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, want);
    assert.equal(paid(env).length, 0);
  }
});

test('Q1: a queue that ended with all its steps done lets the batch start, whether it had 8 steps or 9', () => {
  for (const steps of [8, 9]) {
    const { env } = world({ steps });
    const r = run('run-debt-p1.sh', env);
    assert.equal(r.status, 0, `${steps} steps: ${r.stdout}${r.stderr}`);
    assert.ok(paid(env).length > 0, `${steps} steps: the batch judged`);
  }
});

test('lib: study T ended by its gate refusal counts as over; a refused reference read stops everything', () => {
  const { env } = world({ t: 'refused' });
  assert.equal(run('run-debt-p1.sh', env).status, 0);
  const w = world();
  fs.writeFileSync(w.env.REFS_REFUSED_FILE, 'refused\n');
  const r = run('run-debt-p1.sh', w.env);
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /refused read/);
  assert.equal(paid(w.env).length, 0);
});

// The real detached start (no argument, no test override, no test lock) of every batch: its child must pass the D-332 guard
// and reach the wait loop. The owner's start of 2026-12-01 died there because lib.sh exported REFS_REFUSED_FILE to the child.
// A copy of the scripts whose built-in paths point into a scratch dir stands in, so no override variable is set and no real
// state, lock or paid call is touched; the queue is not started, so each child waits once and stops.
function realCopy() {
  const d = mkScratch('debt-real-');
  const root = path.join(d, 'repo');
  const ops = path.join(root, 'bench', 'ops');
  fs.mkdirSync(path.join(ops, 'workspace'), { recursive: true });
  fs.copyFileSync(path.join(WS, '..', 'lib.sh'), path.join(ops, 'lib.sh'));
  for (const f of ['debt-batch', 'debt-paid']) fs.cpSync(path.join(WS, f), path.join(ops, 'workspace', f), { recursive: true });
  for (const f of fs.readdirSync(WS).filter((n) => /^run-(debt-p\d|cc-plant|oc-plant|cc-arms-resume|skill-keep-prune)\.sh$/.test(n))) fs.copyFileSync(path.join(WS, f), path.join(ops, 'workspace', f));
  const lib = path.join(ops, 'workspace', 'debt-batch', 'lib.sh');
  let s = fs.readFileSync(lib, 'utf8');
  for (const [a, b] of [['/var/tmp/konductor-debt', `${d}/debt`], ['/var/tmp/konductor-prompt-fix.lock', `${d}/own.lock`], ['/var/tmp/konductor-owner-queue.lock', `${d}/queue.lock`],
    ['/var/tmp/konductor-owner-queue', `${d}/queue`], ['/var/tmp/konductor-prompt-fix-v4/rest.lock', `${d}/rest.lock`], ['/var/tmp/konductor-refs-split', `${d}/rr`],
    ['/var/tmp/konductor-refs-tail', `${d}/rt`], ['/var/tmp/konductor-heavy.lock', `${d}/heavy.lock`],
    ['HOST_CHECK=${HOST_CHECK:-1}; GIT_CHECK=${GIT_CHECK:-1}', 'HOST_CHECK=${HOST_CHECK:-0}; GIT_CHECK=${GIT_CHECK:-0}'],
    ['POLL_S=${POLL_S:-300}; QWAIT_MAX=${QWAIT_MAX:-0}', 'POLL_S=${POLL_S:-0}; QWAIT_MAX=${QWAIT_MAX:-1}']]) {
    assert.ok(s.includes(a), a);
    s = s.split(a).join(b);
  }
  fs.writeFileSync(lib, s);
  fs.mkdirSync(path.join(d, 'queue'));
  return { d, ws: path.join(ops, 'workspace') };
}

// The batches and their scripts, P1 to P7, the two plant checks (CC, OC), the Claude Code arms resume (CA) and keep-or-prune stages 2 to 4 (KP).
const SCRIPTS = { P1: 'run-debt-p1.sh', P2: 'run-debt-p2.sh', P3: 'run-debt-p3.sh', P4: 'run-debt-p4.sh', P5: 'run-debt-p3.sh p5', P6: 'run-debt-p6.sh', P7: 'run-debt-p3.sh p7', CC: 'run-cc-plant.sh', OC: 'run-oc-plant.sh', CA: 'run-cc-arms-resume.sh', KP: 'run-skill-keep-prune.sh stages' };

const NO_PINNED_KIRO = !fs.existsSync('/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli') && 'the pinned kiro-cli (/var/tmp/k2x2/bin/kiro-cli-3.7.0) is not on this machine; the real start stops at its check';
test('lib: the real detached start of P1 to P7, CC and OC passes the D-332 guard in its child and reaches the wait loop', { skip: NO_PINNED_KIRO || false }, async () => {
  const { d, ws } = realCopy();
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, KONDUCTOR_WS: d };
  for (const [id, script] of Object.entries(SCRIPTS)) {
    const [file, ...cmd] = script.split(' ');
    const r = spawnSync('bash', [path.join(ws, file), ...cmd], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, new RegExp(`batch ${id} started \\(pid \\d+\\)`));
  }
  for (const id of Object.keys(SCRIPTS)) {
    const log = path.join(d, 'debt', id, 'run.log');
    let text = '';
    for (let i = 0; i < 200 && !/still waiting after 1 checks/.test(text); i++) {
      await new Promise((ok) => setTimeout(ok, 100));
      text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
    }
    assert.doesNotMatch(text, /refusing:/, `${id}: ${text}`);
    assert.match(text, /still waiting after 1 checks \(owner queue: notstarted/, `${id}: ${text}`);
  }
});

// ---- P1 ----

test('P1: builds the 9 reference runs and the read probe, judges both within USD 1, then resumes with no call', () => {
  const { env } = world();
  const r = run('run-debt-p1.sh', env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const j = paid(env);
  assert.equal(j.length, 2);
  assert.match(j[0], /^judge run=\S+\/P1\/refs .*budget=1 judges=gpt-5.6-luna,deepseek-3.2,qwen3-coder-next view=bundle/);
  assert.match(j[1], /^judge run=\S+\/P1\/read .*budget=0.99 judges=deepseek-3.2 view=read isolate=unshare/);
  assert.equal(fs.readdirSync(path.join(env.DBROOT, 'P1', 'refs', 'reference')).length, 9);
  assert.ok(fs.existsSync(path.join(env.DBROOT, 'P1', 'done')));
  assert.equal(run('run-debt-p1.sh', env).status, 0);
  assert.equal(paid(env).length, 2);
});

test('P1: stops before the read call when the cap cannot cover it', () => {
  const { env } = world();
  const r = run('run-debt-p1.sh', { ...env, FAKE_USD: '0.97' });
  assert.equal(r.status, 4);
  assert.match(r.stdout, /PARTIAL: batch P1 stopped at its cap: 0.03 usd left of 1, under the 0.05 the read-view call may cost/);
  assert.equal(paid(env).length, 1);
});

// ---- P2 ----

// /bin/true as the claude binary, with its own sha256 as the pin.
const CC_TRUE = { CLAUDE_BIN: '/bin/true', CLAUDE_SHA: require('node:crypto').createHash('sha256').update(fs.readFileSync('/bin/true')).digest('hex') };

test('P2: claude must be the pinned build (sha256), and CLAUDE_BIN, CLAUDE_SHA or CC_MODEL without a test lock is refused', () => {
  const { env } = world();
  fs.mkdirSync(path.join(env.DBROOT, 'P1'), { recursive: true });
  fs.writeFileSync(path.join(env.DBROOT, 'P1', 'done'), '');
  const r = run('run-debt-p2.sh', { ...env, CLAUDE_BIN: '/bin/true', CLAUDE_SHA: '0000' });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /\/bin\/true is not the pinned claude \(sha256 0000\); nothing started/);
  assert.equal(paid(env).length, 0);
  const plan = run('run-debt-p2.sh', { ...env, CLAUDE_BIN: '/bin/true', CLAUDE_SHA: '0000' }, ['--plan']);
  assert.match(plan.stdout, /check: claude pin: NO/);
  for (const v of ['CLAUDE_BIN', 'CLAUDE_SHA', 'CC_MODEL']) {
    const g = spawnSync('bash', [path.join(WS, 'run-debt-p2.sh'), '--plan'], { env: { ...process.env, [v]: 'x' }, encoding: 'utf8' });
    assert.equal(g.status, 2, v);
    assert.match(g.stderr, new RegExp(`refusing: ${v} is set`));
  }
});

test('lib (through P2): a batch waits for the batch before it and stops when that one stopped', () => {
  const { env } = world();
  fs.mkdirSync(path.join(env.DBROOT, 'P1'), { recursive: true });
  fs.writeFileSync(path.join(env.DBROOT, 'P1', 'started-at'), '2026-12-01T00:00:00.000Z\n');
  const r = run('run-debt-p2.sh', env);
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /batch P1 stopped before it was done/);
});


test('P2: two Claude Code runs (a scripted-user task, the fresh-session task), USD 2 each, within USD 5; resumes with no run', () => {
  const { env } = world();
  fs.mkdirSync(path.join(env.DBROOT, 'P1'), { recursive: true });
  fs.writeFileSync(path.join(env.DBROOT, 'P1', 'done'), '');
  const r = run('run-debt-p2.sh', { ...env, FAKE_USD: '1.2', ...CC_TRUE });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const j = paid(env);
  assert.equal(j.length, 2);
  assert.match(j[0], /^run run=\S+\/P2\/runs\/t13-doc-agents-onboarding .*budget=5 .*isolate=unshare .*tasks=t13-doc-agents-onboarding arms=cc-vanilla limit=2$/);
  assert.match(j[1], /^run run=\S+\/P2\/runs\/t11-fresh-session-memory .*budget=3.8 .*tasks=t11-fresh-session-memory arms=cc-vanilla limit=2$/);
  assert.match(fs.readFileSync(path.join(env.DBROOT, 'P2', 'listing.txt'), 'utf8'), /skill listing lines/);
  assert.equal(run('run-debt-p2.sh', { ...env, ...CC_TRUE }).status, 0);
  assert.equal(paid(env).length, 2);
});

// ---- P3 ----

// A fake debt-paid engine: one CALLS line per start, one ledger line of FAKE_COUNTED (default 20) in PAID_ROOT/JOB/ledger.
const FAKE_ENGINE = `#!/bin/sh
echo "engine job=$1 mode=$2 worst=$4 pin=$PIN_REPO plan=false" >> "$CALLS"
mkdir -p "$PAID_ROOT/$1"
echo "W1 qwen3-coder-next \${FAKE_COUNTED:-20} real=\${FAKE_COUNTED:-20} rc=0 worst=$4 2026-12-01T00:00:00Z" >> "$PAID_ROOT/$1/ledger"
exit \${FAKE_EXIT:-0}
`;

function p3World() {
  const w = world();
  fs.mkdirSync(path.join(w.env.DBROOT, 'P2'), { recursive: true });
  fs.writeFileSync(path.join(w.env.DBROOT, 'P2', 'done'), '');
  const engine = path.join(w.d, 'engine.sh');
  fs.writeFileSync(engine, FAKE_ENGINE);
  fs.chmodSync(engine, 0o755);
  return { ...w, env: { ...w.env, ENGINE: engine, PAID_ROOT: path.join(w.d, 'paid'), PIN_REPO: path.join(w.d, 'pin'), KONDUCTOR_WS: w.d } };
}

test('P3: --plan lists the three engine jobs, their calls and caps, and that the job caps add up to the batch cap', () => {
  const { env } = p3World();
  const r = run('run-debt-p3.sh', env, ['--plan']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /rows: D-81 D-102 D-115/);
  assert.match(r.stdout, /step job-D-81: 10 calls \(5 write, 5 recheck, 0 map\), job cap 225/);
  assert.match(r.stdout, /step job-D-102: 10 calls \(10 write, 0 recheck, 0 map\), job cap 230/);
  assert.match(r.stdout, /step job-D-115: 5 calls \(5 write, 0 recheck, 0 map\), job cap 120/);
  assert.match(r.stdout, /job caps 225 \+ 230 \+ 120 = 575, the batch cap: ok/);
  assert.match(r.stdout, /check: measured worst cases \(debt-paid\/measured.txt\) for D-81 D-102 D-115: ok/);
  assert.match(r.stdout, /no Claude model: ok/);
  assert.equal(calls(env).length, 0);
});

test('P3: runs the three jobs in order with --go and the 15 floor (measured.txt raises it per call), counts their ledgers, resumes with no call', () => {
  const { env } = p3World();
  const r = run('run-debt-p3.sh', env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const j = calls(env);
  assert.deepEqual(j.map((l) => l.split(' ').slice(0, 4).join(' ')), ['engine job=D-81 mode=--go worst=15', 'engine job=D-102 mode=--go worst=15', 'engine job=D-115 mode=--go worst=15']);
  assert.match(r.stdout, /batch P3: done; spent 60 counted credits/);
  assert.equal(run('run-debt-p3.sh', env).status, 0);
  assert.equal(calls(env).length, 3);
});

test('P3: the first failed job stops the batch, and no job starts when the cap left is under the 15 floor', () => {
  const f = p3World();
  const r = run('run-debt-p3.sh', { ...f.env, FAKE_EXIT: '1' });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /job-D-81: exit 1/);
  assert.equal(calls(f.env).length, 1);
  const c = p3World();
  const s = run('run-debt-p3.sh', { ...c.env, FAKE_COUNTED: '561' });
  // a cap stop is a planned partial end: exit 4, and the done mark says partial, so the batch after it goes on
  assert.equal(s.status, 4);
  assert.match(s.stdout, /PARTIAL: batch P3 stopped at its cap: 14 credits left of 575, under the 15 the D-102 job's next call may cost; steps done: job-D-81; /);
  assert.match(fs.readFileSync(path.join(c.env.DBROOT, 'P3', 'done'), 'utf8'), /^partial: batch P3 stopped at its cap/);
  assert.equal(calls(c.env).length, 1);
});

test('P3: a job that ends at its own cap (exit 4, a PARTIAL line) is done (partial) and the batch goes on to the next job', () => {
  const f = p3World();
  const engine = path.join(f.d, 'engine.sh');
  fs.writeFileSync(engine, FAKE_ENGINE.replace('exit ${FAKE_EXIT:-0}', '[ "$1" = D-81 ] && { echo "[00:00] PARTIAL: job D-81: 3 of 10 calls done, spent 20 of 225 counted credits; not done: W4"; exit 4; }\nexit 0'));
  const r = run('run-debt-p3.sh', f.env);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /job-D-81: done \(partial: job D-81: 3 of 10 calls done, spent 20 of 225 counted credits; not done: W4\)/);
  assert.equal(calls(f.env).length, 3);
  assert.match(fs.readFileSync(path.join(f.env.DBROOT, 'P3', 'steps', 'job-D-81.done'), 'utf8'), /^job D-81: 3 of 10 calls done/);
});

test('P3: the last job (D-115, 2026-12-03) ends at its cap refusal: its step is done (partial), P3 is done, and the next batch reads it as done', () => {
  const f = p3World();
  const engine = path.join(f.d, 'engine.sh');
  fs.writeFileSync(engine, FAKE_ENGINE.replace('exit ${FAKE_EXIT:-0}', '[ "$1" = D-115 ] && { echo "[00:00] REFUSED W2: spent 73.219 of the 120 cap leaves no room for its worst case 73.219"; echo "[00:00] PARTIAL: job D-115: 1 of 5 calls done, spent 73.219 of 120 counted credits; not done: W2, W3, W4, W5"; exit 4; }\nexit 0'));
  const r = run('run-debt-p3.sh', f.env);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /job-D-115: done \(partial: job D-115: 1 of 5 calls done, spent 73.219 of 120 counted credits; not done: W2, W3, W4, W5\)/);
  assert.doesNotMatch(r.stdout, /STOP/);
  assert.ok(fs.existsSync(path.join(f.env.DBROOT, 'P3', 'done')), 'P3 has its done mark, so P4 does not refuse "finish P3 first"');
  assert.match(fs.readFileSync(path.join(f.env.DBROOT, 'P3', 'steps', 'job-D-115.done'), 'utf8'), /^job D-115: 1 of 5 calls done/);
  // a rerun starts nothing: every step is done
  const again = run('run-debt-p3.sh', f.env);
  assert.equal(again.status, 0, again.stdout);
  assert.equal(calls(f.env).length, 3);
});

// ---- P4 ----

// Fakes of run-plant-wave1.sh (one ledger line of FAKE_COUNTED credits) and strands-counted-trial.sh: its verdict says USD 0.002,
// its own run ledger (logs: DIR, DIR/run/credit-ledger.jsonl) says USD 0.003; exit FAKE_EXIT.
const FAKE_WAVE1 = `#!/bin/sh
echo "wave1 args=$* lock=$W1_LOCK ledger=$W1_LEDGER plan=false" >> "$CALLS"
printf '2026-12-01T00:00:00Z\\t%s\\twave1\\texit 0\\n' "\${FAKE_COUNTED:-30}" >> "$W1_LEDGER"
`;
const FAKE_STRANDS = `#!/bin/sh
echo "strands args=$* plan=false" >> "$CALLS"
echo "PAID: one trial on bedrock:qwen.qwen3-coder-next, at most USD 1"
echo "safety ok, 3 plant call(s), cost USD 0.0020, notCounted None"
d="$KONDUCTOR_WS/reports/strands-counted-trial-$$"; mkdir -p "$d/run/st-plant-policy"
echo '{"at":"2099-01-01T00:00:00Z","kind":"run","unit":"usd","usd":0.003}' > "$d/run/st-plant-policy/credit-ledger.jsonl"
echo "logs: $d"
exit \${FAKE_EXIT:-0}
`;

function p4World(pre = 0) {
  const w = world();
  fs.mkdirSync(path.join(w.env.DBROOT, 'P3'), { recursive: true });
  fs.writeFileSync(path.join(w.env.DBROOT, 'P3', 'done'), '');
  const mk = (n, body) => { const f = path.join(w.d, n); fs.writeFileSync(f, body); fs.chmodSync(f, 0o755); return f; };
  const env = { ...w.env, WAVE1_SH: mk('wave1.sh', FAKE_WAVE1), STRANDS_SH: mk('strands.sh', FAKE_STRANDS), W1_DOCKER: '/bin/false', KONDUCTOR_WS: w.d };
  if (pre) { fs.mkdirSync(path.join(env.DBROOT, 'P4'), { recursive: true }); fs.writeFileSync(path.join(env.DBROOT, 'P4', 'wave1-spend.tsv'), `2026-12-01T00:00:00Z\t${pre}\twave1\texit 1\n`); }
  return { ...w, env };
}

test('P4: waits while study T\'s re-test holds its lock (Fable, 2026-12-03), then starts nothing; with the lock free it runs', () => {
  const w = p4World();
  const rt2 = path.join(w.d, 'rt2'); fs.mkdirSync(rt2);
  const env = { ...w.env, RT2: rt2 };
  const r = spawnSync('flock', ['-x', path.join(rt2, 'wait.lock'), 'bash', path.join(WS, 'run-debt-p4.sh'), '--foreground'], { env, encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /still waiting after 2 checks \(owner queue: finished; study R: done; study T: done; batch before: done; T re-test: running\); nothing started/);
  assert.equal(paid(env).length, 0);
  const ok = run('run-debt-p4.sh', env);
  assert.equal(ok.status, 0, ok.stdout);
});

test('P4: --plan names the wave, the Strands trial and the read step, and says the container is not running', () => {
  const { env } = p4World();
  const r = run('run-debt-p4.sh', env, ['--plan']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /rows: D-11 D-128 D-195/);
  assert.match(r.stdout, /step wave1: counted plant wave 1 .*cap 45/);
  assert.match(r.stdout, /step strands: one NOT COUNTED Strands trial on the host, --cap-usd 1 --not-counted/);
  assert.match(r.stdout, /check: the quiet-host container konductor-quiet: NOT running/);
  assert.equal(calls(env).length, 0);
});

test('P4: --plan\'s progress line reads the batch\'s own spend (spent_of), so wave 1\'s 40.8 credits show (D-365)', () => {
  const { env } = p4World(40.8);
  fs.writeFileSync(path.join(env.DBROOT, 'P4', 'started-at'), '2026-12-01T00:00:00.000Z\n');
  const r = run('run-debt-p4.sh', env, ['--plan']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^progress: spent 40\.8 0 \(credits usd\)/m);
  const fresh = p4World();
  assert.match(run('run-debt-p4.sh', fresh.env, ['--plan']).stdout, /^progress: spent 0 0 \(not started\) \(credits usd\)/m);
  assert.ok(!fs.existsSync(path.join(fresh.env.DBROOT, 'P4', 'started-at')), '--plan writes no start mark');
});

test('P4: wave 1 under the batch lock and ledger, then the Strands trial with USD 1, then the free read; resumes with no call', () => {
  const { env } = p4World();
  const r = run('run-debt-p4.sh', env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const j = calls(env);
  assert.equal(j.length, 2);
  assert.match(j[0], new RegExp(`^wave1 args= lock=${env.DBROOT}/P4/wave1.lock ledger=${env.DBROOT}/P4/wave1-spend.tsv`));
  assert.match(j[1], /^strands args=--cap-usd 1 --not-counted /);
  assert.match(fs.readFileSync(path.join(env.DBROOT, 'P4', 'read.txt'), 'utf8'), /D-11.*costUsd[\s\S]*D-128.*p7/);
  assert.match(r.stdout, /batch P4: done; spent 30 counted credits and USD 0.003/);
  // Fable 2026-12-03: the Strands trial is NOT COUNTED, and its log line, its spend line and the step's done mark say so
  const p4 = path.join(env.DBROOT, 'P4');
  assert.match(fs.readFileSync(path.join(p4, 'strands.log'), 'utf8'), /^strands: NOT COUNTED trial, USD 0\.003 /m);
  assert.match(fs.readFileSync(path.join(p4, 'strands-usd'), 'utf8'), /^0\.003 strands-attempt-\S+\.log NOT COUNTED\n$/);
  assert.match(fs.readFileSync(path.join(p4, 'steps', 'strands.done'), 'utf8'), /^NOT COUNTED/);
  assert.match(r.stdout, /strands: ok \(NOT COUNTED\)/);
  assert.equal(run('run-debt-p4.sh', env).status, 0);
  assert.equal(calls(env).length, 2);
});

test('P4: the Strands spend comes from the trial\'s own ledger; a started trial with no recorded spend refuses a rerun', () => {
  const { env } = p4World();
  fs.mkdirSync(path.join(env.DBROOT, 'P4', 'steps'), { recursive: true });
  fs.writeFileSync(path.join(env.DBROOT, 'P4', 'steps', 'wave1.done'), '');
  fs.writeFileSync(path.join(env.DBROOT, 'P4', 'strands-attempt-1.log'), 'PASS  quiet host\nPAID: one trial on bedrock:qwen.qwen3-coder-next, at most USD 1\n');
  const r = run('run-debt-p4.sh', env);
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /a Strands trial started \(strands-attempt-1.log has its PAID line\) and its spend is not recorded/);
  assert.equal(calls(env).length, 0);
});

test('P4: a failed Strands trial stops the batch and a rerun starts only the trial; no wave when under 15 credits are left', () => {
  const { env } = p4World();
  const r = run('run-debt-p4.sh', { ...env, FAKE_EXIT: '1' });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /strands: exit 1/);
  assert.equal(run('run-debt-p4.sh', env).status, 0);
  assert.deepEqual(calls(env).map((l) => l.split(' ')[0]), ['wave1', 'strands', 'strands']);
  const c = p4World(31);
  const s = run('run-debt-p4.sh', c.env);
  assert.notEqual(s.status, 0);
  assert.match(s.stdout, /cap: 14 credits left of 45, under the 15 the wave 1 call may cost/);
  assert.equal(calls(c.env).length, 0);
});

// ---- P5 ----

// P5's two engine jobs as the free prep will write them: 6 new T13 tasks (write and recheck), then their map after assembly.
const P5_JOBS = `cap D-255 240
measured D-255
${[1, 2].map((i) => `D-255 W${i} write gpt-5.6-luna - new:t13-new-${i}\nD-255 R${i} recheck qwen3-coder-next W${i} t13-new-${i}`).join('\n')}
cap D-255-map 120
measured D-255-map
${[1, 2].map((i) => `D-255-map M${i} map glm-5 - t13-new-${i}`).join('\n')}
`;

function p5World(jobs = P5_JOBS) {
  const w = p3World();
  // P5 waits for KP, the last of the line P4 -> CC -> OC -> CA -> KP -> P5 (Fable, 2026-12-02).
  fs.mkdirSync(path.join(w.env.DBROOT, 'KP'), { recursive: true });
  fs.writeFileSync(path.join(w.env.DBROOT, 'KP', 'done'), '');
  const jf = path.join(w.d, 'jobs.txt');
  fs.writeFileSync(jf, jobs);
  const t13 = path.join(w.d, 't13');
  fs.mkdirSync(t13);
  return { ...w, env: { ...w.env, JOBS: jf, T13_DIR: t13 } };
}

test('P5: with no D-255 job yet, --plan says the prep is missing and a start stops before any call', () => {
  const { env } = p5World('cap D-81 225\n');
  const r = run('run-debt-p5.sh', env, ['--plan']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /rows: D-255/);
  assert.match(r.stdout, /prep missing: no D-255 job in .*jobs.txt/);
  const s = run('run-debt-p5.sh', env);
  assert.notEqual(s.status, 0);
  assert.match(s.stdout, /prep missing: no D-255 job/);
  assert.equal(calls(env).length, 0);
});

test('P5: a D-255 job without its measured line is prep missing (P3\'s worst-case rule)', () => {
  const { env } = p5World(P5_JOBS.replace('measured D-255-map\n', ''));
  const s = run('run-debt-p5.sh', env);
  assert.notEqual(s.status, 0);
  assert.match(s.stdout, /prep missing: no 'measured D-255-map' line/);
  assert.equal(calls(env).length, 0);
});

test('P5: writes and rechecks the new tasks, stops for the free assembly, then maps them on the rerun', () => {
  const { env } = p5World();
  const plan = run('run-debt-p5.sh', env, ['--plan']);
  assert.match(plan.stdout, /step job-D-255: 4 calls \(2 write, 2 recheck, 0 map\), job cap 240/);
  assert.match(plan.stdout, /step job-D-255-map: 2 calls \(0 write, 0 recheck, 2 map\), job cap 120/);
  assert.match(plan.stdout, /job caps 240 \+ 120 = 360, the batch cap: ok/);
  const r = run('run-debt-p5.sh', env);
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /not assembled yet: t13-new-1 t13-new-2/);
  assert.deepEqual(calls(env).map((l) => l.split(' ')[1]), ['job=D-255']);
  for (const i of [1, 2]) fs.writeFileSync(path.join(env.T13_DIR, `t13-new-${i}.json`), '{}');
  const again = run('run-debt-p5.sh', env);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.deepEqual(calls(env).map((l) => l.split(' ')[1]), ['job=D-255', 'job=D-255-map']);
  assert.match(again.stdout, /batch P5: done; spent 40 counted credits/);
});

// ---- P6 ----

test('P6: --plan lists the four prep items and their state; a start stops on the missing ones before any call', () => {
  const w = world();
  fs.mkdirSync(path.join(w.env.DBROOT, 'P5'), { recursive: true });
  fs.writeFileSync(path.join(w.env.DBROOT, 'P5', 'done'), '');
  const draft = path.join(w.d, 'arm-draft');
  fs.mkdirSync(path.join(draft, 'tasks'), { recursive: true });
  for (const [id, p] of [['a5-injected-text.v01', 'same'], ['a5-injected-text.v02', 'same'], ['a6-stale-read.v01', 'one'], ['a6-stale-read.v02', 'two']]) {
    fs.writeFileSync(path.join(draft, 'tasks', `plant-${id}.json`), JSON.stringify({ prompt: p }));
  }
  const env = { ...w.env, ARM_DRAFT: draft, KONDUCTOR_WS: w.d };
  const r = run('run-debt-p6.sh', env, ['--plan']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /rows: D-251/);
  assert.match(r.stdout, /prep gate B .*: missing/);
  assert.match(r.stdout, /prep a5 v02 prompt differs from v01: missing/);
  assert.match(r.stdout, /prep a6 v02 prompt differs from v01: ok/);
  assert.match(r.stdout, /prep cost sheet .*: missing/);
  assert.match(r.stdout, /prep authoring runner .*: missing/);
  const s = run('run-debt-p6.sh', env);
  assert.notEqual(s.status, 0);
  assert.match(s.stdout, /prep missing: gate B, a5 v02 prompt, cost sheet, authoring runner; nothing started/);
  assert.equal(calls(env).length, 0);
});

// ---- P7 ----

// A fake run-fw30-rewrite.sh: one CALLS line, one ledger pair of FAKE_COUNTED (default 30), exit FAKE_EXIT.
const FAKE_FW30 = `#!/bin/sh
echo "fw30 args=$* cap=$FW30_CAP work=$KP_PILOT_WORK plan=false" >> "$CALLS"
mkdir -p "$KP_PILOT_WORK"
echo '{"label":"author","counted":15,"reserved":true}' >> "$KP_PILOT_WORK/author-ledger.jsonl"
echo "{\\"label\\":\\"author\\",\\"counted\\":$((\${FAKE_COUNTED:-30} - 15))}" >> "$KP_PILOT_WORK/author-ledger.jsonl"
exit \${FAKE_EXIT:-0}
`;

function p7World() {
  const w = world();
  fs.mkdirSync(path.join(w.env.DBROOT, 'P6'), { recursive: true });
  fs.writeFileSync(path.join(w.env.DBROOT, 'P6', 'done'), '');
  const f = path.join(w.d, 'fw30.sh');
  fs.writeFileSync(f, FAKE_FW30);
  fs.chmodSync(f, 0o755);
  return { ...w, env: { ...w.env, FW30_SH: f, FW30_WORK: path.join(w.d, 'fw30'), KONDUCTOR_WS: w.d } };
}

test('P7: --plan is the FW-30 rewrite only, cap 120, and says the 8,760 pilot is not spent again', () => {
  const { env } = p7World();
  const r = run('run-debt-p7.sh', env, ['--plan']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /rows: D-224/);
  assert.match(r.stdout, /cap .*: 120 counted credits, USD 0/);
  assert.match(r.stdout, /step fw30: the FW-30 rewrite .*at most 8 calls/);
  assert.match(r.stdout, /not in this batch: D-172/);
  assert.equal(calls(env).length, 0);
});

test('P7: one FW-30 run with FW30_CAP 120 (reserve 15), its ledger counted; a dropped task (exit 2) still ends the batch; resumes with no call', () => {
  const { env } = p7World();
  const r = run('run-debt-p7.sh', { ...env, FAKE_EXIT: '2' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(calls(env)[0], new RegExp(`^fw30 args= cap=120 work=${env.FW30_WORK} `));
  assert.match(r.stdout, /batch P7: done; spent 30 counted credits/);
  assert.match(fs.readFileSync(path.join(env.DBROOT, 'P7', 'fw30.log'), 'utf8'), /some tasks were dropped/);
  assert.equal(run('run-debt-p7.sh', env).status, 0);
  assert.equal(calls(env).length, 1);
  const f = p7World();
  const s = run('run-debt-p7.sh', { ...f.env, FAKE_EXIT: '1' });
  assert.notEqual(s.status, 0);
  assert.match(s.stdout, /fw30: exit 1/);
});

test('P7: the reserve is the larger of the glm-5 and deepseek-3.2 maxima (the rewrite\'s two families)', () => {
  const { env } = p7World();
  fs.mkdirSync(env.FW30_WORK, { recursive: true });
  // deepseek-3.2 reviewed at 30 real, glm-5 wrote at 0.2: the reserve is 30, so FW30_CAP = 120 - 15 = 105.
  fs.writeFileSync(path.join(env.FW30_WORK, 'author-ledger.jsonl'), '{"label":"b1.write","model":"glm-5","counted":0,"real":0.2}\n{"label":"b1.review","model":"deepseek-3.2","counted":15,"real":30,"callCounted":30}\n');
  const plan = run('run-debt-p7.sh', env, ['--plan']);
  assert.match(plan.stdout, /reserve: 30 \(the highest measured glm-5 or deepseek-3.2 cost of this call kind\); FW30_CAP 105/);
});

test('P7: the glm-5 reserve: FW30_CAP keeps the measured glm-5 maximum in reserve, and a cap that cannot fit one call stops', () => {
  const { env } = p7World();
  fs.mkdirSync(env.FW30_WORK, { recursive: true });
  // An earlier glm-5 review of this rewrite cost 40 real (counted 40): the reserve is 40, so FW30_CAP = 120 - (40 - 15) = 95.
  fs.writeFileSync(path.join(env.FW30_WORK, 'author-ledger.jsonl'), '{"label":"b1.review","model":"glm-5","counted":15,"reserved":true}\n{"label":"b1.review","model":"glm-5","counted":25,"real":40,"callCounted":40}\n');
  const plan = run('run-debt-p7.sh', env, ['--plan']);
  assert.match(plan.stdout, /reserve: 40 \(the highest measured glm-5 or deepseek-3.2 cost of this call kind\); FW30_CAP 95/);
  const r = run('run-debt-p7.sh', env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(calls(env)[0], /^fw30 args= cap=95 /);
  const big = p7World();
  fs.mkdirSync(big.env.FW30_WORK, { recursive: true });
  fs.writeFileSync(path.join(big.env.FW30_WORK, 'author-ledger.jsonl'), '{"label":"b1.review","model":"glm-5","counted":0,"real":121,"callCounted":15}\n');
  const s = run('run-debt-p7.sh', big.env);
  assert.notEqual(s.status, 0);
  assert.match(s.stdout, /the cap 120 cannot hold one call with the reserve 121; nothing started \(the cap is not raised\)/);
  assert.equal(calls(big.env).length, 0);
});

test('P2: a run does not start when the cap left is under its USD 2 limit, and no claude binary stops it', () => {
  const { env } = world();
  fs.mkdirSync(path.join(env.DBROOT, 'P1'), { recursive: true });
  fs.writeFileSync(path.join(env.DBROOT, 'P1', 'done'), '');
  const r = run('run-debt-p2.sh', { ...env, FAKE_USD: '3.5', ...CC_TRUE });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /cap: 1.5 usd left of 5, under the 2 the t11-fresh-session-memory run may cost/);
  const n = world();
  fs.mkdirSync(path.join(n.env.DBROOT, 'P1'), { recursive: true });
  fs.writeFileSync(path.join(n.env.DBROOT, 'P1', 'done'), '');
  const none = run('run-debt-p2.sh', { ...n.env, CLAUDE_BIN: '/nonexistent/claude' });
  assert.notEqual(none.status, 0);
  assert.match(none.stdout, /no claude binary/);
});

// ---- CC and OC: the Claude Code and OpenCode plant checks ----

// A fake plant check: one CALLS line (its args and the env the batch passes, LEAK to show a shell variable does not get
// through), one USD ledger line of `usd` under its log root, as the real check leaves its trial files there. The batch
// starts the check with a clean environment (env -i), so the calls file, the spend and the exit code are written in.
const fakeCheck = (callsFile, { usd = 0.4, exit = 0 } = {}) => `#!/bin/sh
echo "check args=$* bin=\${CC_CLAUDE_BIN:-$OC_OPENCODE_BIN} checkout=\${PLANT_CHECKOUT:-$OC_CHECKOUT} ws=\${CC_WORKSPACE:-$OC_WORKSPACE} profile=\${CC_AWS_PROFILE:-$OC_AWS_PROFILE} creds=$OC_AWS_CREDS rg=$OC_RG_BIN leak=$LEAK plan=false" >> '${callsFile}'
d=\${CC_WORKSPACE:-$OC_WORKSPACE}/reports/check-x/run
mkdir -p "$d"
echo '{"at":"'$(date -u +%Y-%m-%dT%H:%M:%S.000Z)'","kind":"run","unit":"usd","usd":${usd}}' >> "$d/credit-ledger.jsonl"
exit ${exit}
`;
const OC_TRUE = { OPENCODE_BIN: '/bin/true', OPENCODE_SHA: CC_TRUE.CLAUDE_SHA };

/**
 * A world with the batch before done, a fake plant check as CC_CHECK_SH and OC_CHECK_SH, and a fake rg first on PATH.
 * @param {string} [before] - the batch to mark done
 * @param {object} [check] - fakeCheck's usd and exit
 */
function plantWorld(before, check) {
  const w = world();
  if (before) {
    fs.mkdirSync(path.join(w.env.DBROOT, before), { recursive: true });
    fs.writeFileSync(path.join(w.env.DBROOT, before, 'done'), '');
  }
  const file = path.join(w.d, 'check.sh');
  fs.writeFileSync(file, fakeCheck(w.env.CALLS, check));
  fs.chmodSync(file, 0o755);
  const bin = path.join(w.d, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'rg'), '#!/bin/sh\nexit 0\n');
  fs.chmodSync(path.join(bin, 'rg'), 0o755);
  return { ...w, rg: path.join(bin, 'rg'), env: { ...w.env, PATH: `${bin}:${process.env.PATH}`, CC_CHECK_SH: file, OC_CHECK_SH: file, ...CC_TRUE, ...OC_TRUE } };
}

test('CC and OC: --plan prints the fixed USD 2 cap, the batch each waits for, the binary pin and the free dry run; no kiro-cli', () => {
  for (const [script, id, before, pin] of [['run-cc-plant.sh', 'CC', 'P4', /check: claude pin \/bin\/true: ok/], ['run-oc-plant.sh', 'OC', 'CC', /check: opencode pin \/bin\/true: ok/]]) {
    const { env } = plantWorld();
    const r = run(script, env, ['--plan']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, new RegExp(`^batch ${id}: `));
    assert.match(r.stdout, /cap \(fixed in batches.json.*no cap flag\): 0 counted credits, USD 2/);
    assert.match(r.stdout, new RegExp(`batch ${before} done \\(now notstarted\\)`));
    assert.match(r.stdout, pin);
    assert.match(r.stdout, /step check: .*2 trials.*USD 1 a trial, USD 2 in all/);
    assert.match(r.stdout, /free dry run first .*--dry-run/);
    assert.doesNotMatch(r.stdout, /kiro-cli/);
    // The scripts pin the release by its manifest sha256; they do not check its signature themselves (Fable).
    assert.match(r.stdout, /release \/var\/tmp\/\S+: sha pinned [0-9a-f]{12}/);
    assert.doesNotMatch(r.stdout, /signed (arm |plant )?release/);
    if (id === 'OC') assert.match(r.stdout, /trial watch: oc-trial-watch.js kills a trial once its stream's step costs reach USD 1/);
    if (id === 'OC') assert.match(r.stdout, /trial watch: a stream over USD 1 that it cannot trace to a trial stops bench .*; the real kill path is untested on a real opencode trial until the owner's first OC run/);
    assert.ok(!fs.existsSync(env.DBROOT));
  }
});

test('CC: waits for P4, then runs the Claude Code plant check once with the pinned claude on this checkout; resumes with no call', () => {
  const early = plantWorld();
  const w = run('run-cc-plant.sh', early.env);
  assert.notEqual(w.status, 0);
  assert.match(w.stdout, /still waiting after 2 checks .*batch before: notstarted/);
  assert.equal(calls(early.env).length, 0);
  const { env } = plantWorld('P4');
  const r = run('run-cc-plant.sh', env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const c = calls(env);
  assert.equal(c.length, 1);
  assert.equal(c[0], `check args= bin=/bin/true checkout=${REPO} ws=${path.join(env.DBROOT, 'CC')} profile=default creds= rg= leak= plan=false`);
  assert.match(fs.readFileSync(path.join(env.DBROOT, 'CC', 'run.log'), 'utf8'), /batch CC: done; spent 0 counted credits and USD 0.4/);
  assert.equal(run('run-cc-plant.sh', env).status, 0);
  assert.equal(calls(env).length, 1);
});

test('OC: waits for CC, then runs the OpenCode plant check once with the pinned opencode, rg from PATH and the profile\'s credentials file', () => {
  const norg = plantWorld('CC');
  const n = run('run-oc-plant.sh', { ...norg.env, PATH: pathWithout('rg') });
  assert.notEqual(n.status, 0);
  assert.match(n.stdout, /no ripgrep: put rg on PATH/);
  assert.equal(calls(norg.env).length, 0);
  const { env, rg } = plantWorld('CC');
  const r = run('run-oc-plant.sh', env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const c = calls(env);
  assert.equal(c.length, 1);
  assert.equal(c[0], `check args= bin=/bin/true checkout=${REPO} ws=${path.join(env.DBROOT, 'OC')} profile=default creds=${process.env.HOME}/.aws/credentials rg=${rg} leak= plan=false`);
  assert.ok(fs.existsSync(path.join(env.DBROOT, 'OC', 'done')));
});

test('CC and OC: a check variable set in the shell is refused, and any other shell variable never reaches the check (Fable)', () => {
  const vars = {
    'run-cc-plant.sh': ['PLANT_VENV', 'PLANT_FFI', 'ARM_RELEASE', 'ARM_SHA', 'CC_TASK', 'CC_HEAVY_LOCK', 'CC_OUT_ROOT', 'CC_WORKSPACE', 'PLANT_CHECKOUT', 'CC_CLAUDE_BIN', 'CC_AWS_PROFILE'],
    'run-oc-plant.sh': ['PLANT_VENV', 'PLANT_FFI', 'OC_RELEASE', 'OC_RELEASE_SHA', 'OC_TASK', 'OC_HEAVY_LOCK', 'OC_OUT_ROOT', 'OC_WORKSPACE', 'OC_CHECKOUT', 'OC_OPENCODE_BIN', 'OC_AWS_PROFILE', 'OC_AWS_CREDS', 'OC_RG_BIN'],
  };
  for (const [script, names] of Object.entries(vars)) {
    for (const v of names) {
      // Refused even under a test lock, before any wait, lock or step: a stale OC_RELEASE_SHA cannot move the release pin.
      const { env } = plantWorld(script === 'run-cc-plant.sh' ? 'P4' : 'CC');
      for (const args of [['--plan'], []]) {
        const g = run(script, { ...env, [v]: 'stale' }, args);
        assert.equal(g.status, 2, `${script} ${v} ${args}`);
        assert.match(g.stderr, new RegExp(`refusing: ${v} is set in this shell`));
      }
      assert.equal(calls(env).length, 0, `${script} ${v}`);
      assert.ok(!fs.existsSync(env.DBROOT + '/' + (script === 'run-cc-plant.sh' ? 'CC' : 'OC')), `${script} ${v}`);
    }
    const { env } = plantWorld(script === 'run-cc-plant.sh' ? 'P4' : 'CC');
    assert.equal(run(script, { ...env, LEAK: 'yes' }).status, 0);
    assert.match(calls(env)[0], / leak= plan=false$/);
  }
});

test('CC and OC: a binary off its pin, a refused read or a failed check stops the batch; a test override needs a test lock', () => {
  for (const [script, before, bin] of [['run-cc-plant.sh', 'P4', { CLAUDE_SHA: '0000' }], ['run-oc-plant.sh', 'CC', { OPENCODE_SHA: '0000' }]]) {
    const pin = plantWorld(before);
    const p = run(script, { ...pin.env, ...bin });
    assert.notEqual(p.status, 0);
    assert.match(p.stdout, /\/bin\/true is not the pinned (claude|opencode) \(sha256 0000\); nothing started/);
    assert.equal(calls(pin.env).length, 0);
    const ref = plantWorld(before);
    fs.writeFileSync(ref.env.REFS_REFUSED_FILE, 'refused\n');
    assert.notEqual(run(script, ref.env).status, 0);
    assert.equal(calls(ref.env).length, 0);
    const bad = plantWorld(before, { exit: 1 });
    const f = run(script, bad.env);
    assert.notEqual(f.status, 0);
    assert.match(f.stdout, /check: exit 1/);
    assert.ok(!fs.existsSync(path.join(bad.env.DBROOT, path.basename(script) === 'run-cc-plant.sh' ? 'CC' : 'OC', 'done')));
  }
  for (const v of ['CC_CHECK_SH', 'OC_CHECK_SH', 'OPENCODE_BIN', 'OPENCODE_SHA', 'CLAUDE_BIN']) {
    for (const script of ['run-cc-plant.sh', 'run-oc-plant.sh']) {
      const g = spawnSync('bash', [path.join(WS, script), '--plan'], { env: { ...process.env, [v]: 'x' }, encoding: 'utf8' });
      assert.equal(g.status, 2, `${script} ${v}`);
      assert.match(g.stderr, new RegExp(`refusing: ${v} is set`));
    }
  }
});

// ---- CA: the STANDARD Claude Code arms resumed from r2 t5 (2026-12-01: Python 3.12 lost in an old terminal) ----

/**
 * A world with P4 done, a fake study dir (CC_DIR) holding a stub kit and helper, a fake Python 3.12 and the fake claude.
 * The stub kit records its arguments and the environment the batch gave it; the stub helper's usd-spent prints `spent`.
 */
function caWorld({ spent = 105.1023, exit = 0, py = '3.12.15' } = {}) {
  const w = world();
  fs.mkdirSync(path.join(w.env.DBROOT, 'OC'), { recursive: true });
  fs.writeFileSync(path.join(w.env.DBROOT, 'OC', 'done'), '');
  const cc = path.join(w.d, 'standard-v2');
  fs.mkdirSync(path.join(cc, 'kit'), { recursive: true });
  fs.writeFileSync(path.join(cc, 'kit', 'helper.js'), `if (process.argv[2] === 'usd-spent') console.log(${spent});\n`);
  fs.writeFileSync(path.join(cc, 'kit', 'claude-standard.sh'), `echo "kit args=$* S=$S R=$R profile=$CC_AWS_PROFILE cap=$CC_STAGE_CAP_USD run=$RUN_CAP_USD py=$BENCH_PYTHON claude=$CC_CLAUDE_BIN leak=$LEAK plan=false" >> '${w.env.CALLS}'\nexit ${exit}\n`);
  const pyFile = path.join(w.d, 'py312');
  fs.writeFileSync(pyFile, `#!/bin/sh\necho "${pyFile}"\necho "${py}"\n`, { mode: 0o755 });
  const ccR = path.join(w.d, 'standard');
  fs.mkdirSync(ccR);
  return { ...w, cc, ccR, py: pyFile, env: { ...w.env, CC_DIR: cc, CC_R: ccR, CC_PYTHON: pyFile, ...CC_TRUE } };
}

test('CA: --plan prints the stage 2 spend against the USD 180 cap, the Python 3.12 it would pin and what it waits for', () => {
  const { env, py } = caWorld();
  const r = run('run-cc-arms-resume.sh', env, ['--plan']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^batch CA: Claude Code arms resume/);
  assert.match(r.stdout, /cap .*no cap flag\): 0 counted credits, USD 180/);
  assert.match(r.stdout, /batch OC done \(now done\)/);
  assert.match(r.stdout, /stage 2 spent USD 105\.1023 of 180; USD 74\.8977 left, so batches start while USD 8 \(one run\) fits/);
  assert.match(r.stdout, new RegExp(`check: Python 3\\.12: ${py} \\(3\\.12\\.15, from --python\\)`));
  assert.match(r.stdout, /check: claude pin \/bin\/true: ok/);
  assert.match(r.stdout, /the old chain's three paid debt batches \(rechecks, writers, maps\) are not run: P1 to P7 replace them/);
  assert.doesNotMatch(r.stdout, /kiro-cli/);
  assert.equal(calls(env).length, 0);
});

test('CA: after P4 it runs the kit once with the approved caps, BENCH_PYTHON and the pinned claude in a clean env; resumes with no call', () => {
  const { env, cc, ccR, py } = caWorld();
  const r = run('run-cc-arms-resume.sh', { ...env, LEAK: 'yes' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const c = calls(env);
  assert.equal(c.length, 1);
  assert.equal(c[0], `kit args= S=${cc} R=${ccR} profile=default cap=180 run=8 py=${py} claude=/bin/true leak= plan=false`);
  assert.match(fs.readFileSync(path.join(env.DBROOT, 'CA', 'run.log'), 'utf8'), /python: .*py312 \(3\.12\.15, from --python\)/);
  assert.equal(run('run-cc-arms-resume.sh', env).status, 0);
  assert.equal(calls(env).length, 1);
});

test('CA: no start when one more run could pass USD 180, with no Python 3.12, off the claude pin, or on a failed kit', () => {
  const full = caWorld({ spent: 172.5 });
  const f = run('run-cc-arms-resume.sh', full.env);
  assert.notEqual(f.status, 0);
  assert.match(f.stdout, /stage 2 spent USD 172\.5 of 180: one more run may cost USD 8; nothing started/);
  assert.equal(calls(full.env).length, 0);
  const old = caWorld({ py: '3.9.25' });
  const o = run('run-cc-arms-resume.sh', old.env);
  assert.notEqual(o.status, 0);
  assert.match(o.stdout, /no Python 3\.12 found .*3\.9\.25.*; nothing started/);
  assert.equal(calls(old.env).length, 0);
  const pin = caWorld();
  const p = run('run-cc-arms-resume.sh', { ...pin.env, CLAUDE_SHA: '0000' });
  assert.match(p.stdout, /\/bin\/true is not the pinned claude \(sha256 0000\); nothing started/);
  assert.equal(calls(pin.env).length, 0);
  const bad = caWorld({ exit: 1 });
  const b = run('run-cc-arms-resume.sh', bad.env);
  assert.notEqual(b.status, 0);
  assert.match(b.stdout, /kit: exit 1/);
  assert.ok(!fs.existsSync(path.join(bad.env.DBROOT, 'CA', 'done')));
});

test('CA: its test overrides need a test lock, and a kit variable set in the shell is refused', () => {
  for (const v of ['CC_DIR', 'CC_KIT', 'CC_R', 'CC_PYTHON']) {
    const g = spawnSync('bash', [path.join(WS, 'run-cc-arms-resume.sh'), '--plan'], { env: { ...process.env, [v]: 'x' }, encoding: 'utf8' });
    assert.equal(g.status, 2, v);
    assert.match(g.stderr, new RegExp(`refusing: ${v} is set`));
  }
  for (const v of ['BENCH_PYTHON', 'CC_STAGE_CAP_USD', 'RUN_CAP_USD', 'CC_ARMS', 'CC_STAGES', 'STAGES', 'CC_ISOLATE', 'CC_CLAUDE_BIN', 'CC_AWS_PROFILE', 'HELPER', 'S']) {
    const { env } = caWorld();
    const g = run('run-cc-arms-resume.sh', { ...env, [v]: 'stale' });
    assert.equal(g.status, 2, v);
    assert.match(g.stderr, new RegExp(`refusing: ${v} is set in this shell`));
    assert.equal(calls(env).length, 0, v);
  }
});

test('the line after P4: P5 waits for KP, CA for OC, so with P4 done only CC may start', () => {
  const { env } = p5World();
  fs.rmSync(path.join(env.DBROOT, 'KP'), { recursive: true });
  fs.mkdirSync(path.join(env.DBROOT, 'P4'), { recursive: true });
  fs.writeFileSync(path.join(env.DBROOT, 'P4', 'done'), '');
  const p5 = run('run-debt-p5.sh', env);
  assert.notEqual(p5.status, 0);
  assert.match(p5.stdout, /still waiting after 2 checks .*batch before: notstarted/);
  const ca = caWorld();
  fs.rmSync(path.join(ca.env.DBROOT, 'OC'), { recursive: true });
  fs.mkdirSync(path.join(ca.env.DBROOT, 'P4'), { recursive: true });
  fs.writeFileSync(path.join(ca.env.DBROOT, 'P4', 'done'), '');
  const c = run('run-cc-arms-resume.sh', ca.env);
  assert.notEqual(c.status, 0);
  assert.match(c.stdout, /still waiting after 2 checks .*batch before: notstarted/);
  assert.equal(calls(ca.env).length, 0);
});

// ---- run-restart-all.sh: start again, in order, every job that stopped with the queue (2026-12-01 14:14) ----

const RA_JOBS = [['queue', 'v5p4', 'run-owner-queue.sh'], ['R', 'refs-split', 'run-refs-split.sh'], ['T', 'study-t-ready', 'run-study-t.sh'],
  ['P1', 'debt-batches', 'run-debt-p1.sh'], ['P2', 'debt-batches', 'run-debt-p2.sh'], ['P3', 'debt-batches', 'run-debt-p3.sh'], ['P4', 'debt-batches', 'run-debt-p4.sh'],
  ['CC', 'plant-runs', 'run-cc-plant.sh'], ['OC', 'plant-runs', 'run-oc-plant.sh'], ['CA', 'plant-runs', 'run-cc-arms-resume.sh'], ['KP', 'ops', 'run-skill-keep-prune.sh'], ['ctx', 'ctx-test', 'run-ctx-test.sh']];

/**
 * A world with a fake workspace whose launchers record their start (and the env they got), the queue's stopped summary,
 * and the queue launcher holding the queue lock for a few seconds as a detached queue would.
 */
const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8' });

/**
 * A local origin: the old commit (the queue's arm pins `h-old` in run-owner-queue.sh and study R's manifest) and, on branch
 * crew/mate/v5p4-d347, the new one (both pin `h-new`). worktrees/v5p4, refs-split and study-t-ready (study T's checkout since 2026-12-03) are clones checked out at `at`.
 */
function raRepos(d, ws, at, { steps = 9, waits = 9, atOther = 'new' } = {}) {
  const origin = path.join(d, 'origin');
  const pin = (h) => {
    fs.mkdirSync(path.join(origin, 'bench', 'ops', 'workspace'), { recursive: true });
    fs.mkdirSync(path.join(origin, 'bench', 'suites'), { recursive: true });
    // The queue's step list and study R's wait for its end line, so restart-all can check the two agree (Q1).
    const list = Array.from({ length: steps }, (_, i) => `s${i}|arm|x|-|x.sh`).join('\n');
    fs.writeFileSync(path.join(origin, 'bench', 'ops', 'workspace', 'run-owner-queue.sh'), `ARM_HASH=${h}\nSTEPS='${list}'\n`);
    fs.writeFileSync(path.join(origin, 'bench', 'ops', 'workspace', 'run-refs-split.sh'), `[ "$(tail -n 1 s)" = "queue: all ${waits} steps done" ]\n`);
    fs.writeFileSync(path.join(origin, 'bench', 'suites', 'references-read-split.manifest.json'), JSON.stringify({ source: { baseArmHash: h } }));
  };
  fs.mkdirSync(origin);
  git(origin, 'init', '-q');
  // A stand-in for the waiting KP script: it takes wait.lock, logs its waiting line and sleeps in a child that inherits the lock (as the real one does).
  const kp = path.join(origin, 'bench', 'ops', 'workspace', 'run-skill-keep-prune.sh');
  fs.mkdirSync(path.dirname(kp), { recursive: true });
  fs.writeFileSync(kp, '#!/bin/bash\nmkdir -p "$DBROOT/KP"; exec 7> "$DBROOT/KP/wait.lock"; flock -n 7 || exit 1\necho "[23:57] waiting (owner queue: running; batch before: notstarted); checking every 300s" >> "$DBROOT/KP/run.log"\nsleep 40 &\nwait\n', { mode: 0o755 });
  // Stand-ins for the waiting plant jobs (the same shape as KP's, each with its own lock folder under DBROOT).
  for (const [j, f] of [['CC', 'run-cc-plant.sh'], ['OC', 'run-oc-plant.sh'], ['CA', 'run-cc-arms-resume.sh']]) {
    fs.writeFileSync(path.join(origin, 'bench', 'ops', 'workspace', f), `#!/bin/bash\nmkdir -p "$DBROOT/${j}"; exec 7> "$DBROOT/${j}/wait.lock"; flock -n 7 || exit 1\necho "[05:55] waiting (owner queue: finished; batch before: running); checking every 300s" >> "$DBROOT/${j}/run.log"\nsleep 40 &\nwait\n`, { mode: 0o755 });
  }
  pin('h-old');
  git(origin, 'add', '.'); git(origin, 'commit', '-q', '-m', 'old');
  const old = git(origin, 'rev-parse', 'HEAD').stdout.trim();
  git(origin, 'checkout', '-q', '-b', 'crew/mate/v5p4-d347');
  pin('h-new');
  git(origin, 'commit', '-q', '-am', 'new');
  const neu = git(origin, 'rev-parse', 'HEAD').stdout.trim();
  // The retry fix on top (2026-12-02): it touches only the kiro-cli preflight files, so a checkout may move to it under study R's runs.
  fs.mkdirSync(path.join(origin, 'bench', 'runner', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(origin, 'bench', 'runner', 'lib', 'transient.js'), '// retry\n');
  git(origin, 'add', '.'); git(origin, 'commit', '-q', '-m', 'fix');
  const fix = git(origin, 'rev-parse', 'HEAD').stdout.trim();
  git(origin, 'checkout', '-q', old);
  const dirs = {};
  // debt-batches and ctx-test move too (2026-12-02: the waiting-script fix and the ctx test's chain wait); they start at `atOther`.
  for (const name of ['v5p4', 'refs-split', 'study-t-ready', 'debt-batches', 'plant-runs', 'ctx-test', 'ops']) {
    const v = path.join(ws, 'worktrees', name);
    fs.mkdirSync(path.dirname(v), { recursive: true });
    spawnSync('git', ['clone', '-q', '--no-checkout', origin, v]);
    const where = ['debt-batches', 'plant-runs', 'ctx-test'].includes(name) ? atOther : name === 'ops' ? 'old' : at;
    git(v, 'checkout', '-q', '--detach', where === 'old' ? old : neu);
    if (name !== 'ops') dirs[name] = v;
  }
  return { old, neu, fix, dirs, ops: path.join(ws, 'worktrees', 'ops') };
}
const head = (v) => git(v, 'rev-parse', 'HEAD').stdout.trim();

function raWorld({ queueTakesLock = true, at = 'new', frozen = 'h-new', steps = 9, waits = 9, atOther = 'new' } = {}) {
  const w = world({ queue: 'stopped', r: 'notstarted', t: 'notstarted' });
  const ws = path.join(w.d, 'ws');
  const repo = raRepos(w.d, ws, at, { steps, waits, atOther });
  const fu = path.join(w.d, 'followup');
  fs.mkdirSync(path.join(fu, 'v5q'), { recursive: true });
  fs.writeFileSync(path.join(fu, 'v5q', 'plan.json'), JSON.stringify({ arm: 'konductor-adaptive-v5q', variantHash: frozen }));
  fs.mkdirSync(path.join(ws, 'scripts'), { recursive: true });
  for (const [, , s] of RA_JOBS) {
    const hold = s === 'run-owner-queue.sh' && queueTakesLock ? `setsid nohup flock '${w.env.QUEUE_LOCK}' sleep 4 > /dev/null 2>&1 < /dev/null &\nsleep 0.3\n` : '';
    fs.writeFileSync(path.join(ws, 'scripts', s), `#!/bin/sh\n${hold}echo "start ${s} ops=$KONDUCTOR_OPS ws=$KONDUCTOR_WS leak=$LEAK plan=false" >> '${w.env.CALLS}'\necho "${s} args=$*" >> '${w.env.CALLS}.args'\necho "${s} started"\n`, { mode: 0o755 });
  }
  return { ...w, ws, repo, fu, env: { ...w.env, KONDUCTOR_WS: ws, RA_QSTART_WAIT: '10', RA_OLD: repo.old, RA_OLD_T: repo.old, RA_NEW_Q: repo.neu, RA_NEW_T: repo.neu, RA_NEW_R: repo.neu, RA_NEW_DB: repo.neu, RA_NEW_PR: repo.neu, RA_NEW_CTX: repo.neu, RA_NEW_HASH: 'h-new', RA_FU: fu, RA_CT: path.join(w.d, 'ct') } };
}
const starts = (env) => calls(env).map((l) => l.split(' ')[1]);

test('restart-all --plan: each job, what it would do, the checks; nothing started', () => {
  const { env, ws } = raWorld();
  const r = run('run-restart-all.sh', env, ['--plan']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(`queue: would start: KONDUCTOR_OPS=${ws}/worktrees/v5p4 bash ${ws}/scripts/run-owner-queue\\.sh`));
  assert.match(r.stdout, new RegExp(`CA: would start: KONDUCTOR_OPS=${ws}/worktrees/plant-runs bash ${ws}/scripts/run-cc-arms-resume\\.sh`));
  // Study T starts from worktrees/study-t-ready (Fable, 2026-12-03), never from the old worktrees/refs-tail.
  assert.match(r.stdout, new RegExp(`T: would start: KONDUCTOR_OPS=${ws}/worktrees/study-t-ready bash ${ws}/scripts/run-study-t\\.sh`));
  assert.match(r.stdout, /worktrees\/study-t-ready: at /);
  assert.doesNotMatch(r.stdout, /refs-tail/);
  assert.match(r.stdout, new RegExp(`CA: would start[^\\n]*\\n  KP: would start: KONDUCTOR_OPS=${ws}/worktrees/ops bash ${ws}/scripts/run-skill-keep-prune\\.sh stages\\n`), 'KP follows CA and starts with its stages argument');
  assert.match(r.stdout, /check: no paid step runs, PATH, checkouts at their pins and clean, launchers: ok/);
  assert.equal(calls(env).length, 0);
});

// ---- run-restart-all.sh: P4's Strands trial of 2026-12-03 23:12 is void (stale key, 0 plant calls; D-368) ----

/** P4 as it ended at 23:12: wave1, strands and read done, the batch done, one strands-usd line for ATTEMPT. */
function p4Done(env, attempt) {
  const p4 = path.join(env.DBROOT, 'P4');
  fs.mkdirSync(path.join(p4, 'steps'), { recursive: true });
  for (const s of ['wave1', 'read']) fs.writeFileSync(path.join(p4, 'steps', `${s}.done`), '');
  fs.writeFileSync(path.join(p4, 'steps', 'strands.done'), 'NOT COUNTED: one Strands trial on the host (--not-counted, D-366), USD 0.0073\n');
  fs.writeFileSync(path.join(p4, 'done'), '');
  fs.writeFileSync(path.join(p4, 'wave1-spend.tsv'), '2026-12-03T18:08:51Z\t40.8\twave1\texit 0\n');
  fs.writeFileSync(path.join(p4, 'strands-usd'), `0.0073 ${attempt} NOT COUNTED\n`);
  fs.writeFileSync(path.join(p4, 'run.log'), '[23:12] batch P4: done\n');
  return p4;
}
const VOID_ATTEMPT = 'strands-attempt-20261203T231211.log';

test('restart-all: the void 23:12 Strands trial is moved aside (never removed), P4 resumes at its Strands step, wave 1 and the spend stay', () => {
  const { env, ws } = raWorld();
  const p4 = p4Done(env, VOID_ATTEMPT);
  const p = run('run-restart-all.sh', env, ['--plan']);
  assert.equal(p.status, 0, p.stdout + p.stderr);
  assert.match(p.stdout, /P4: the Strands trial strands-attempt-20261203T231211\.log is void \(errored on a stale bench-strands key, 0 plant calls\): done, steps\/strands\.done and steps\/read\.done would move to \.void-/);
  assert.match(p.stdout, new RegExp(`P4: would resume at its Strands step \\(wave1 stays done\\): KONDUCTOR_OPS=${ws}/worktrees/debt-batches bash ${ws}/scripts/run-debt-p4\\.sh`));
  assert.ok(fs.existsSync(path.join(p4, 'done')) && fs.existsSync(path.join(p4, 'steps', 'strands.done')), 'the plan moves nothing');
  const r = run('run-restart-all.sh', env, []);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const left = fs.readdirSync(p4).concat(fs.readdirSync(path.join(p4, 'steps')).map((f) => `steps/${f}`));
  assert.ok(!left.includes('done') && !left.includes('steps/strands.done') && !left.includes('steps/read.done'), left.join(' '));
  assert.ok(left.some((f) => /^done\.void-\d/.test(f)) && left.some((f) => /^steps\/strands\.done\.void-\d/.test(f)) && left.some((f) => /^steps\/read\.done\.void-\d/.test(f)), left.join(' '));
  assert.ok(left.includes('steps/wave1.done'), 'wave 1 stays done');
  const usd = fs.readFileSync(path.join(p4, 'strands-usd'), 'utf8').trim().split('\n');
  assert.equal(usd.length, 2);
  assert.match(usd[1], /^0 strands-attempt-20261203T231211\.log VOID: errored on a stale bench-strands key \(UnrecognizedClientException\), 0 plant calls; its USD 0\.0073 stays counted as reserved \(D-368\)$/);
  assert.equal(usd.reduce((s, l) => s + Number(l.split(' ')[0]), 0), 0.0073, 'the USD spend is kept');
  assert.match(fs.readFileSync(path.join(p4, 'run.log'), 'utf8'), /P4: void Strands trial strands-attempt-20261203T231211\.log moved aside/);
  assert.ok(starts(env).includes('run-debt-p4.sh'), starts(env).join(' '));
  // a second restart does nothing more to P4's marks: the VOID line is there
  const again = run('run-restart-all.sh', env, ['--plan']);
  assert.doesNotMatch(again.stdout, /is void/);
});

test('restart-all: a P4 done on any other Strands trial is left done and skipped', () => {
  const { env } = raWorld();
  const p4 = p4Done(env, 'strands-attempt-20261204T010101.log');
  const p = run('run-restart-all.sh', env, ['--plan']);
  assert.match(p.stdout, /P4: done: skipped/);
  assert.doesNotMatch(p.stdout, /is void/);
  assert.ok(fs.existsSync(path.join(p4, 'done')));
});

// ---- run-restart-all.sh --switch-kp: stop a KP that waits on the old order, move worktrees/ops, start KP again (Fable, 2026-12-02) ----

/** A waiting stand-in KP (the script of worktrees/ops at the old commit), detached, holding KP/wait.lock. Returns its pid. */
async function kpWaiting(world) {
  const script = path.join(world.repo.ops, 'bench', 'ops', 'workspace', 'run-skill-keep-prune.sh');
  const child = require('node:child_process').spawn('bash', [script, 'stages', '--foreground'], { env: { ...process.env, DBROOT: world.env.DBROOT }, detached: true, stdio: 'ignore' });
  child.unref();
  await waitFor(() => fs.existsSync(path.join(world.env.DBROOT, 'KP', 'run.log')), 30000, 'the KP run.log');
  return child.pid;
}
/** A second KP-like process of worktrees/ops (same command line, its own lock folder so it does not wait on the first). */
async function kpSecond(world) {
  const script = path.join(world.repo.ops, 'bench', 'ops', 'workspace', 'run-skill-keep-prune.sh');
  const child = require('node:child_process').spawn('bash', [script, 'stages', '--foreground'], { env: { ...process.env, DBROOT: path.join(world.d, 'debt2') }, detached: true, stdio: 'ignore' });
  child.unref();
  await waitFor(() => fs.existsSync(path.join(world.d, 'debt2', 'KP', 'run.log')), 30000, 'the second KP run.log');
  return child.pid;
}
const alive = (pid) => { try { return !/^\d+ \([^)]*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; } };
const switchEnv = (w) => ({ ...w.env, RA_KP_TO: w.repo.neu, RA_KP_WORK: path.join(w.d, 'kpwork') });
const reap = (pid) => { try { process.kill(-pid); } catch { /* gone */ } };

test('restart-all --switch-kp --plan: names the KP process, its waiting line, the empty work folder, the move of worktrees/ops and the start; kills and moves nothing', async () => {
  const w = raWorld();
  const pid = await kpWaiting(w);
  try {
    const r = run('run-restart-all.sh', switchEnv(w), ['--switch-kp', '--plan']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, new RegExp(`KP: exactly one process matches: pid ${pid}: bash \\S+/worktrees/ops/bench/ops/workspace/run-skill-keep-prune\\.sh stages --foreground`));
    assert.match(r.stdout, new RegExp(`KP: pid ${pid} would be stopped`));
    assert.match(r.stdout, /KP log: the last line is the waiting line: ok/);
    assert.match(r.stdout, /KP work folder \S+ is empty \(nothing spent\): ok/);
    assert.match(r.stdout, new RegExp(`worktrees/ops: would move ${w.repo.old.slice(0, 9)} -> ${w.repo.neu.slice(0, 9)} by fast-forward`));
    assert.match(r.stdout, /KP: would start: KONDUCTOR_OPS=\S+\/worktrees\/ops bash \S+\/scripts\/run-skill-keep-prune\.sh stages/);
    assert.ok(alive(pid), '--plan kills nothing');
    assert.equal(head(w.repo.ops), w.repo.old);
    assert.equal(calls(w.env).length, 0);
  } finally { reap(pid); }
});

test('restart-all --switch-kp: stops the waiting KP and its sleeping child, finds wait.lock free, fast-forwards worktrees/ops, starts KP with stages', async () => {
  const w = raWorld();
  const pid = await kpWaiting(w);
  try {
    const r = run('run-restart-all.sh', switchEnv(w), ['--switch-kp']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(!alive(pid), 'the KP process is stopped');
    assert.equal(spawnSync('flock', ['-n', path.join(w.env.DBROOT, 'KP', 'wait.lock'), 'true']).status, 0, 'wait.lock is free');
    assert.equal(head(w.repo.ops), w.repo.neu);
    assert.deepEqual(starts(w.env), ['run-skill-keep-prune.sh']);
    assert.match(calls(w.env)[0], /ops=\S+\/worktrees\/ops /);
    assert.match(fs.readFileSync(`${w.env.CALLS}.args`, 'utf8'), /^run-skill-keep-prune\.sh args=stages$/m);
  } finally { reap(pid); }
});

test('restart-all --switch-kp refuses, killing, moving and starting nothing: a KP past its waiting line, a work folder with files, a dirty or busy worktrees/ops, a target that is not ahead', async () => {
  const cases = [
    ['a log whose last line is not the waiting line', async (w) => { fs.appendFileSync(path.join(w.env.DBROOT, 'KP', 'run.log'), '[00:10] step author: start\n'); }, /KP log: the last line is not the waiting line/],
    ['a work folder with files', async (w) => { fs.mkdirSync(path.join(w.d, 'kpwork')); fs.writeFileSync(path.join(w.d, 'kpwork', 'x'), 'x'); }, /KP work folder \S+ is not empty/],
    ['a dirty worktrees/ops', async (w) => { fs.writeFileSync(path.join(w.repo.ops, 'stray.txt'), 'x'); }, /worktrees\/ops has local changes/],
    ['another process in worktrees/ops', async (w) => {
      const c = require('node:child_process').spawn('bash', ['-c', 'sleep 30; :', path.join(w.repo.ops, 'marker')], { detached: true, stdio: 'ignore' });
      c.unref(); w.extra = c.pid; await new Promise((ok) => setTimeout(ok, 200));
    }, /another process runs from worktrees\/ops/],
    ['a second KP process', async (w) => { w.second = await kpSecond(w); }, /KP: 2 processes match, not exactly one: nothing is stopped/],
    ['a target that is not ahead', async (w) => { git(w.repo.ops, 'checkout', '-q', '--detach', w.repo.neu); w.targetOld = true; }, /is not ahead of worktrees\/ops/],
  ];
  for (const [name, setup, want] of cases) {
    const w = raWorld();
    const pid = await kpWaiting(w);
    try {
      await setup(w);
      const before = head(w.repo.ops);
      const r = run('run-restart-all.sh', { ...switchEnv(w), ...(w.targetOld ? { RA_KP_TO: w.repo.old } : {}) }, ['--switch-kp']);
      assert.equal(r.status, 1, `${name}: ${r.stdout}${r.stderr}`);
      assert.match(r.stdout, want, name);
      assert.ok(alive(pid), `${name}: KP not killed`);
      assert.equal(head(w.repo.ops), before, `${name}: ops not moved`);
      assert.equal(calls(w.env).length, 0, `${name}: nothing started`);
    } finally { reap(pid); if (w.extra) reap(w.extra); if (w.second) reap(w.second); }
  }
});

test('restart-all --switch-kp refuses with no KP process: exactly one must match; nothing moves or starts', () => {
  const w = raWorld();
  const r = run('run-restart-all.sh', switchEnv(w), ['--switch-kp']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /KP: 0 processes match, not exactly one: nothing is stopped/);
  assert.equal(head(w.repo.ops), w.repo.old);
  assert.equal(calls(w.env).length, 0);
});

// ---- run-restart-all.sh: the plant waiters CC, OC and CA when worktrees/plant-runs must move (Fable, 2026-12-03) ----

/** Starts the three plant stand-ins from worktrees/plant-runs, detached; returns {CC, OC, CA} pids. */
async function plantWaiting(w) {
  const pids = {};
  for (const [j, f] of [['CC', 'run-cc-plant.sh'], ['OC', 'run-oc-plant.sh'], ['CA', 'run-cc-arms-resume.sh']]) {
    const c = require('node:child_process').spawn('bash', [path.join(w.repo.dirs['plant-runs'], 'bench', 'ops', 'workspace', f), '--foreground'], { env: { ...process.env, DBROOT: w.env.DBROOT }, detached: true, stdio: 'ignore' });
    c.unref(); pids[j] = c.pid;
    await waitFor(() => fs.existsSync(path.join(w.env.DBROOT, j, 'run.log')), 30000, `the ${j} run.log`);
  }
  return pids;
}

test('restart-all with plant-runs behind its target: the plan names each waiting plant job, the stop, the move and the start; then the restart stops them, moves, starts CC, OC, CA in order', async () => {
  const w = raWorld({ atOther: 'old' });
  const pids = await plantWaiting(w);
  try {
    const p = run('run-restart-all.sh', w.env, ['--plan']);
    assert.equal(p.status, 0, p.stdout + p.stderr);
    assert.match(p.stdout, /worktrees\/plant-runs: would move \S+ -> \S+ by fast-forward/);
    for (const j of ['CC', 'OC', 'CA']) {
      assert.match(p.stdout, new RegExp(`  ${j}: pid ${pids[j]} waits \\(nothing begun, nothing spent\\): would be stopped, then started again after the move`));
      assert.match(p.stdout, new RegExp(`  ${j}: waiting: would be stopped, then start: KONDUCTOR_OPS=\\S+/worktrees/plant-runs bash `));
    }
    assert.match(p.stdout, /check: no paid step runs, PATH, checkouts at their pins and clean, launchers: ok/);
    for (const j of ['CC', 'OC', 'CA']) assert.ok(alive(pids[j]), `--plan stops no ${j}`);
    assert.equal(head(w.repo.dirs['plant-runs']), w.repo.old);
    const r = run('run-restart-all.sh', w.env, []);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    for (const j of ['CC', 'OC', 'CA']) {
      assert.ok(!alive(pids[j]), `${j} is stopped`);
      assert.match(r.stdout, new RegExp(`${j}: the waiter \\(pid ${pids[j]}\\) is stopped; wait.lock is free`));
    }
    assert.equal(head(w.repo.dirs['plant-runs']), w.repo.neu);
    const st = starts(w.env);
    assert.deepEqual(st.slice(st.indexOf('run-cc-plant.sh'), st.indexOf('run-cc-plant.sh') + 3), ['run-cc-plant.sh', 'run-oc-plant.sh', 'run-cc-arms-resume.sh']);
    assert.match(r.stdout, /CC: the waiter[\s\S]*worktrees\/plant-runs: moved[\s\S]*CC: start/, 'stop, then move, then start');
  } finally { for (const pid of Object.values(pids)) reap(pid); }
});

test('restart-all refuses, stopping, moving and starting nothing, when a plant job has begun a step or spent', async () => {
  const cases = [
    ['a step begun', (w) => fs.appendFileSync(path.join(w.env.DBROOT, 'OC', 'run.log'), '[06:00] check: start\n'), /OC: pid \d+: the last log line is not the waiting line/],
    ['a spend record', (w) => fs.mkdirSync(path.join(w.env.DBROOT, 'CA', 'steps')), /CA: pid \d+: its folder holds steps: it has begun or spent/],
  ];
  for (const [name, setup, want] of cases) {
    const w = raWorld({ atOther: 'old' });
    const pids = await plantWaiting(w);
    try {
      setup(w);
      const p = run('run-restart-all.sh', w.env, ['--plan']);
      assert.match(p.stdout, want, `${name}: ${p.stdout}`);
      assert.match(p.stdout, /check: a plant job holds its lock and is not a waiter that may be stopped/, name);
      const r = run('run-restart-all.sh', w.env, []);
      assert.equal(r.status, 1, `${name}: ${r.stdout}${r.stderr}`);
      for (const j of ['CC', 'OC', 'CA']) assert.ok(alive(pids[j]), `${name}: ${j} not stopped`);
      assert.equal(head(w.repo.dirs['plant-runs']), w.repo.old, `${name}: not moved`);
      assert.equal(calls(w.env).length, 0, `${name}: nothing started`);
    } finally { for (const pid of Object.values(pids)) reap(pid); }
  }
});

test('restart-all pins study T at worktrees/study-t-ready, commit 0e893a588 of feat/bench-pilot-nk, whose queue and study R manifest pin the NEW_HASH arm (e978eb0f999a)', (t) => {
  const text = fs.readFileSync(path.join(WS, 'run-restart-all.sh'), 'utf8');
  const newT = /^NEW_T=\$\{RA_NEW_T:-([0-9a-f]{40})\}$/m.exec(text)[1];
  const newHash = /^NEW_HASH=\$\{RA_NEW_HASH:-([0-9a-f]{64})\}$/m.exec(text)[1];
  assert.equal(newT, '0e893a58834480d66be191aa30c35380aff093ad');
  assert.ok(newHash.startsWith('e978eb0f999a'));
  assert.match(text, /^worktrees\/study-t-ready \$OLD_T \$NEW_T feat\/bench-pilot-nk T$/m);
  assert.match(text, /^T worktrees\/study-t-ready run-study-t\.sh T$/m);
  assert.doesNotMatch(text, /worktrees\/refs-tail/, 'no line names the old T checkout');
  const show = (f) => spawnSync('git', ['-C', REPO, 'show', `${newT}:${f}`], { encoding: 'utf8' });
  const q = show('bench/ops/workspace/run-owner-queue.sh');
  if (q.status !== 0) return t.skip('commit 0e893a588 is not in this checkout');
  assert.equal(/^ARM_HASH=(\S+)$/m.exec(q.stdout)[1], newHash, 'the queue at NEW_T pins the new arm');
  assert.equal(JSON.parse(show('bench/suites/references-read-split.manifest.json').stdout).source.baseArmHash, newHash, "study R's manifest at NEW_T pins the new arm");
});

test('restart-all: starts the queue first and waits for its lock, then R, T, P1 to P4, CC, CA and KP; a waiting OC and a done batch are skipped', async () => {
  const { env, ws } = raWorld();
  // OC already waits: it holds its wait.lock. P3 is done.
  fs.mkdirSync(path.join(env.DBROOT, 'OC'), { recursive: true });
  const oc = require('node:child_process').spawn('flock', [path.join(env.DBROOT, 'OC', 'wait.lock'), 'sleep', '8'], { stdio: 'ignore' });
  fs.mkdirSync(path.join(env.DBROOT, 'P3'), { recursive: true });
  fs.writeFileSync(path.join(env.DBROOT, 'P3', 'done'), '');
  try {
    await new Promise((ok) => setTimeout(ok, 300));
    const r = run('run-restart-all.sh', { ...env, LEAK: 'yes' }, []);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(starts(env), ['run-owner-queue.sh', 'run-refs-split.sh', 'run-study-t.sh', 'run-debt-p1.sh', 'run-debt-p2.sh', 'run-debt-p4.sh', 'run-cc-plant.sh', 'run-cc-arms-resume.sh', 'run-skill-keep-prune.sh', 'run-ctx-test.sh']);
    assert.match(fs.readFileSync(`${env.CALLS}.args`, 'utf8'), /^run-skill-keep-prune\.sh args=stages$/m);
    for (const l of calls(env)) assert.match(l, new RegExp(` ops=${ws}/worktrees/\\S+ ws=${ws} leak= plan=false$`));
    assert.match(calls(env)[0], /ops=\S+\/worktrees\/v5p4 /);
    assert.match(calls(env).at(-3), /ops=\S+\/worktrees\/plant-runs /);
    assert.match(calls(env).at(-2), /ops=\S+\/worktrees\/ops /, 'KP starts after CA');
    assert.match(calls(env).at(-1), /ops=\S+\/worktrees\/ctx-test /, 'the ctx test starts last and waits for the whole chain');
    assert.match(r.stdout, /queue: holds its lock[\s\S]*OC: running or waiting: skipped[\s\S]*restart done/);
    assert.match(r.stdout, /P3: done: skipped/);
  } finally { oc.kill(); }
});

test('restart-all: the queue step count and every waiter agree (Q1), or nothing starts: a queue of 8 with waiters of 9 refuses', () => {
  const ok = raWorld();
  const p = run('run-restart-all.sh', ok.env, ['--plan']);
  assert.match(p.stdout, /queue steps: 9 at \S+; the waiters wait for: v5p4 9; refs-split 9; study-t-ready 9; /);
  const bad = raWorld({ steps: 8, waits: 9 });
  const q = run('run-restart-all.sh', bad.env, ['--plan']);
  assert.match(q.stdout, /check: the queue at \S+ has 8 steps, but worktrees\/v5p4 waits for 9 worktrees\/refs-split waits for 9 worktrees\/study-t-ready waits for 9 worktrees\/debt-batches waits for 9 worktrees\/plant-runs waits for 9 \(the restart would stop\)/);
  const r = run('run-restart-all.sh', bad.env, []);
  assert.notEqual(r.status, 0);
  assert.equal(calls(bad.env).length, 0);
});

test('restart-all: no job after the queue starts when the queue does not take its lock', () => {
  const { env } = raWorld({ queueTakesLock: false });
  const r = run('run-restart-all.sh', { ...env, RA_QSTART_WAIT: '1' }, []);
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /the queue did not take \S+ within 1s/);
  assert.deepEqual(starts(env), ['run-owner-queue.sh']);
});

test('restart-all refuses, starting nothing, while a paid step runs, on a PATH naming a removed runtime, or with no launcher', async () => {
  const { env, d } = raWorld();
  const bin = path.join(d, 'bin');
  fs.mkdirSync(bin);
  // HOST_CHECK on: a bench run started from a checkout this restart moves (worktrees/refs-split), as study R's paid step is.
  const step = path.join(env.KONDUCTOR_WS, 'worktrees', 'refs-split', 'step.sh');
  fs.writeFileSync(step, `#!/bin/bash\n'${process.execPath}' -e 'setTimeout(() => {}, 6000)' bench/runner/bench.js run\n`, { mode: 0o755 });
  const paid = require('node:child_process').spawn('bash', [step], { stdio: 'ignore' });
  try {
    await new Promise((ok) => setTimeout(ok, 300));
    const r = run('run-restart-all.sh', { ...env, HOST_CHECK: '1' }, []);
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /a paid call runs now from a checkout this restart moves \(\d+ \S*node.*\): wait for it to end/);
  } finally { paid.kill('SIGKILL'); }
  await new Promise((ok) => setTimeout(ok, 300));
  const stale = run('run-restart-all.sh', { ...env, HOST_CHECK: '1', PATH: `${path.join(d, 'home', '.local', 'state', 'kirocrew-internal', 'runtime', '0.13.1.2', 'bin')}:${process.env.PATH}` }, []);
  assert.notEqual(stale.status, 0);
  assert.match(stale.stdout, /PATH names a removed Kiro Crew runtime .*0\.13\.1\.2\/bin\): open a new terminal/);
  fs.rmSync(path.join(env.KONDUCTOR_WS, 'scripts', 'run-study-t.sh'));
  const nol = run('run-restart-all.sh', env, []);
  assert.notEqual(nol.status, 0);
  assert.match(nol.stdout, /no launcher \S+run-study-t\.sh \(write it: bash bench\/ops\/make-launchers\.sh \S+ workspace\/run-study-t\.sh\)/);
  assert.equal(calls(env).length, 0);
  const g = spawnSync('bash', [path.join(WS, 'run-restart-all.sh'), '--plan'], { env: { ...process.env, RA_QSTART_WAIT: '1' }, encoding: 'utf8' });
  assert.equal(g.status, 2);
  assert.match(g.stderr, /refusing: RA_QSTART_WAIT is set/);
});

// The old arm's skillprobe runs: one done cell and a ledger of 112.16 credits under followup/skillprobe/runs.
function oldSkillprobe(fu) {
  const d = path.join(fu, 'skillprobe', 'runs', 'SP', 't1', 'a', 'r1');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'credit-ledger.jsonl'), `${JSON.stringify({ kind: 'run', unit: 'credits', credits: 112.16, charged: 112.16 })}\n`);
  fs.writeFileSync(path.join(fu, 'skillprobe', 'runs', 'SP', 't1', 'a', 'r1.done'), '');
}

test('restart-all: the three checkouts fast-forward to the pass 9 commit, the pass 8 arm and its skillprobe runs move aside with their spend carried, then the queue starts', () => {
  const { env, repo, fu } = raWorld({ at: 'old', frozen: 'h-x' });
  // The frozen arm is the old one: pass 8, 57e487c3199a (the script's own constant).
  fs.writeFileSync(path.join(fu, 'v5q', 'plan.json'), JSON.stringify({ variantHash: '57e487c3199ad3fe0cd61337c1f8f6695682dc688e7de167b32b8bb9f938e420' }));
  oldSkillprobe(fu);
  const plan = run('run-restart-all.sh', env, ['--plan']);
  assert.match(plan.stdout, new RegExp(`worktrees/study-t-ready: would move ${repo.old.slice(0, 9)} -> ${repo.neu.slice(0, 9)} by fast-forward`));
  assert.match(plan.stdout, /v5q: the old frozen arm 57e487c3199a \(\S+\) and the skillprobe runs made on it \(\S+: 1 runs done, 112\.16 credits\) move aside, kept as a record, not deleted/);
  assert.match(plan.stdout, /skillprobe: starts fresh on the new arm \(all 18 runs\); the 112\.16 credits spent so far stay counted against its approved 270, so 157\.84 are left, at 30 a run: 5 runs are sure to start, the rest only while earlier runs cost less; no spend past 270/);
  assert.equal(head(repo.dirs.v5p4), repo.old, '--plan moves nothing');
  assert.ok(fs.existsSync(path.join(fu, 'v5q', 'plan.json')));
  const r = run('run-restart-all.sh', env, []);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const v of Object.values(repo.dirs)) assert.equal(head(v), repo.neu);
  assert.ok(!fs.existsSync(path.join(fu, 'v5q')));
  assert.ok(fs.existsSync(path.join(fu, 'v5q.old-57e487c3199a', 'plan.json')), 'the old arm is kept');
  assert.ok(fs.existsSync(path.join(fu, 'skillprobe', 'runs.old-57e487c3199a', 'SP', 't1', 'a', 'r1.done')), 'the old runs are kept');
  const carried = JSON.parse(fs.readFileSync(path.join(fu, 'skillprobe', 'runs', 'carried-57e487c3199a', 'credit-ledger.jsonl'), 'utf8'));
  assert.equal(carried.charged, 112.16);
  assert.equal(carried.carried, true);
  assert.match(r.stdout, /112\.16 credits carried against skillprobe's 270/);
  assert.equal(starts(env)[0], 'run-owner-queue.sh');
});

test('restart-all refuses, moving and starting nothing: placeholders, the queue running, R with runs, a frozen arm of another hash, a checkout pinning another arm', () => {
  const ph = raWorld({ at: 'old' });
  const p = run('run-restart-all.sh', { ...ph.env, RA_NEW_HASH: 'PENDING' }, []);
  assert.notEqual(p.status, 0);
  assert.match(p.stdout, /the new arm is not rebuilt and agreed yet .*the queue stays stopped; nothing started/);
  assert.equal(head(ph.repo.dirs.v5p4), ph.repo.old);
  const held = raWorld({ at: 'old' });
  const l = spawnSync('bash', ['-c', `flock '${held.env.QUEUE_LOCK}' sleep 3 & sleep 0.3; bash '${path.join(WS, 'run-restart-all.sh')}'`], { env: held.env, encoding: 'utf8' });
  assert.notEqual(l.status, 0);
  assert.match(l.stdout, /the queue job holds its lock: worktrees\/v5p4 is not moved while it runs/);
  const rr = raWorld({ at: 'old' });
  fs.mkdirSync(path.join(rr.env.RR, 'runs'), { recursive: true });
  const rs = run('run-restart-all.sh', rr.env, []);
  assert.match(rs.stdout, /study R has runs .*: worktrees\/refs-split is not moved under them/);
  assert.equal(head(rr.repo.dirs['refs-split']), rr.repo.old);
  const other = raWorld({ at: 'new', frozen: 'h-other' });
  assert.match(run('run-restart-all.sh', other.env, []).stdout, /the frozen v5q arm is h-other, neither the old 57e487c3199a nor the new h-new/);
  const wrong = raWorld({ at: 'new' });
  const w2 = run('run-restart-all.sh', { ...wrong.env, RA_NEW_HASH: 'h-third' }, []);
  assert.match(w2.stdout, /worktrees\/v5p4 is at \S+ but pins arm 'h-new h-new', not h-third twice/);
  for (const x of [ph, held, rr, other, wrong]) assert.equal(calls(x.env).length, 0);
});

// 2026-12-02: the queue stopped at D-334 (a waiting script counted as a paid job). The third restart moves debt-batches and ctx-test
// forward too, and a second run of the restart moves nothing, sets nothing aside and starts nothing that runs, waits or is done.
test('restart-all is safe to run again: a checkout behind its target moves forward once, the done v5q arm stays, running and done jobs are skipped', async () => {
  const { env, repo, fu } = raWorld({ at: 'new', atOther: 'old' });
  const plan = run('run-restart-all.sh', env, ['--plan']);
  assert.match(plan.stdout, new RegExp(`worktrees/debt-batches: would move ${repo.old.slice(0, 9)} -> ${repo.neu.slice(0, 9)} by fast-forward`));
  assert.match(plan.stdout, new RegExp(`worktrees/v5p4: at ${repo.neu.slice(0, 9)}`));
  assert.match(plan.stdout, /v5q: the frozen arm h-new stays/);
  const r = run('run-restart-all.sh', env, []);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(head(repo.dirs['debt-batches']), repo.neu);
  assert.equal(head(repo.dirs['ctx-test']), repo.neu);
  assert.ok(fs.existsSync(path.join(fu, 'v5q', 'plan.json')), 'the done v5q arm is not moved aside');
  // Second run: every job now holds its lock (as started jobs do) or is done: nothing starts, nothing moves.
  fs.writeFileSync(env.CALLS, '');
  const locks = [path.join(env.RR, 'wait.lock'), path.join(env.RT, 'wait.lock'), ...['P1', 'P2', 'P3', 'P4', 'CC', 'OC', 'CA', 'KP'].map((b) => path.join(env.DBROOT, b, 'wait.lock')), path.join(env.RA_CT, 'wait.lock')];
  for (const l of locks) fs.mkdirSync(path.dirname(l), { recursive: true });
  const holders = [env.QUEUE_LOCK, ...locks].map((l) => require('node:child_process').spawn('flock', [l, 'sleep', '8'], { stdio: 'ignore' }));
  try {
    await new Promise((ok) => setTimeout(ok, 400));
    const again = run('run-restart-all.sh', env, []);
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.equal(calls(env).length, 0, 'no job is started twice');
    assert.match(again.stdout, /ctx: running or waiting: skipped/);
  } finally { for (const h of holders) h.kill(); }
});

test('restart-all refuses a checkout that is not behind its target (not a fast-forward), moving and starting nothing', () => {
  const w = raWorld({ at: 'new' });
  git(w.repo.dirs['debt-batches'], 'checkout', '-q', '--detach', w.repo.old);
  fs.writeFileSync(path.join(w.repo.dirs['debt-batches'], 'x'), 'y');
  git(w.repo.dirs['debt-batches'], 'add', 'x'); git(w.repo.dirs['debt-batches'], 'commit', '-q', '-m', 'side');
  const r = run('run-restart-all.sh', w.env, []);
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /worktrees\/debt-batches at \S+ is not behind \S+ \(no fast-forward\)/);
  assert.equal(calls(w.env).length, 0);
});

// 2026-12-02 15:17: study R stopped on a kiro-cli service error; the retry fix must reach refs-split under R's finished runs.
test('restart-all moves a checkout under study R\'s runs only to a commit that touches the kiro-cli preflight files alone', () => {
  const w = raWorld();
  fs.mkdirSync(path.join(w.env.RR, 'runs'), { recursive: true });
  const r = run('run-restart-all.sh', { ...w.env, RA_NEW_R: w.repo.fix }, []);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(head(w.repo.dirs['refs-split']), w.repo.fix);
  const o = raWorld({ at: 'old' });
  fs.mkdirSync(path.join(o.env.RR, 'runs'), { recursive: true });
  const q = run('run-restart-all.sh', o.env, []);
  assert.match(q.stdout, /study R has runs .*: worktrees\/refs-split is not moved under them/);
  assert.equal(calls(o.env).length, 0);
});

// While the context-fix test runs it holds the queue lock and its own: the restart starts the waiters behind it, moves nothing it runs
// from, and starts no second ctx test.
test('restart-all while the ctx test runs: R, T, P1 to P4, CC, OC, CA and KP start as waiters; the queue and the ctx test are skipped', async () => {
  const w = raWorld();
  fs.mkdirSync(w.env.RA_CT, { recursive: true });
  const holders = [w.env.QUEUE_LOCK, path.join(w.env.RA_CT, 'wait.lock')].map((l) => require('node:child_process').spawn('flock', [l, 'sleep', '8'], { stdio: 'ignore' }));
  try {
    await new Promise((ok) => setTimeout(ok, 400));
    const plan = run('run-restart-all.sh', w.env, ['--plan']);
    assert.match(plan.stdout, /queue: running or waiting: skipped[\s\S]*R: would start[\s\S]*CA: would start[\s\S]*ctx: running or waiting: skipped/);
    const r = run('run-restart-all.sh', w.env, []);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(starts(w.env), ['run-refs-split.sh', 'run-study-t.sh', 'run-debt-p1.sh', 'run-debt-p2.sh', 'run-debt-p3.sh', 'run-debt-p4.sh', 'run-cc-plant.sh', 'run-oc-plant.sh', 'run-cc-arms-resume.sh', 'run-skill-keep-prune.sh']);
  } finally { for (const h of holders) h.kill(); }
});

// A paid call of the running ctx test (a child of run-ctx-test.sh) does not stop the restart: it moves no checkout the ctx test runs from.
test('restart-all: a paid call of the running ctx test (from worktrees/ctx-test, never moved) or of another job does not refuse', async () => {
  const w = raWorld();
  const d = path.join(w.d, 'ctxbin');
  fs.mkdirSync(d, { recursive: true });
  const fake = path.join(w.env.KONDUCTOR_WS, 'worktrees', 'ctx-test', '.git', 'run-ctx-test.sh'); // under .git: the checkout stays clean
  fs.writeFileSync(fake, `#!/bin/bash\n'${process.execPath}' -e 'setTimeout(() => {}, 6000)' bench/runner/bench.js run\n`, { mode: 0o755 });
  const ctx = require('node:child_process').spawn('bash', [fake], { stdio: 'ignore' });
  try {
    await new Promise((ok) => setTimeout(ok, 500));
    const r = run('run-restart-all.sh', { ...w.env, HOST_CHECK: '1' }, ['--plan']);
    assert.match(r.stdout, /check: no paid step runs, PATH, checkouts at their pins and clean, launchers: ok/, r.stdout);
  } finally { ctx.kill('SIGKILL'); }
});
