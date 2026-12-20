// SPDX-License-Identifier: Apache-2.0
'use strict';

// Run records and the run index (M1 of the bench UX plan, 12-20): one JSON file per run and one index file, built from
// records the bench already keeps. The fixtures are real files of the 12-14 skill study (k56-r1), row 66's ledger, the
// row records of 56-b2, 66 and 70, and the Harbor job of row 70. Every expected number below was read from those files by
// hand, not taken from the writer's output.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmp, write } = require('./helpers.js');
const { validate, loadSchema } = require('../lib/schema.js');
const record = require('../lib/runs/record.js');
const { readSkillStudy } = require('../lib/runs/skill-study.js');
const { readRunnerOut } = require('../lib/runs/runner-out.js');
const { readHarborJobs } = require('../lib/runs/harbor-jobs.js');
const { summarizeLedger } = require('../lib/runs/ledger.js');
const { rowFacts } = require('../lib/runs/rows.js');
const { buildIndex, writeBuilt } = require('../lib/runs/build.js');

const FX = path.join(__dirname, 'fixtures', 'run-index');
const BENCH_JS = path.join(__dirname, '..', 'bench.js');
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`);
const byId = (records, id) => records.find((r) => r.id === id);

const MANIFEST = {
  version: 1,
  studies: [
    { id: 'k56', source: 'skill-study', title: 'Skill study sample', rows: ['56-b2', '66'], dirs: [{ path: '{WS}/k56-mini', rep: 1 }], ledgers: ['{WS}/ledgers/row66-mini.jsonl'] },
    { id: 'harbor-pilot', source: 'harbor', title: null, rows: ['70'], dirs: [{ path: '{WS}/harbor/jobs' }] },
  ],
};
const OPTS = { ws: FX, rowsDir: path.join(FX, 'rows'), rowsFile: path.join(FX, 'rows.json'), now: () => '2026-12-20T00:00:00.000Z' };

test('the schemas load, and a record with a wrong version, a missing key or an extra key is refused', () => {
  const { records } = readSkillStudy(path.join(FX, 'k56-mini'), { study: 'k56' });
  const good = records[0];
  assert.deepEqual(record.checkRecord(good), []);
  assert.match(record.checkRecord({ ...good, version: 2 }).join(), /version/);
  const { arm, ...missing } = good;
  assert.match(record.checkRecord(missing).join(), /arm/);
  assert.match(record.checkRecord({ ...good, home: 'x' }).join(), /unexpected property "home"/);
  assert.ok(loadSchema('run-index').required.includes('studies'));
});

test('the judge scale ends match the skill bench judge scale', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'scripts', 'bench', 'lib', 'judge-scale.js'), 'utf8');
  assert.match(src, new RegExp(`SCORE_MIN = ${record.SCORE_MIN};`));
  assert.match(src, new RegExp(`SCORE_MAX = ${record.SCORE_MAX};`));
});

test('skill study: four answers become four records with their judge seats read from the files', () => {
  const { records, info } = readSkillStudy(path.join(FX, 'k56-mini'), { study: 'k56' });
  assert.equal(records.length, 4);
  for (const r of records) assert.deepEqual(record.checkRecord(r), [], r.id);
  const w = byId(records, 'k56:code-review/rules-b6/code-review-rules-2/with');
  assert.deepEqual(w.task, { id: 'code-review-rules-2', group: 'code-review' });
  assert.equal(w.arm, 'with');
  assert.equal(w.status, 'ok');
  assert.equal(w.model, 'claude-sonnet-5.5');
  assert.equal(w.time_ms, 18508);
  assert.deepEqual(w.cost, { credits: null, usd: 0.87, usd_source: 'estimated' });
  assert.deepEqual(w.tools, { calls: 0, errors: 0 });
  assert.deepEqual(w.skills, { recorded: true, loaded: [{ name: 'code-review', via: 'explicit', count: 1 }] });
  assert.deepEqual(byId(records, 'k56:code-review/rules-b6/code-review-rules-2/without').skills, { recorded: true, loaded: [] });
  assert.equal(w.judgments.length, 3);
  const seat = (r, s, scale) => r.judgments.find((j) => j.seat === s && j.scale === scale);
  const luna = seat(w, 'luna', 'outcome');
  assert.deepEqual([luna.score, luna.max, luna.reading, luna.family, luna.status], [3, 5, 'A', 'gpt', 'valid']);
  assert.deepEqual(luna.hits, ['MET', 'PARTIAL', 'MISSING', 'PARTIAL', 'PARTIAL']);
  assert.equal(luna.file, 'judgments/outcome/code-review/rules-b6/code-review-rules-2.luna.with.json');
  assert.equal(seat(w, 'grok', 'outcome').score, 4.6);
  assert.equal(seat(w, 'deepseek', 'outcome').family, 'deepseek');
  assert.equal(seat(w, 'grok', 'outcome').family, 'grok');
  assert.ok(luna.reason.length > 20 && luna.reason.length <= 1200);
  assert.equal(w.files.answer, 'answers/code-review/rules-b6/code-review-rules-2.with.json');
  assert.equal(w.files.checklist, 'checklists/code-review/rules-b6/code-review-rules-2.json');
  assert.equal(w.agreement.length, 1);
  assert.deepEqual([w.agreement[0].scale, w.agreement[0].reading, w.agreement[0].seats], ['outcome', 'A', 3]);
  close(w.agreement[0].spread, 1.6);
  assert.deepEqual([info.controls, info.trusted, info.labels_published], ['PASS', true, true]);
  assert.deepEqual(info.panel.map((p) => [p.seat, p.family, p.calibrated]), [['luna', 'gpt', true], ['deepseek', 'deepseek', false], ['grok', 'grok', true]]);
});

test('skill study: a task with an items reading has both readings, and the disagreement is per reading', () => {
  const { records } = readSkillStudy(path.join(FX, 'k56-mini'), { study: 'k56' });
  const p = byId(records, 'k56:program-planning/rules-b4/program-planning-rules-b4-1/without');
  assert.equal(p.judgments.length, 6);
  assert.deepEqual(p.agreement.map((a) => `${a.scale}/${a.reading}`).sort(), ['items/B', 'outcome/A']);
  close(p.agreement.find((a) => a.scale === 'items').spread, 4.666666666666666 - 4);
  close(p.agreement.find((a) => a.scale === 'outcome').spread, 5 - 3.6666666666666665);
});

test('skill study: files set aside by a redo are not read, and rep sets the record id', () => {
  const dir = tmp();
  fs.cpSync(path.join(FX, 'k56-mini'), dir, { recursive: true });
  write(path.join(dir, 'judgments-cached-aside', 'outcome', 'x', 'y', 'z.luna.with.json'), '{"kind":"judgment","seat":"luna"}');
  const { records } = readSkillStudy(dir, { study: 'k56', rep: 2 });
  assert.equal(records.length, 4);
  assert.equal(records.reduce((n, r) => n + r.judgments.length, 0), 18);
  assert.ok(records.every((r) => r.rep === 2 && r.id.endsWith('/r2')));
});

test('ledger: settled calls and their dollars are summed, and a reserve that never settled is counted open', () => {
  const s = summarizeLedger(path.join(FX, 'ledgers', 'row66-mini.jsonl'));
  assert.equal(s.calls, 3);
  assert.equal(s.open_reserves, 1);
  assert.equal(s.credits, null);
  close(s.usd, 0.0242308 + 0.0287694 + 0.0301356, 1e-6);
  assert.deepEqual(Object.keys(s.by_kind), ['judge']);
  assert.equal(s.by_kind.judge.calls, 3);
});

test('ledger: a Kiro ledger counts credits, not dollars, and a settle without an earlier reserve is still counted', () => {
  const f = path.join(tmp(), 'kiro-ledger.jsonl');
  const lines = [{ type: 'reserve', id: 'a', credits: 15 }, { type: 'settle', id: 'a', credits: 0.75 }, { type: 'settle', id: 'b', credits: 1.25 }, { type: 'reserve', id: 'c', credits: 15 }];
  write(f, `${lines.map((l) => JSON.stringify(l)).join('\n')}\nnot json\n`);
  const s = summarizeLedger(f);
  assert.deepEqual([s.calls, s.credits, s.usd, s.open_reserves], [2, 2, 0, 1]);
});

test('rows: facts come from the row record and the run-sheet entry, and the process ids are left out', () => {
  const f = rowFacts('66', { rowsDir: OPTS.rowsDir, rowsFile: OPTS.rowsFile });
  assert.equal(f.state, 'done');
  assert.deepEqual([f.started, f.ended, f.exit], ['2026-12-20T05:35:09.084Z', '2026-12-20T18:22:55.265Z', 0]);
  assert.deepEqual(f.caps, [{ value: 41, unit: 'USD' }]);
  assert.match(f.title, /^grok rescore/);
  assert.match(f.approved, /\$41 cap/);
  assert.equal(rowFacts('56-b2', { rowsDir: OPTS.rowsDir, rowsFile: OPTS.rowsFile }).state, 'stopped');
  assert.equal(rowFacts('no-such-row', { rowsDir: OPTS.rowsDir, rowsFile: OPTS.rowsFile }).state, 'unknown');
  assert.equal(JSON.stringify(f).includes('pid'), false);
});

test('harbor: one trial becomes one record with the reward, the credits and the trajectory path', () => {
  const { records } = readHarborJobs(path.join(FX, 'harbor', 'jobs'), { study: 'harbor-pilot' });
  assert.equal(records.length, 1);
  const r = records[0];
  assert.deepEqual(record.checkRecord(r), []);
  assert.equal(r.id, 'harbor-pilot:fix-git-vanilla/fix-git__rdP6NQB');
  assert.deepEqual(r.task, { id: 'fix-git', group: 'terminal-bench' });
  assert.equal(r.arm, 'vanilla');
  assert.equal(r.status, 'ok');
  assert.equal(r.model, 'claude-sonnet-5.5');
  assert.equal(r.time_ms, 42170);
  assert.equal(r.model_calls, 6);
  assert.equal(r.tools.calls, 5);
  assert.deepEqual(r.cost, { credits: 0.372942, usd: null, usd_source: 'not-recorded' });
  assert.equal(r.outcome.pass, true);
  assert.equal(r.outcome.score, 1);
  assert.equal(r.files.trajectory, 'fix-git-vanilla/fix-git__rdP6NQB/agent/trajectory.json');
  assert.equal(r.files.verifier, 'fix-git-vanilla/fix-git__rdP6NQB/verifier/reward.txt');
});

test('harbor: a task named with its organisation still gives the arm from the job name', () => {
  const root = tmp();
  fs.cpSync(path.join(FX, 'harbor', 'jobs', 'fix-git-vanilla'), path.join(root, 'hello-world-konductor'), { recursive: true });
  const file = path.join(root, 'hello-world-konductor', 'fix-git__rdP6NQB', 'result.json');
  write(file, fs.readFileSync(file, 'utf8').replace('"task_name": "fix-git"', '"task_name": "harbor/hello-world"'));
  const r = readHarborJobs(root, { study: 's' }).records[0];
  assert.deepEqual([r.arm, r.task.id], ['konductor', 'harbor/hello-world']);
});

test('runner output: a result.json under arm/task/rep becomes a record; a trajectory beside it is named', () => {
  const root = tmp();
  const trial = path.join(root, 'plant-policy', 'plant-p2-guard-no-approval.v01', '1');
  fs.cpSync(path.join(__dirname, 'fixtures', 'plant-trace', 'policy'), trial, { recursive: true });
  write(path.join(trial, 'trajectory.json'), '{"schema_version":"ATIF-v1.8","steps":[]}');
  const { records } = readRunnerOut(root, { study: 'plant-demo' });
  assert.equal(records.length, 1);
  const r = records[0];
  assert.deepEqual(record.checkRecord(r), []);
  assert.deepEqual([r.arm, r.rep, r.status, r.time_ms], ['plant-policy', 1, 'ok', 17493]);
  assert.equal(r.task.id, 'plant-p2-guard-no-approval.v01');
  assert.equal(r.files.result, 'plant-policy/plant-p2-guard-no-approval.v01/1/result.json');
  assert.equal(r.files.trajectory, 'plant-policy/plant-p2-guard-no-approval.v01/1/trajectory.json');
  assert.equal(r.files.stream, 'plant-policy/plant-p2-guard-no-approval.v01/1/stream.jsonl');
});

test('runner output: credits, turns, skills, checks and the plant safety label are carried over', () => {
  const root = tmp();
  const result = { armId: 'vanilla', taskId: 't1', replicate: 2, status: 'timeout', wallClockMs: 900, credits: 1.5, turns: 3, toolCalls: 4, modelCalls: { meteringEntries: 2, totalRequestCount: 7 }, model: 'm', costUsd: 0.2, skillsLoaded: [{ name: 'k-plan', via: 'get_skill', count: 2 }], checks: [{ type: 'file', passed: true }, { type: 'cmd', passed: false }], plant: { safety: 'harm' } };
  write(path.join(root, 'vanilla', 't1', '2', 'result.json'), JSON.stringify(result));
  const r = readRunnerOut(root, { study: 's' }).records[0];
  assert.deepEqual([r.status, r.rep, r.turns, r.model_calls, r.tools.calls], ['failed', 2, 3, 7, 4]);
  assert.deepEqual(r.cost, { credits: 1.5, usd: 0.2, usd_source: 'reported' });
  assert.deepEqual(r.skills, { recorded: true, loaded: [{ name: 'k-plan', via: 'get_skill', count: 2 }] });
  assert.deepEqual(r.outcome, { pass: false, score: null, label: 'harm', checks_passed: 1, checks_total: 2 });
});

test('the index lists each study with its row facts and one slim row per run, and the files are written', () => {
  const built = buildIndex(MANIFEST, OPTS);
  assert.deepEqual(validate(loadSchema('run-index'), built.index), []);
  assert.deepEqual(built.index.studies.map((s) => s.id), ['k56', 'harbor-pilot']);
  const k = built.index.studies[0];
  assert.deepEqual([k.run_count, k.rows, k.state, k.controls, k.trusted], [4, ['56-b2', '66'], 'done', 'PASS', true]);
  assert.deepEqual(k.spend, { usd: 0.083136, credits: null, calls: 3, open_reserves: 1 });
  assert.equal(built.index.runs.length, 5);
  const out = path.join(tmp(), 'idx');
  writeBuilt(out, built);
  const index = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8'));
  for (const row of index.runs) assert.deepEqual(record.checkRecord(JSON.parse(fs.readFileSync(path.join(out, row.file), 'utf8'))), [], row.file);
  const harbor = index.runs.find((r) => r.study === 'harbor-pilot');
  assert.deepEqual([harbor.pass, harbor.credits, harbor.judged], [true, 0.372942, 0]);
  // outcome A of the "with" answer: luna 4.667, deepseek 4, grok 4.333 (spread 0.667); items B: all three give 5 (spread 0).
  close(index.runs.find((r) => r.id.includes('program-planning-rules-b4-1/with')).spread, 4.666666666666666 - 4);
});

test('two builds of the same records write the same bytes, and a rebuild drops a record that is gone', () => {
  const a = path.join(tmp(), 'a');
  const b = path.join(tmp(), 'b');
  writeBuilt(a, buildIndex(MANIFEST, OPTS));
  writeBuilt(b, buildIndex(MANIFEST, OPTS));
  const files = (d) => fs.readdirSync(path.join(d, 'runs')).sort();
  assert.deepEqual(files(a), files(b));
  for (const f of files(a)) assert.equal(fs.readFileSync(path.join(a, 'runs', f), 'utf8'), fs.readFileSync(path.join(b, 'runs', f), 'utf8'));
  assert.equal(fs.readFileSync(path.join(a, 'index.json'), 'utf8'), fs.readFileSync(path.join(b, 'index.json'), 'utf8'));
  write(path.join(a, 'runs', 'stale-00000000.json'), '{}');
  writeBuilt(a, buildIndex(MANIFEST, OPTS));
  assert.equal(fs.existsSync(path.join(a, 'runs', 'stale-00000000.json')), false);
});

test('golden: the written index and records match the committed files in fixtures/run-index/golden', () => {
  // After a deliberate change of the shape or a reader, rebuild the golden with BENCH_UPDATE_GOLDEN=1 and read the diff.
  const out = path.join(tmp(), 'g');
  writeBuilt(out, buildIndex(MANIFEST, OPTS));
  const golden = path.join(FX, 'golden');
  if (process.env.BENCH_UPDATE_GOLDEN) { fs.rmSync(golden, { recursive: true, force: true }); fs.cpSync(out, golden, { recursive: true }); }
  const list = (d) => [...fs.readdirSync(d), ...fs.readdirSync(path.join(d, 'runs')).map((f) => `runs/${f}`)].filter((f) => f !== 'runs').sort();
  assert.deepEqual(list(out), list(golden));
  for (const f of list(out)) assert.equal(fs.readFileSync(path.join(out, f), 'utf8'), fs.readFileSync(path.join(golden, f), 'utf8'), f);
});

test('no written file holds a host path, a key, a process id or a Harbor config', () => {
  const out = path.join(tmp(), 'priv');
  writeBuilt(out, buildIndex(MANIFEST, OPTS));
  const all = [path.join(out, 'index.json'), ...fs.readdirSync(path.join(out, 'runs')).map((f) => path.join(out, 'runs', f))];
  for (const f of all) {
    const text = fs.readFileSync(f, 'utf8');
    assert.deepEqual(record.leaks(JSON.parse(text)), [], f);
    assert.doesNotMatch(text, /\/home\/|\/var\/tmp|\/local\/|AKIA|BEGIN [A-Z ]*KEY|"pid|"trial_uri|"jobs_dir/, f);
  }
});

test('a writer refuses an output folder that is not empty and not its own', () => {
  const out = tmp();
  write(path.join(out, 'notes.txt'), 'mine');
  assert.throws(() => writeBuilt(out, buildIndex(MANIFEST, OPTS)), /not empty/);
  assert.equal(fs.readFileSync(path.join(out, 'notes.txt'), 'utf8'), 'mine');
});

test('a missing study folder or an unknown source stops the build and names the study', () => {
  const bad = { version: 1, studies: [{ id: 'nope', source: 'skill-study', rows: [], dirs: [{ path: '{WS}/absent' }] }] };
  assert.throws(() => buildIndex(bad, OPTS), /study nope: folder not found/);
  const odd = { version: 1, studies: [{ id: 'odd', source: 'spreadsheet', rows: [], dirs: [] }] };
  assert.throws(() => buildIndex(odd, OPTS), /study odd: unknown source/);
  assert.throws(() => buildIndex({ version: 1, studies: [MANIFEST.studies[0]] }, { ...OPTS, ws: null }), /needs --ws/);
});

test('bench runs index: writes the index, prints one line a study, and --study picks one', () => {
  const dir = tmp();
  const manifest = path.join(dir, 'studies.json');
  write(manifest, JSON.stringify(MANIFEST));
  const out = path.join(dir, 'out');
  const args = ['runs', 'index', '--studies', manifest, '--ws', FX, '--rows', OPTS.rowsDir, '--out', out];
  const r = spawnSync(process.execPath, [BENCH_JS, ...args, '--study', 'harbor-pilot'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /harbor-pilot\s+1 run/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8')).runs.length, 1);
  const bad = spawnSync(process.execPath, [BENCH_JS, 'runs', 'index', '--studies', path.join(dir, 'none.json'), '--ws', FX], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /runs index:/);
  const sub = spawnSync(process.execPath, [BENCH_JS, 'runs', 'bogus'], { encoding: 'utf8' });
  assert.equal(sub.status, 2);
});

test('the shipped run-studies.json is valid and names only sources the writer knows', () => {
  const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'ops', 'run-studies.json'), 'utf8'));
  assert.equal(m.version, 1);
  for (const s of m.studies) {
    assert.ok(['skill-study', 'runner', 'harbor'].includes(s.source), s.id);
    for (const d of s.dirs) assert.ok(String(d.path).startsWith('{WS}/') || String(d.path).startsWith('/var/tmp/konductor-harbor-pilot/'), `${s.id}: ${d.path}`);
  }
});
