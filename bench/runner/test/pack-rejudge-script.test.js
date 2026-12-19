// SPDX-License-Identifier: Apache-2.0
'use strict';

// Stub test of ops/workspace/run-pack-rejudge.sh, the blind rejudge on the frozen pack in two steps (Fable, 2026-12-01):
// step A judges v4 under USD 4 once the panel is chosen; step B judges v5q under USD 6 after the v5q report, with the same
// panel file as step A. A fake bench.js stands in, so no model call or spend happens. A cap stop or a bench budget exit is one
// "partial" end (exit 3, unjudged.txt, a PARTIAL report); any other bench failure stays an error. No cap flag; D-332.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { loadPack } = require('../../judge/pack/load.js');
const { callStats, estimateOf } = require('../../ops/pack-rescore/estimate.js');
const { panelProblems } = require('../../ops/pack-rescore/panel.js');
const { calibrationFixture, writePanelFile, ago } = require('./panel-fixture.js');

const WSD = path.join(__dirname, '..', '..', 'ops', 'workspace');
const SH = path.join(WSD, 'run-pack-rejudge.sh');
const REPO = path.resolve(__dirname, '..', '..', '..');
const REV = loadPack('quality').revision;
// The signed panel of 12-19 (owner): luna on opencode (USD), Ergo and grok on kiro-cli (credits), each on its calibrated backend.
const PANEL = ['gpt-5.6-luna', 'amazon-ergo', 'grok-4.7'];
// The panel.js rule tests below draw on glm-5 as the judge they make fail; panel.js itself does not route judges.
const CAL_PANEL = ['gpt-5.6-luna', 'deepseek-3.2', 'glm-5'];
const KIRO_PIN = '/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli';

const FAKE_BENCH = `const fs = require('fs'); const path = require('path');
const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf('--' + k); return i < 0 ? null : rest[i + 1]; };
fs.appendFileSync(process.env.CALLS, cmd + ' ' + (opt('run') || '') + ' plan=' + rest.includes('--plan') + ' budget=' + opt('cap-usd') + ' credits=' + opt('cap-credits') + ' backend=' + opt('judge-backend') + ' kiro=' + opt('kiro-bin') + ' bad=' + (opt('budget-usd') !== null) + ' judges=' + opt('judges') + ' out=' + opt('out') + '\\n');
if (cmd === 'report') {
  const o = opt('out'); fs.mkdirSync(path.join(o, 'charts'), { recursive: true });
  fs.writeFileSync(path.join(o, 'report.md'), '# report\\n'); fs.writeFileSync(path.join(o, 'report.json'), '{"schemaVersion":1}\\n');
  fs.writeFileSync(path.join(o, 'report.html'), '<html><body><p>r</p></body></html>\\n'); fs.writeFileSync(path.join(o, 'charts', 'a.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><title>a</title></svg>\\n');
  process.exit(0);
}
if (rest.includes('--plan')) { console.log('judge plan: quality pack quality, revision ' + process.env.REV + '\\narm cues: none (every bundle is blind)\\nalready cached: 0 of 3 (free); live calls: 3'); process.exit(0); }
const d = path.join(opt('run'), 'judge', 'quality-pack'); fs.mkdirSync(d, { recursive: true });
const at = new Date().toISOString(); const id = require('crypto').randomUUID();
fs.appendFileSync(path.join(opt('run'), 'judge', 'panel-ledger.jsonl'), [{ type: 'settle', id: id + 'u', unit: 'usd', judge: 'gpt-5.6-luna', usd: Number(process.env.FAKE_USD || 0.02), at },
  { type: 'settle', id: id + 'c', unit: 'credits', judge: 'amazon-ergo', credits: Number(process.env.FAKE_CREDITS || 3), at }].map((e) => JSON.stringify(e)).join('\\n') + '\\n');
if (process.env.FAKE_REFUSE) console.log('judgeError: budget reached (credits): spent 99 plus worst case 15 would pass the cap 100');
const n = Number(fs.readFileSync(process.env.CALLS, 'utf8').split('\\n').filter((l) => l.startsWith('judge ') && l.includes('plan=false')).length);
if (process.env.FAKE_FAIL_AT && n === Number(process.env.FAKE_FAIL_AT)) {
  fs.writeFileSync(path.join(opt('run'), 'judgments-quality.json'), '{"half":true}');
  if (process.env.FAKE_FAIL === 'budget') console.error('usd guard: HARD STOP, this command spent past 100% of --budget-usd; no further call started');
  else console.error('Error: opencode exited 1');
  process.exit(process.env.FAKE_FAIL === 'budget' ? 3 : 1);
}
`;

const mkRun = (d) => {
  fs.mkdirSync(path.join(d, 'judge', 'quality-pack'), { recursive: true });
  fs.mkdirSync(path.join(d, 'judge', 'raw'), { recursive: true });
  fs.writeFileSync(path.join(d, 'judgments-quality.json'), '{}');
  fs.writeFileSync(path.join(d, 'summary.json'), '{}');
  fs.writeFileSync(path.join(d, 'judge', 'quality-pack', 'credit-ledger.jsonl'), `${JSON.stringify({ at: '2026-11-30T04:00:00.000Z', kind: 'judge', usd: 0.01, cached: false })}\n${JSON.stringify({ at: '2026-11-30T04:00:01.000Z', kind: 'judge', usd: 0.03, cached: false })}\n`);
};

/** A real calibration on Fable's 235 rated cells (score.js --sheet sheet-fable.json --save) and a panel drawn from it, written after it. */
function writePanel(t, file, { judges = CAL_PANEL, signedBy = 'owner', pack = REV, ...fx } = {}) {
  const f = calibrationFixture(t, fx);
  writePanelFile(file, f, { judges, pack, signedBy });
  return f;
}

/** Three blind v4 runs; v5q with two finished runs, one unfinished run and one probe run. */
function setup({ panel = true, v5qDone = false } = {}) {
  const t = mkScratch('pack-rejudge-');
  const S = path.join(t, 'S');
  for (const rel of ['A/t1/vanilla/r1', 'A/t1/konductor-adaptive/r1', 'A/t2/vanilla/r1']) mkRun(path.join(S, 'followup', 'blind', 'runs', rel));
  const v5q = path.join(S, 'followup', 'v5q', 'runs', 'V5Q');
  for (const rel of ['t8/vanilla/r1', 't8/konductor-adaptive-v5q/r1', 't9/vanilla/r1', 'probe-e2e-explicit-yes/vanilla/r1']) mkRun(path.join(v5q, rel));
  for (const rel of ['t8/vanilla/r1', 't8/konductor-adaptive-v5q/r1', 'probe-e2e-explicit-yes/vanilla/r1']) fs.writeFileSync(path.join(v5q, `${rel}.done`), '');
  if (v5qDone) { fs.mkdirSync(path.join(S, 'followup', 'v5q', 'report'), { recursive: true }); fs.writeFileSync(path.join(S, 'followup', 'v5q', 'report', 'report.md'), 'r\n'); }
  fs.writeFileSync(path.join(t, 'bench.js'), FAKE_BENCH);
  const panelFile = path.join(t, 'panel.json');
  if (panel) writePanel(t, panelFile, { judges: PANEL });
  const env = { ...process.env, S, R: REPO, BENCH_JS: path.join(t, 'bench.js'), CALLS: path.join(t, 'calls'), REV, PACK_REV: REV, HOST_CHECK: '0', GIT_CHECK: '0', OWN_LOCK: path.join(t, 'lock'), PANEL_FILE: panelFile, POLL_S: '0', QWAIT_MAX: '1', REFS_REFUSED_FILE: path.join(t, 'REFUSED'), PACK_CREDITS: '600' };
  delete env.PACK_CAP;
  const snapshot = () => execFileSync('bash', ['-c', `cd "${path.join(S, 'followup')}" && find blind v5q -type f -exec sha256sum {} + | sort`]).toString();
  return { t, S, env, snapshot, out: path.join(S, 'followup', `pack-${REV}`) };
}

const run = (env, args = []) => spawnSync('bash', [SH, ...args], { env, encoding: 'utf8' });
const calls = (env) => (fs.existsSync(env.CALLS) ? fs.readFileSync(env.CALLS, 'utf8').trim().split('\n').filter(Boolean) : []);
const judged = (env) => calls(env).filter((l) => l.startsWith('judge ') && l.includes('plan=false'));

test('estimate: mean and dearest of the live past calls, worst at 1.5 times the dearest', () => {
  assert.deepEqual(estimateOf(callStats([{ kind: 'judge', usd: 0.01 }, { kind: 'judge', usd: 0.03 }, { kind: 'judge', usd: 0.5, cached: true }]), 10), { n: 2, mean: 0.02, max: 0.03, calls: 10, estimate: 0.2, worst: 0.45 });
  assert.throws(() => callStats([]), /no live judge call/);
});

const panelOf = (file) => [JSON.parse(fs.readFileSync(file, 'utf8')), { pack: REV, fileMtimeMs: fs.statSync(file).mtimeMs }];
const problems = (file) => panelProblems(...panelOf(file)).join('; ');
/** Rewrites the calibration file with `fn` and keeps its old time, as a hand edit would try to. */
const editCal = (fx, fn) => { const c = JSON.parse(fs.readFileSync(fx.cal, 'utf8')); fs.writeFileSync(fx.cal, JSON.stringify(fn(c))); ago(fx.cal, 120); };

test('panel check (F3): signed by the owner, three families, none Claude, each kappa 0.4 or more', () => {
  const t = mkScratch('panel-');
  const file = path.join(t, 'panel.json');
  writePanel(t, file);
  const [p, at] = panelOf(file);
  assert.deepEqual(panelProblems(p, at), []);
  assert.match(panelProblems({ ...p, signedBy: undefined }, at).join(), /signed by the owner/);
  assert.match(panelProblems({ ...p, calibration: undefined }, at).join(), /calibration/);
  assert.match(panelProblems({ ...p, judges: ['gpt-5.6-luna', 'claude-sonnet-5.5', 'glm-5'] }, at).join(), /Claude-family judge/);
  assert.match(panelProblems(p, { ...at, fileMtimeMs: 0 }).join(), /older than its calibration/);
  writePanel(t, file, { cells: 24 });
  assert.match(problems(file), /Fable's 235 rated cells \(has 24\)/);
  writePanel(t, file, { low: ['glm-5'] });
  assert.match(problems(file), /glm-5: kappa -1\.00 is under 0\.4/);
});

test('panel check (N3): panel.js re-scores the sheet from the records itself; typed or hand-made numbers are refused', () => {
  const t = mkScratch('panel-n3-');
  const file = path.join(t, 'panel.json');
  const fx = writePanel(t, file);
  const [p, at] = panelOf(file);
  assert.match(panelProblems({ ...p, kappa: { ...p.kappa, 'glm-5': 0.39 } }, at).join(), /glm-5: kappa 0\.39 does not match the re-scored 1\.00/);
  const low = writePanel(t, file, { low: ['glm-5'] });
  editCal(low, (c) => ({ ...c, judges: { ...c.judges, 'glm-5': { ...c.judges['glm-5'], kappa: 0.9 } } }));
  writePanelFile(file, low, { judges: CAL_PANEL, pack: REV, kappa: { 'glm-5': 0.9 } });
  assert.match(problems(file), /glm-5: kappa -1\.00 is under 0\.4/, 'the file\'s own kappa is never trusted');
  writePanel(t, file);
  editCal(fx, (c) => ({ ...c, pack: '7a4704facfda' }));
  assert.match(problems(file), /calibration is on pack 7a4704facfda, not e1daa0ab7c06/);
  writePanel(t, file);
  editCal(fx, (c) => ({ ...c, prefill: { from: 'fable' } }));
  assert.match(problems(file), /prefill/);
  writePanel(t, file);
  fs.writeFileSync(fx.cal, JSON.stringify({ pack: 'e1daa0ab7c06', cells: 30, rated: 30, prefill: null, judges: Object.fromEntries(CAL_PANEL.map((j) => [j, { n: 30, agreement: 0.9, kappa: 0.8 }])) }));
  ago(fx.cal, 120);
  assert.match(problems(file), /not a score\.js --save file/, 'a hand-typed summary is refused');
});

test('panel keep bar: a judge may pass at most 15 points more of the cells than the reference, whatever its kappa', () => {
  const t = mkScratch('panel-pass-');
  const file = path.join(t, 'panel.json');
  writePanel(t, file, { lenient: { 'glm-5': 40 } });
  assert.match(problems(file), /glm-5: passes 67% of the cells, 17 points above the reference's 50%; the keep bar is 15/);
  assert.doesNotMatch(problems(file), /kappa/, 'its kappa alone would keep it');
  writePanel(t, file, { lenient: { 'glm-5': 30 } });
  assert.deepEqual(panelProblems(...panelOf(file)), [], '13 points above passes');
});

test('panel calibration source (owner 2026-12-02): Fable\'s sheet-fable.json; a calibration on another sheet is refused', () => {
  const t = mkScratch('panel-src-');
  const file = path.join(t, 'panel.json');
  const fx = writePanel(t, file);
  assert.deepEqual(problems(file), '');
  editCal(fx, (c) => ({ ...c, sheetFile: 'sheet.json' }));
  assert.match(problems(file), /the calibration reads sheet\.json, not Fable's sheet-fable\.json/);
  const { CAL_SHEET, CAL_RATED } = require('../../ops/pack-rescore/panel.js');
  assert.deepEqual([CAL_SHEET, CAL_RATED], ['sheet-fable.json', 235]);
  assert.match(fs.readFileSync(require.resolve('../../ops/pack-rescore/panel.js'), 'utf8'), /THE REFERENCE IS A CLAUDE-FAMILY RATER/);
});

test('panel check (N4): the panel test result, then the calibration, then the panel; records only from the e1daa0ab7c06 copies', () => {
  const t = mkScratch('panel-n4-');
  const file = path.join(t, 'panel.json');
  const fx = writePanel(t, file);
  const [p, at] = panelOf(file);
  assert.match(panelProblems({ ...p, panelTest: undefined }, at).join(), /panelTest names no panel test result/);
  fs.utimesSync(fx.table, new Date(), new Date());
  assert.match(problems(file), /the calibration is older than its panel test result/);
  writePanel(t, file, { root: 'elsewhere' });
  assert.match(problems(file), /records from .*elsewhere\/runs, not under .*pack-e1daa0ab7c06\*\/runs/);
});

test('--plan of each step writes nothing; step A is v4 at USD 4, step B is v5q at USD 6; no cap flag, a step is required', () => {
  const { env, out, snapshot } = setup({ panel: false });
  const before = snapshot();
  const a = run(env, ['A', '--plan']);
  assert.equal(a.status, 0, a.stdout + a.stderr);
  assert.match(a.stdout, /step A: study v4, 3 runs; cap USD 4 \(fixed; no cap flag; step B has USD 6, USD 10 in all\)/);
  assert.match(a.stdout, /panel: NOT CHOSEN YET/);
  assert.match(a.stdout, /judge calls: 9 \(3 runs/);
  const b = run(env, ['B', '--plan']);
  assert.match(b.stdout, /step B: study v5q, 2 runs; cap USD 6/);
  assert.match(b.stdout, /study v5q: NOT OVER/);
  assert.ok(!fs.existsSync(out));
  assert.equal(snapshot(), before);
  assert.equal(run(env, ['A', '--cap', '5']).status, 64);
  assert.equal(run(env, ['--plan']).status, 64);
});

test('step A waits for the panel, stops on a bad panel or a refused read, then judges v4 only, reports and records the panel', () => {
  const w = setup({ panel: false });
  assert.match(run(w.env, ['A', '--foreground']).stdout, /still waiting after 1 checks \(no panel file yet/);
  const bad = setup({ panel: false });
  writePanel(bad.t, bad.env.PANEL_FILE, { signedBy: 'fable' });
  assert.match(run(bad.env, ['A', '--foreground']).stdout, /the panel file fails its check: .*signed by the owner/);
  const ref = setup();
  fs.writeFileSync(ref.env.REFS_REFUSED_FILE, 'x\n');
  assert.match(run(ref.env, ['A', '--foreground']).stdout, /refused reference read/);
  for (const x of [w, bad, ref]) assert.equal(judged(x.env).length, 0);
  const { env, out, snapshot } = setup();
  const before = snapshot();
  const r = run(env, ['A', '--foreground']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(judged(env).length, 3);
  assert.ok(judged(env).every((l) => l.includes(`judges=${PANEL.join(',')}`) && l.includes('/runs/v4/')));
  assert.match(judged(env)[0], /budget=3\.8/);
  assert.ok(fs.existsSync(path.join(out, 'report-v4', 'report.md')));
  assert.ok(fs.existsSync(path.join(out, 'panel-A.sha256')));
  assert.equal(run(env, ['A', '--foreground']).status, 0);
  assert.equal(judged(env).length, 3, 'a rerun makes no call');
  assert.equal(snapshot(), before);
});

test('step B needs step A\'s panel unchanged and the v5q report, judges v5q only (no probe, no unfinished run) within USD 6', () => {
  const x = setup({ v5qDone: true });
  assert.match(run(x.env, ['B', '--foreground']).stdout, /step A has not recorded its panel/);
  assert.equal(run(x.env, ['A', '--foreground']).status, 0);
  writePanel(x.t, x.env.PANEL_FILE, { judges: ['gpt-5.6-luna', 'qwen3-coder-next', 'glm-5'] });
  assert.match(run(x.env, ['B', '--foreground']).stdout, /the panel file changed since step A/);
  const y = setup();
  assert.equal(run(y.env, ['A', '--foreground']).status, 0);
  assert.match(run(y.env, ['B', '--foreground']).stdout, /still waiting after 1 checks \(study v5q is not over/);
  fs.mkdirSync(path.join(y.S, 'followup', 'v5q', 'report'), { recursive: true });
  fs.writeFileSync(path.join(y.S, 'followup', 'v5q', 'report', 'report.md'), 'r\n');
  const b = run(y.env, ['B', '--foreground']);
  assert.equal(b.status, 0, b.stdout + b.stderr);
  const v5q = judged(y.env).filter((l) => l.includes('/runs/v5q/'));
  assert.equal(v5q.length, 2);
  assert.match(v5q[0], /budget=5\.8/, 'step B has its own USD 6');
  assert.ok(fs.existsSync(path.join(y.out, 'report-v5q', 'report.md')));
});

const lines = (f) => fs.readFileSync(f, 'utf8').trim().split('\n');
const reports = (env) => calls(env).filter((l) => l.startsWith('report '));

test('F2/N2: a cap stop is a partial end: exit 3, unjudged-A.txt, the cap line, and no report of an unpaired task', () => {
  const { env, out } = setup();
  const r = run({ ...env, PACK_CAP: '0.65', FAKE_USD: '0.3' }, ['A', '--foreground']);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /partial: 1 of 3 judged, USD 0\.3 spent; cap reached; the unjudged runs stay unjudged unless the owner approves more USD/);
  assert.doesNotMatch(r.stdout, /rerun resumes|judge exit/);
  assert.deepEqual(lines(path.join(out, 'unjudged-A.txt')), ['v4/A/t1/konductor-adaptive/r1 unpaired', 'v4/A/t1/vanilla/r1', 'v4/A/t2/vanilla/r1']);
  assert.equal(reports(env).length, 0, 'task t1 has one arm judged: --baseline vanilla never compares it');
  assert.ok(!fs.existsSync(path.join(out, 'report-v4')) && !fs.existsSync(path.join(out, 'report-v4.PARTIAL')));
});

test('N2: the partial report holds only whole tasks, sits in report-v4.PARTIAL, marked in md, json, html and charts; a full end removes it', () => {
  const { env, out } = setup();
  const r = run({ ...env, PACK_CAP: '1', FAKE_USD: '0.3' }, ['A', '--foreground']);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /partial: 2 of 3 judged/);
  assert.deepEqual(lines(path.join(out, 'unjudged-A.txt')), ['v4/A/t2/vanilla/r1']);
  const rep = reports(env);
  assert.equal(rep.length, 1);
  assert.ok(rep[0].includes('/runs/v4/A/t1/vanilla/r1') && rep[0].includes('/runs/v4/A/t1/konductor-adaptive/r1') && !rep[0].includes('/t2/'), rep[0]);
  const P = path.join(out, 'report-v4.PARTIAL');
  assert.ok(!fs.existsSync(path.join(out, 'report-v4')), 'a partial end never writes report-v4/');
  assert.match(fs.readFileSync(path.join(P, 'report.md'), 'utf8'), /^> PARTIAL: 2 of 3 runs in this report/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(P, 'report.json'), 'utf8')).partial, { inReport: 2, total: 3, unjudged: path.join(out, 'unjudged-A.txt') });
  assert.match(fs.readFileSync(path.join(P, 'report.html'), 'utf8'), /<body><p [^>]*>PARTIAL: 2 of 3 runs/);
  assert.match(fs.readFileSync(path.join(P, 'charts', 'a.svg'), 'utf8'), /<svg [^>]*><text [^>]*>PARTIAL<\/text><title>PARTIAL: a<\/title>/);
  const full = run(env, ['A', '--foreground']);
  assert.equal(full.status, 0, full.stdout + full.stderr);
  assert.ok(fs.existsSync(path.join(out, 'report-v4', 'report.md')));
  assert.ok(!fs.existsSync(P) && !fs.existsSync(path.join(out, 'unjudged-A.txt')));
});

test('F2: the per-run reserve is the largest charge seen in one run, at least 0.20', () => {
  const { env } = setup();
  const r = run({ ...env, FAKE_USD: '0.3' }, ['A', '--foreground']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const b = judged(env).map((l) => l.match(/budget=([\d.]+)/)[1]);
  assert.deepEqual(b, ['3.8', '3.4', '3.1'], 'reserve 0.20 first, then 0.3 (the dearest run so far)');
});

test('F2: a bench budget exit is a partial end; any other bench failure stays a real error', () => {
  const p = setup();
  const r = run({ ...p.env, FAKE_FAIL_AT: '2', FAKE_FAIL: 'budget' }, ['A', '--foreground']);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /partial: 1 of 3 judged, USD [\d.]+ spent; cap reached; the unjudged runs stay unjudged unless the owner approves more USD/);
  assert.doesNotMatch(r.stdout, /rerun resumes/);
  const half = path.join(p.out, 'runs', 'v4', 'A', 't1', 'vanilla', 'r1');
  assert.ok(!fs.existsSync(path.join(half, 'judgments-quality.json')), 'score.js never reads the half-written file');
  assert.equal(fs.readFileSync(path.join(half, 'judgments-quality.partial.json'), 'utf8'), '{"half":true}');
  const e = setup();
  const x = run({ ...e.env, FAKE_FAIL_AT: '2', FAKE_FAIL: 'other' }, ['A', '--foreground']);
  assert.equal(x.status, 1, x.stdout + x.stderr);
  assert.match(x.stdout, /judge exit 1 on v4\/A\/t1\//);
  assert.doesNotMatch(x.stdout, /partial:/);
  assert.ok(!fs.existsSync(path.join(e.out, 'unjudged-A.txt')));
});

test('12-19: each judge runs on its own calibrated backend (bench judge --judge-backend panel, pinned kiro-cli), USD and credits each capped', () => {
  const { env } = setup();
  const r = run(env, ['A', '--foreground']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const j = judged(env);
  assert.equal(j.length, 3);
  assert.ok(j.every((l) => l.includes('backend=panel') && l.includes(`kiro=${KIRO_PIN}`) && l.includes('bad=false')), j.join('\n'));
  assert.deepEqual(j.map((l) => l.match(/credits=([\d.]+)/)[1]), ['540', '537', '534'], 'PACK_CREDITS 600, less a 60-credit hold, less 3 settled a run');
  assert.match(r.stdout, /cap USD 4 and 600 credits/);
});

test('12-19: the plan routes every judge and refuses one with no backend; a paid start needs the credit cap', () => {
  const { env } = setup();
  const p = run(env, ['A', '--plan']);
  assert.equal(p.status, 0, p.stdout + p.stderr);
  assert.match(p.stdout, /amazon-ergo \(ergo\): calibrated, kiro-cli, credits/);
  assert.match(p.stdout, /gpt-5\.6-luna \(gpt\): calibrated, opencode \(Bedrock\), usd/);
  assert.match(p.stdout, /check: every judge resolves on its backend: yes/);
  assert.match(p.stdout, /credit cap: 600 credits \(PACK_CREDITS\)/);
  const none = { ...env };
  delete none.PACK_CREDITS;
  assert.match(run(none, ['A', '--plan']).stdout, /credit cap: NOT APPROVED/);
  const r = run(none, ['A', '--foreground']);
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /no credit cap: the panel has kiro-cli judges .*PACK_CREDITS/);
  assert.equal(judged(none).length, 0);
  const odd = setup({ panel: false });
  writePanel(odd.t, odd.env.PANEL_FILE, { judges: ['gpt-5.6-luna', 'deepseek-3.2', 'grok-4.7'] });
  const q = run(odd.env, ['A', '--plan']);
  assert.notEqual(q.status, 0);
  assert.match(q.stdout, /deepseek-3\.2 has no backend in judge\/calibrated-panel\.json/);
  assert.match(run(odd.env, ['A', '--foreground']).stdout, /does not route: .*deepseek-3\.2/);
  assert.equal(judged(odd.env).length, 0);
});

test('12-19: a credit cap stop or a refused call (budget reached) is a partial end, never a judged run', () => {
  const c = setup();
  const r = run({ ...c.env, PACK_CREDITS: '125' }, ['A', '--foreground']);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stdout, /partial: 2 of 3 judged/);
  const f = setup();
  const x = run({ ...f.env, FAKE_REFUSE: '1' }, ['A', '--foreground']);
  assert.equal(x.status, 3, x.stdout + x.stderr);
  assert.match(x.stdout, /stopped on its budget on v4\/A\/t1\//);
  assert.match(x.stdout, /partial: 0 of 3 judged/);
});

test('N1: a test PACK_CAP can only lower a step cap; a lost started-at never gives a step a fresh cap', () => {
  const { env, out } = setup();
  const hi = run({ ...env, PACK_CAP: '50' }, ['A', '--foreground']);
  assert.equal(hi.status, 0, hi.stdout + hi.stderr);
  assert.match(judged(env)[0], /budget=3\.8/, 'PACK_CAP 50 stays at the USD 4 of step A');
  assert.match(run({ ...env, PACK_CAP: '50' }, ['B', '--plan']).stdout, /cap USD 6 /);
  assert.equal(run({ ...env, PACK_CAP: 'x' }, ['A', '--plan']).status, 2);
  fs.unlinkSync(path.join(out, 'started-at-A'));
  const again = run(env, ['A', '--foreground']);
  assert.notEqual(again.status, 0);
  assert.match(again.stdout, /started-at-A is missing but step A has judged/);
  const c = setup();
  fs.mkdirSync(c.out, { recursive: true });
  fs.writeFileSync(path.join(c.out, 'charges-A.txt'), '0.3\n');
  assert.match(run(c.env, ['A', '--foreground']).stdout, /started-at-A is missing but step A has judged/);
  assert.equal(judged(c.env).length, 0);
});

test('N1: a test OWN_LOCK runs only a stub bench: with the real bench.js a paid or foreground start is refused', () => {
  const { env } = setup();
  const real = { ...env };
  delete real.BENCH_JS;
  const r = run(real, ['A', '--foreground']);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /refusing: a test OWN_LOCK .* with the real bench\.js/);
  assert.equal(run(real, ['A']).status, 2);
});

test('a wrong pin and a held lock refuse at once; a test override without a test lock is refused (D-332)', () => {
  const b = setup();
  const pin = run({ ...b.env, PACK_REV: 'ffffffffffff' }, ['A', '--foreground']);
  assert.notEqual(pin.status, 0);
  assert.match(pin.stdout, /not the pinned ffffffffffff/);
  const c = setup();
  const held = spawnSync('bash', ['-c', `exec 9> "$OWN_LOCK"; flock 9; bash ${SH} A --foreground; exit $?`], { env: c.env, encoding: 'utf8' });
  assert.notEqual(held.status, 0);
  assert.match(held.stdout, /holds/);
  for (const x of [b, c]) assert.equal(judged(x.env).length, 0);
  for (const v of ['S', 'PANEL_FILE', 'PACK_CAP', 'REFS_REFUSED_FILE']) {
    const r = run({ PATH: process.env.PATH, HOME: process.env.HOME, [v]: '1' }, ['A', '--plan']);
    assert.equal(r.status, 2, v);
    assert.match(r.stderr, new RegExp(`refusing: ${v} is set`));
  }
});

test('the real detached start of step A (no override, no test lock) reaches the wait loop in its child', async () => {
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
  const r = spawnSync('bash', [path.join(ops, 'workspace', 'run-pack-rejudge.sh'), 'A'], { env: { PATH: process.env.PATH, HOME: process.env.HOME }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /step A started \(pid \d+\)/);
  const log = path.join(d, 'S', 'followup', `pack-${REV}-A.log`);
  let text = '';
  for (let i = 0; i < 200 && !/still waiting after 1 checks/.test(text); i++) {
    await new Promise((ok) => setTimeout(ok, 100));
    text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  }
  assert.doesNotMatch(text, /refusing:/);
  assert.match(text, /still waiting after 1 checks \(no panel file yet/);
});
