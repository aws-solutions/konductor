// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench rows` and `bench run-row ID`: the owner's one entry point to the paid run-sheet rows (ops/rows.json). Stubs only: no
// script of the registry runs, no model is called. Each case builds its own registry, workspace and fake process list.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { loadRows, loadRegistry } = require('../lib/rows/registry.js');
const { listProcs, rowStates, lockHolder, procStart, ppidOf } = require('../lib/rows/state.js');
const { buildCommands } = require('../lib/rows/command.js');
const { cmdRows, cmdRunRow, renderRows } = require('../lib/rows/cmd.js');

const BENCH_JS = path.join(__dirname, '..', 'bench.js');
const REAL_ROWS = path.join(__dirname, '..', '..', 'ops', 'rows.json');

const row = (id, extra = {}) => ({
  id, title: `row ${id}`, checkout: 'co', script: 'bench/ops/workspace/run-x.sh', args: ['go', '{caps}'], planArgs: ['--plan'],
  caps: [{ via: 'arg', flag: '--cap', value: 30, unit: 'credits' }], approved: 'owner test', ...extra,
});

/** A workspace folder with a registry holding `rows`; returns the paths and the call recorder of a fake spawn. */
function setUp(rows) {
  const ws = fs.realpathSync(mkScratch('rows-'));
  fs.mkdirSync(path.join(ws, 'worktrees', 'co', 'bench', 'ops', 'workspace'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'worktrees', 'co', 'bench', 'ops', 'workspace', 'run-x.sh'), 'echo stub\n');
  const rowsFile = path.join(ws, 'rows.json');
  fs.writeFileSync(rowsFile, JSON.stringify({ rows }));
  const calls = [];
  const lines = [];
  const deps = {
    ws, rowsFile, procs: () => [], spawn: (cmd, args, o) => { calls.push({ cmd, args, env: o.env }); return { status: 0 }; },
    out: (l) => lines.push(l), err: (l) => lines.push(l),
  };
  return { ws, rowsFile, calls, lines, deps };
}

const record = (ws, id) => JSON.parse(fs.readFileSync(path.join(ws, 'reports', 'rows', `${id}.json`), 'utf8'));
const writeRecord = (ws, id, rec) => {
  fs.mkdirSync(path.join(ws, 'reports', 'rows'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'reports', 'rows', `${id}.json`), JSON.stringify(rec));
};

test('the real registry loads, holds every open owner row, and a cap counts as approved only where the note names the owner', () => {
  const rows = loadRows(REAL_ROWS);
  const ids = rows.map((r) => r.id);
  for (const want of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '10b', '11', '12', '13', '15', '14a', '14c', '16', '17a', '17d', '18', '19b', '20b', '21a', '21b', '22', '23', '25', '31', '32', '33', '35', '36', '37', '39', '40', '43', '44', '45b', '46b', '47b', '48', '50']) {
    assert.ok(ids.includes(want), `row ${want} is missing`);
  }
  for (const r of rows) {
    assert.ok(r.approved === null || /^(owner|mate notes) \d\d-\d\d/.test(r.approved), `row ${r.id}: approved is null or starts "owner MM-DD" or "mate notes MM-DD"`);
    if (r.blocked || r.superseded || r.done && !r.script) continue;
    assert.ok(r.script && r.checkout !== undefined, `row ${r.id} has no script`);
    if (!r.pinned) assert.ok(fs.existsSync(path.join(__dirname, '..', '..', '..', r.script)), `row ${r.id}: ${r.script} is not in this repository`);
  }
});

test('row 56-b2f is row 56-b2 with only its config changed, and that config changes only the grok width and timeout', () => {
  const rows = loadRows(REAL_ROWS);
  const b2 = rows.find((x) => x.id === '56-b2');
  const fast = rows.find((x) => x.id === '56-b2f');
  const OLD = 'worktrees/r56-bench/bench/ops/row56/config-56-b2.json';
  const NEW = 'worktrees/rows/bench/ops/row56/config-56-b2f.json';
  assert.ok(b2.each.every((e) => e.at(-1) === OLD), 'the default row 56-b2 keeps its own config');
  assert.deepEqual(fast.each, b2.each.map((e) => [...e.slice(0, -1), NEW]));
  for (const k of ['checkout', 'script', 'env', 'args', 'planArgs', 'caps', 'needs', 'continueOnExit', 'pinSkills']) assert.deepEqual(fast[k], b2[k], k);
  const read = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'ops', 'row56', f), 'utf8'));
  const a = read('config-56-b2.json');
  const b = read('config-56-b2f.json');
  assert.deepEqual([a.judge_concurrency_by_seat, a.judge_timeout_ms_by_seat], [{ grok: 2 }, { grok: 720000 }]);
  assert.deepEqual([b.judge_concurrency_by_seat, b.judge_timeout_ms_by_seat], [{ grok: 4 }, { grok: 900000 }]);
  assert.deepEqual({ ...b, judge_concurrency_by_seat: a.judge_concurrency_by_seat, judge_timeout_ms_by_seat: a.judge_timeout_ms_by_seat }, a);
});

// 12-18: 56-b2 stopped on exit 4 and its work finished as row 56-b2f (exit 0), so rows that need 56-b2 waited for it.
test('a row whose variant (variantOf) ended exit 0 is done via that row, and a row that needs it may start', () => {
  const s = setUp([row('a'), row('a-fast', { variantOf: 'a' }), row('b', { needs: ['a'] })]);
  writeRecord(s.ws, 'a', { started: 'x', ended: 'y', exit: 4 });
  let st = rowStates(loadRows(s.rowsFile), { ws: s.ws, procs: [] });
  assert.equal(st.get('a').state, 'stopped');
  assert.equal(st.get('b').state, 'waiting');
  writeRecord(s.ws, 'a-fast', { started: 'x', ended: 'y', exit: 0 });
  st = rowStates(loadRows(s.rowsFile), { ws: s.ws, procs: [] });
  assert.deepEqual(st.get('a'), { state: 'done', why: 'via row a-fast' });
  assert.equal(st.get('b').state, 'ready');
  writeRecord(s.ws, 'a-fast', { started: 'x', ended: 'y', exit: 3 });
  assert.equal(rowStates(loadRows(s.rowsFile), { ws: s.ws, procs: [] }).get('b').state, 'waiting', 'a variant that did not end 0 meets nothing');
  assert.equal(loadRows(REAL_ROWS).find((x) => x.id === '56-b2f').variantOf, '56-b2');
});

test('rows 71 and 71b (D-475) carry the owner\'s 12-18 approval: part 1, then parts 2 to 4 at running ledger caps up to 2,750; 45b is superseded; the queue order', () => {
  const rows = loadRows(REAL_ROWS);
  const by = (id) => rows.find((x) => x.id === id);
  const r = by('71');
  const b = by('71b');
  const text = "'approved. anything that helps with konductor's benchmarking and improvement.'";
  for (const x of [r, b]) {
    assert.ok(x.approved.startsWith(`owner 12-18 about 18:05 UTC: ${text}`), x.id);
    assert.equal(x.checkout, 'r71-review');
  }
  // 12-18 21:57: task-decomposition's batch b passed on its redo; adversarial-design-review's batch b kept 2 tasks, so the
  // rerun asks that one batch again (a passed batch never is), and every other saved reply is read back.
  assert.deepEqual(r.args, ['--set', 'd475-1', '--vote', '--redo-batch', 'adversarial-design-review:b', '{caps}']);
  assert.deepEqual(r.planArgs, ['--set', 'd475-1', '--vote', '--redo-batch', 'adversarial-design-review:b', '--dry-run']);
  assert.deepEqual(r.caps, [{ via: 'arg', flag: '--cap-credits', value: 250, unit: 'credits' }]);
  assert.deepEqual(b.needs, ['71']);
  // 12-20 05:09: the 04:42 redo wrote smithy-modeling and test-coverage-analysis. Part 2's program-decision-docs kept a
  // saved replacement of 8 tasks with 4 checks each, which a rerun would read back and fail again, so its batch b is asked
  // again; unreadable replies are asked again by default.
  const redo = ['--redo-batch', 'program-decision-docs:b'];
  assert.deepEqual(b.each, [2, 3, 4].map((p, i) => ['--set', `d475-${p}`, '--vote', ...(p === 2 ? redo : []), '--cap-credits', String([2350, 2700, 2750][i])]));
  assert.deepEqual(b.caps, [{ via: 'fixed', value: 2750, unit: 'credits' }]);
  assert.match(by('45b').superseded, /rows 71 and 71b/);
  // 12-22 (owner ruling): 20b and 47b would redo baselines D-475 already re-authored and the owner signed (f32347a21).
  for (const id of ['20b', '47b']) {
    assert.match(by(id).superseded, /71b/, id);
    assert.match(by(id).superseded, /f32347a21/, id);
    assert.ok(by(id).script, `${id} keeps its start line, so the record stays readable`);
  }
  assert.deepEqual(by('56-b3').needs, ['66', '71b']);
  // 12-21: row 72a (approved 20:26) runs after 56-b3.
  assert.deepEqual(loadRegistry(REAL_ROWS).order, ['70', '71', '71b', '66', '67', '56-b3', '72a']);
  assert.match(r.note, /D-475/);
  const s = setUp([row('71', { approved: null })]);
  assert.equal(cmdRunRow({ _: ['71'] }, s.deps), 1);
  assert.match(s.lines.join('\n'), /cap not approved/);
  assert.deepEqual(s.calls, [], 'nothing starts');
});

test('rows 46b and 46c read done from the frozen sign-offs, not stopped and resumable (owner 12-17: checkouts removed)', () => {
  const rows = loadRows(REAL_ROWS);
  const signoffs = fs.readFileSync(path.join(__dirname, '..', '..', 'cap', 'baseline-signoffs.json'), 'utf8');
  for (const [id, sha] of [['46b', '98a35e7edb7a'], ['46c', '296774dd730b']]) {
    const r = rows.find((x) => x.id === id);
    assert.deepEqual(r.done, { file: '{WS}/worktrees/rows/bench/cap/baseline-signoffs.json', contains: sha }, id);
    assert.ok(signoffs.includes(sha), `${id}: the sign-off ${sha} is in bench/cap/baseline-signoffs.json`);
  }
  // A stopped record (exit 2) with the sign-off present reads done, in the owner's workspace layout.
  const s = setUp([row('46c', { done: { file: '{WS}/worktrees/rows/bench/cap/baseline-signoffs.json', contains: '296774dd730b' } })]);
  writeRecord(s.ws, '46c', { started: '2026-12-16T19:00:00Z', ended: '2026-12-16T20:00:00Z', exit: 2, pid: 1, pidStart: 1 });
  fs.mkdirSync(path.join(s.ws, 'worktrees', 'rows', 'bench', 'cap'), { recursive: true });
  fs.writeFileSync(path.join(s.ws, 'worktrees', 'rows', 'bench', 'cap', 'baseline-signoffs.json'), signoffs);
  assert.equal(cmdRows({ json: true }, s.deps), 0);
  assert.equal(JSON.parse(s.lines.join('\n')).find((x) => x.id === '46c').state, 'done');
});

test('row 54c runs both controls for row 54 on its setup and panel, in its own run folder, inside its USD cap (12-11)', () => {
  const rows = loadRows(REAL_ROWS);
  const r = rows.find((x) => x.id === '54c');
  const r54 = rows.find((x) => x.id === '54');
  assert.ok(r, 'row 54c is missing');
  assert.deepEqual(r.needs, ['54']);
  assert.equal(r.checkout, r54.checkout);
  assert.deepEqual(r.caps, [{ via: 'fixed', value: 290, unit: 'USD' }]);
  const arg = (e, flag) => e[e.indexOf(flag) + 1];
  const ladder = 'fixture-d0,fixture-d1,fixture-d2,fixture-d4';
  assert.deepEqual(r.each.map((e) => [e[0], e[0] === 'judge' ? arg(e, '--scale') : null, arg(e, '--skills')]), [
    ['pairs', null, 'convention-control'], ['checklists', null, 'convention-control'],
    ['judge', 'outcome', 'convention-control'], ['judge', 'items', 'convention-control'],
    ['checklists', null, ladder], ['judge', 'outcome', ladder],
  ]);
  for (const e of r.each) {
    assert.equal(arg(e, '--run'), 'ctl-r54', 'own run folder: row 54 data is not touched');
    assert.equal(arg(e, '--config'), 'worktrees/r54-bench/bench/ops/row54/config-main.json', 'same Claude Code setup and panel as row 54');
    if (arg(e, '--skills') === ladder) assert.equal(arg(e, '--ladder'), 'worktrees/r54-bench/scripts/bench/controls/dose-ladder-v1.json', '{each} is not expanded, so the path is from the workspace like --config');
  }
});

test('rows 56a and 56-b1..b4 cover each skill once, run in order on the pinned main text after #644-#646, on row 55 setup (12-12, option C)', () => {
  const rows = loadRows(REAL_ROWS);
  const ids = ['56a', '56-b1', '56-b2', '56-b3', '56-b4'];
  const r = Object.fromEntries(ids.map((id) => [id, rows.find((x) => x.id === id)]));
  ids.forEach((id) => assert.ok(r[id], `row ${id} is missing`));
  const arg = (e, flag) => e[e.indexOf(flag) + 1];
  const skillsOf = (x) => [...new Set(x.each.filter((e) => e[0] === 'pairs').flatMap((e) => arg(e, '--skills').split(',')))].filter((s) => s !== 'convention-control');
  const seen = new Map();
  for (const id of ids) {
    const x = r[id];
    // The precedence clause (mate/pr-skill-precedence 72157f520, k-core-rules.md) changes every skill's behaviour, so the
    // C rows also wait for it; its PR is not open yet and its commit subjects changed, so it is named by its own text.
    // 12-14 (owner): #645 and #646 wait for another engineer's review, so a batch whose skills those PRs do not touch
    // (56a, 56-b1) runs on today's main, pinned by its sha; 56-b2 (frontend-development) and 56-b3 (sprint-planning,
    // task-decomposition) keep waiting for the merges and the clause. 12-14 evening: #644-#646 merged, so 56-b2 and 56-b3
    // are pinned to that main (067bddbae) by its sha and still wait for the clause; 56-b4 still follows origin/main.
    // 12-16: the clause merged as #688 (477fa68cf), so 56-b2 and 56-b3 are pinned to that main and the clause is a merged PR.
    const waits = { checkout: 'r56-skills', ref: 'origin/main', prs: [644, 645, 646, 688] };
    const merged = { ...waits, ref: '477fa68cf3186160c5142a46c1f8c69bfa77a4f5' };
    const today = { checkout: 'r56-skills', ref: '715c8f2d820585523534d5839d36cd46e3194183', prs: [] };
    const pins = { '56a': today, '56-b1': today, '56-b2': merged, '56-b3': merged, '56-b4': waits };
    assert.deepEqual(x.pinSkills, pins[id], `${id}: with-skill text from main`);
    // 12-21: 56-b3 runs from its own checkout at the head with the d475 sign-off; r56-bench (5f25c05f5) holds the old store.
    // 56-b4 too: its 23 baselines (signed 12-16/17) are not in r56-bench's store at all.
    const co = ['56-b3', '56-b4'].includes(id) ? 'r56b3-bench' : 'r56-bench';
    assert.equal(x.checkout, co);
    for (const e of x.each) {
      assert.match(arg(e, '--run'), /^k56-r[12]$/, `${id}: one run folder per rep, so every batch is read with the controls of 56a`);
      assert.equal(arg(e, '--config'), `worktrees/${co}/bench/ops/row56/config-${id}.json`, 'one config a row: the same setup, with the caps added up to this row (the ledgers are shared)');
    }
    const skills = skillsOf(x);
    assert.ok(skills.length >= 3 && skills.length <= 23, `${id}: ${skills.length} skills`);
    for (const s of skills) { assert.ok(!seen.has(s), `${s} is in ${seen.get(s)} and ${id}`); seen.set(s, id); }
  }
  assert.equal(seen.size, 79, 'all 79 konductor skills');
  for (const s of ['task-decomposition', 'sprint-planning', 'frontend-development', 'e2e-test-strategy']) assert.notEqual(seen.get(s), '56a', `${s} was covered by rows 54/55`);
  assert.ok(r['56a'].each.some((e) => arg(e, '--skills') === 'convention-control') && r['56a'].each.some((e) => arg(e, '--ladder')), '56a runs both controls');
  // 12-16: row 66 (grok rescore of k56-r1 and k56-r2) runs between 56-b2 and 56-b3.
  // 12-18: 56-b3 also waits for row 71b, which re-authors its 17 Claude-written baselines (D-475).
  assert.deepEqual([r['56a'].needs, r['56-b1'].needs, r['56-b2'].needs, r['56-b3'].needs], [['55'], ['56a'], ['56-b1'], ['66', '71b']]);
  // 12-21: 56-b4's 23 baselines are written and signed (row 46b group-e, 12-16/17), so it is no longer blocked on them; the
  // baseline gate still checks them in its checkout, which must hold every one, and it waits for the owner's approval.
  assert.equal(r['56-b4'].blocked, undefined);
  assert.ok(r['56-b4'].needsBaselines, '56-b4 is behind the baseline gate');
  const b4Root = path.join(__dirname, '..', '..', '..');
  for (const s of skillsOf(r['56-b4'])) assert.ok(fs.existsSync(path.join(b4Root, 'bench', 'baselines', s, 'rules.json')), `${s}: a baseline in this head`);
  // 12-15 about 21:30: the owner raised the shared USD cap through 56-b1 from 85 to 90 (rep 2's plan projected $85.74).
  // 12-16 about 01:50: 90 -> 97 (rep 2's plan projected $93.13 at p90; end p90 $96.43).
  assert.equal(r['56-b1'].caps[1].value, 72);
  assert.match(r['56-b1'].approved, /owner 12-15: USD cap 85 -> 90/);
  assert.match(r['56-b1'].approved, /owner 12-16: USD cap 90 -> 97/);
  assert.match(r['56-b1'].note, /rep 1 spent \$33\.03.*expected end \$66\.80, p90 \$96\.43/);
  // 12-25 20:58 UTC: the owner raised 56-b3's USD cap 70 -> 80 for its resume (435 grok items judgments left after
  // the 12-23 10:17 stop; measured p90 takes its share to about $78).
  assert.deepEqual(r['56-b3'].caps, [{ via: 'fixed', value: 1470, unit: 'credits' }, { via: 'fixed', value: 80, unit: 'USD' }]);
  assert.match(r['56-b3'].approved, /owner 12-25 20:58 UTC: 'Raise 56-b3 to \$80 and run it' \(56-b3 USD cap 70 -> 80\)/);
  // 12-16 (owner): a partial judge stop (exit 3, a judgment that failed every try) does not end the row, as on row 57;
  // the next pass tries it again and the row ends with 3, so the gap still shows. No other exit is let through.
  for (const id of ids) assert.deepEqual(r[id].continueOnExit, [3], `${id}: goes on past a partial judge job only`);
  let credits = 0;
  let dollars = 0;
  for (const id of ids) {
    assert.deepEqual(r[id].caps.map((c) => c.unit), ['credits', 'USD']);
    if (id === '56-b4') assert.equal(r[id].approved, null, '56-b4 waits for the owner');
    else assert.match(r[id].approved, /^owner 12-14 about 15:00 UTC: 'approved and lets start each one'/, `${id}: approved by the owner`);
    credits += r[id].caps[0].value;
    // Row 66 (12-16) may book up to its whole USD 41 into this ledger between 56-b2 and 56-b3.
    dollars += r[id].caps[1].value + (id === '56-b3' ? 41 : 0);
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'ops', 'row56', `config-${id}.json`), 'utf8'));
    assert.deepEqual([cfg.kiro_cap_credits, cfg.total_cap_usd], [credits, dollars], `${id}: the config caps are the row caps added up to this row`);
    assert.deepEqual([cfg.subject_backend, cfg.models.subject, cfg.skills_root], ['kiro', 'claude-sonnet-5.5', '../r56-skills']);
    assert.deepEqual(Object.keys(cfg.models.judges).sort(), ['deepseek', 'grok', 'luna']);
    assert.deepEqual(cfg.context_files, ['k-core-rules.md'], `${id}: the core rules (with the clause, once merged) reach both arms`);
  }
});

test('row 57 tests Fable\'s fixes: held-out tasks with four arms, the precedence clause through context_files, reading B on stored answers (12-12)', () => {
  const r = loadRows(REAL_ROWS).find((x) => x.id === '57');
  assert.ok(r, 'row 57 is missing');
  assert.match(r.approved, /^owner 12-12 /, 'the caps (520 credits, USD 40) are approved by the owner on 12-12');
  assert.deepEqual(r.caps.map((c) => [c.value, c.unit]), [[520, 'credits'], [40, 'USD']]);
  // 12-13: one reading-B judgment fails every try (DeepSeek, 4 labels for 5 items), so a partial judge job must not stop
  // the jobs after it; the failed judgment stays pending and the readout drops that task in every arm.
  assert.deepEqual(r.continueOnExit, [3]);
  const arg = (e, flag) => e[e.indexOf(flag) + 1];
  const cfg = (e) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'ops', 'row57', path.basename(arg(e, '--config'))), 'utf8'));
  const runs = new Set(r.each.map((e) => arg(e, '--run')));
  for (const n of [1, 2]) for (const run of ['k57-main', 'k57-sp-v1', 'k57-td-v1', 'k57-sp-v2', 'k57-td-v2', 'k57-pc', 'k57-pcc', 'main', 'fix-sp', 'fix-td', 'k-main', 'k-fix-sp', 'k-fix-td'])
    assert.ok(runs.has(`${run}-r${n}`), `${run}-r${n} is run`);
  for (const e of r.each) {
    const c = cfg(e);
    const run = arg(e, '--run');
    if (run.startsWith('k57-')) {
      assert.equal(arg(e, '--root'), 'worktrees/r57-bench');
      assert.deepEqual([c.baselines_root, c.subject_backend, c.read_b_stale_rules], ['bench/heldout/r57', 'kiro', false], `${run}: held-out tasks on the Kiro rig`);
      assert.equal(e[0] === 'judge' ? arg(e, '--scale') : 'outcome', 'outcome');
    } else {
      assert.deepEqual([e[0], arg(e, '--scale'), c.read_b_stale_rules, c.baselines_root], ['judge', 'items', true, null], `${run}: reading B only, on the stored answers`);
      assert.ok(['worktrees/r54-bench', 'worktrees/r55-bench'].includes(arg(e, '--root')));
    }
    if (/^k57-pcc?-/.test(run)) assert.deepEqual(c.context_files, ['k-core-rules.md'], `${run}: the core rules reach both arms`);
    else assert.equal(c.context_files, null);
    assert.deepEqual(Object.keys(c.models.judges).sort(), ['deepseek', 'grok', 'luna']);
  }
  const roots = Object.fromEntries(['k57-main-r1', 'k57-sp-v1-r1', 'k57-td-v2-r1', 'k57-pc-r1', 'k57-pcc-r1'].map((run) => [run, cfg(r.each.find((e) => arg(e, '--run') === run)).skills_root]));
  // 12-12: fixed v2 and the clause moved to Fable's fit-to-cap commits (ede8f4b95, 1f2af6e96, 72157f520), in new worktrees.
  assert.deepEqual(roots, { 'k57-main-r1': '../r54-text-main', 'k57-sp-v1-r1': '../r57-sp-v1', 'k57-td-v2-r1': '../r57-td-v2b', 'k57-pc-r1': '../r54-text-main', 'k57-pcc-r1': '../r57-prec2' });
  assert.equal(cfg(r.each.find((e) => arg(e, '--run') === 'k57-sp-v2-r2')).skills_root, '../r57-sp-v2b');
});

/** A stub git for pinSkills rows: `subjects` is the log of the ref; calls are recorded as [dir, ...args]. */
function stubGit(subjects, sha = 'abc1234') {
  const calls = [];
  const git = (dir, args) => {
    calls.push([dir, ...args]);
    if (args[0] === 'log') return { status: 0, stdout: subjects.join('\n') };
    if (args[0] === 'rev-parse') return { status: 0, stdout: `${sha}\n` };
    return { status: 0, stdout: '' };
  };
  return { git, calls };
}

test('a pinSkills row waits until every named PR is merged into its ref, read from the skills checkout (12-12: 56a waits for #644-#646)', () => {
  const pin = { checkout: 'skills', ref: 'origin/main', prs: [644, 645, 646] };
  const s = setUp([row('56a', { pinSkills: pin })]);
  const half = stubGit(['fix(skills): a (#644)', 'Merge pull request #645 from x/y', 'chore: other (#6460)']);
  const st = rowStates(loadRows(s.rowsFile), { ws: s.ws, procs: [], git: half.git }).get('56a');
  assert.deepEqual([st.state, st.why], ['waiting', 'waits for PR #646 merged into origin/main (worktrees/skills); --override-merged starts without it']);
  assert.deepEqual(half.calls[0].slice(1), ['log', '--format=%s%n%b', 'origin/main']);
  assert.equal(half.calls[0][0], path.join(s.ws, 'worktrees', 'skills'));
  const all = stubGit(['a (#644)', 'b (#645)', 'c (#646)']);
  assert.equal(rowStates(loadRows(s.rowsFile), { ws: s.ws, procs: [], git: all.git }).get('56a').state, 'ready');
  const none = (dir, args) => ({ status: 128, stdout: '', stderr: `fatal: ${args[0]}` });
  assert.match(rowStates(loadRows(s.rowsFile), { ws: s.ws, procs: [], git: none }).get('56a').why, /waits for PR #644, #645, #646 merged/);
});

test('a pinSkills row also waits until a file of the ref holds a named text, for a fix whose PR is not open yet (12-12: the precedence clause)', () => {
  const text = 'A loaded skill gives method and checks, not the deliverable.';
  const pin = { checkout: 'skills', ref: 'origin/main', prs: [644], contains: [{ file: 'context/k-core-rules.md', text }] };
  const s = setUp([row('56a', { pinSkills: pin })]);
  const state = (body) => {
    const { git, calls } = stubGit(['a (#644)']);
    const g = (dir, args) => (args[0] === 'show' ? (body === null ? { status: 128, stdout: '' } : { status: 0, stdout: body }) : git(dir, args));
    const st = rowStates(loadRows(s.rowsFile), { ws: s.ws, procs: [], git: g }).get('56a');
    return { ...st, calls };
  };
  const waiting = state('# Core rules\n');
  assert.deepEqual([waiting.state, waiting.why], ['waiting', `waits for "${text}" in context/k-core-rules.md merged into origin/main (worktrees/skills); --override-merged starts without it`]);
  assert.equal(state(`# Core rules\n\n## Loaded skills\n\n${text} More.\n`).state, 'ready', 'any merge that lands the text counts, whatever its commit subject');
  assert.equal(state(null).state, 'waiting', 'a file the ref does not have waits');
});

test('a row that waits for a row and for its pinned text names both waits (12-14: 56-b2 waits for 56-b1 and the precedence clause)', () => {
  const text = 'A loaded skill gives method and checks, not the deliverable.';
  const pin = { checkout: 'skills', ref: 'origin/main', prs: [644], contains: [{ file: 'context/k-core-rules.md', text }] };
  const s = setUp([row('56-b1'), row('56-b2', { needs: ['56-b1'], pinSkills: pin })]);
  const { git } = stubGit(['a (#644)']);
  const g = (dir, args) => (args[0] === 'show' ? { status: 0, stdout: '# Core rules\n' } : git(dir, args));
  const st = rowStates(loadRows(s.rowsFile), { ws: s.ws, procs: [], git: g }).get('56-b2');
  assert.deepEqual([st.state, st.why], ['waiting', `waits for row 56-b1; waits for "${text}" in context/k-core-rules.md merged into origin/main (worktrees/skills); --override-merged starts without it`]);
});

test('run-row of a pinSkills row fetches the ref, refuses while a PR is missing, and with all merged moves the skills checkout to the ref and records its sha', () => {
  const pin = { checkout: 'skills', ref: 'origin/main', prs: [644] };
  const s = setUp([row('56a', { pinSkills: pin })]);
  const missing = stubGit(['other (#1)']);
  assert.equal(cmdRunRow({ _: ['56a'] }, { ...s.deps, git: missing.git }), 1);
  assert.match(s.lines.join('\n'), /waits for PR #644 merged into origin\/main/);
  const verbs = missing.calls.map((c) => c.slice(1).join(' '));
  assert.ok(verbs.indexOf('fetch origin main') >= 0 && verbs.lastIndexOf('log --format=%s%n%b origin/main') > verbs.indexOf('fetch origin main'), 'the ref is fetched before the start reads it');
  assert.deepEqual(s.calls, []);
  const merged = stubGit(['fix (#644)'], 'f00dfee');
  assert.equal(cmdRunRow({ _: ['56a'] }, { ...s.deps, git: merged.git }), 0);
  assert.ok(merged.calls.some((c) => c.slice(1).join(' ') === 'checkout --detach origin/main'), 'the skills checkout is moved to the ref');
  assert.deepEqual(record(s.ws, '56a').skills, { checkout: 'skills', ref: 'origin/main', sha: 'f00dfee', override: false });
  assert.equal(s.calls.length, 1);
});

test('a pinSkills ref may be a commit sha: nothing is fetched, the commit must exist, and with no PRs the row is ready (12-14: 56a on today\'s main)', () => {
  const sha = '715c8f2d820585523534d5839d36cd46e3194183';
  const pin = { checkout: 'skills', ref: sha, prs: [] };
  const s = setUp([row('56a', { pinSkills: pin })]);
  const ok = stubGit([], '715c8f2');
  assert.equal(cmdRunRow({ _: ['56a'] }, { ...s.deps, git: ok.git }), 0);
  const verbs = ok.calls.map((c) => c.slice(1).join(' '));
  assert.ok(!verbs.some((v) => v.startsWith('fetch')), 'a sha is not fetched');
  assert.ok(verbs.includes(`cat-file -e ${sha}^{commit}`), 'the commit is checked first');
  assert.ok(verbs.includes(`checkout --detach ${sha}`));
  assert.deepEqual(record(s.ws, '56a').skills, { checkout: 'skills', ref: sha, sha: '715c8f2', override: false });
  const gone = (dir, args) => (args[0] === 'cat-file' ? { status: 128, stdout: '', stderr: 'fatal: Not a valid object name' } : ok.git(dir, args));
  assert.equal(cmdRunRow({ _: ['56a'], again: true }, { ...s.deps, git: gone }), 1);
  assert.match(s.lines.join('\n'), /commit 715c8f2d8205 is not in worktrees\/skills/);
});

test('run-row --override-merged starts a pinSkills row with a PR still missing and records the override; --plan only fetches and never moves the checkout', () => {
  const pin = { checkout: 'skills', ref: 'origin/main', prs: [644] };
  const s = setUp([row('56a', { pinSkills: pin })]);
  const plan = stubGit(['other (#1)']);
  assert.equal(cmdRunRow({ _: ['56a'], plan: true }, { ...s.deps, git: plan.git }), 0);
  assert.ok(!plan.calls.some((c) => c[1] === 'checkout'), '--plan does not move the skills checkout');
  assert.match(s.lines.join('\n'), /a start would refuse: waits for PR #644/);
  const over = stubGit(['other (#1)'], 'beef123');
  assert.equal(cmdRunRow({ _: ['56a'], 'override-merged': true }, { ...s.deps, git: over.git }), 0);
  assert.deepEqual(record(s.ws, '56a').skills, { checkout: 'skills', ref: 'origin/main', sha: 'beef123', override: true });
});

test('the registry refuses a duplicate id, an unknown dependency, a cap with no value, and a row with no script', () => {
  const dir = mkScratch('rows-reg-');
  const load = (rows) => { const f = path.join(dir, 'r.json'); fs.writeFileSync(f, JSON.stringify({ rows })); return loadRows(f); };
  assert.throws(() => load([row('1'), row('1')]), /duplicate row id 1/);
  assert.throws(() => load([row('1', { needs: ['9'] })]), /row 1 needs 9, which is not a row/);
  assert.throws(() => load([row('1', { caps: [{ via: 'arg', flag: '--cap' }] })]), /row 1: cap needs a value/);
  assert.throws(() => load([row('1', { script: undefined })]), /row 1 has no script and is not blocked/);
  assert.equal(load([row('1')]).length, 1);
});

test('listProcs reads cmdline and environ of the processes whose command line holds a needle', () => {
  const root = mkScratch('rows-proc-');
  const mk = (pid, cmd) => {
    fs.mkdirSync(path.join(root, String(pid)));
    fs.writeFileSync(path.join(root, String(pid), 'cmdline'), cmd.join('\0') + '\0');
  };
  mk(41, ['bash', '/w/run-rerun-v5.sh', 'judge']);
  mk(42, ['sleep', '5']);
  fs.mkdirSync(path.join(root, 'self'));
  const found = listProcs(['run-rerun-v5.sh'], root);
  assert.deepEqual(found, [{ pid: 41, cmd: ['bash', '/w/run-rerun-v5.sh', 'judge'] }]);
});

test('row states: ready, done, stopped, running, waiting on a row, waiting on a file, locked by a note, locked by a missing approval', () => {
  const s = setUp([]);
  const rows = [
    row('a'), row('b'), row('c'), row('d', { running: { cmd: ['run-x.sh'] } }),
    row('e', { needs: ['a'] }), row('f', { needsFile: [{ path: '{WS}/nope.flag', why: 'you read stage 1' }] }),
    row('g', { blocked: 'needs the trim PR' }), row('h', { approved: null }),
  ];
  writeRecord(s.ws, 'b', { exit: 0 });
  writeRecord(s.ws, 'c', { exit: 1 });
  const procs = [{ pid: 7, cmd: ['bash', '/x/run-x.sh', 'judge'] }];
  const st = rowStates(rows, { ws: s.ws, procs });
  const view = Object.fromEntries([...st].map(([k, v]) => [k, v.state]));
  assert.deepEqual(view, { a: 'ready', b: 'done', c: 'stopped', d: 'running', e: 'waiting', f: 'waiting', g: 'locked', h: 'locked' });
  assert.match(st.get('e').why, /row a/);
  assert.match(st.get('f').why, /you read stage 1/);
  assert.match(st.get('h').why, /cap not approved/);
  assert.equal(st.get('d').pid, 7);
});

test('a needsFile with contains and after waits until the file holds the text and was written after that row ended (12-17: row 67 reads row 66\'s controls)', () => {
  const s = setUp([]);
  const gate = { path: '{WS}/ctl.json', contains: '"status":"PASS"', after: 'a', why: 'the controls pass after row a' };
  const rows = [row('a'), row('z', { needsFile: [gate] })];
  const file = path.join(s.ws, 'ctl.json');
  const why = () => rowStates(rows, { ws: s.ws, procs: [] }).get('z');
  writeRecord(s.ws, 'a', { exit: 0, ended: '2026-12-17T06:00:00.000Z' });
  assert.equal(why().state, 'waiting', 'no file yet');
  fs.writeFileSync(file, '{"status":"FAIL"}');
  fs.utimesSync(file, new Date('2026-12-17T07:00:00Z'), new Date('2026-12-17T07:00:00Z'));
  assert.match(why().why, /the controls pass after row a/, 'the file lacks the text');
  fs.writeFileSync(file, '{"status":"PASS"}');
  fs.utimesSync(file, new Date('2026-12-17T05:00:00Z'), new Date('2026-12-17T05:00:00Z'));
  assert.equal(why().state, 'waiting', 'written before row a ended');
  fs.utimesSync(file, new Date('2026-12-17T07:00:00Z'), new Date('2026-12-17T07:00:00Z'));
  assert.equal(why().state, 'ready');
});

// 12-21 20:25: run-row 56-b3 started from r56-bench (5f25c05f5) on the old Claude-written baselines, before the owner signed
// the d475 re-authored ones. A row with needsBaselines waits until every skill of its --skills lists has, in the row's own
// checkout, a baseline no Claude model wrote (d475.js) that is signed off for its current bytes (baselinefreeze.js).
function baselineCheckout(ws, skills, { model = 'claude-sonnet-4', signed = false } = {}) {
  const co = path.join(ws, 'worktrees', 'co');
  const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(co, rel)), { recursive: true }); fs.writeFileSync(path.join(co, rel), text); };
  w('bench/runner/test/baselines-stale-allow.json', JSON.stringify({ skills: [] }));
  const { folderDigest } = require('../../cap/baselinefreeze.js');
  const signoffs = {};
  for (const s of skills) {
    w(`skills/${s}/SKILL.md`, `# ${s}\n`);
    w(`bench/baselines/${s}/tasks-a.json`, JSON.stringify({ model, scenarios: [] }));
    if (signed) signoffs[s] = { sha256: folderDigest(path.join(co, 'bench', 'baselines'), s).sha256, by: 'owner', date: '2026-12-21', from: 'x' };
  }
  w('bench/cap/baseline-signoffs.json', JSON.stringify({ format_version: 1, signoffs }));
}

test('needsBaselines: a row waits until each of its skills has a signed, non-Claude baseline in its own checkout; --plan and --again refuse too', () => {
  const gate = { why: 'the d475 baselines signed and frozen in this checkout' };
  const each = [['pairs', '--skills', 'alpha,beta', '--run', 'r1'], ['judge', '--skills', 'alpha,beta', '--run', 'r1']];
  const s = setUp([row('b3', { needsBaselines: gate, each, args: ['{each}'], planArgs: ['{each}', '--dry-run'] })]);
  const state = () => rowStates(loadRows(s.rowsFile), { ws: s.ws, procs: [] }).get('b3');
  baselineCheckout(s.ws, ['alpha', 'beta'], { signed: true });
  assert.equal(state().state, 'waiting', 'signed, but still Claude-written');
  assert.match(state().why, /the d475 baselines signed and frozen in this checkout: 2 of 2 skills not ready in .*worktrees\/co \(alpha: a Claude model wrote its baseline/);
  baselineCheckout(s.ws, ['alpha', 'beta'], { model: 'glm-5' });
  assert.match(state().why, /2 of 2 skills not ready .*alpha: its baseline is not signed off/);
  baselineCheckout(s.ws, ['alpha', 'beta'], { model: 'glm-5', signed: true });
  fs.appendFileSync(path.join(s.ws, 'worktrees', 'co', 'bench', 'baselines', 'beta', 'tasks-a.json'), '\n');
  assert.match(state().why, /1 of 2 skills not ready .*beta: its baseline was signed off for other bytes/);
  baselineCheckout(s.ws, ['alpha', 'beta'], { model: 'glm-5' });
  assert.equal(cmdRunRow({ _: ['b3'] }, s.deps), 1);
  assert.equal(s.calls.length, 0, 'nothing starts');
  s.lines.length = 0;
  cmdRunRow({ _: ['b3'], plan: true }, s.deps);
  assert.match(s.lines.join('\n'), /a start would refuse: waits for: the d475 baselines signed and frozen/);
  baselineCheckout(s.ws, ['alpha', 'beta'], { model: 'glm-5', signed: true });
  assert.equal(state().state, 'ready');
  // A done row run again (--again) is gated the same way.
  writeRecord(s.ws, 'b3', { exit: 0 });
  baselineCheckout(s.ws, ['alpha'], { signed: true });
  s.lines.length = 0;
  s.calls.length = 0;
  assert.equal(cmdRunRow({ _: ['b3'], again: true }, s.deps), 1);
  assert.match(s.lines.join('\n'), /2 of 2 skills not ready .*alpha: a Claude model wrote its baseline/);
  assert.equal(s.calls.length, 0);
});

test('rows 56-b1, 56-b2, 56-b2f and 56-b3 wait for the d475 baselines in their own checkout; row 72a is approved at 100 credits and queued after 56-b3', () => {
  const reg = loadRegistry(REAL_ROWS);
  for (const id of ['56-b1', '56-b2', '56-b2f', '56-b3']) assert.match(reg.rows.find((x) => x.id === id).needsBaselines.why, /d475/, id);
  const r = reg.rows.find((x) => x.id === '72a');
  assert.equal(r.approved, "owner 12-21 20:26 UTC: 'Approve row 72a at 100 credits'");
  assert.deepEqual(r.caps, [{ via: 'arg', flag: '--cap', value: 100, unit: 'credits' }]);
  assert.ok(reg.order.indexOf('72a') > reg.order.indexOf('56-b3'), 'one paid row at a time: 72a after 56-b3');
  assert.equal(reg.rows.find((x) => x.id === '72').approved, null);
});

test('a superseded row shows superseded with its reason, is never next, and a start refuses with the reason; a row with no script cannot start', () => {
  const s = setUp([row('11', { superseded: 'replaced by row 48', script: undefined }), row('9', { script: undefined, done: { file: '{WS}/nope' } }), row('3')]);
  const st = rowStates(loadRows(s.rowsFile), { ws: s.ws, procs: [] });
  assert.deepEqual([st.get('11').state, st.get('11').why], ['superseded', 'replaced by row 48']);
  s.lines.length = 0;
  assert.equal(cmdRows({}, s.deps), 0);
  assert.match(s.lines.join('\n'), /next: bench run-row 3/);
  s.lines.length = 0;
  assert.equal(cmdRunRow({ _: ['11'] }, s.deps), 1);
  assert.match(s.lines.join('\n'), /replaced by row 48/);
  s.lines.length = 0;
  assert.equal(cmdRunRow({ _: ['9'], plan: true }, s.deps), 1);
  assert.deepEqual(s.calls, []);
});

test('a done-file marks a row done with no record', () => {
  const s = setUp([]);
  fs.writeFileSync(path.join(s.ws, 'out.json'), '{}');
  const st = rowStates([row('a', { done: { file: '{WS}/out.json' } })], { ws: s.ws, procs: [] });
  assert.equal(st.get('a').state, 'done');
});

test('a done-file that must contain a word: done only when the word is there', () => {
  const s = setUp([]);
  fs.writeFileSync(path.join(s.ws, 'panel.json'), '{"judge":"grok-4.7"}');
  const rows = [row('a', { done: { file: '{WS}/panel.json', contains: 'grok-4.7' } }), row('b', { done: { file: '{WS}/panel.json', contains: 'other' } })];
  const st = rowStates(rows, { ws: s.ws, procs: [] });
  assert.deepEqual([st.get('a').state, st.get('b').state], ['done', 'ready']);
});

// A launcher that detaches the paid job exits 0 at once, so its record's exit 0 means "started", not "finished" (row 48, 12-09: a pass
// that stopped at 16:15 read as done and `run-row 48` refused). Such a row is done only by its status file.
test('a detaching row is not done on a record exit 0: it is stopped, with the status line and a resume hint, until its status file says complete', () => {
  const s = setUp([]);
  const status = path.join(s.ws, 'pool.status');
  const rows = [row('a', { detaches: true, done: { file: status, contains: 'STATUS complete' } })];
  writeRecord(s.ws, 'a', { exit: 0 });
  let st = rowStates(rows, { ws: s.ws, procs: [] }).get('a');
  assert.equal(st.state, 'stopped');
  assert.match(st.why, /detached.*rerun resumes/);
  fs.writeFileSync(status, 'STATUS stopped: STOP: 3 bundles in a row failed (last b4)\n');
  st = rowStates(rows, { ws: s.ws, procs: [] }).get('a');
  assert.equal(st.state, 'stopped');
  assert.match(st.why, /3 bundles in a row failed.*rerun resumes/);
  fs.writeFileSync(status, 'STATUS partial: 2 bundle(s) not judged\n');
  assert.match(rowStates(rows, { ws: s.ws, procs: [] }).get('a').why, /STATUS partial: 2 bundle/);
  fs.writeFileSync(status, 'STATUS complete: 460 bundles judged\n');
  assert.equal(rowStates(rows, { ws: s.ws, procs: [] }).get('a').state, 'done');
});

test('run-row starts a stopped detaching row again without --again, and still refuses it once its status says complete', () => {
  const status = '{WS}/pool.status';
  const s = setUp([row('a', { detaches: true, done: { file: status, contains: 'STATUS complete' } })]);
  writeRecord(s.ws, 'a', { exit: 0 });
  assert.equal(cmdRunRow({ _: ['a'] }, s.deps), 0);
  assert.equal(s.calls.length, 1);
  fs.writeFileSync(path.join(s.ws, 'pool.status'), 'STATUS complete: all\n');
  assert.equal(cmdRunRow({ _: ['a'] }, s.deps), 1);
  assert.match(s.lines.join('\n'), /already done/);
});

test('the real registry marks row 48 as a detaching row that is done only by the judge pool status file', () => {
  const r48 = loadRows(REAL_ROWS).find((r) => r.id === '48');
  assert.equal(r48.detaches, true);
  assert.match(r48.done.file, /judge-pool\.status$/);
  assert.equal(r48.done.contains, 'STATUS complete');
});

test('lockHolder reads /proc/locks by the lock file inode: the holder pid, or null when no lock is held on it', () => {
  const s = setUp([]);
  const lock = path.join(s.ws, 'wait.lock');
  fs.writeFileSync(lock, '');
  const ino = fs.statSync(lock).ino;
  const locks = path.join(s.ws, 'proc-locks');
  fs.writeFileSync(locks, `1: FLOCK  ADVISORY  WRITE 1929559 fd:01:${ino} 0 EOF\n2: POSIX  ADVISORY  READ  77 fd:01:${ino + 1} 0 EOF\n`);
  assert.equal(lockHolder(lock, locks), 1929559);
  fs.writeFileSync(locks, `2: POSIX  ADVISORY  READ  77 fd:01:${ino + 1} 0 EOF\n`);
  assert.equal(lockHolder(lock, locks), null);
  assert.equal(lockHolder(path.join(s.ws, 'missing.lock'), locks), null);
});

test('a row with a lock file is running while the lock is held, whatever the command lines say, and not otherwise', () => {
  const s = setUp([]);
  const rows = [row('48', { running: { lock: '{WS}/wait.lock' } })];
  const held = rowStates(rows, { ws: s.ws, procs: [{ pid: 5, cmd: ['bash', 'run-x.sh'] }], lockHolder: () => 4242 });
  assert.deepEqual([held.get('48').state, held.get('48').pid], ['running', 4242]);
  const free = rowStates(rows, { ws: s.ws, procs: [{ pid: 5, cmd: ['bash', 'run-x.sh', 'go'] }], lockHolder: () => null });
  assert.equal(free.get('48').state, 'ready');
});

test('a --plan of the row, or a stub test of its script from another checkout, is not the row running (12-16: 46c refused on row 30)', () => {
  const s = setUp([]);
  const rows = [row('30', { args: [] })];
  const own = path.join(s.ws, 'worktrees', 'co', 'bench', 'ops', 'workspace', 'run-x.sh');
  const state = (cmd) => rowStates(rows, { ws: s.ws, procs: [{ pid: 9, cmd }] }).get('30').state;
  assert.equal(state(['bash', own]), 'running');
  assert.equal(state(['bash', own, '--foreground']), 'running');
  assert.equal(state(['bash', own, '--plan']), 'ready', 'the free plan check is no run');
  assert.equal(state(['bash', '/scratch/x/bench/ops/workspace/run-x.sh', '--foreground']), 'ready', 'a stub test of the script in another checkout');
  // 12-16 19:28: a probe whose command line named test-run-refs-split.sh held row 30's script name inside a longer name.
  assert.equal(state(['bash', '/scratch/x/probe.sh', 'bench/ops/workspace/test-run-x.sh']), 'ready', 'a longer file name that ends in the script name');
});

test('rows that share one script and start with {each} are told apart by checkout and run id: a live job of one is not the others (12-11: 54, 55a, 55)', () => {
  const s = setUp([]);
  const each = (id, checkout, run) => row(id, { checkout, script: 'scripts/bench/job.js', args: ['{each}', '--root', '{CO}'], each: [['pairs', '--run', run], ['judge', '--run', run]] });
  const rows = [each('54', 'r54-bench', 'main-r1'), each('55a', 'r55-bench', 'k-pilot-main'), each('55', 'r55-bench', 'k-main-r1')];
  const job = (checkout, run) => ({ pid: 77, cmd: ['node', path.join(s.ws, 'worktrees', checkout, 'scripts/bench/job.js'), 'pairs', '--run', run, '--root', path.join(s.ws, 'worktrees', checkout)] });
  const view = (procs) => Object.fromEntries([...rowStates(rows, { ws: s.ws, procs })].map(([id, v]) => [id, v.state]));
  assert.deepEqual(view([job('r54-bench', 'main-r1')]), { 54: 'running', '55a': 'ready', 55: 'ready' });
  assert.deepEqual(view([job('r55-bench', 'k-main-r1')]), { 54: 'ready', '55a': 'ready', 55: 'running' });
  assert.deepEqual(view([job('other', 'main-r1')]), { 54: 'ready', '55a': 'ready', 55: 'ready' }, 'job.js of another checkout is no row here');
  assert.deepEqual(view([]), { 54: 'ready', '55a': 'ready', 55: 'ready' });
});

test('a job is matched to its row by real path: KONDUCTOR_WS and the job may spell the folder differently (/home and /local/home)', () => {
  const s = setUp([]);
  const alias = path.join(mkScratch('rows-alias-'), 'ws');
  fs.symlinkSync(s.ws, alias);
  const rows = [row('54', { checkout: 'r54-bench', script: 'scripts/bench/job.js', args: ['{each}', '--root', '{CO}'], each: [['judge', '--run', 'main-r1']] })];
  const job = (ws) => ({ pid: 77, cmd: ['node', path.join(ws, 'worktrees', 'r54-bench', 'scripts/bench/job.js'), 'judge', '--run', 'main-r1'] });
  fs.mkdirSync(path.join(s.ws, 'worktrees', 'r54-bench', 'scripts', 'bench'), { recursive: true });
  fs.writeFileSync(path.join(s.ws, 'worktrees', 'r54-bench', 'scripts', 'bench', 'job.js'), '');
  for (const [ws, jobWs] of [[alias, s.ws], [s.ws, alias], [alias, alias], [s.ws, s.ws]]) {
    assert.equal(rowStates(rows, { ws, procs: [job(jobWs)] }).get('54').state, 'running', `ws ${ws}, job under ${jobWs}`);
  }
  assert.equal(rowStates(rows, { ws: alias, procs: [{ pid: 77, cmd: ['node', '/other/worktrees/r54-bench/scripts/bench/job.js', 'judge', '--run', 'main-r1'] }] }).get('54').state, 'ready');
});

test('a job started by a row\'s live run record is that row, not an earlier row with the same script and run ids (12-14: 54e shown as 54)', () => {
  const s = setUp([]);
  const each = (id, runs) => row(id, { checkout: 'r54-bench', script: 'scripts/bench/job.js', args: ['{each}', '--root', '{CO}'], each: runs.map((r) => ['judge', '--run', r]) });
  const rows = [each('54', ['main-r1', 'fix-td-r1']), each('54e', ['fix-td-r1'])];
  const job = { pid: 501, cmd: ['node', path.join(s.ws, 'worktrees', 'r54-bench', 'scripts/bench/job.js'), 'judge', '--run', 'fix-td-r1'] };
  writeRecord(s.ws, '54e', { started: 'now', pid: 500, pidStart: '1' });
  const parents = { 501: 500, 500: 1 };
  const ctx = { ws: s.ws, procs: [job], procStart: (pid) => (pid === 500 ? '1' : null), ppidOf: (pid) => parents[pid] ?? null };
  const st = rowStates(rows, ctx);
  assert.equal(st.get('54').state, 'ready', 'the job belongs to 54e, whose starter is its parent');
  assert.deepEqual([st.get('54e').state, st.get('54e').pid], ['running', 500]);
  // Once the record's starter is gone, the job matches the first row with that script and run id, as before.
  const none = rowStates(rows, { ws: s.ws, procs: [job], procStart: () => null, ppidOf: (pid) => parents[pid] ?? null });
  assert.equal(none.get('54').state, 'running');
  assert.equal(ppidOf(process.pid), process.ppid);
  assert.equal(ppidOf(2 ** 22 + 12345), null);
});

test('a record with a pid is running only while that pid still has the recorded start time (a reused pid is not the row)', () => {
  const s = setUp([]);
  writeRecord(s.ws, 'a', { pid: 99, pidStart: '1000' });
  const rows = [row('a')];
  assert.equal(rowStates(rows, { ws: s.ws, procs: [], procStart: () => '1000' }).get('a').state, 'running');
  assert.equal(rowStates(rows, { ws: s.ws, procs: [], procStart: () => '2000' }).get('a').state, 'stopped');
  assert.equal(rowStates(rows, { ws: s.ws, procs: [], procStart: () => null }).get('a').state, 'stopped');
  assert.equal(procStart(process.pid), procStart(process.pid));
  assert.match(procStart(process.pid), /^\d+$/);
  assert.equal(procStart(2 ** 22 + 12345), null);
});

// 12-17 19:27: 56-b2's start left a record with no 'ended' and no exit, and no stage wrote a file: run-row itself died
// (a closed terminal's SIGHUP kills a node process blocked in spawnSync before it can stamp). Every exit now stamps.
test('run-row stamps ended and an exit when a stage throws, and passes the error on', () => {
  const s = setUp([row('7', { each: [['a'], ['b']] })]);
  s.deps.spawn = () => { throw new Error('write EIO'); };
  assert.equal(cmdRunRow({ _: ['7'] }, s.deps), 1);
  const rec = record(s.ws, '7');
  assert.ok(rec.ended, JSON.stringify(rec));
  assert.equal(rec.exit, 1);
  assert.match(rec.error, /write EIO/);
});

test('run-row on SIGHUP, SIGINT or SIGTERM starts no further stage and stamps ended with exit 128 + the signal number', () => {
  const { EventEmitter } = require('node:events');
  for (const [sig, code] of [['SIGHUP', 129], ['SIGINT', 130], ['SIGTERM', 143]]) {
    const s = setUp([row('7', { each: [['a'], ['b']] })]);
    const signals = new EventEmitter();
    const ran = [];
    s.deps.signals = signals;
    // The signal comes while the first stage runs (the shell sends it to the stage too, which then ends by it).
    s.deps.spawn = (cmd, args) => { ran.push(args); signals.emit(sig); return { status: null, signal: sig }; };
    assert.equal(cmdRunRow({ _: ['7'] }, s.deps), code, sig);
    assert.equal(ran.length, 1, `${sig}: the second stage is not started`);
    const rec = record(s.ws, '7');
    assert.ok(rec.ended);
    assert.equal(rec.exit, code);
    assert.equal(rec.signal, sig);
    assert.equal(signals.listenerCount(sig), 0, 'the handlers are removed after the row');
  }
});

// 12-23 10:17: 56-b3's rep 2 items judge ended mid-call and the row stamped 'exit 1 with no STOP line' with no signal.
// A real signal reaches run-row's handler only after spawnSync returns, too late for the check; spawnSync's own
// r.signal says the stage's shell was killed. So a stage ended by a signal stops the row, stamped 128 + n and the signal.
test('run-row stamps a stage killed by a signal its handler never saw: 128 + n, the signal, no further stage', () => {
  for (const [sig, code] of [['SIGHUP', 129], ['SIGTERM', 143], ['SIGKILL', 137]]) {
    const s = setUp([row('7', { each: [['a'], ['b']] })]);
    const ran = [];
    s.deps.spawn = (cmd, args, o) => { ran.push(args); fs.appendFileSync(o.log, 'x:items:grok:with: score 5.00\n'); return { status: null, signal: sig }; };
    assert.equal(cmdRunRow({ _: ['7'] }, s.deps), code, sig);
    assert.equal(ran.length, 1, `${sig}: the second stage is not started`);
    const rec = record(s.ws, '7');
    assert.equal(rec.exit, code);
    assert.equal(rec.signal, sig);
    assert.equal(rec.stop, `stage ended by ${sig}; last output: x:items:grok:with: score 5.00`);
  }
});

test('teeSpawn reports the signal that killed the stage shell, as runAll reads it', () => {
  const { teeSpawn } = require('../lib/rows/cmd.js');
  const dir = fs.realpathSync(mkScratch('tee-'));
  // The stage kills the bash that runs it and its tee: what an outside SIGTERM to the row's shell does.
  const r = teeSpawn('bash', ['-c', 'echo working; kill -TERM $PPID; sleep 5'], { env: process.env, stdio: 'pipe', cwd: dir, log: path.join(dir, 'row.log') });
  assert.equal(r.status, null);
  assert.equal(r.signal, 'SIGTERM');
});

// 12-18 07:12: 56-b2 stopped on exit 4 and its record held only the exit; the STOP line naming the failed grok call went
// to the terminal alone. A start now keeps the stages' output in reports/rows/<id>.log and puts the last STOP line in the record.
test('run-row puts the STOP line of the stage that ended the row in its record, read from the row log', () => {
  const s = setUp([row('7', { args: ['{each}'], each: [['a'], ['b']] })]);
  const logs = [];
  s.deps.spawn = (cmd, args, o) => {
    logs.push(o.log);
    const first = args.includes('a');
    fs.appendFileSync(o.log, first ? 'STOP (spend): an older stage\n' : 'judge: run k1\nSTOP (credentials): grok call failed: ExpiredTokenException\n{"exit_code":4}\n');
    return { status: first ? 0 : 4 };
  };
  assert.equal(cmdRunRow({ _: ['7'] }, s.deps), 4);
  assert.deepEqual(logs, Array(2).fill(path.join(s.ws, 'reports', 'rows', '7.log')));
  const rec = record(s.ws, '7');
  assert.equal(rec.exit, 4);
  assert.equal(rec.stop, 'STOP (credentials): grok call failed: ExpiredTokenException');
  assert.equal(fs.statSync(logs[0]).mode & 0o777, 0o600);
});

test('run-row records no stop for a row that passes, and the last output line for a failed stage with no STOP line', () => {
  const s = setUp([row('7'), row('8')]);
  s.deps.spawn = (cmd, args, o) => { fs.appendFileSync(o.log, 'all good\n'); return { status: 0 }; };
  assert.equal(cmdRunRow({ _: ['7'] }, s.deps), 0);
  assert.equal(record(s.ws, '7').stop, undefined);
  s.deps.spawn = (cmd, args, o) => { fs.appendFileSync(o.log, 'starting\nError: bad flag\n\n'); return { status: 64 }; };
  assert.equal(cmdRunRow({ _: ['8'] }, s.deps), 64);
  assert.equal(record(s.ws, '8').stop, 'exit 64 with no STOP line; last output: Error: bad flag');
});

test('teeSpawn shows a stage on the terminal and copies it to the log, keeping its own exit code', () => {
  const { teeSpawn } = require('../lib/rows/cmd.js');
  const dir = fs.realpathSync(mkScratch('tee-'));
  const log = path.join(dir, 'row.log');
  const script = 'console.log("STOP (credentials): x"); console.error("on stderr"); process.exit(4)';
  const r = teeSpawn(process.execPath, ['-e', script], { env: process.env, stdio: 'pipe', cwd: dir, log, encoding: 'utf8' });
  assert.equal(r.status, 4);
  assert.match(r.stdout, /STOP \(credentials\): x/);
  assert.match(fs.readFileSync(log, 'utf8'), /STOP \(credentials\): x\n[^]*on stderr/);
  assert.equal(teeSpawn(process.execPath, ['-e', 'process.exit(0)'], { env: process.env, stdio: 'pipe', cwd: dir, log }).status, 0);
});

// 12-19 05:13:59: row 71b's stage ended exit 1 with no error, 2 s after a call started, while the owner's terminal link
// failed (112 sshd port-forward errors that minute). A tee that cannot write to the terminal exited 1 and took the stage
// down. tee now keeps writing the log on a terminal write error, and the stage's own exit code is the row's.
test('teeSpawn: a terminal write error does not stop the stage or change its exit code; the log keeps every line', () => {
  const { teeSpawn } = require('../lib/rows/cmd.js');
  const dir = fs.realpathSync(mkScratch('tee-'));
  const log = path.join(dir, 'row.log');
  const full = fs.openSync('/dev/full', 'w');
  const script = 'for (let i = 0; i < 2000; i++) console.log("line " + i); process.exit(0)';
  const r = teeSpawn(process.execPath, ['-e', script], { env: process.env, stdio: ['ignore', full, 'pipe'], cwd: dir, log });
  fs.closeSync(full);
  assert.equal(r.status, 0, String(r.stderr));
  assert.match(fs.readFileSync(log, 'utf8'), /line 1999\n$/);
  const r3 = teeSpawn(process.execPath, ['-e', 'process.exit(3)'], { env: process.env, stdio: ['ignore', fs.openSync('/dev/full', 'w'), 'pipe'], cwd: dir, log });
  assert.equal(r3.status, 3);
});

test('run-row records the start time of its own pid beside the pid', () => {
  const s = setUp([row('7')]);
  let during;
  s.deps.spawn = () => { during = record(s.ws, '7'); return { status: 0 }; };
  assert.equal(cmdRunRow({ _: ['7'] }, s.deps), 0);
  assert.equal(during.pid, process.pid);
  assert.equal(during.pidStart, procStart(process.pid));
});

test('run-row refuses a row whose lock is held, naming the holder pid', () => {
  const s = setUp([row('48', { running: { lock: '{WS}/wait.lock' } })]);
  s.deps.lockHolder = () => 4242;
  assert.equal(cmdRunRow({ _: ['48'] }, s.deps), 1);
  assert.match(s.lines.join('\n'), /already running \(pid 4242\)/);
  assert.deepEqual(s.calls, []);
});

test('run-row refuses an unapproved cap, an unmet dependency, a done row, a missing checkout, and an unknown row; nothing starts', () => {
  const s = setUp([row('1', { approved: null }), row('2', { needs: ['3'] }), row('3'), row('4', { checkout: 'gone' }), row('5')]);
  writeRecord(s.ws, '5', { exit: 0 });
  const cases = [['1', /cap not approved/], ['2', /waits for row 3/], ['4', /checkout .*gone/], ['5', /already done.*--again/], ['9', /no row 9/]];
  for (const [id, re] of cases) {
    s.lines.length = 0;
    assert.equal(cmdRunRow({ _: [id] }, s.deps), 1, id);
    assert.match(s.lines.join('\n'), re, id);
  }
  assert.deepEqual(s.calls, []);
  assert.equal(fs.existsSync(path.join(s.ws, 'reports', 'rows', '1.json')), false);
});

test('run-row refuses a row that is running, and any second paid row while one runs; a free row still starts', () => {
  const s = setUp([row('48', { running: { cmd: ['run-x.sh', 'judge'] } }), row('7'), row('8', { paid: false })]);
  s.deps.procs = () => [{ pid: 1929559, cmd: ['bash', '/w/run-x.sh', 'judge'] }];
  assert.equal(cmdRunRow({ _: ['48'] }, s.deps), 1);
  assert.match(s.lines.join('\n'), /already running \(pid 1929559\)/);
  s.lines.length = 0;
  assert.equal(cmdRunRow({ _: ['7'] }, s.deps), 1);
  assert.match(s.lines.join('\n'), /row 48 is running \(pid 1929559\): one paid row at a time/);
  assert.deepEqual(s.calls, []);
  assert.equal(cmdRunRow({ _: ['8'] }, s.deps), 0);
  assert.equal(s.calls.length, 1);
});

test('run-row starts the script from the row checkout with the caps, the fixed env and the workspace, and records start and exit', () => {
  const s = setUp([row('7', {
    env: { ARM_FROM: 'abc', PIN: '{CO}/x' }, caps: [{ via: 'arg', flag: '--cap', value: 30 }, { via: 'env', name: 'JUDGE_CAP', value: 16 }, { via: 'fixed', value: 5 }],
    args: ['go', '{caps}', '--last'],
  })]);
  assert.equal(cmdRunRow({ _: ['7'] }, s.deps), 0);
  const co = path.join(s.ws, 'worktrees', 'co');
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].cmd, 'bash');
  assert.deepEqual(s.calls[0].args, [path.join(co, 'bench/ops/workspace/run-x.sh'), 'go', '--cap', '30', '--last']);
  assert.equal(s.calls[0].env.KONDUCTOR_WS, s.ws);
  assert.equal(s.calls[0].env.KONDUCTOR_OPS, co);
  assert.equal(s.calls[0].env.ARM_FROM, 'abc');
  assert.equal(s.calls[0].env.PIN, `${co}/x`);
  assert.equal(s.calls[0].env.JUDGE_CAP, '16');
  const rec = record(s.ws, '7');
  assert.equal(rec.exit, 0);
  assert.ok(rec.started && rec.ended);
});

test('a failed start is recorded as stopped and a rerun is allowed', () => {
  const s = setUp([row('7')]);
  s.deps.spawn = () => ({ status: 3 });
  assert.equal(cmdRunRow({ _: ['7'] }, s.deps), 3);
  assert.equal(record(s.ws, '7').exit, 3);
  assert.equal(rowStates(loadRows(s.rowsFile), { ws: s.ws, procs: [] }).get('7').state, 'stopped');
  s.deps.spawn = () => ({ status: 0 });
  assert.equal(cmdRunRow({ _: ['7'] }, s.deps), 0);
});

test('node scripts run with node, and an each-row runs the script once per entry and stops at the first failure', () => {
  const s = setUp([row('3', { script: 'bench/x.js', args: ['--set', 's', '{each}', '{caps}'], each: [['--skill', 'a'], ['--skill', 'b'], ['--skill', 'c']] })]);
  fs.writeFileSync(path.join(s.ws, 'worktrees', 'co', 'bench', 'x.js'), '');
  assert.equal(cmdRunRow({ _: ['3'] }, s.deps), 0);
  assert.equal(s.calls.length, 3);
  assert.equal(s.calls[0].cmd, process.execPath);
  assert.deepEqual(s.calls[1].args.slice(1), ['--set', 's', '--skill', 'b', '--cap', '30']);
  s.calls.length = 0;
  let n = 0;
  s.deps.spawn = (cmd, args, o) => { s.calls.push({ cmd, args, env: o.env }); n += 1; return { status: n === 2 ? 4 : 0 }; };
  assert.equal(cmdRunRow({ _: ['3'], again: true }, s.deps), 4);
  assert.equal(s.calls.length, 2);
});

test('an each-row with continueOnExit runs on past those exit codes, stops at any other, and returns the worst code it went past (12-13: row 57)', () => {
  const s = setUp([row('57', { script: 'bench/x.js', args: ['{each}'], continueOnExit: [3], each: [['a'], ['b'], ['c'], ['d']] })]);
  fs.writeFileSync(path.join(s.ws, 'worktrees', 'co', 'bench', 'x.js'), '');
  const codes = (list) => { let n = 0; s.calls.length = 0; s.deps.spawn = (cmd, args, o) => { s.calls.push({ cmd, args, env: o.env }); return { status: list[n++] }; }; };
  codes([0, 3, 0, 0]);
  assert.equal(cmdRunRow({ _: ['57'], again: true }, s.deps), 3, 'a partial job does not stop the row, and the row still ends partial');
  assert.equal(s.calls.length, 4);
  assert.equal(record(s.ws, '57').exit, 3);
  codes([3, 4, 0, 0]);
  assert.equal(cmdRunRow({ _: ['57'], again: true }, s.deps), 4, 'another code stops the row at once');
  assert.equal(s.calls.length, 2);
  assert.throws(() => loadRows((() => { fs.writeFileSync(s.rowsFile, JSON.stringify({ rows: [row('9', { continueOnExit: [0] })] })); return s.rowsFile; })()), /continueOnExit/);
});

test('eachOff parks each entries: they are not run by a start or a --plan, the plan says how many are parked, and a bad eachOff is refused (12-13: row 59 part b)', () => {
  const s = setUp([row('59', { script: 'bench/x.js', args: ['{each}'], planArgs: ['{each}', '--dry-run'], each: [['a'], ['b']], eachOff: [['c'], ['d'], ['e']] })]);
  fs.writeFileSync(path.join(s.ws, 'worktrees', 'co', 'bench', 'x.js'), '');
  assert.equal(cmdRunRow({ _: ['59'], plan: true }, s.deps), 0);
  assert.deepEqual(s.calls.map((c) => c.args.slice(1)), [['a', '--dry-run'], ['b', '--dry-run']]);
  assert.match(s.lines.join('\n'), /row 59: 3 each entries parked \(eachOff\), not run; move them back to each to run them/);
  s.calls.length = 0;
  assert.equal(cmdRunRow({ _: ['59'] }, s.deps), 0);
  assert.deepEqual(s.calls.map((c) => c.args.slice(1)), [['a'], ['b']]);
  assert.throws(() => loadRows((() => { fs.writeFileSync(s.rowsFile, JSON.stringify({ rows: [row('9', { eachOff: ['x'] })] })); return s.rowsFile; })()), /eachOff must be a list of arg lists/);
});

test('--plan runs the plan args, not the paid ones, starts even where a start would refuse, writes no record, and prints the gate verdict', () => {
  const s = setUp([row('1', { approved: null, planArgs: ['--plan', '{caps}'] })]);
  assert.equal(cmdRunRow({ _: ['1'], plan: true }, s.deps), 0);
  assert.deepEqual(s.calls[0].args.slice(1), ['--plan', '--cap', '30']);
  assert.match(s.lines.join('\n'), /a start would refuse: cap not approved/);
  assert.equal(fs.existsSync(path.join(s.ws, 'reports', 'rows')), false);
  s.lines.length = 0;
  s.deps.rowsFile = (() => { fs.writeFileSync(s.rowsFile, JSON.stringify({ rows: [row('1')] })); return s.rowsFile; })();
  assert.equal(cmdRunRow({ _: ['1'], plan: true }, s.deps), 0);
  assert.match(s.lines.join('\n'), /a start would pass every check/);
  // 12-17 row 35: its plan failed a check (exit 1) and the verdict still said the start would pass.
  s.lines.length = 0;
  assert.equal(cmdRunRow({ _: ['1'], plan: true }, { ...s.deps, spawn: () => ({ status: 1 }) }), 1);
  assert.match(s.lines.join('\n'), /a start would refuse: its plan exited 1/);
  assert.doesNotMatch(s.lines.join('\n'), /would pass/);
});

// 12-17: row 35's cut is made again and signed by the owner before its start; one plain command, no env prefix.
test('--prep runs the row\'s free owner step (its prep args, --plan its dry run) in the row\'s checkout and env, writes no record, and refuses while the row runs', () => {
  const s = setUp([row('35', { prep: { args: ['resign'], planArgs: ['resign', '--dry-run'] } }), row('7')]);
  assert.equal(cmdRunRow({ _: ['35'], prep: true, plan: true }, s.deps), 0);
  assert.deepEqual(s.calls.map((c) => c.args.slice(1)), [['resign', '--dry-run']]);
  assert.equal(s.calls[0].env.KONDUCTOR_WS, s.ws);
  assert.equal(cmdRunRow({ _: ['35'], prep: true }, s.deps), 0);
  assert.deepEqual(s.calls.map((c) => c.args.slice(1)), [['resign', '--dry-run'], ['resign']]);
  assert.equal(fs.existsSync(path.join(s.ws, 'reports', 'rows')), false, 'a prep step is not a start');
  assert.equal(cmdRunRow({ _: ['7'], prep: true }, s.deps), 1, 'a row with no prep step refuses --prep');
  assert.match(s.lines.join('\n'), /row 7 has no prep step/);
  const busy = setUp([row('35', { prep: { args: ['resign'] }, running: { lock: '{WS}/wait.lock' } })]);
  busy.deps.lockHolder = () => 4242;
  assert.equal(cmdRunRow({ _: ['35'], prep: true }, busy.deps), 1);
  assert.match(busy.lines.join('\n'), /already running \(pid 4242\)/);
  assert.deepEqual(busy.calls, []);
  assert.throws(() => loadRows((() => { fs.writeFileSync(s.rowsFile, JSON.stringify({ rows: [row('9', { prep: { args: 'resign' } })] })); return s.rowsFile; })()), /prep/);
});

test('row 35 cuts again and signs with `run-row 35 --prep` (the launcher\'s resign), its dry run with --prep --plan', () => {
  const r = loadRows(REAL_ROWS).find((x) => x.id === '35');
  assert.deepEqual(r.prep, { args: ['resign'], planArgs: ['resign', '--dry-run'] });
  // The pilot folder sits outside home (the runner refuses a plant release there; 12-17 14:37 exit 1).
  assert.deepEqual(r.needsFile.map((f) => f.path), ['/var/tmp/konductor-guardrail-pilot/conveyor/release.sha256', '/var/tmp/konductor-guardrail-pilot/arm/release.sha256']);
  assert.equal(loadRows(REAL_ROWS).find((x) => x.id === '36').needsFile[0].path, '/var/tmp/konductor-guardrail-pilot/stage1.read');
});

test('--parallel is a per-run override that becomes the row\'s env var; a row with no such override refuses it', () => {
  const s = setUp([row('48', { overrides: { parallel: 'JUDGE_PARALLEL' }, env: { JUDGE_PARALLEL: '2' } }), row('7')]);
  assert.equal(cmdRunRow({ _: ['48'], parallel: '1' }, s.deps), 0);
  assert.equal(s.calls[0].env.JUDGE_PARALLEL, '1');
  s.calls.length = 0;
  assert.equal(cmdRunRow({ _: ['7'], parallel: '1' }, s.deps), 1);
  assert.match(s.lines.join('\n'), /row 7 has no --parallel override/);
  assert.deepEqual(s.calls, []);
  assert.throws(() => buildCommands(loadRows(s.rowsFile)[0], { ws: s.ws, plan: false, overrides: { parallel: 'x y' } }), /parallel must be a whole number/);
});

test('rows prints one line per row with its state and cap, names the running row, and the next row to run', () => {
  const s = setUp([row('48', { running: { cmd: ['run-x.sh'] }, paid: true }), row('3'), row('7', { needs: ['3'] }), row('9', { blocked: 'no start line' })]);
  s.deps.procs = () => [{ pid: 11, cmd: ['bash', '/x/run-x.sh'] }];
  assert.equal(cmdRows({}, s.deps), 0);
  const text = s.lines.join('\n');
  assert.match(text, /^48 +running +30 credits +row 48/m);
  assert.match(text, /^3 +waiting +.*\(row 48 running\)$/m, 'startable, but a paid row runs');
  assert.match(text, /^7 +waiting +.*row 3/m);
  assert.match(text, /^9 +locked +.*no start line/m);
  assert.match(text, /next: bench run-row 3 \(row 48 is running, so it waits\)/);
});

test('while a paid row runs, rows shows every other startable paid row as waiting (row X running), text and --json; a free row stays ready (12-13: 58 read ready while 54e ran)', () => {
  const s = setUp([row('48', { running: { cmd: ['run-x.sh', 'judge'] } }), row('7'), row('8', { paid: false }), row('9', { needs: ['7'] })]);
  s.deps.procs = () => [{ pid: 11, cmd: ['bash', '/w/run-x.sh', 'judge'] }];
  assert.equal(cmdRows({}, s.deps), 0);
  const text = s.lines.join('\n');
  assert.match(text, /^7 +waiting +30 credits +row 7 \(row 48 running\)$/m);
  assert.match(text, /^8 +ready +30 credits +row 8$/m);
  assert.match(text, /^9 +waiting +.*\(waits for row 7\)$/m, 'a row that waits on another keeps its own reason');
  s.lines.length = 0;
  assert.equal(cmdRows({ json: true }, s.deps), 0);
  const seven = JSON.parse(s.lines.join('\n')).find((r) => r.id === '7');
  assert.deepEqual([seven.state, seven.why], ['waiting', 'row 48 running']);
  s.lines.length = 0;
  assert.equal(cmdRunRow({ _: ['7'] }, s.deps), 1);
  assert.match(s.lines.join('\n'), /run-row: row 48 is running \(pid 11\): one paid row at a time/);
  assert.equal(s.lines.filter((l) => /row 48/.test(l)).length, 1, 'the refusal names the running row once');
});

test('parallelOk lets a row start beside the named running row only when its approval says "beside <id>"; every other row keeps one paid row at a time', () => {
  const approved = "owner 12-17: 'Approve it, run it now beside 48'";
  const s = setUp([row('48', { running: { cmd: ['run-x.sh', 'judge'] } }), row('69', { parallelOk: ['48'], approved }),
    row('70', { parallelOk: ['48'], approved: "owner 12-17: 'Approve it'" }), row('71', { parallelOk: ['50'], approved: "owner: 'run it beside 50'" }), row('50')]);
  s.deps.procs = () => [{ pid: 11, cmd: ['bash', '/w/run-x.sh', 'judge'] }];
  assert.equal(cmdRows({}, s.deps), 0);
  const text = s.lines.join('\n');
  assert.match(text, /^69 +ready +/m, 'its approval names 48, so it is ready beside it');
  assert.match(text, /^70 +waiting +.*\(row 48 running\)$/m, 'parallelOk without the approval words is not honoured');
  assert.match(text, /^71 +waiting +.*\(row 48 running\)$/m, 'it may run beside 50, not 48');
  s.lines.length = 0;
  assert.equal(cmdRunRow({ _: ['69'], plan: true }, s.deps), 0);
  assert.match(s.lines.join('\n'), /a start would pass every check/);
  assert.equal(s.calls.at(-1).env.BENCH_BESIDE_ROW, '48', 'the job is told the row it runs beside');
  s.lines.length = 0;
  assert.equal(cmdRunRow({ _: ['70'], plan: true }, s.deps), 0);
  assert.match(s.lines.join('\n'), /a start would refuse: row 48 is running \(pid 11\): one paid row at a time/);
  assert.equal(s.calls.at(-1).env.BENCH_BESIDE_ROW, undefined);
  assert.equal(cmdRunRow({ _: ['70'] }, s.deps), 1, 'a start refuses');
  fs.writeFileSync(s.rowsFile, JSON.stringify({ rows: [row('1', { parallelOk: '48' })] }));
  assert.throws(() => loadRows(s.rowsFile), /parallelOk must be a list of row ids/);
});

test('the owner order decides next: the running row first, then the next unfinished one named after it, whatever the sheet order', () => {
  const rows = [row('3'), row('48'), row('50'), row('51', { needs: ['50'] })];
  const of = (a, b, c, d) => new Map([['3', { state: a, why: '' }], ['48', { state: b, why: '' }], ['50', { state: c, why: '' }], ['51', { state: d, why: d === 'waiting' ? 'waits for row 50' : '' }]]);
  const order = ['48', '50', '51', '52'];
  assert.match(renderRows(rows, of('ready', 'running', 'ready', 'waiting'), order), /next: bench run-row 50 \(after 48\)$/);
  assert.match(renderRows(rows, of('ready', 'done', 'ready', 'waiting'), order), /next: bench run-row 50$/);
  assert.match(renderRows(rows, of('ready', 'done', 'running', 'waiting'), order), /next in order: 51 is waiting \(waits for row 50\)$/);
  assert.match(renderRows(rows, of('ready', 'done', 'done', 'done'), order), /next: bench run-row 3$/);
  assert.match(renderRows(rows, of('ready', 'ready', 'ready', 'waiting'), []), /next: bench run-row 3$/);
});

test('row 51 waits on row 50 (the owner order is now 12-18\'s, pinned in the rows 71 and 71b test)', () => {
  const rows = loadRows(REAL_ROWS);
  assert.deepEqual(rows.find((r) => r.id === '51').needs, ['50']);
});

test('row 48b (D-441) judges the 19 redo tasks on one bundle at a time inside row 48\'s caps, with its own done file, and is approved in words', () => {
  const rows = loadRows(REAL_ROWS);
  const [r48, r48b] = ['48', '48b'].map((id) => rows.find((r) => r.id === id));
  assert.deepEqual(r48b.caps, r48.caps, 'the same caps: its spend counts with row 48\'s since the first start');
  assert.equal(r48b.env.JUDGE_PARALLEL, '1');
  assert.deepEqual(r48b.overrides, { parallel: 'JUDGE_PARALLEL' });
  assert.match(r48b.env.REDO_TASKS, /redo-d441-tasks\.txt$/);
  assert.notEqual(r48b.done.file, r48.done.file, 'row 48\'s done file is not its own');
  assert.match(r48b.approved, /owner 12-10/);
  const list = fs.readFileSync(path.join(__dirname, '..', '..', 'ops', 'workspace', 'redo-d441-tasks.txt'), 'utf8').split('\n').filter(Boolean);
  assert.equal(list.length, 19);
});

test('row 58 is one blind Ergo doc call on the 12-12 packet v2, reserved at the measured Ergo doc worst and settled, cap 7, approved by the owner 12-13', () => {
  const r = loadRows(REAL_ROWS).find((x) => x.id === '58');
  assert.equal(r.script, 'bench/ops/workspace/debt-paid/run.sh');
  assert.deepEqual(r.args, ['R58', '--go', '--call-worst', '7', '{caps}']);
  assert.deepEqual(r.planArgs, ['R58', '--plan', '--call-worst', '7', '{caps}']);
  assert.deepEqual(r.caps, [{ via: 'arg', flag: '--cap', value: 7, unit: 'credits' }]);
  assert.match(r.approved, /^owner 12-13 about 14:27 UTC: ran 'bench run-row 58'/);
  assert.deepEqual(r.needsFile.map((f) => f.path), ['{WS}/reports/skill-fix-review-packet-2026-12-12.md']);
  assert.equal(r.done.file, '{WS}/reports/skill-fix-review-ergo-2026-12-12.md');
  const dir = path.join(__dirname, '..', '..', 'ops', 'workspace', 'debt-paid');
  const jobs = fs.readFileSync(path.join(dir, 'jobs.txt'), 'utf8').split('\n').filter((l) => !l.startsWith('#') && /^\S+ R58\b|^R58 /.test(l));
  assert.deepEqual(jobs, ['cap R58 7', 'measured R58', 'settle R58', 'docout R58 E1 reports/skill-fix-review-ergo-2026-12-12.md',
    'R58 E1 doc amazon-ergo - reports/skill-fix-review-packet-2026-12-12.md']);
  const measured = fs.readFileSync(path.join(dir, 'measured.txt'), 'utf8');
  // 12-16 (D-467): row 64's Ergo doc call settled at 10.747 over the 7 all three rows used, so the measured worst is 11 and a
  // settle job reserves 1.5 x that, 17: a rerun of rows 58, 60 or 64 at cap 7 is refused at --plan with the 17 it needs.
  assert.match(measured, /^amazon-ergo doc small 11 /m);
});

test('a job.js row whose stages call Bedrock (checklists, judge) refuses, in --plan too, until it names an AWS profile (12-15: 56-b1 stopped at its checklists)', () => {
  const job = (id, extra) => row(id, { script: 'scripts/bench/job.js', args: ['{each}'], planArgs: ['{each}', '--dry-run'], each: [['pairs', '--config', 'cfg.json'], ['judge', '--config', 'cfg.json']], ...extra });
  const s = setUp([job('a'), job('b', { env: { AWS_PROFILE: 'default' } }), job('c', { each: [['pairs', '--config', 'cfg.json']] })]);
  fs.mkdirSync(path.join(s.ws, 'worktrees', 'co', 'scripts', 'bench'), { recursive: true });
  fs.writeFileSync(path.join(s.ws, 'worktrees', 'co', 'scripts', 'bench', 'job.js'), '');
  const refused = (id, plan) => { s.lines.length = 0; cmdRunRow({ _: [id], plan }, s.deps); return s.lines.join('\n'); };
  assert.match(refused('a', true), /a start would refuse: .*row a names no AWS profile/);
  assert.match(refused('a', false), /row a names no AWS profile/);
  assert.equal(s.calls.filter((c) => !c.args.includes('--dry-run')).length, 0, 'nothing paid started');
  assert.doesNotMatch(refused('b', true), /AWS profile/);
  assert.doesNotMatch(refused('c', true), /AWS profile/, 'a row of answers only calls no Bedrock judge');
  const c = buildCommands(loadRows(s.rowsFile).find((r) => r.id === 'b'), { ws: s.ws, plan: false });
  assert.equal(c[0].env.AWS_PROFILE, 'default', 'the profile reaches the job');
});

test('every real job.js row with a checklists or judge stage names the AWS profile 56a ran with, "default" (12-15)', () => {
  for (const r of loadRows(REAL_ROWS).filter((x) => /job\.js$/.test(x.script || '') && (x.each || []).some((e) => ['checklists', 'judge'].includes(e[0])))) {
    assert.equal((r.env || {}).AWS_PROFILE, 'default', `row ${r.id}`);
  }
});

test('row 46b writes the 23 group-e baselines against today\'s main 715c8f2d8 (12-14), its approval unchanged', () => {
  const r = loadRows(REAL_ROWS).find((x) => x.id === '46b');
  // 12-16 20:19: mux-dispatch's batches were dropped under 5 by D-471 (the fixer was not told every prompt problem), so
  // both are asked fresh; cmux-dispatch b's write was broken JSON and is asked again by the resume. Needs 6661ffcde or later.
  const redo = ['--redo-batch', 'mux-dispatch:a', '--redo-batch', 'mux-dispatch:b'];
  assert.deepEqual(r.args, ['--set', 'group-e', '--against', '715c8f2d8', ...redo, '{caps}']);
  assert.deepEqual(r.planArgs, ['--set', 'group-e', '--against', '715c8f2d8', ...redo, '--dry-run']);
  assert.equal(r.approved, 'owner 12-08 release freeze');
  assert.deepEqual(r.caps, [{ via: 'arg', flag: '--cap-credits', value: 3105, unit: 'credits' }]);
});

test('row 66 asks again only grok\'s cached judgments of rows 54, 56a and 56-b1, from its own checkout on their data; not approved, cap $41 (12-16)', () => {
  const rows = loadRows(REAL_ROWS);
  const r = rows.find((x) => x.id === '66');
  assert.equal(r.approved, "owner 12-16 21:15 UTC: 'Approve row 66 at a $41 cap'");
  assert.equal(r.env.AWS_PROFILE, 'default');
  assert.equal(r.pinSkills.ref, '715c8f2d820585523534d5839d36cd46e3194183', 'the skills tree 56a and 56-b1 ran on');
  // 12-17: its own skills checkout. r56-skills moved to 477fa68cf for 56-b2, so its answers read as stale there.
  assert.equal(r.pinSkills.checkout, 'r66-skills');
  assert.equal(JSON.parse(fs.readFileSync(path.join(__dirname, '../../ops/row56/config-66a.json'), 'utf8')).skills_root, '../r66-skills');
  // The owner's $41 is the row's own stop across both ledgers: every stage reserves 1.5 x the measured worst grok call
  // (0.1105, 56a) in one row ledger capped at 41 before each call.
  for (const e of r.each)
    assert.deepEqual(e.slice(-8), ['--row-cap', '41', '--row-ledger', 'worktrees/r66-bench/bench/out/row66-ledger.jsonl', '--call-worst', '0.1105', '--redo-cached', 'grok'], JSON.stringify(e));
  // Its 56 stages book into the ledger 56-b2 and 56-b3 share: the 56 configs after it carry its whole 41 on top.
  const cap = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, '../../ops/row56', name), 'utf8')).total_cap_usd;
  // 12-25: 56-b3's own USD cap 70 -> 80 (owner), so the configs from 56-b3 on carry 10 more.
  assert.deepEqual(['config-56-b2.json', 'config-66a.json', 'config-56-b3.json', 'config-56-b4.json'].map(cap), [157, 198, 278, 353]);
  assert.deepEqual(r.caps, [{ via: 'fixed', value: 41, unit: 'USD' }]);
  assert.equal(r.checkout, 'r66-bench');
  assert.deepEqual(r.needs, ['56-b2']);
  assert.equal(r.each.length, 29);
  for (const e of r.each) {
    assert.equal(e[0], 'judge');
    assert.deepEqual(e.slice(-2), ['--redo-cached', 'grok'], JSON.stringify(e));
    assert.ok(['worktrees/r56-bench', 'worktrees/r54-bench'].includes(e[e.indexOf('--root') + 1]), JSON.stringify(e));
    assert.match(e[e.indexOf('--config') + 1], /^worktrees\/r66-bench\/bench\/ops\/row5[46]\//);
  }
});

test('row 67 tests the design-quality-check fix against the current text and no skill on the 16 old tasks and the writing-gate set, approved at 120 credits + $14, after row 66 and its control PASS (12-17)', () => {
  const r = loadRows(REAL_ROWS).find((x) => x.id === '67');
  assert.equal(r.approved, "owner 12-17 about 05:30 UTC: 'Approve row 67 at 120 credits + $14'");
  assert.deepEqual(r.caps, [{ via: 'fixed', value: 120, unit: 'credits' }, { via: 'fixed', value: 14, unit: 'USD' }]);
  // 12-17 (owner): the row tests a draft fix, so it does not wait for #697 to merge; the ref pins its head (row 61 pattern).
  assert.deepEqual(r.pinSkills.prs, []);
  assert.equal(r.pinSkills.ref, '72c3ed4ab28d2f89a9c9a061893130ecd256995d', '#697 with Fable\'s text');
  assert.deepEqual(r.needs, ['66']);
  assert.deepEqual(r.needsFile.map((f) => [f.contains, f.after]), [['Controls: k56-r1 PASS, k56-r2 PASS.', '66']]);
  assert.equal(r.each.length, 28);
  assert.ok(!r.each.some((e) => /convention-control|fixture-d/.test(e.join(' '))), 'the controls come from row 66, not re-run');
  const judges = r.each.filter((e) => e[0] === 'judge');
  assert.equal(judges.length, 12);
  for (const e of judges) assert.equal(e[e.indexOf('--row-cap') + 1], '14', JSON.stringify(e));
  const cfg = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, '../../ops/row67', `config-67${n}.json`), 'utf8'));
  assert.deepEqual(['-main', '-fix-r1', '-fix-r2', 'w-main', 'w-fix'].map((n) => [cfg(n).skills_root, cfg(n).shared_control_run, cfg(n).baselines_root ?? null, cfg(n).kiro_cap_credits, cfg(n).subject_concurrency]),
    [['../r67-skills-main', null, null, 120, 1], ['../r67-skills-fix', 'k67-main-r1', null, 120, 1], ['../r67-skills-fix', 'k67-main-r2', null, 120, 1],
      ['../r67-skills-main', null, 'bench/heldout/r67-main', 120, 1], ['../r67-skills-fix', null, 'bench/heldout/r67-fix', 120, 1]]);
  assert.deepEqual(Object.keys(cfg('-main').models.judges).sort(), ['deepseek', 'grok', 'luna']);
  // Per task type readout: 8 design-review asks and 8 writing-only asks, together the 16 old tasks, each once.
  const tag = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, '../../ops/row67', `report-67-${n}-asks.json`), 'utf8')).only_tasks;
  const [d, w] = [tag('design'), tag('writing')];
  assert.deepEqual([d.length, w.length, new Set([...d, ...w]).size], [8, 8, 16]);
});

test('row 63 is a new clean run as row 9 on today\'s konductor main, judged as row 48 by luna, Ergo and grok, in its own study folder, approved by the owner 12-14', () => {
  const rows = loadRows(REAL_ROWS);
  const [r48, r] = ['48', '63'].map((id) => rows.find((x) => x.id === id));
  assert.equal(r.checkout, 'r63-clean');
  const main = '715c8f2d820585523534d5839d36cd46e3194183';
  assert.equal(r.script, r48.script);
  assert.deepEqual([r.args, r.planArgs], [['full'], ['full', '--plan']]);
  assert.deepEqual(r.env, { STD_REPS: '2', ARM_FROM: main, PANEL: r48.env.PANEL, JUDGE_PARALLEL: '2' });
  assert.deepEqual(r.caps.map((c) => [c.name, c.value, c.unit]), [['CAP', 6120, 'credits'], ['JUDGE_CAP', 14, 'USD'], ['JUDGE_CAP_CREDITS', 4460, 'credits']], 'runs 6,120 + judges 4,460 = 10,580 credits, + $14');
  assert.equal(r.approved, "owner 12-14: 'Approve row 63 cap 10,580 cr + $14' (runs CAP 6,120 credits; judges JUDGE_CAP_CREDITS 4,460 credits + JUDGE_CAP 14 USD)");
  assert.equal(r.detaches, true);
  const study = `/var/tmp/konductor-bench-${main.slice(0, 12)}`;
  assert.notEqual(study, '/var/tmp/konductor-bench-ab452a31e0a0', 'the 12-07 study folder is not touched');
  assert.deepEqual(r.done, { file: `${study}/followup/judge-pool.status`, contains: 'STATUS complete' });
  assert.deepEqual(r.running, { lock: `${study}/wait.lock` });
});

test('row 61 retests frontend-development on 12 new held-out tasks: arms without, old, v1, v2, 2 reps, three non-Claude judges, approved by the owner (12-14 about 04:35 UTC)', () => {
  const { loadConfig } = require('../../../scripts/bench/lib/config');
  const { createLayout } = require('../../../scripts/bench/lib/layout');
  const { loadBaseline } = require('../../../scripts/bench/lib/baseline');
  const { applyConfigToLayout } = require('../../../scripts/bench/lib/layout-config');
  const r = loadRows(REAL_ROWS).find((x) => x.id === '61');
  const repo = path.join(__dirname, '..', '..', '..');
  assert.equal(r.checkout, 'r61-bench');
  assert.equal(r.approved, "owner 12-14 about 04:35 UTC: 'Approve row 61 cap 186 cr + $5'");
  assert.deepEqual(r.continueOnExit, [3]);
  assert.ok(r.caps.some((c) => c.unit === 'credits') && r.caps.some((c) => c.unit === 'USD'));
  const flag = (e, f) => e[e.indexOf(f) + 1];
  assert.deepEqual([...new Set(r.each.map((e) => flag(e, '--run')))],
    ['k61-main-r1', 'k61-v1-r1', 'k61-v2-r1', 'k61-main-r2', 'k61-v1-r2', 'k61-v2-r2']);
  const skillsRoot = { main: '../r61-fe-main', v1: '../r61-fe-v1', v2: '../r61-fe-v2' };
  for (const e of r.each) {
    assert.equal(flag(e, '--skills'), 'frontend-development');
    assert.equal(flag(e, '--root'), 'worktrees/r61-bench');
    const [, arm, rep] = flag(e, '--run').match(/^k61-(main|v1|v2)-r([12])$/);
    const config = loadConfig({ file: path.join(repo, flag(e, '--config').replace('worktrees/r61-bench/', '')) });
    assert.equal(config.skills_root, skillsRoot[arm]);
    assert.equal(config.shared_control_run, arm === 'main' ? null : `k61-main-r${rep}`, 'v1 and v2 share the main run\'s without arm and checklists');
    assert.equal(config.baselines_root, 'bench/heldout/r61');
    assert.equal(config.subject_backend, 'kiro');
    assert.equal(config.subject_concurrency, 1, 'one answer at a time: the cap holds one 15-credit reserve');
    assert.deepEqual(config.models.judges, { luna: 'global.openai.gpt-5.6-luna', deepseek: 'deepseek.v3.2', grok: 'us.xai.grok-4.7' });
    assert.deepEqual(config.judge_backend_by_seat, {}, 'Ergo fallback off');
  }
  // The 12 held-out tasks load, carry no row 54/55 task text, and are new ids.
  const config = { ...loadConfig({ file: path.join(repo, 'bench/ops/row61/config-main-r1.json') }), skills_root: '.' };
  const held = loadBaseline(applyConfigToLayout(createLayout({ root: repo }), config), 'frontend-development');
  assert.deepEqual(held.problems, []);
  const scenarios = held.batches.flatMap((b) => b.tasks.scenarios);
  assert.equal(scenarios.length, 12);
  const old = loadBaseline(createLayout({ root: repo }), 'frontend-development').batches.flatMap((b) => b.tasks.scenarios);
  const oldPrompts = new Set(old.map((s) => s.prompt));
  assert.ok(scenarios.every((s) => /^frontend-development-heldout-r61-\d+$/.test(s.id) && !oldPrompts.has(s.prompt)));
});

test('row 60 is one blind Ergo doc call on the #644 packet, as row 58, in its own job R60, cap 7, approved by the owner', () => {
  const rows = loadRows(REAL_ROWS);
  const [r58, r] = ['58', '60'].map((id) => rows.find((x) => x.id === id));
  assert.equal(r.script, r58.script);
  assert.deepEqual(r.args, ['R60', '--go', '--call-worst', '7', '{caps}']);
  assert.deepEqual(r.planArgs, ['R60', '--plan', '--call-worst', '7', '{caps}']);
  assert.deepEqual(r.caps, r58.caps);
  assert.equal(r.approved, "owner 12-14 about 03:36 UTC: 'Approve the #644 Ergo review, cap 7'");
  assert.notEqual(r.checkout, 'r58-review', 'row 58\'s checkout is never moved');
  assert.deepEqual(r.needsFile.map((f) => f.path), ['{WS}/reports/skill-fix-review-packet-644-2026-12-14.md']);
  assert.equal(r.done.file, '{WS}/reports/skill-fix-review-ergo-644-2026-12-14.md');
  assert.notEqual(r.done.file, r58.done.file);
  const dir = path.join(__dirname, '..', '..', 'ops', 'workspace', 'debt-paid');
  const jobs = fs.readFileSync(path.join(dir, 'jobs.txt'), 'utf8').split('\n').filter((l) => !l.startsWith('#') && /^\S+ R60\b|^R60 /.test(l));
  assert.deepEqual(jobs, ['cap R60 7', 'measured R60', 'settle R60', 'docout R60 E1 reports/skill-fix-review-ergo-644-2026-12-14.md',
    'R60 E1 doc amazon-ergo - reports/skill-fix-review-packet-644-2026-12-14.md']);
});

test('row 65 is the 6-call prompt cache check: one grok outcome judge job on its own run folder, cap $0.60, approved by the owner (12-16)', () => {
  const r = loadRows(REAL_ROWS).find((x) => x.id === '65');
  assert.equal(r.script, 'scripts/bench/job.js');
  assert.equal(r.checkout, 'r65-bench');
  // 12-16: the plan's p90 for the 6 calls is $0.59, so the owner raised the cap from $0.20.
  assert.deepEqual(r.caps, [{ via: 'fixed', value: 0.6, unit: 'USD' }]);
  assert.equal(r.approved, "owner 12-16: 6-call check, cap $0.20; owner 12-16: 'Raise row 65 cap to $0.60'");
  assert.equal(r.env.AWS_PROFILE, 'default');
  assert.deepEqual(r.each, [['judge', '--scale', 'outcome', '--skills', 'adversarial-code-review-pass-schema', '--run', 'k65-cache', '--config', 'worktrees/r65-bench/bench/ops/row65/config-65.json']]);
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'ops', 'row65', 'config-65.json'), 'utf8'));
  assert.deepEqual([config.max_usd, config.total_cap_usd], [0.6, 0.6]);
  assert.deepEqual(config.only_tasks, ['adversarial-code-review-pass-schema-rules-1', 'adversarial-code-review-pass-schema-rules-8']);
  assert.equal(config.models.judges.grok, 'us.xai.grok-4.7');
});

test('row 64 is one blind Ergo doc call on the #688 and #689 packet, as rows 58 and 60, in its own job R64, cap 7, approved by the owner (12-16)', () => {
  const rows = loadRows(REAL_ROWS);
  const [r58, r60, r] = ['58', '60', '64'].map((id) => rows.find((x) => x.id === id));
  assert.equal(r.script, r58.script);
  assert.deepEqual(r.args, ['R64', '--go', '--call-worst', '7', '{caps}']);
  assert.deepEqual(r.planArgs, ['R64', '--plan', '--call-worst', '7', '{caps}']);
  assert.deepEqual(r.caps, r58.caps);
  assert.equal(r.approved, "owner 12-16: 'Build Ergo's review of #688 and #689, cap 7 credits'");
  assert.ok(![r58.checkout, r60.checkout].includes(r.checkout), 'rows 58 and 60 keep their checkouts');
  assert.deepEqual(r.needsFile.map((f) => f.path), ['{WS}/reports/pr688-689-review-packet-ergo-2026-12-16.md']);
  assert.equal(r.done.file, '{WS}/reports/pr688-689-review-ergo-2026-12-16.md');
  const dir = path.join(__dirname, '..', '..', 'ops', 'workspace', 'debt-paid');
  const jobs = fs.readFileSync(path.join(dir, 'jobs.txt'), 'utf8').split('\n').filter((l) => !l.startsWith('#') && /^\S+ R64\b|^R64 /.test(l));
  assert.deepEqual(jobs, ['cap R64 7', 'measured R64', 'settle R64', 'docout R64 E1 reports/pr688-689-review-ergo-2026-12-16.md',
    'R64 E1 doc amazon-ergo - reports/pr688-689-review-packet-ergo-2026-12-16.md']);
});

test('row 70 is Harbor pilot 1 (4 trials through Harbor, one at a time), cap 25 credits by its own stop, after 56-b2, approved by the owner (12-18)', () => {
  const r = loadRows(REAL_ROWS).find((x) => x.id === '70');
  assert.equal(r.approved, "owner 12-18 about 04:15 UTC: 'Approve Harbor pilot 1 at 25 credits'");
  assert.equal(r.script, 'bench/ops/workspace/run-harbor-pilot.js');
  assert.equal(r.checkout, 'r70-harbor');
  assert.deepEqual(r.caps, [{ via: 'arg', flag: '--cap', value: 25, unit: 'credits' }]);
  assert.deepEqual(r.args, ['{caps}']);
  assert.deepEqual(r.planArgs, ['{caps}', '--dry-run']);
  assert.deepEqual(r.needs, ['56-b2'], 'one paid row at a time');
  assert.equal(r.parallelOk, undefined);
});

test('row 68 is one blind Ergo doc call on the design-quality-check packet (#697 at 72c3ed4ab, no Fable verdict), as row 64, own job R68, cap 17, approved by the owner (12-17)', () => {
  const rows = loadRows(REAL_ROWS);
  const [r64, r] = ['64', '68'].map((id) => rows.find((x) => x.id === id));
  assert.equal(r.script, r64.script);
  assert.deepEqual(r.args, ['R68', '--go', '--call-worst', '11', '{caps}']);
  assert.deepEqual(r.planArgs, ['R68', '--plan', '--call-worst', '11', '{caps}']);
  assert.deepEqual(r.caps, [{ via: 'arg', flag: '--cap', value: 17, unit: 'credits' }]);
  assert.equal(r.approved, "owner 12-17 about 06:40 UTC: 'Approve the Ergo review at 17 credits'");
  assert.equal(r.env.AWS_PROFILE, 'default');
  // 12-17 (owner): 46b and 35 share no checkout, job, ledger or file with it; run-row still runs one paid row at a time.
  assert.deepEqual(r.needs, ['56-b2']);
  const packet = '{WS}/reports/design-quality-check-review-packet-2026-12-17.md';
  assert.deepEqual(r.needsFile.map((f) => [f.path, f.contains]), [[packet, '72c3ed4ab']], 'the packet names the pushed #697 head');
  assert.equal(r.done.file, '{WS}/reports/design-quality-check-review-ergo-2026-12-17.md');
  const dir = path.join(__dirname, '..', '..', 'ops', 'workspace', 'debt-paid');
  const jobs = fs.readFileSync(path.join(dir, 'jobs.txt'), 'utf8').split('\n').filter((l) => !l.startsWith('#') && /^\S+ R68\b|^R68 /.test(l));
  assert.deepEqual(jobs, ['cap R68 17', 'measured R68', 'settle R68', 'docout R68 E1 reports/design-quality-check-review-ergo-2026-12-17.md',
    'R68 E1 doc amazon-ergo - reports/design-quality-check-review-packet-2026-12-17.md']);
});

test('row 59 runs only the v3 arm (fa2025d1b, 0ffd0de40), reads the stored row 57 and row 55 arms, and is approved by the owner (12-13 about 19:10 UTC)', () => {
  const { loadConfig } = require('../../../scripts/bench/lib/config');
  const r = loadRows(REAL_ROWS).find((x) => x.id === '59');
  assert.equal(r.script, 'scripts/bench/job.js');
  assert.equal(r.checkout, 'r59-bench');
  assert.equal(r.approved, "owner 12-13 about 19:10 UTC: 'Approve row 59 cap 107 cr + $6'");
  assert.deepEqual(r.caps, [{ via: 'fixed', value: 107, unit: 'credits' }, { via: 'fixed', value: 6, unit: 'USD' }]);
  assert.deepEqual(r.continueOnExit, [3]);
  const flag = (e, f) => e[e.indexOf(f) + 1];
  const all = [...r.each, ...r.eachOff];
  const runs = all.map((e) => flag(e, '--run'));
  assert.ok(runs.every((run) => /^k59-(sp|td)-v3-r[12]$/.test(run)), 'no stored arm (k57-*, k-main-*) is asked again');
  const partB = (e) => /config-b-/.test(flag(e, '--config'));
  assert.ok(r.each.every((e) => !partB(e)) && r.eachOff.every(partB), '12-13: part b is parked (eachOff), part a runs');
  const jobs = all.map((e) => `${e[0]} ${partB(e) ? 'B' : 'A'} ${flag(e, '--run')}`);
  assert.equal(jobs.filter((j) => j.startsWith('pairs A')).length, 4, 'reading A: 4 answer runs on the held-out tasks');
  assert.equal(jobs.filter((j) => j.startsWith('pairs B')).length, 4, 'reading B: 4 answer runs on the stored rules tasks');
  assert.equal(jobs.filter((j) => j.startsWith('judge')).length, 8);
  const repo = path.join(__dirname, '..', '..', '..');
  for (const e of all) {
    const items = partB(e);
    if (e[0] === 'judge') assert.equal(flag(e, '--scale'), items ? 'items' : 'outcome');
    assert.equal(flag(e, '--root'), items ? 'worktrees/r55-bench' : 'worktrees/r57-bench');
    const file = flag(e, '--config');
    assert.match(file, /^worktrees\/r59-bench\/bench\/ops\/row59\/config-[ab]-(sp|td)-v3-r[12]\.json$/);
    const config = loadConfig({ file: path.join(repo, file.replace('worktrees/r59-bench/', '')) });
    const [, part, skill, rep] = file.match(/config-([ab])-(sp|td)-v3-r([12])\.json$/);
    assert.equal(part, items ? 'b' : 'a');
    assert.equal(config.skills_root, `../r59-${skill}-v3`);
    assert.equal(config.shared_control_run, items ? `k-main-r${rep}` : `k57-main-r${rep}`, 'without and old come from the stored run of the same rep');
    assert.equal(config.subject_backend, 'kiro');
    assert.equal(config.subject_concurrency, 1, 'one answer at a time: the cap holds one 15-credit reserve, not three (12-13 stop, exit 5)');
    assert.equal(config.kiro_cap_credits, items ? 239 : 330, '27 credits of cap moved from the r55 ledger to the r57 ledger; the row total stays 107');
    assert.deepEqual(Object.keys(config.models.judges).sort(), ['deepseek', 'grok', 'luna']);
    assert.equal(config.read_b_stale_rules, items);
    assert.equal(config.baselines_root, items ? null : 'bench/heldout/r57');
  }
});

test('renderRows says there is nothing ready when every row is done or locked', () => {
  const text = renderRows([row('1')], new Map([['1', { state: 'done', why: '' }]]));
  assert.match(text, /next: nothing is ready/);
});

test('the CLI: bench rows reads the registry file named by KONDUCTOR_ROWS_FILE; run-row refuses an unknown flag and a missing workspace', () => {
  const s = setUp([row('3')]);
  const env = { ...process.env, KONDUCTOR_WS: s.ws, KONDUCTOR_ROWS_FILE: s.rowsFile };
  const r = spawnSync(process.execPath, [BENCH_JS, 'rows'], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^3 +ready/m);
  const j = spawnSync(process.execPath, [BENCH_JS, 'rows', '--json'], { env, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(j.stdout), [{ id: '3', title: 'row 3', caps: '30 credits', state: 'ready', why: '' }]);
  const bad = spawnSync(process.execPath, [BENCH_JS, 'run-row', '3', '--cap', '99'], { env, encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown flag --cap/);
  const noWs = spawnSync(process.execPath, [BENCH_JS, 'run-row', '3', '--plan'], { env: { ...env, KONDUCTOR_WS: '' }, encoding: 'utf8' });
  assert.equal(noWs.status, 1);
  assert.match(noWs.stderr, /KONDUCTOR_WS/);
});

test('the CLI: run-row 3 --plan runs a real stub script from the checkout with the plan args', () => {
  const s = setUp([row('3', { planArgs: ['--plan', '{caps}'] })]);
  const co = path.join(s.ws, 'worktrees', 'co', 'bench', 'ops', 'workspace');
  fs.writeFileSync(path.join(co, 'run-x.sh'), 'echo "stub ws=$KONDUCTOR_WS args=$*"\n');
  const env = { ...process.env, KONDUCTOR_WS: s.ws, KONDUCTOR_ROWS_FILE: s.rowsFile };
  const r = spawnSync(process.execPath, [BENCH_JS, 'run-row', '3', '--plan'], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`stub ws=${s.ws} args=--plan --cap 30`));
});

test('row 62 is the selection-test pilot: cap trigger --mode proxy, 1 repeat, per skill, no new script, fixed cap = the per-skill budgets, not approved yet', () => {
  const r = loadRows(REAL_ROWS).find((x) => x.id === '62');
  assert.ok(r, 'row 62 is in the registry');
  assert.equal(r.checkout, 'r62-bench');
  assert.equal(r.script, 'bench/runner/bench.js', 'the existing entry, no new script file');
  assert.equal(r.approved, null, 'the cap waits for the owner');
  assert.deepEqual(r.args, ['{each}'], 'no {caps}: the cap is fixed and each entry carries its own --budget-credits');
  assert.deepEqual(r.planArgs, ['{each}', '--dry-run']);
  assert.equal(r.caps.length, 1);
  assert.deepEqual([r.caps[0].via, r.caps[0].unit], ['fixed', 'credits']);
  const flag = (e, f) => e[e.indexOf(f) + 1];
  const skills = ['code-review', 'program-planning', 'trade-off-evaluator', 'decision-research'];
  assert.deepEqual(r.each.map((e) => flag(e, '--cap')), skills.map((s) => `skill:${s}`));
  const repo = path.join(__dirname, '..', '..', '..');
  let sum = 0;
  for (const [i, e] of r.each.entries()) {
    assert.deepEqual(e.slice(0, 2), ['cap', 'trigger']);
    assert.equal(flag(e, '--mode'), 'proxy');
    assert.equal(flag(e, '--reps'), '1');
    assert.equal(flag(e, '--base'), 'main');
    assert.equal(flag(e, '--repo-root'), 'worktrees/r62-bench');
    const pin = require('../../cap/creditledger.js').kiroPin();
    assert.equal(flag(e, '--kiro-bin'), '/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli', 'the pinned build');
    assert.deepEqual([flag(e, '--kiro-bin'), flag(e, '--kiro-sha')], [pin.bin, pin.sha], 'the pin of bench/ops/lib.sh, which cap trigger checks (D-451)');
    assert.equal(flag(e, '--out'), `/var/tmp/konductor-row62/${skills[i]}`, 'outside home');
    const queries = flag(e, '--queries');
    assert.equal(queries, `worktrees/r62-bench/bench/skill-evals/skills/${skills[i]}/queries.json`);
    assert.ok(fs.existsSync(path.join(repo, queries.replace('worktrees/r62-bench/', ''))), `${queries} is in the repository`);
    assert.match(flag(e, '--budget-credits'), /^[1-9]\d*$/);
    assert.ok(!e.includes('--dry-run'), 'the dry run comes from planArgs only');
    sum += Number(flag(e, '--budget-credits'));
  }
  assert.equal(r.caps[0].value, sum, 'the row cap is the sum of the per-skill budgets');
  const cmds = buildCommands(r, { ws: '/ws', plan: true });
  assert.equal(cmds.length, 4);
  assert.equal(cmds[0].args[0], '/ws/worktrees/r62-bench/bench/runner/bench.js');
  assert.ok(cmds.every((c) => c.args.at(-1) === '--dry-run'));
  assert.ok(buildCommands(r, { ws: '/ws', plan: false }).every((c) => !c.args.includes('--dry-run')));
});
