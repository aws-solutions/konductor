// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench run-queue ID ID ... [--plan]` (owner 12-18 20:39): runs the named rows one at a time through the run-row path,
// after any paid row already running ends, and stops at the first row that does not end with exit 0. Its record is
// reports/rows/queue.json. Stubs only: no stage runs, no AWS call, no wait.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { cmdRunQueue, QUEUE_FILE } = require('../lib/rows/queue.js');
const { readRecord, writeRecord } = require('../lib/rows/state.js');

const row = (id, extra = {}) => ({
  id, title: `row ${id}`, checkout: 'co', script: 'job.sh', args: [id], planArgs: [id, '--dry-run'],
  caps: [{ via: 'fixed', value: 10, unit: 'credits' }], approved: 'owner test', ...extra,
});

/**
 * A workspace with `rows`, and deps whose spawn runs nothing: `exits[id]` is the exit a row's stage returns (default 0),
 * `make` the free step's stub. `sleep` runs `onSleep` once per call. `aws` answers the sign-in check.
 */
function setUp(rows, { exits = {}, make = () => 0, aws = { status: 0, stderr: '' }, onSleep = () => {} } = {}) {
  const ws = fs.realpathSync(mkScratch('rows-queue-'));
  fs.mkdirSync(path.join(ws, 'worktrees', 'co'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'worktrees', 'co', 'job.sh'), '');
  const rowsFile = path.join(ws, 'rows.json');
  fs.writeFileSync(rowsFile, JSON.stringify({ rows }));
  const lines = [];
  const spawned = [];
  const deps = {
    ws, rowsFile, procs: () => [], procStart: (pid) => (pid === 4242 ? 'alive' : null), now: () => Date.parse('2026-12-18T21:00:00Z'),
    out: (l) => lines.push(l), err: (l) => lines.push(l), signals: { on() {}, removeListener() {} },
    spawn: (cmd, args) => {
      spawned.push(args);
      if (args.includes('--make')) return { status: make(ws) };
      const id = args[1];
      return { status: args.includes('--dry-run') ? 0 : exits[id] ?? 0 };
    },
    aws: () => aws, sleep: () => onSleep(ws),
  };
  return { ws, rowsFile, lines, spawned, deps, queue: () => JSON.parse(fs.readFileSync(path.join(ws, 'reports', 'rows', QUEUE_FILE), 'utf8')) };
}

const starts = (s) => s.spawned.filter((a) => !a.includes('--dry-run') && !a.includes('--make')).map((a) => a[1]);

test('--plan lists each row with its cap, expected spend and hours, runs each row plan dry, and totals; nothing starts', () => {
  const s = setUp([row('a', { expected: [{ value: 6, unit: 'credits' }], hours: 2 }), row('b', { caps: [{ via: 'fixed', value: 5, unit: 'USD' }], expected: [{ value: 3, unit: 'USD' }], hours: 1.5 })]);
  assert.equal(cmdRunQueue({ _: ['a', 'b'], plan: true }, s.deps), 0);
  const text = s.lines.join('\n');
  assert.match(text, /^1\. a: row a; cap 10 credits; expected 6 credits; ~2 h$/m);
  assert.match(text, /^2\. b: row b; cap 5 USD; expected 3 USD; ~1\.5 h$/m);
  assert.match(text, /^queue: 2 rows; worst case 10 credits \+ 5 USD; expected 6 credits \+ 3 USD; ~3\.5 h$/m);
  assert.deepEqual(starts(s), []);
  assert.deepEqual(s.spawned.map((a) => a[1]), ['a', 'b'], 'each plan ran dry');
  assert.ok(!fs.existsSync(path.join(s.ws, 'reports', 'rows', QUEUE_FILE)), 'a plan writes no queue record');
  assert.equal(readRecord(s.ws, 'a'), null);
});

// 12-18 row 71: a stopped row resumes from the queue with the args rows.json gives it (here --redo-batch), and a row that
// needs it starts only after it ends 0: `run-queue 71 71b 66 67 70:again` is one start.
test('a stopped row with a --redo-batch in its rows.json args runs first with those args, then the row that needs it', () => {
  const s = setUp([row('a', { args: ['a', '--redo-batch', 'x:b'], planArgs: ['a', '--redo-batch', 'x:b', '--dry-run'] }), row('b', { needs: ['a'] })]);
  writeRecord(s.ws, 'a', { started: 'x', ended: 'y', exit: 2 });
  assert.equal(cmdRunQueue({ _: ['a', 'b'] }, s.deps), 0, s.lines.join('\n'));
  assert.deepEqual(starts(s), ['a', 'b']);
  const runA = s.spawned.find((x) => x[1] === 'a' && !x.includes('--dry-run'));
  assert.deepEqual(runA.slice(1), ['a', '--redo-batch', 'x:b']);
  assert.ok(s.spawned.some((x) => x[1] === 'a' && x.includes('--dry-run') && x.includes('--redo-batch')), 'its plan ran dry with the redo too');
});

test('the rows run one at a time, in order, each with its run record, and the queue record ends with every exit', () => {
  const s = setUp([row('a'), row('b', { needs: ['a'] })]);
  assert.equal(cmdRunQueue({ _: ['a', 'b'] }, s.deps), 0);
  assert.deepEqual(starts(s), ['a', 'b']);
  assert.equal(readRecord(s.ws, 'a').exit, 0);
  assert.equal(readRecord(s.ws, 'b').exit, 0);
  const q = s.queue();
  assert.deepEqual(q.rows, ['a', 'b']);
  assert.deepEqual(q.results.map((r) => [r.id, r.exit]), [['a', 0], ['b', 0]]);
  assert.equal(q.current, null);
  assert.equal(q.stop, null);
  assert.ok(q.ended);
});

test('a paid row already running is waited for by its run record; the queue starts after it ends with exit 0', () => {
  let slept = 0;
  const s = setUp([row('r'), row('a')], { onSleep: (ws) => { slept++; writeRecord(ws, 'r', { started: 'x', pid: 4242, pidStart: 'alive', ended: 'y', exit: 0 }); } });
  writeRecord(s.ws, 'r', { started: 'x', pid: 4242, pidStart: 'alive' });
  assert.equal(cmdRunQueue({ _: ['a'] }, s.deps), 0);
  assert.equal(slept, 1);
  assert.deepEqual(starts(s), ['a']);
  assert.match(s.lines.join('\n'), /waiting for row r \(pid 4242\) to end/);
});

test('a running row that ends with a non-zero exit stops the queue before its first row', () => {
  const s = setUp([row('r'), row('a')], { onSleep: (ws) => writeRecord(ws, 'r', { started: 'x', pid: 4242, pidStart: 'alive', ended: 'y', exit: 2, stop: 'STOP (cap): over' }) });
  writeRecord(s.ws, 'r', { started: 'x', pid: 4242, pidStart: 'alive' });
  assert.equal(cmdRunQueue({ _: ['a'] }, s.deps), 1);
  assert.deepEqual(starts(s), []);
  assert.match(s.queue().stop, /row r ended with exit 2: STOP \(cap\): over/);
});

test('the queue stops at the first row that exits non-zero, and the later rows never start', () => {
  const s = setUp([row('a'), row('b'), row('c')], { exits: { b: 4 } });
  assert.equal(cmdRunQueue({ _: ['a', 'b', 'c'] }, s.deps), 4);
  assert.deepEqual(starts(s), ['a', 'b']);
  const q = s.queue();
  assert.deepEqual(q.results.map((r) => [r.id, r.exit]), [['a', 0], ['b', 4]]);
  assert.match(q.stop, /^row b exited 4/);
});

test('a refused start (here a cap nobody approved) or a plan that fails stops the queue', () => {
  const s = setUp([row('a', { approved: null }), row('b')]);
  assert.equal(cmdRunQueue({ _: ['a', 'b'] }, s.deps), 1);
  assert.deepEqual(starts(s), []);
  assert.match(s.queue().stop, /^row a was refused: cap not approved/);
});

test('a needed file that a free step writes: the queue runs the step, and starts the row only when the file shows it', () => {
  const need = (ok) => [{ path: '{WS}/out/reps.md', contains: 'Controls: PASS', after: 'a', why: 'the controls report shows PASS', make: { checkout: 'co', script: 'job.sh', args: ['--make'] } }];
  // The file's mtime is set a second ahead: a file system's coarse clock can stamp a write a few ms before Date.now() read
  // the row's ended time, and the real step runs minutes after the row.
  const write = (text) => (ws) => {
    const file = path.join(ws, 'out', 'reps.md');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    fs.utimesSync(file, new Date(), new Date(Date.now() + 1000));
    return 0;
  };
  const ok = setUp([row('a'), row('b', { needs: ['a'], needsFile: need() })], { make: write('Controls: PASS') });
  assert.equal(cmdRunQueue({ _: ['a', 'b'] }, ok.deps), 0);
  assert.deepEqual(starts(ok), ['a', 'b']);
  assert.ok(ok.spawned.some((a) => a.includes('--make')));
  const bad = setUp([row('a'), row('b', { needs: ['a'], needsFile: need() })], { make: write('Controls: FAIL') });
  assert.equal(cmdRunQueue({ _: ['a', 'b'] }, bad.deps), 1);
  assert.deepEqual(starts(bad), ['a']);
  assert.match(bad.queue().stop, /^row b: waits for: the controls report shows PASS/);
});

test('a needed file with no free step stops the queue with its reason', () => {
  const s = setUp([row('b', { needsFile: [{ path: '{WS}/missing.md', why: 'the owner signs the file' }] })]);
  assert.equal(cmdRunQueue({ _: ['b'] }, s.deps), 1);
  assert.deepEqual(starts(s), []);
  assert.match(s.queue().stop, /row b: waits for: the owner signs the file/);
});

// 12-21 14:56: the owner's run-queue 71b 70:again was gone by 15:02 with no ended and no stop in queue.json, and 71b
// never started: it died between "current: 71b" and run-row's first record, with no handler and no catch.
test('a signal while the queue runs stamps ended and a stop line naming the signal and row, and starts nothing more', () => {
  const handlers = {};
  const s = setUp([row('a'), row('b')]);
  s.deps.signals = { on(sig, h) { handlers[sig] = h; }, removeListener(sig) { delete handlers[sig]; } };
  const spawn = s.deps.spawn;
  // The SIGHUP of a closed terminal arrives while row a's plan stage runs.
  s.deps.spawn = (cmd, args, o) => { if (args.includes('--dry-run') && args[1] === 'a') handlers.SIGHUP?.(); return spawn(cmd, args, o); };
  assert.equal(cmdRunQueue({ _: ['a', 'b'] }, s.deps), 129);
  assert.deepEqual(starts(s), [], 'no row starts after the signal');
  const q = s.queue();
  assert.ok(q.ended, 'ended is stamped');
  assert.match(q.stop, /^run-queue stopped by SIGHUP during row a/);
  assert.deepEqual(Object.keys(handlers), [], 'the handlers are removed');
});

test('an error the queue does not expect stamps ended and a stop line with its message, and exits 1', () => {
  const s = setUp([row('a')]);
  s.deps.aws = () => { throw new Error('spawnSync aws ENOMEM'); };
  assert.equal(cmdRunQueue({ _: ['a'] }, s.deps), 1);
  const q = s.queue();
  assert.ok(q.ended);
  assert.match(q.stop, /^run-queue crashed during row a: spawnSync aws ENOMEM/);
});

test('a failed AWS sign-in check stops the queue with "run mwinit" before the row starts', () => {
  const s = setUp([row('a')], { aws: { status: 255, stderr: 'An error occurred (ExpiredToken) when calling the GetCallerIdentity operation\n' } });
  assert.equal(cmdRunQueue({ _: ['a'] }, s.deps), 1);
  assert.deepEqual(starts(s), []);
  assert.match(s.queue().stop, /^AWS sign-in check failed before row a: An error occurred \(ExpiredToken\).*; run mwinit/);
});

// 12-21 00:19: `70:again` reached the pilot without --again, so it resumed, skipped all 4 done trials and exited 0.
test('an ID:again entry hands the row its againArgs; a row with none is refused, since its script would only resume', () => {
  const s = setUp([row('d', { againArgs: ['--again'] }), row('e')]);
  for (const id of ['d', 'e']) writeRecord(s.ws, id, { started: 'x', pid: 1, pidStart: 'old', ended: 'y', exit: 0 });
  assert.equal(cmdRunQueue({ _: ['d:again'] }, s.deps), 0);
  assert.deepEqual(s.spawned.map((a) => a.slice(1)), [['d', '--dry-run', '--again'], ['d', '--again']]);
  assert.equal(cmdRunQueue({ _: ['e:again'] }, s.deps), 1);
  assert.match(s.queue().stop, /row e was refused: row e has no againArgs in rows\.json, so its script would resume and skip every finished step/);
  assert.equal(cmdRunQueue({ _: ['e:again'], plan: true }, s.deps), 1);
});

test('an entry ID:again runs a done row once more (run-row --again), and the plan shows it; a done row without it is refused', () => {
  const s = setUp([row('a'), row('d', { againArgs: ['--again'] })]);
  writeRecord(s.ws, 'd', { started: 'x', pid: 1, pidStart: 'old', ended: 'y', exit: 0 });
  assert.equal(cmdRunQueue({ _: ['a', 'd:again'], plan: true }, s.deps), 0);
  assert.match(s.lines.join('\n'), /^2\. d --again: row d; cap 10 credits/m);
  assert.doesNotMatch(s.lines.join('\n'), /already done/);
  assert.equal(cmdRunQueue({ _: ['a', 'd:again'] }, s.deps), 0);
  assert.deepEqual(starts(s), ['a', 'd']);
  assert.deepEqual(s.queue().rows, ['a', 'd:again']);
  const t = setUp([row('d')]);
  writeRecord(t.ws, 'd', { started: 'x', pid: 1, pidStart: 'old', ended: 'y', exit: 0 });
  assert.equal(cmdRunQueue({ _: ['d'] }, t.deps), 1);
  assert.match(t.queue().stop, /row d was refused: row d is already done; run it again with --again/);
  assert.equal(cmdRunQueue({ _: ['d:twice'] }, t.deps), 1);
  assert.match(t.lines.join('\n'), /d:twice: an entry is ID or ID:again/);
});

test('an unknown row or a second live queue is refused, and nothing starts', () => {
  const s = setUp([row('a')]);
  assert.equal(cmdRunQueue({ _: ['a', 'zz'] }, s.deps), 1);
  assert.match(s.lines.join('\n'), /no row zz/);
  fs.mkdirSync(path.join(s.ws, 'reports', 'rows'), { recursive: true });
  fs.writeFileSync(path.join(s.ws, 'reports', 'rows', QUEUE_FILE), JSON.stringify({ rows: ['a'], pid: 4242, pidStart: 'alive' }));
  assert.equal(cmdRunQueue({ _: ['a'] }, s.deps), 1);
  assert.match(s.lines.join('\n'), /a queue is already running \(pid 4242\)/);
  assert.deepEqual(starts(s), []);
});

test('the real queue 71b 66 67 names caps, expected spend and hours for each row', () => {
  const { loadRows } = require('../lib/rows/registry.js');
  const rows = loadRows();
  for (const id of ['71b', '66', '67']) {
    const r = rows.find((x) => x.id === id);
    assert.ok(r.expected?.length && r.hours > 0, `row ${id} names expected and hours`);
  }
  assert.ok(rows.find((x) => x.id === '67').needsFile[0].make, 'row 67 names the free step that writes its controls report');
  // 12-20 18:22: the step had no --config, so report looked for r56-bench/bench/config.json and exited 64.
  const args = rows.find((x) => x.id === '67').needsFile[0].make.args;
  assert.equal(args[args.indexOf('--config') + 1], '{WS}/worktrees/r66-bench/bench/ops/row56/config-66a.json');
});

test('a free step that exits non-zero stops the queue with its exit code named, not only the file it waits for', () => {
  const need = [{ path: '{WS}/out/reps.md', contains: 'Controls: PASS', after: 'a', why: 'the controls report shows PASS', make: { checkout: 'co', script: 'job.sh', args: ['--make'] } }];
  const s = setUp([row('a'), row('b', { needs: ['a'], needsFile: need })], { make: () => 64 });
  assert.equal(cmdRunQueue({ _: ['a', 'b'] }, s.deps), 1);
  assert.deepEqual(starts(s), ['a']);
  assert.match(s.queue().stop, /^row b: waits for: the controls report shows PASS \(its free step exited 64\)/);
});
