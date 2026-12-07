// SPDX-License-Identifier: Apache-2.0
'use strict';

// Stub test of `run-skill-keep-prune.sh stages` (ops/workspace), batch KP: keep-or-prune stages 2 to 4, the two paid steps the owner approved on
// 2026-12-02 (reports/stages-2-4-free-build-2026-12-01.md): A, the 8 agent unit baselines (cap 960 counted), and D1, one
// agent's delegation run (cap 360). A fake bench.js stands in, so no model call or spend happens. Every case uses a test OWN_LOCK.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const WS = path.join(__dirname, '..', '..', 'ops', 'workspace');
const REPO = path.resolve(__dirname, '..', '..', '..');
const SH = path.join(WS, 'run-skill-keep-prune.sh');
const AGENTS = fs.readdirSync(path.join(REPO, 'bench', 'cap', 'unit-baselines')).filter((n) => n.startsWith('agent-')).map((n) => n.slice(6)).sort();

// The fake bench: unit-author (dry run, or one paid call into the paidcall ledger shape), delegation (plan, queries, read back)
// and the live trigger (one run folder with a credit ledger). FAKE_FAIL_ONCE=UNIT:KIND fails that unit's first call once,
// KIND service (a throttle line) or other.
const FAKE_BENCH = `const fs = require('fs'); const path = require('path');
const a = process.argv.slice(2);
const opt = (k) => { const i = a.indexOf('--' + k); return i < 0 ? null : a[i + 1]; };
const line = [a[0], a[1], 'unit=' + (opt('unit') || opt('agent') || opt('cap')), 'dry=' + a.includes('--dry-run'), 'cap=' + (a[1] === 'unit-author' ? opt('cap') : ''), 'budget=' + opt('budget-credits'), 'bin=' + opt('kiro-bin'), 'sha=' + (opt('kiro-sha') || '').slice(0, 8), 'out=' + opt('out'), 'limit=' + opt('run-credit-limit') + '/' + opt('run-credit-limit-mode'), 'engine=' + opt('agent-engine'), 'from=' + (opt('from') || '-'), 'rw=' + (opt('rewrite') || '-'), 'work=' + opt('work')];
fs.appendFileSync(process.env.CALLS, line.join(' ') + '\\n');
if (a[1] === 'unit-author' && a.includes('--dry-run')) { console.log('dry run, no call made: at most 8 calls, worst case 120 credits at 15 per call; ledger spent 0; cap ' + opt('cap') + '; the worst case fits'); process.exit(0); }
if (a[1] === 'unit-author') {
  const ff = process.env.FAKE_FAIL_ONCE || '';
  const mark = path.join(path.dirname(process.env.CALLS), 'failed-' + opt('unit'));
  if (ff.startsWith(opt('unit') + ':') && !fs.existsSync(mark)) {
    fs.writeFileSync(mark, '');
    console.error(ff.endsWith(':service') ? 'b1.write: glm-5 gave no finished reply (exit 1); ThrottlingException: Too many requests' : 'Error: briefs.json is not valid');
    process.exit(1);
  }
  if (process.env.FAKE_REFUSE === opt('unit')) { console.error('PaidCallRefused: refused before calling glm-5: spent 950 + worst 15 would pass the cap ' + opt('cap')); process.exit(1); }
  fs.mkdirSync(path.dirname(opt('ledger')), { recursive: true });
  fs.appendFileSync(opt('ledger'), JSON.stringify({ label: 'b1.write', model: 'glm-5', counted: 15, reserved: true }) + '\\n' + JSON.stringify({ label: 'b1.write', model: 'glm-5', counted: 0, real: 0.2, callCounted: 15 }) + '\\n');
  // FAKE_UNREAD=UNIT: that unit stops on an unreadable reply once (exit 3, as cap does, and no draft), then runs.
  const um = path.join(path.dirname(process.env.CALLS), 'unread-' + opt('unit'));
  if (process.env.FAKE_UNREAD === opt('unit') && !fs.existsSync(um)) { fs.writeFileSync(um, ''); console.error('cap unit-author: b2.fix: the reply of glm-5 could not be read'); process.exit(3); }
  fs.mkdirSync(path.dirname(opt('out')), { recursive: true });
  if (!process.env.FAKE_NO_DRAFT) fs.writeFileSync(opt('out').replace(/\\.json$/, '.draft.json'), '{}');
  process.exit(Number(process.env.FAKE_AUTHOR_EXIT || 0));
}
if (a[1] === 'delegation' && a.includes('--plan')) { console.log('agent\\trequests\\truns\\tworst case\\n' + opt('agent') + '\\t8\\t24\\t360\\tno (draft)'); process.exit(0); }
if (a[1] === 'delegation' && opt('write-queries')) { fs.mkdirSync(path.dirname(opt('write-queries')), { recursive: true }); fs.writeFileSync(opt('write-queries'), '[]'); process.exit(0); }
if (a[1] === 'delegation' && opt('from-run')) { fs.mkdirSync(opt('out'), { recursive: true }); fs.writeFileSync(path.join(opt('out'), 'delegation.json'), '{}'); console.log('delegated 20 of 24'); process.exit(0); }
if (a[1] === 'trigger') {
  const d = path.join(opt('out'), 'runs', 'agent-x-kiro-cli-live-1'); fs.mkdirSync(d, { recursive: true });
  fs.appendFileSync(path.join(d, 'credit-ledger.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: 'run', credits: Number(process.env.FAKE_RUN_CREDITS || 2) }) + '\\n');
  process.exit(Number(process.env.FAKE_TRIGGER_EXIT || 0));
}
process.exit(0);
`;

/** A world where the owner queue, studies R and T and batch CA are over, with a fake bench and a test lock. */
function world({ ca = 'done' } = {}) {
  const d = mkScratch('kp-stages-');
  const qdir = path.join(d, 'queue');
  fs.mkdirSync(qdir);
  fs.writeFileSync(path.join(qdir, 'summary.txt'), 'x ok\nqueue: all 8 steps done\n');
  fs.mkdirSync(path.join(d, 'rr', 'report'), { recursive: true });
  fs.writeFileSync(path.join(d, 'rr', 'report', 'refs-report.json'), '{}');
  fs.mkdirSync(path.join(d, 'rt', 'report'), { recursive: true });
  fs.writeFileSync(path.join(d, 'rt', 'report', 'tail-report.md'), '# T\n');
  if (ca === 'done') { fs.mkdirSync(path.join(d, 'debt', 'CA'), { recursive: true }); fs.writeFileSync(path.join(d, 'debt', 'CA', 'done'), ''); }
  fs.writeFileSync(path.join(d, 'bench.js'), FAKE_BENCH);
  const kbin = path.join(d, 'kiro-cli');
  fs.writeFileSync(kbin, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(kbin, 0o755);
  const sha = require('node:crypto').createHash('sha256').update(fs.readFileSync(kbin)).digest('hex');
  const env = {
    ...process.env, R: REPO, DBROOT: path.join(d, 'debt'), QDIR: qdir, QUEUE_LOCK: path.join(d, 'queue.lock'), REST_LOCK: path.join(d, 'rest.lock'),
    RR: path.join(d, 'rr'), RT: path.join(d, 'rt'), BENCH_JS: path.join(d, 'bench.js'), KBIN: kbin, KBIN_PIN: sha, OWN_LOCK: path.join(d, 'own.lock'),
    HEAVY_LOCK: path.join(d, 'heavy.lock'), REFS_REFUSED_FILE: path.join(d, 'REFUSED'), HOST_CHECK: '0', GIT_CHECK: '0', POLL_S: '0', QWAIT_MAX: '2',
    WAIT_MAX: '0', WAIT_STEP: '0', CALLS: path.join(d, 'calls'), KONDUCTOR_WS: d,
  };
  return { d, env, db: path.join(d, 'debt', 'KP'), sha };
}

const run = (env, args = ['--foreground']) => spawnSync('bash', [SH, 'stages', ...args], { env, encoding: 'utf8' });
const calls = (env) => (fs.existsSync(env.CALLS) ? fs.readFileSync(env.CALLS, 'utf8').trim().split('\n').filter(Boolean) : []);
const paidAuthor = (env) => calls(env).filter((l) => l.startsWith('cap unit-author') && l.includes('dry=false'));
const triggers = (env) => calls(env).filter((l) => l.startsWith('cap trigger'));
const ledgerLines = (f, n) => fs.writeFileSync(f, Array.from({ length: n }, () => JSON.stringify({ label: 'x', model: 'glm-5', counted: 15 })).join('\n') + '\n');

test('KP --plan: rows, the fixed caps 960 and 360 (1320 in all), each step\'s worst case against its cap, the waits; no paid call, nothing written', () => {
  const { env, db } = world();
  const r = run(env, ['--plan']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /rows: D-172/);
  assert.match(r.stdout, /cap .*: 1320 counted credits, USD 0/);
  assert.match(r.stdout, new RegExp(`step author: ${AGENTS.length} agent units \\(${AGENTS.join(', ')}\\), at most ${AGENTS.length * 8} calls; worst case ${AGENTS.length * 120} counted at 15 a call \\(reserve 15, the highest measured glm-5 or deepseek-3.2 unit-author call\\); step cap 960: fits`));
  // Fable: each run counted at 1.1 x max(15, largest seen), so one overshoot cannot pass 360: 21 of 24 runs are sure to start.
  assert.match(r.stdout, /step deleg: k-architect, 8 requests x 3 reps = 24 runs, hard limit 15 a run; each run counted at 16\.5 \(1\.1 x 15, the overshoot margin\); worst case 396 counted; step cap 360: 21 of 24 runs are sure to start \(--budget-credits 358\.5\)/);
  assert.match(r.stdout, /result labelled 'cost only, draft request set: no keep-or-prune verdict'/);
  assert.match(r.stdout, /step caps 960 \+ 360 = 1320, the batch cap: ok/);
  assert.match(r.stdout, /waits for .*batch CA done/);
  assert.equal(paidAuthor(env).length + triggers(env).length, 0);
  assert.ok(!fs.existsSync(db), 'the plan writes nothing');
});

test('KP: after CA, the 8 unit baselines under one ledger and the step cap, with the pinned kiro-cli and the baselines outside the checkout; then the delegation run; resumes with no call', () => {
  const { env, db, sha } = world();
  const r = run(env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const a = paidAuthor(env);
  assert.deepEqual(a.map((l) => l.split(' ')[2]), AGENTS.map((x) => `unit=${x}`));
  for (const l of a) {
    assert.match(l, / cap=960 /);
    assert.match(l, new RegExp(` bin=${env.KBIN} sha=${sha.slice(0, 8)} `));
    assert.match(l, new RegExp(` out=${db}/baselines/agent-[a-z-]+/baseline\\.json`));
  }
  assert.ok(!calls(env).some((l) => l.includes(`out=${REPO}`)), 'nothing is written into the checkout');
  const t = triggers(env);
  assert.equal(t.length, 1);
  assert.match(t[0], /unit=agent:k-architect .* budget=358\.5 bin=.* limit=15\/hard engine=v3/);
  assert.equal(fs.readFileSync(path.join(db, 'deleg', 'result', 'LABEL'), 'utf8').trim(), 'cost only, draft request set: no keep-or-prune verdict');
  assert.ok(calls(env).some((l) => l.startsWith('cap delegation unit=k-architect') && l.includes(`out=${db}/deleg/result`)));
  assert.match(r.stdout, /batch KP: done; spent 135 counted credits/);
  assert.equal(run(env).status, 0);
  assert.equal(paidAuthor(env).length, AGENTS.length, 'a rerun makes no call');
  assert.equal(triggers(env).length, 1);
});

test('KP: the reserve is the highest glm-5 or deepseek-3.2 call seen, so the unit cap keeps it free (960 - (40 - 15) = 935)', () => {
  const { env, db } = world();
  fs.mkdirSync(path.join(db, 'author'), { recursive: true });
  fs.writeFileSync(path.join(db, 'author', 'author-ledger.jsonl'), `${JSON.stringify({ label: 'b1.review', model: 'deepseek-3.2', counted: 15, reserved: true })}\n${JSON.stringify({ label: 'b1.review', model: 'deepseek-3.2', counted: 25, real: 40, callCounted: 40 })}\n`);
  assert.match(run(env, ['--plan']).stdout, /reserve 40, the highest measured/);
  assert.equal(run(env).status, 0);
  assert.match(paidAuthor(env)[0], / cap=935 /);
});

test('KP: a unit that drops a task (exit 2) is done; a service error is retried once; any other failure stops the batch', () => {
  const x = world();
  const r = run({ ...x.env, FAKE_AUTHOR_EXIT: '2' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(paidAuthor(x.env).length, AGENTS.length);
  const s = world();
  const t = run({ ...s.env, FAKE_FAIL_ONCE: `${AGENTS[0]}:service` });
  assert.equal(t.status, 0, t.stdout + t.stderr);
  assert.equal(paidAuthor(s.env).filter((l) => l.includes(`unit=${AGENTS[0]} `)).length, 2, 'one retry');
  assert.match(fs.readFileSync(path.join(s.db, 'author.log'), 'utf8'), new RegExp(`${AGENTS[0]}: a service error; one retry`));
  const o = world();
  const u = run({ ...o.env, FAKE_FAIL_ONCE: `${AGENTS[0]}:other` });
  assert.notEqual(u.status, 0);
  assert.match(u.stdout, /author: exit 1/);
  assert.equal(paidAuthor(o.env).length, 1);
  assert.equal(triggers(o.env).length, 0);
});

test('KP (D1): an unreadable reply (exit 3) is no done unit: the others run, the step stops, and a rerun resumes it; exit 2 with no draft stops', () => {
  const x = world();
  const r = run({ ...x.env, FAKE_UNREAD: AGENTS[0] });
  assert.notEqual(r.status, 0);
  const log = fs.readFileSync(path.join(x.db, 'author.log'), 'utf8');
  assert.match(log, new RegExp(`${AGENTS[0]}: stopped on an unreadable reply; rerun to resume`));
  assert.match(log, new RegExp(`author: ${AGENTS.length - 1} of ${AGENTS.length} units done; ${AGENTS[0]} stopped on an unreadable reply`));
  assert.doesNotMatch(log, new RegExp(`${AGENTS[0]}: a task was dropped`), 'the false log line is gone');
  assert.ok(!fs.existsSync(path.join(x.db, 'author', `${AGENTS[0]}.done`)));
  assert.equal(paidAuthor(x.env).length, AGENTS.length);
  assert.equal(run(x.env).status, 0, 'the rerun resumes');
  assert.equal(paidAuthor(x.env).length, AGENTS.length + 1, 'only the stopped unit runs again');
  const n = world();
  const s = run({ ...n.env, FAKE_AUTHOR_EXIT: '2', FAKE_NO_DRAFT: '1' });
  assert.notEqual(s.status, 0);
  assert.match(fs.readFileSync(path.join(n.db, 'author.log'), 'utf8'), new RegExp(`${AGENTS[0]}: unit-author exit 2 and no draft`));
});

// ---- block A|B: Fable's rerun of the agent baselines (2026-12-05) ----
const runBlock = (env, args) => spawnSync('bash', [SH, 'block', ...args], { env, encoding: 'utf8' });
const blockEnv = (w) => {
  const load = path.join(w.d, 'loadavg');
  fs.writeFileSync(load, '0.50 0.50 0.50 1/1 1\n');
  return { ...w.env, KP_DB: w.db, LOADAVG_FILE: load };
};

test('block A --plan: each unit\'s dry run summed against the cap; block B is priced against its 225 approved (owner 2026-12-07) and refuses a higher cap', () => {
  const w = world();
  const env = blockEnv(w);
  const r = runBlock(env, ['A', '--plan']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const u of ['k-architect', 'k-developer', 'k-product-manager', 'k-researcher', 'k-quality-assurance']) assert.match(r.stdout, new RegExp(`^rewrite ${u}: 8 calls left, worst case 120 counted`, 'm'));
  assert.match(r.stdout, /^resume k-quality-assurance: 8 calls left/m);
  assert.match(r.stdout, /^redo k-researcher: 8 calls left/m);
  assert.match(r.stdout, /PLAN block A: 56 calls at most; worst case 840 counted credits at 15 a call; .* spent 0; cap 300 \(at most 300 approved\): DOES NOT FIT/);
  // Fable 2026-12-06: the first five are done; the redo reads v2 in place on a plan and moves nothing.
  fs.mkdirSync(path.join(w.db, 'blocks', 'A'), { recursive: true });
  for (const u of ['k-architect', 'k-developer', 'k-product-manager', 'k-researcher', 'k-quality-assurance']) fs.writeFileSync(path.join(w.db, 'blocks', 'A', `${u}.done`), '');
  const v2 = path.join(w.db, 'baselines-v2', 'agent-k-researcher', 'baseline.json');
  fs.mkdirSync(path.dirname(v2), { recursive: true });
  fs.writeFileSync(v2, JSON.stringify({ source: { signedOffBy: null } }));
  const p = runBlock(env, ['A', '--plan']);
  assert.match(p.stdout, /PLAN block A: 16 calls at most; worst case 240 counted credits/, p.stdout + p.stderr);
  assert.match(calls(env).filter((l) => l.includes('unit=k-researcher') && l.includes(' rw=') && l.includes('block-a-redo')).pop(), new RegExp(` from=${v2} rw=`));
  assert.ok(fs.existsSync(v2), 'a plan moves nothing');
  assert.equal(paidAuthor(env).length, 0);
  const b = runBlock(env, ['B', '--plan']);
  assert.match(b.stdout, /^fresh k-media-analyzer: .*\n[\s\S]*^resume k-browser: [\s\S]*^resume k-tpm: /m);
  assert.match(b.stdout, /cap 225 \(at most 225 approved\)/);
  assert.doesNotMatch(b.stdout, /no approved cap/);
  assert.notEqual(runBlock(env, ['B', '--cap-credits', '240']).status, 0, 'a cap over the 225 approved is refused');
  assert.notEqual(runBlock(env, ['A', '--cap-credits', '315']).status, 0, 'a cap over the 300 approved is refused');
  assert.equal(paidAuthor(env).length, 0);
});

test('block A paid: four rewrites from the KP baselines to baselines-v2 and the QA resume, one ledger, the pinned kiro-cli; a rerun makes no call', () => {
  const w = world();
  const env = blockEnv(w);
  const v2 = path.join(w.db, 'baselines-v2', 'agent-k-researcher', 'baseline.json');
  fs.mkdirSync(path.dirname(v2), { recursive: true });
  fs.writeFileSync(v2, JSON.stringify({ source: { signedOffBy: null } }));
  const r = runBlock(env, ['A']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const a = paidAuthor(env);
  assert.deepEqual(a.map((l) => l.split(' ')[2]), ['unit=k-architect', 'unit=k-developer', 'unit=k-product-manager', 'unit=k-researcher', 'unit=k-quality-assurance', 'unit=k-researcher', 'unit=k-quality-assurance']);
  // Fable 2026-12-06: the k-researcher redo moves v2 aside and rewrites from there; the QA v1 is rewritten to baselines-v2.
  const before = path.join(w.db, 'baselines-v2', 'agent-k-researcher', 'baseline.before-redo-block-a.json');
  assert.ok(fs.existsSync(before) && !fs.existsSync(v2), 'v2 moved aside');
  assert.match(a[5], new RegExp(` out=${v2} .* from=${before} rw=${REPO}/bench/cap/unit-baselines/agent-k-researcher/rewrite-block-a-redo\\.json work=${w.db}/author/work/k-researcher$`));
  assert.match(a[6], new RegExp(` out=${w.db}/baselines-v2/agent-k-quality-assurance/baseline\\.json .* from=${w.db}/baselines/agent-k-quality-assurance/baseline\\.json rw=${REPO}/bench/cap/unit-baselines/agent-k-quality-assurance/rewrite-block-a\\.json work=${w.db}/author/work/k-quality-assurance$`));
  assert.ok(fs.existsSync(path.join(w.db, 'blocks', 'A', 'k-researcher.redo.done')) && fs.existsSync(path.join(w.db, 'blocks', 'A', 'k-quality-assurance.rewrite.done')));
  for (const l of a.slice(0, 4)) {
    const u = l.split(' ')[2].slice(5);
    assert.match(l, new RegExp(` out=${w.db}/baselines-v2/agent-${u}/baseline\\.json `));
    assert.match(l, new RegExp(` rw=${REPO}/bench/cap/unit-baselines/agent-${u}/rewrite-block-a\\.json work=${w.db}/author/work/${u}$`));
  }
  assert.match(a[4], new RegExp(` out=${w.db}/baselines/agent-k-quality-assurance/baseline\\.json .* rw=- work=${w.db}/author/work/k-quality-assurance$`));
  for (const l of a) assert.match(l, new RegExp(` cap=300 .* bin=${env.KBIN} sha=${w.sha.slice(0, 8)} `));
  assert.match(r.stdout, /block A: done, spent 105 of 300/, 'seven calls of the fake at 15');
  // KP Block A ruling (2026-12-06): the next steps name, per unit, the sign-off, the copy into the checkout's unit folder
  // (cap unit-baselines --sign pins that folder and refuses one with no baseline.json), then the pin, in that order.
  // A unit with two items (the k-researcher redo, the QA rewrite) is signed once, on the file its last item wrote.
  const lastOut = new Map(a.map((l) => [l.split(' ')[2].slice(5), l.match(/ out=(\S+) /)[1]]));
  assert.equal(lastOut.get('k-researcher'), v2);
  assert.equal(lastOut.get('k-quality-assurance'), path.join(w.db, 'baselines-v2', 'agent-k-quality-assurance', 'baseline.json'));
  assert.equal(r.stdout.split('--sign-off YOU').length - 1, 5, 'one sign-off line per unit');
  for (const [u, out] of lastOut) {
    const sign = r.stdout.indexOf(`cap unit-author --kind agent --unit ${u} --sign-off YOU --out ${out}\n`);
    const copy = r.stdout.indexOf(`cp ${out} ${REPO}/bench/cap/unit-baselines/agent-${u}/baseline.json\n`);
    const pin = r.stdout.indexOf(`cap unit-baselines --sign --kind agent --unit ${u} --by YOU --yes\n`);
    assert.ok(sign >= 0 && copy > sign && pin > copy, `${u}: sign ${sign}, copy ${copy}, pin ${pin}\n${r.stdout}`);
  }
  assert.equal(runBlock(env, ['A']).status, 0);
  assert.equal(paidAuthor(env).length, 7, 'a rerun makes no call');
});

test('block A redo: a signed-off v2 is never moved or rewritten; the cap stops the block before 300', () => {
  const w = world();
  const env = blockEnv(w);
  fs.mkdirSync(path.join(w.db, 'blocks', 'A'), { recursive: true });
  for (const u of ['k-architect', 'k-developer', 'k-product-manager', 'k-researcher', 'k-quality-assurance']) fs.writeFileSync(path.join(w.db, 'blocks', 'A', `${u}.done`), '');
  const v2 = path.join(w.db, 'baselines-v2', 'agent-k-researcher', 'baseline.json');
  fs.mkdirSync(path.dirname(v2), { recursive: true });
  fs.writeFileSync(v2, JSON.stringify({ source: { signedOffBy: 'owner' } }));
  assert.notEqual(runBlock(env, ['A']).status, 0);
  assert.ok(fs.existsSync(v2), 'a signed v2 stays');
  assert.equal(paidAuthor(env).length, 0);
  // 285 counted before; the redo's one fake call brings it to 300, so the QA rewrite cannot start: partial, never past 300.
  fs.writeFileSync(v2, JSON.stringify({ source: { signedOffBy: null } }));
  fs.writeFileSync(path.join(w.db, 'blocks', 'ledger-A.jsonl'), Array.from({ length: 19 }, () => JSON.stringify({ counted: 15, real: 0.5 })).join('\n') + '\n');
  const r = runBlock(env, ['A']);
  assert.match(r.stdout + r.stderr, /PARTIAL: block A stopped at its cap 300: spent 300, under the 15 one call may cost; k-quality-assurance not started/);
  assert.equal(paidAuthor(env).length, 1, 'only the redo ran');
});

test('KP: the cap stops a step partial, never raised: a unit refused by its spend check, or a run that cannot fit, ends that step and the other still runs', () => {
  const x = world();
  const r = run({ ...x.env, FAKE_REFUSE: AGENTS[2] });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(paidAuthor(x.env).length, 3);
  assert.match(fs.readFileSync(path.join(x.db, 'steps', 'author.done'), 'utf8'), new RegExp(`author stopped at its cap 960: 2 of ${AGENTS.length} units done`));
  assert.equal(triggers(x.env).length, 1, 'the delegation step has its own cap');
  const y = world();
  fs.mkdirSync(path.join(y.db, 'author'), { recursive: true });
  ledgerLines(path.join(y.db, 'author', 'author-ledger.jsonl'), 64);
  const runs = path.join(y.db, 'deleg', 'out', 'runs', 'old');
  fs.mkdirSync(runs, { recursive: true });
  // 24 earlier runs at 15 counted: 360 spent, so one more run (worst 15) cannot fit.
  fs.writeFileSync(path.join(runs, 'credit-ledger.jsonl'), Array.from({ length: 24 }, () => JSON.stringify({ at: '2099-01-01T00:00:00.000Z', kind: 'run', credits: 3 })).join('\n') + '\n');
  fs.writeFileSync(path.join(y.db, 'started-at'), '2026-01-01T00:00:00.000Z\n');
  const s = run(y.env);
  assert.equal(s.status, 0, s.stdout + s.stderr);
  assert.equal(paidAuthor(y.env).length + triggers(y.env).length, 0);
  assert.match(fs.readFileSync(path.join(y.db, 'steps', 'deleg.done'), 'utf8'), /deleg stopped at its cap 360: 360 spent, under the 16.5 one run may cost/);
});

test('KP: waits holding no lock for batch CA, and a test override without a test lock is refused (D-332)', () => {
  const { env } = world({ ca: 'notstarted' });
  const r = run(env);
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /still waiting after 2 checks .*batch before: notstarted/);
  assert.equal(paidAuthor(env).length, 0);
  const e = { ...env };
  delete e.OWN_LOCK;
  assert.equal(run(e, ['--plan']).status, 2);
  assert.equal(run(env, ['--cap', '5']).status, 64, 'no cap flag');
});
