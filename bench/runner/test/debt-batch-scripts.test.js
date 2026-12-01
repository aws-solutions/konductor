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
function world({ queue = 'finished', r = 'done', t = 'done' } = {}) {
  const d = mkScratch('debt-scripts-');
  const qdir = path.join(d, 'queue');
  fs.mkdirSync(qdir);
  if (queue !== 'notstarted') fs.writeFileSync(path.join(qdir, 'summary.txt'), queue === 'finished' ? 'x ok\nqueue: all 9 steps done\n' : 'x FAILED\nqueue: stopped at x\n');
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

const run = (script, env, args = ['--foreground']) => spawnSync('bash', [path.join(WS, script), ...args], { env, encoding: 'utf8' });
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
  for (const [state, want] of [[{ queue: 'notstarted' }, /still waiting after 2 checks \(owner queue: notstarted/], [{ queue: 'stopped' }, /owner queue ended without finishing all 9 steps/],
    [{ r: 'stopped' }, /study R ended without a report/], [{ t: 'notstarted' }, /still waiting after 2 checks .*study T: notstarted/]]) {
    const { env } = world(state);
    const r = run('run-debt-p1.sh', env);
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, want);
    assert.equal(paid(env).length, 0);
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
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /cap: 0.03 usd left of 1, under the 0.05 the read-view call may cost/);
  assert.equal(paid(env).length, 1);
});

// ---- P2 ----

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
  const r = run('run-debt-p2.sh', { ...env, FAKE_USD: '1.2', CLAUDE_BIN: '/bin/true' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const j = paid(env);
  assert.equal(j.length, 2);
  assert.match(j[0], /^run run=\S+\/P2\/runs\/t13-doc-agents-onboarding .*budget=5 .*isolate=unshare .*tasks=t13-doc-agents-onboarding arms=cc-vanilla limit=2$/);
  assert.match(j[1], /^run run=\S+\/P2\/runs\/t11-fresh-session-memory .*budget=3.8 .*tasks=t11-fresh-session-memory arms=cc-vanilla limit=2$/);
  assert.match(fs.readFileSync(path.join(env.DBROOT, 'P2', 'listing.txt'), 'utf8'), /skill listing lines/);
  assert.equal(run('run-debt-p2.sh', { ...env, CLAUDE_BIN: '/bin/true' }).status, 0);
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
  assert.match(r.stdout, /step job-D-81: 10 calls \(5 write, 5 recheck\), job cap 225/);
  assert.match(r.stdout, /step job-D-102: 10 calls \(10 write, 0 recheck\), job cap 230/);
  assert.match(r.stdout, /step job-D-115: 5 calls \(5 write, 0 recheck\), job cap 120/);
  assert.match(r.stdout, /job caps 225 \+ 230 \+ 120 = 575, the batch cap: ok/);
  assert.match(r.stdout, /no Claude model: ok/);
  assert.equal(calls(env).length, 0);
});

test('P3: runs the three jobs in order with --go and a 23 worst case, counts their ledgers, resumes with no call', () => {
  const { env } = p3World();
  const r = run('run-debt-p3.sh', env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const j = calls(env);
  assert.deepEqual(j.map((l) => l.split(' ').slice(0, 4).join(' ')), ['engine job=D-81 mode=--go worst=23', 'engine job=D-102 mode=--go worst=23', 'engine job=D-115 mode=--go worst=23']);
  assert.match(r.stdout, /batch P3: done; spent 60 counted credits/);
  assert.equal(run('run-debt-p3.sh', env).status, 0);
  assert.equal(calls(env).length, 3);
});

test('P3: the first failed job stops the batch, and no job starts when the cap left is under 23', () => {
  const f = p3World();
  const r = run('run-debt-p3.sh', { ...f.env, FAKE_EXIT: '1' });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /job-D-81: exit 1/);
  assert.equal(calls(f.env).length, 1);
  const c = p3World();
  const s = run('run-debt-p3.sh', { ...c.env, FAKE_COUNTED: '553' });
  assert.notEqual(s.status, 0);
  assert.match(s.stdout, /cap: 22 credits left of 575, under the 23 the D-102 job's next call may cost/);
  assert.equal(calls(c.env).length, 1);
});

test('P2: a run does not start when the cap left is under its USD 2 limit, and no claude binary stops it', () => {
  const { env } = world();
  fs.mkdirSync(path.join(env.DBROOT, 'P1'), { recursive: true });
  fs.writeFileSync(path.join(env.DBROOT, 'P1', 'done'), '');
  const r = run('run-debt-p2.sh', { ...env, FAKE_USD: '3.5', CLAUDE_BIN: '/bin/true' });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /cap: 1.5 usd left of 5, under the 2 the t11-fresh-session-memory run may cost/);
  const n = world();
  fs.mkdirSync(path.join(n.env.DBROOT, 'P1'), { recursive: true });
  fs.writeFileSync(path.join(n.env.DBROOT, 'P1', 'done'), '');
  const none = run('run-debt-p2.sh', { ...n.env, CLAUDE_BIN: '/nonexistent/claude' });
  assert.notEqual(none.status, 0);
  assert.match(none.stdout, /no claude binary/);
});
