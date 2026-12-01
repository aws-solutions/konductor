// SPDX-License-Identifier: Apache-2.0
'use strict';

// Stub test of ops/workspace/run-pack-rejudge.sh, the one blind rejudge of v4 and v5q on the frozen pack: a fake bench.js
// stands in, so no model call or spend happens. The plan writes nothing; the paid step waits, holding no lock, for a panel
// file that passes its check and for the end of study v5q; then it copies, judges within one USD 10 cap and reports per study,
// and resumes with no call. It stops on a bad panel, a refused read, its cap, a wrong pin and a held lock; the sources stay
// byte for byte the same; there is no cap flag; and the real detached start reaches the wait loop (D-332).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { loadPack } = require('../../judge/pack/load.js');
const { callStats, estimateOf } = require('../../ops/pack-rescore/estimate.js');
const { panelProblems } = require('../../ops/pack-rescore/panel.js');

const WSD = path.join(__dirname, '..', '..', 'ops', 'workspace');
const SH = path.join(WSD, 'run-pack-rejudge.sh');
const REPO = path.resolve(__dirname, '..', '..', '..');
const REV = loadPack('quality').revision;
const PANEL = ['gpt-5.6-luna', 'deepseek-3.2', 'glm-5'];

const FAKE_BENCH = `const fs = require('fs'); const path = require('path');
const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf('--' + k); return i < 0 ? null : rest[i + 1]; };
fs.appendFileSync(process.env.CALLS, cmd + ' ' + (opt('run') || '') + ' plan=' + rest.includes('--plan') + ' budget=' + opt('budget-usd') + ' judges=' + opt('judges') + ' out=' + opt('out') + '\\n');
if (cmd === 'report') { fs.mkdirSync(opt('out'), { recursive: true }); fs.writeFileSync(path.join(opt('out'), 'report.md'), 'r\\n'); process.exit(0); }
if (rest.includes('--plan')) { console.log('judge plan: quality pack quality, revision ' + process.env.REV + '\\narm cues: none (every bundle is blind)\\nalready cached: 0 of 3 (free); live calls: 3'); process.exit(0); }
const d = path.join(opt('run'), 'judge', 'quality-pack'); fs.mkdirSync(d, { recursive: true });
fs.appendFileSync(path.join(d, 'credit-ledger.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: 'judge', unit: 'usd', judge: 'gpt-5.6-luna', usd: Number(process.env.FAKE_USD || 0.02), cached: false, ok: true }) + '\\n');
`;

const mkRun = (d) => {
  fs.mkdirSync(path.join(d, 'judge', 'quality-pack'), { recursive: true });
  fs.mkdirSync(path.join(d, 'judge', 'raw'), { recursive: true });
  fs.writeFileSync(path.join(d, 'judgments-quality.json'), '{}');
  fs.writeFileSync(path.join(d, 'summary.json'), '{}');
  fs.writeFileSync(path.join(d, 'judge', 'quality-pack', 'credit-ledger.jsonl'), `${JSON.stringify({ at: '2026-11-30T04:00:00.000Z', kind: 'judge', usd: 0.01, cached: false })}\n${JSON.stringify({ at: '2026-11-30T04:00:01.000Z', kind: 'judge', usd: 0.03, cached: false })}\n`);
};

/** Two blind v4 runs, and v5q with two finished runs, one unfinished run and one probe run. */
function setup({ panel = null, v5qDone = false } = {}) {
  const t = mkScratch('pack-rejudge-');
  const S = path.join(t, 'S');
  for (const rel of ['A/t1/vanilla/r1', 'A/t1/konductor-adaptive/r1']) mkRun(path.join(S, 'followup', 'blind', 'runs', rel));
  const v5q = path.join(S, 'followup', 'v5q', 'runs', 'V5Q');
  for (const rel of ['t8/vanilla/r1', 't8/konductor-adaptive-v5q/r1', 't9/vanilla/r1', 'probe-e2e-explicit-yes/vanilla/r1']) mkRun(path.join(v5q, rel));
  for (const rel of ['t8/vanilla/r1', 't8/konductor-adaptive-v5q/r1', 'probe-e2e-explicit-yes/vanilla/r1']) fs.writeFileSync(path.join(v5q, `${rel}.done`), '');
  if (v5qDone) { fs.mkdirSync(path.join(S, 'followup', 'v5q', 'report'), { recursive: true }); fs.writeFileSync(path.join(S, 'followup', 'v5q', 'report', 'report.md'), 'r\n'); }
  fs.writeFileSync(path.join(t, 'bench.js'), FAKE_BENCH);
  const panelFile = path.join(t, 'panel.json');
  if (panel) writePanel(t, panelFile, panel);
  const env = { ...process.env, S, R: REPO, BENCH_JS: path.join(t, 'bench.js'), CALLS: path.join(t, 'calls'), REV, PACK_REV: REV, HOST_CHECK: '0', GIT_CHECK: '0', OWN_LOCK: path.join(t, 'lock'), PANEL_FILE: panelFile, POLL_S: '0', QWAIT_MAX: '1', REFS_REFUSED_FILE: path.join(t, 'REFUSED') };
  const snapshot = () => execFileSync('bash', ['-c', `cd "${path.join(S, 'followup')}" && find blind v5q -type f -exec sha256sum {} + | sort`]).toString();
  return { t, S, env, snapshot, out: path.join(S, 'followup', `pack-${REV}`) };
}

function writePanel(t, file, judges, pack = REV) {
  const result = path.join(t, 'panel-test.json');
  fs.writeFileSync(result, '{}');
  const past = new Date(Date.now() - 60000);
  fs.utimesSync(result, past, past);
  fs.writeFileSync(file, JSON.stringify({ pack, judges, chosenAt: new Date().toISOString(), panelTest: result }));
}

const run = (env, args = []) => spawnSync('bash', [SH, ...args], { env, encoding: 'utf8' });
const calls = (env) => (fs.existsSync(env.CALLS) ? fs.readFileSync(env.CALLS, 'utf8').trim().split('\n') : []);
const judged = (env) => calls(env).filter((l) => l.startsWith('judge ') && l.includes('plan=false'));

test('estimate: mean and dearest of the live past calls, worst at 1.5 times the dearest', () => {
  assert.deepEqual(estimateOf(callStats([{ kind: 'judge', usd: 0.01 }, { kind: 'judge', usd: 0.03 }, { kind: 'judge', usd: 0.5, cached: true }]), 10), { n: 2, mean: 0.02, max: 0.03, calls: 10, estimate: 0.2, worst: 0.45 });
  assert.throws(() => callStats([]), /no live judge call/);
});

test('panel check: three judges of three families, none Claude, on the pinned pack, written after its panel test', () => {
  const t = mkScratch('panel-');
  const test0 = path.join(t, 'r.json');
  fs.writeFileSync(test0, '{}');
  const stat = (p) => (fs.existsSync(p) ? fs.statSync(p) : null);
  const ok = { pack: 'p', judges: PANEL, chosenAt: '2026-12-02T00:00:00Z', panelTest: test0 };
  assert.deepEqual(panelProblems(ok, { pack: 'p', fileMtimeMs: Date.now() + 1000, stat }), []);
  assert.match(panelProblems({ ...ok, judges: ['gpt-5.6-luna', 'claude-sonnet-5.5', 'glm-5'] }, { pack: 'p', stat }).join(), /Claude-family judge/);
  assert.match(panelProblems({ ...ok, judges: ['gpt-5.6-luna', 'glm-5'] }, { pack: 'p', stat }).join(), /3 judges \(has 2\)/);
  assert.match(panelProblems({ ...ok, judges: ['deepseek-3.2', 'deepseek-3.2', 'glm-5'] }, { pack: 'p', stat }).join(), /share a family/);
  assert.match(panelProblems(ok, { pack: 'q', stat }).join(), /not the pinned q/);
  assert.match(panelProblems({ ...ok, panelTest: path.join(t, 'none') }, { pack: 'p', stat }).join(), /no panel test result/);
  assert.match(panelProblems(ok, { pack: 'p', fileMtimeMs: 0, stat }).join(), /older than its panel test/);
});

test('--plan writes nothing and prints both studies, the panel not chosen yet, the calls, the cap and the checks', () => {
  const { env, out, snapshot } = setup();
  const before = snapshot();
  const r = run(env, ['--plan']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /panel: NOT CHOSEN YET/);
  assert.match(r.stdout, /runs: 2 v4 .*, 2 v5q \(finished, .* probe left out\)/);
  assert.match(r.stdout, /study v5q: NOT OVER/);
  assert.match(r.stdout, /judge calls: 12 \(4 runs/);
  assert.match(r.stdout, /cap: USD 10 for the whole rejudge, both studies together \(fixed; no cap flag\)/);
  assert.match(r.stdout, /check: pack in R hashes to the pinned/);
  assert.ok(!fs.existsSync(out));
  assert.equal(snapshot(), before);
  assert.match(run({ ...env }, ['--cap', '5']).stdout, /there is no cap flag/);
});

test('the paid step waits holding no lock for the panel file and the end of v5q, and stops on a bad panel or a refused read', () => {
  const a = setup({ v5qDone: true });
  const w = run(a.env, ['--foreground']);
  assert.notEqual(w.status, 0);
  assert.match(w.stdout, /still waiting after 1 checks \(no panel file yet/);
  const b = setup({ panel: PANEL });
  assert.match(run(b.env, ['--foreground']).stdout, /still waiting after 1 checks \(study v5q is not over/);
  const c = setup({ panel: ['gpt-5.6-luna', 'claude-sonnet-5.5', 'glm-5'], v5qDone: true });
  assert.match(run(c.env, ['--foreground']).stdout, /the panel file fails its check: .*Claude-family judge/);
  const d = setup({ panel: PANEL, v5qDone: true });
  fs.writeFileSync(d.env.REFS_REFUSED_FILE, 'x\n');
  assert.match(run(d.env, ['--foreground']).stdout, /refused reference read/);
  for (const x of [a, b, c, d]) assert.equal(judged(x.env).length, 0);
});

test('with the panel and v5q over: both studies copied without judgments, judged by the chosen panel in one cap, two reports, resume', () => {
  const { env, out, snapshot } = setup({ panel: PANEL, v5qDone: true });
  const before = snapshot();
  const r = run(env, ['--foreground']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const j = judged(env);
  assert.equal(j.length, 4);
  assert.ok(j.every((l) => l.includes(`judges=${PANEL.join(',')}`)));
  assert.match(j[0], /budget=9\.8/);
  assert.match(j[3], /budget=9\.74/, 'one cap shared by both studies');
  assert.ok(fs.existsSync(path.join(out, 'runs/v4/A/t1/vanilla/r1.judged')));
  assert.ok(fs.existsSync(path.join(out, 'runs/v5q/V5Q/t8/vanilla/r1.judged')));
  assert.ok(!fs.existsSync(path.join(out, 'runs/v5q/V5Q/t9')), 'an unfinished v5q run is not judged');
  assert.ok(!fs.existsSync(path.join(out, 'runs/v5q/V5Q/probe-e2e-explicit-yes')), 'the probe is never judged');
  assert.ok(!fs.existsSync(path.join(out, 'runs/v4/A/t1/vanilla/r1/judgments-quality.json')));
  assert.ok(!fs.existsSync(path.join(out, 'runs/v4/A/t1/vanilla/r1/judge/raw')));
  assert.ok(fs.existsSync(path.join(out, 'report-v4', 'report.md')) && fs.existsSync(path.join(out, 'report-v5q', 'report.md')));
  assert.equal(run(env, ['--foreground']).status, 0);
  assert.equal(judged(env).length, 4);
  assert.equal(snapshot(), before);
});

test('the cap stops before a run that could pass it; a wrong pin and a held lock refuse at once', () => {
  const a = setup({ panel: PANEL, v5qDone: true });
  const r = run({ ...a.env, PACK_CAP: '0.25', FAKE_USD: '0.1' }, ['--foreground']);
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /cap: USD 0\.1 spent of 0\.25/);
  const b = setup({ panel: PANEL, v5qDone: true });
  const pin = run({ ...b.env, PACK_REV: 'ffffffffffff' }, ['--foreground']);
  assert.notEqual(pin.status, 0);
  assert.match(pin.stdout, /the panel is for pack .* not the pinned ffffffffffff|not the pinned ffffffffffff/);
  assert.equal(judged(b.env).length, 0);
  const c = setup({ panel: PANEL, v5qDone: true });
  const held = spawnSync('bash', ['-c', `exec 9> "$OWN_LOCK"; flock 9; bash ${SH} --foreground; exit $?`], { env: c.env, encoding: 'utf8' });
  assert.notEqual(held.status, 0);
  assert.match(held.stdout, /holds/);
  assert.equal(judged(c.env).length, 0);
});

test('a test override without a test lock is refused before any lock or step (D-332)', () => {
  const { env } = setup();
  for (const v of ['S', 'PANEL_FILE', 'PACK_CAP', 'REFS_REFUSED_FILE']) {
    const e = { PATH: process.env.PATH, HOME: process.env.HOME, [v]: env[v] ?? '1' };
    const r = run(e, ['--plan']);
    assert.equal(r.status, 2, v);
    assert.match(r.stderr, new RegExp(`refusing: ${v} is set`));
  }
  assert.equal(calls(env).length, 0);
});

test('the real detached start (no override, no test lock) reaches the wait loop in its child', async () => {
  const d = mkScratch('pack-rejudge-real-');
  const ops = path.join(d, 'bench', 'ops');
  fs.mkdirSync(path.join(ops, 'workspace'), { recursive: true });
  fs.copyFileSync(path.join(WSD, '..', 'lib.sh'), path.join(ops, 'lib.sh'));
  let s = fs.readFileSync(SH, 'utf8');
  for (const [a, b] of [['S=${S:-/var/tmp/konductor-prompt-fix-v4}', `S=\${S:-${d}/S}`], ['R=${R:-$(cd "$HERE/../../.." && pwd -P)}', `R=\${R:-${REPO}}`],
    ['REAL_LOCK=/var/tmp/konductor-prompt-fix.lock', `REAL_LOCK=${d}/own.lock`], ['/var/tmp/konductor-refs-split/REFUSED', `${d}/REFUSED`],
    ['HOST_CHECK=${HOST_CHECK:-1}; GIT_CHECK=${GIT_CHECK:-1}', 'HOST_CHECK=${HOST_CHECK:-0}; GIT_CHECK=${GIT_CHECK:-0}'],
    ['POLL_S=${POLL_S:-300}; QWAIT_MAX=${QWAIT_MAX:-0}', 'POLL_S=${POLL_S:-0}; QWAIT_MAX=${QWAIT_MAX:-1}']]) {
    assert.ok(s.includes(a), a);
    s = s.split(a).join(b);
  }
  fs.writeFileSync(path.join(ops, 'workspace', 'run-pack-rejudge.sh'), s);
  mkRun(path.join(d, 'S', 'followup', 'blind', 'runs', 'A', 't1', 'vanilla', 'r1'));
  const r = spawnSync('bash', [path.join(ops, 'workspace', 'run-pack-rejudge.sh')], { env: { PATH: process.env.PATH, HOME: process.env.HOME }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /pack rejudge started \(pid \d+\)/);
  const log = path.join(d, 'S', 'followup', `pack-${REV}.log`);
  let text = '';
  for (let i = 0; i < 200 && !/still waiting after 1 checks/.test(text); i++) {
    await new Promise((ok) => setTimeout(ok, 100));
    text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  }
  assert.doesNotMatch(text, /refusing:/);
  assert.match(text, /still waiting after 1 checks \(no panel file yet/);
});
