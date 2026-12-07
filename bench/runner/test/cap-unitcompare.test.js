// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-419 (bench/cap/unitcompare.js): the trim arm read against the whole-file arm, the tasks that name the dropped piece
// scored apart, and the quick-depth repeat as a noise figure. Free: the stub provider and files only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, write } = require('./helpers.js');
const { runUnitStage, cmdUnitStage } = require('../../cap/unitstage.js');
const { unitManifest } = require('../../cap/units.js');
const { compareUnitRecords, renderComparison, pieceTasks } = require('../../cap/unitcompare.js');
const { readUnitRecord } = require('../../cap/unitrecord.js');
const { spawnSync } = require('node:child_process');

const spec = (name, extra = {}) => JSON.stringify({ name, config: { description: `${name} desc`, systemPrompt: `You are ${name}.` },
  dependencies: { skills: { skillNames: [] }, agentSops: { agentSopNames: [] }, context: { contextNames: extra.contexts ?? [] }, subagents: { agentNames: extra.subagents ?? [] } } });

/** A tree with a two-piece context file; tasks b1-0..b1-3 name piece "risks", the others name "summary" or none. */
function rig() {
  const root = tmp();
  const repo = path.join(root, 'repo');
  write(path.join(repo, 'agents', 'konductor.agent-spec.json'), spec('konductor', { contexts: ['k-rules.md'], subagents: ['k-dev'] }));
  write(path.join(repo, 'agents', 'k-dev.agent-spec.json'), spec('k-dev', { contexts: ['k-rules.md'] }));
  write(path.join(repo, 'context', 'k-rules.md'), '# Rules\n\n## Summary\n\nEnd with `SUMMARY:`.\n\n## Risks\n\nList `RISKS:`.\n');
  const baselines = path.join(root, 'unit-baselines');
  const sha = unitManifest({ repo, kind: 'context', name: 'k-rules' }).sha256;
  const tasks = (batch) => Array.from({ length: 8 }, (_, i) => ({ id: `${batch}-${i}`, prompt: `Plan change ${batch} ${i}.`, rubric: ['The answer has a `SUMMARY:` line.', 'The answer lists `RISKS:`.', 'The plan is in order.'],
    ...(batch === 'b1' && i < 4 ? { piece: 'risks' } : batch === 'b1' && i < 6 ? { piece: ['summary', 'risks'] } : {}) }));
  write(path.join(baselines, 'context-k-rules', 'baseline.json'), JSON.stringify({
    format_version: 1, kind: 'context', name: 'k-rules', unit_sha256: sha, source: { commit: null, writtenBy: 'test', reviewedBy: 'test' },
    batches: [{ batch: 'b1', tasks: tasks('b1') }, { batch: 'b2', tasks: tasks('b2') }],
  }));
  const base = { kind: 'context', name: 'k-rules', repo, outDir: path.join(root, 'out'), baselinesDir: baselines, depths: ['quick'] };
  return { root, repo, baselines, base, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('pieceTasks lists the baseline tasks that name a piece, as a string or in an array', () => {
  const r = rig();
  try {
    const b = JSON.parse(fs.readFileSync(path.join(r.baselines, 'context-k-rules', 'baseline.json'), 'utf8'));
    assert.deepEqual(pieceTasks(b, 'risks'), ['b1-0', 'b1-1', 'b1-2', 'b1-3', 'b1-4', 'b1-5']);
    assert.deepEqual(pieceTasks(b, 'summary'), ['b1-4', 'b1-5']);
    assert.deepEqual(pieceTasks(b, 'nope'), []);
  } finally { r.cleanup(); }
});

test('the comparison prints each task gap whole and trimmed, the piece tasks apart, and the mean difference of each group', () => {
  const r = rig();
  try {
    const whole = runUnitStage({ ...r.base, runId: 'stub-whole' });
    const trim = runUnitStage({ ...r.base, runId: 'stub-whole', dropPiece: 'risks' });
    const c = compareUnitRecords({ whole: [readUnitRecord(whole.file)], trim: [readUnitRecord(trim.file)], baselinesDir: r.baselines });
    assert.equal(c.piece, 'risks');
    assert.equal(c.rows.length, 16);
    assert.deepEqual(c.rows.filter((x) => x.onPiece).map((x) => x.task), ['b1-0', 'b1-1', 'b1-2', 'b1-3', 'b1-4', 'b1-5']);
    const row = c.rows[0];
    assert.equal(typeof row.whole.A, 'number');
    assert.equal(row.diff.A, row.trim.A - row.whole.A);
    assert.equal(c.groups.piece.tasks, 6);
    assert.equal(c.groups.other.tasks, 10);
    assert.equal(c.groups.all.tasks, 16);
    assert.ok(c.groups.piece.diff.A < 0, 'the stub agent no longer follows the removed rule on the tasks that name it');
    const md = renderComparison(c);
    assert.match(md, /trim "risks" against the whole file/);
    assert.match(md, /tasks that name "risks" \(6\)/);
    assert.match(md, /\| b1-0 \| yes \|/);
    assert.match(md, /No repeat given: noise is not measured/);
  } finally { r.cleanup(); }
});

test('a record of another unit version, a trim given as the whole arm, or two trims of different pieces is refused', () => {
  const r = rig();
  try {
    const whole = readUnitRecord(runUnitStage({ ...r.base, runId: 'stub-a' }).file);
    const trim = readUnitRecord(runUnitStage({ ...r.base, runId: 'stub-a', dropPiece: 'risks' }).file);
    const other = readUnitRecord(runUnitStage({ ...r.base, runId: 'stub-a', dropPiece: 'summary' }).file);
    const args = { baselinesDir: r.baselines };
    assert.throws(() => compareUnitRecords({ ...args, whole: [trim], trim: [trim] }), /is a trim record; the whole-file arm has none/);
    assert.throws(() => compareUnitRecords({ ...args, whole: [whole], trim: [whole] }), /is not a trim record/);
    assert.throws(() => compareUnitRecords({ ...args, whole: [whole], trim: [trim, other] }), /trims "summary" but the first trims "risks"/);
    assert.throws(() => compareUnitRecords({ ...args, whole: [whole], trim: [{ ...trim, unit: { ...trim.unit, sha256: '0'.repeat(64) } }] }), /another unit version/);
  } finally { r.cleanup(); }
});

test('two repeats of each arm give a noise figure and the days between whole and trim answers are flagged', () => {
  const r = rig();
  try {
    const rec = (runId, extra = {}) => readUnitRecord(runUnitStage({ ...r.base, runId, ...extra }).file);
    const w1 = rec('stub-n', { createdAt: '2026-12-01T10:00:00Z' });
    const w2 = rec('stub-n', { repeat: 2, createdAt: '2026-12-01T10:30:00Z' });
    const t1 = rec('stub-n', { dropPiece: 'risks', createdAt: '2026-12-03T10:00:00Z' });
    const t2 = rec('stub-n', { dropPiece: 'risks', repeat: 2, createdAt: '2026-12-03T10:30:00Z' });
    assert.equal(w2.repeat, 2);
    assert.equal(w1.repeat, undefined);
    const c = compareUnitRecords({ whole: [w1, w2], trim: [t1, t2], baselinesDir: r.baselines });
    assert.equal(c.noise.whole.pairs, 16);
    assert.equal(typeof c.noise.trim.meanAbs.A, 'number');
    assert.equal(c.windowDays, 2);
    const md = renderComparison(c);
    assert.match(md, /Noise between repeats/);
    assert.match(md, /whole-file and trim answers are 2 day\(s\) apart/);
    assert.throws(() => compareUnitRecords({ whole: [w1, w1], trim: [t1], baselinesDir: r.baselines }), /the same repeat twice/);
  } finally { r.cleanup(); }
});

test('without a piece field on the baseline tasks the piece group says so instead of reading as empty', () => {
  const r = rig();
  try {
    const f = path.join(r.baselines, 'context-k-rules', 'baseline.json');
    const b = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const batch of b.batches) for (const t of batch.tasks) delete t.piece;
    write(f, JSON.stringify(b));
    const whole = readUnitRecord(runUnitStage({ ...r.base, runId: 'stub-p' }).file);
    const trim = readUnitRecord(runUnitStage({ ...r.base, runId: 'stub-p', dropPiece: 'risks' }).file);
    const c = compareUnitRecords({ whole: [whole], trim: [trim], baselinesDir: r.baselines });
    assert.equal(c.groups.piece.tasks, 0);
    assert.match(renderComparison(c), /No baseline task names "risks"; the per-piece reading needs a piece field on its tasks/);
  } finally { r.cleanup(); }
});

test('cap unit-stage --whole F --trim G prints the comparison and writes it beside the trim record', () => {
  const r = rig();
  const log = console.log;
  try {
    const whole = runUnitStage({ ...r.base, runId: 'stub-c' });
    const trim = runUnitStage({ ...r.base, runId: 'stub-c', dropPiece: 'risks' });
    const lines = [];
    console.log = (m) => lines.push(m);
    try { cmdUnitStage({ whole: whole.file, trim: trim.file, baselines: r.baselines }); } finally { console.log = log; }
    const out = trim.file.replace(/\.json$/, '.compare.md');
    assert.ok(fs.existsSync(out));
    assert.match(lines.join('\n'), /trim "risks" against the whole file/);
    assert.equal(fs.readFileSync(out, 'utf8').includes('trim "risks" against the whole file'), true);
    assert.throws(() => cmdUnitStage({ whole: whole.file, baselines: r.baselines }), /--whole and --trim go together/);
  } finally { console.log = log; r.cleanup(); }
});

test('the real bench.js accepts --whole, --trim and --repeat (their flags are registered)', () => {
  const r = rig();
  try {
    const bench = path.join(__dirname, '..', 'bench.js');
    const run = (...a) => spawnSync(process.execPath, [bench, 'cap', 'unit-stage', '--kind', 'context', '--unit', 'k-rules', '--repo-root', r.repo, '--baselines', r.baselines, '--out', path.join(r.root, 'out'), ...a], { encoding: 'utf8' });
    const whole = run('--run', 'stub-cli', '--depth', 'quick');
    const trim = run('--run', 'stub-cli', '--depth', 'quick', '--drop-piece', 'risks', '--repeat', '2');
    assert.equal(whole.status, 0, whole.stderr);
    assert.equal(trim.status, 0, trim.stderr);
    const dir = path.join(r.root, 'out', 'stub-cli', 'stage-4');
    const cmp = spawnSync(process.execPath, [bench, 'cap', 'unit-stage', '--whole', path.join(dir, 'context-k-rules.json'), '--trim', path.join(dir, 'context-k-rules--drop-risks--r2.json'), '--baselines', r.baselines], { encoding: 'utf8' });
    assert.equal(cmp.status, 0, cmp.stderr);
    assert.match(cmp.stdout, /trim "risks" against the whole file/);
  } finally { r.cleanup(); }
});

test('--repeat K must be a whole number of 1 or more, and a repeat record has its own file and names its repeat', () => {
  const r = rig();
  try {
    assert.throws(() => runUnitStage({ ...r.base, runId: 'stub-r', repeat: 0 }), /--repeat takes a whole number of 1 or more/);
    assert.throws(() => runUnitStage({ ...r.base, runId: 'stub-r', repeat: 1.5 }), /--repeat takes a whole number/);
    const one = runUnitStage({ ...r.base, runId: 'stub-r' });
    const two = runUnitStage({ ...r.base, runId: 'stub-r', repeat: 2, dropPiece: 'risks' });
    assert.equal(path.basename(one.file), 'context-k-rules.json');
    assert.equal(path.basename(two.file), 'context-k-rules--drop-risks--r2.json');
    assert.equal(two.record.repeat, 2);
    assert.match(two.record.claim, /repeat 2/);
  } finally { r.cleanup(); }
});
