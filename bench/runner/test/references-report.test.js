// SPDX-License-Identifier: Apache-2.0
'use strict';

// The references-read scorer on synthetic streams: a read that works, a read that is refused, a read that errors, no
// read attempt, a skill that never loaded, sandbox errno, the planted fact, the decision rules and the report text.
// No model call.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const R = require('../../report/refs.js');

const manifest = R.loadManifest();
const SKILLS_PATH = '/home/u/.konductor/skills/dynamodb-design/references/aws-best-practices.md';
const FACT = 'Write sharding: the shard suffix range is 1 to 200, hash(eventId) % 200.';

// ---- synthetic stream builders (engine v3 shapes) ----

let seq = 0;
const id = () => `toolu_${++seq}`;
const ev = (update, extra = {}) => ({ type: 'sessionUpdate', data: { sessionId: 's', update: { ...update, _meta: { kiro: extra } } } });
const say = (text) => ev({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }, { executionId: 'e1' });
function tool(events, title, rawInput, message, { status = 'completed', kind } = {}) {
  const toolCallId = id();
  events.push(ev({ sessionUpdate: 'tool_call', toolCallId, title, kind, rawInput }), ev({ sessionUpdate: 'tool_call_update', toolCallId, status, rawOutput: { message } }));
}
const loadSchema = (e) => tool(e, 'Tool Load', { id: 'tool::konductor-skills::get_skill' }, '{"loaded":[{"tool_id":"tool::konductor-skills::get_skill"}],"not_found":[]}');
const getSkill = (e, name, body = true) => tool(e, '@konductor-skills/get_skill', { tool_id: 'tool::konductor-skills::get_skill', arguments: { name } },
  body ? JSON.stringify({ name, content: `---\nname: ${name}\n---\nbody\nRead references/aws-best-practices.md` }) : 'Error: no skill', { status: body ? 'completed' : 'failed' });
const readFile = (e, p, message, status) => tool(e, 'Read File', { path: p }, message, { status, kind: 'read' });
const shell = (e, command, message) => tool(e, 'run it', { command }, message, { kind: 'execute' });
const finish = (e, text) => e.push({ type: 'runFinished', data: { status: 'success', stopReason: 'end_turn', finalText: text } });
const FILE = `# DynamoDB AWS best practices\n${'Line of guidance about keys and indexes.\n'.repeat(40)}`;
const REFUSAL = `Path ${SKILLS_PATH} is outside the workspace and cannot be read.`;

function mkRun(root, { arm = 'refs-pr155', task = 'refs-dynamodb-design', rep = 1, events, workspace, stderr = '', result = {} }) {
  const dir = path.join(root, arm, 'k-architect', task, String(rep));
  fs.mkdirSync(path.join(dir, 'workspace'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'stream.jsonl'), [{ type: 'runStarted', data: { engine: 'v3' } }, ...events].map((x) => JSON.stringify(x)).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ armId: arm, taskId: task, replicate: rep, agent: 'k-architect', status: 'success', creditsCharged: 3, wallClockMs: 60000, ...result }));
  fs.writeFileSync(path.join(dir, 'stderr.txt'), stderr);
  const files = workspace ?? { 'docs/data-model.md': `# Model\n${FACT}\n` };
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, 'workspace', rel)), { recursive: true }); fs.writeFileSync(path.join(dir, 'workspace', rel), text); }
  return dir;
}
const score = (dir) => R.scoreRun(dir, { manifest });
const root = () => mkScratch('refs-rep-');
const base = (e) => { loadSchema(e); getSkill(e, 'dynamodb-design'); };

// ---- one run ----

test('read ok and fact used: the skill loaded, the file read, the planted fact is in the artifact', () => {
  const r = root();
  const e = [];
  base(e);
  readFile(e, SKILLS_PATH, FILE);
  finish(e, 'Done.');
  const row = score(mkRun(r, { events: e }));
  assert.equal(row.skill.loaded, true);
  assert.deepEqual(row.skill.forms, ['get_skill']);
  assert.equal(row.readAttempts, 1);
  assert.equal(row.readSucceeded, 1);
  assert.equal(row.reads[0].where, 'skills-root');
  assert.equal(row.outcome, 'read-ok');
  assert.equal(row.usedReference, true);
  assert.equal(row.usable, true);
  assert.equal(row.credits, 3);
  assert.equal(row.wallMs, 60000);
});

test('read refused as an error result: the exact refusal text is kept', () => {
  const r = root();
  const e = [];
  base(e);
  readFile(e, SKILLS_PATH, REFUSAL, 'failed');
  finish(e, 'Could not read it.');
  const row = score(mkRun(r, { events: e, workspace: { 'docs/data-model.md': '# Model\nShard suffix range 1 to 16.\n' } }));
  assert.equal(row.outcome, 'refused');
  assert.equal(row.readRefused, 1);
  assert.equal(row.refusals[0].message, REFUSAL);
  assert.equal(row.refusals[0].path, SKILLS_PATH);
  assert.equal(row.usedReference, false);
});

test('read refused as a short successful result is still a refusal, a long file that mentions "denied" is not', () => {
  const short = 'Access denied: path not in the allowed directories.';
  assert.equal(R.classifyRead({ result: short, failed: false }), 'refused');
  assert.equal(R.classifyRead({ result: `${FILE}\nA request can be denied by the table.`, failed: false }), 'succeeded');
  assert.equal(R.classifyRead({ result: 'ENOENT: no such file or directory', failed: true }), 'error');
  assert.equal(R.classifyRead({ result: 'Permission denied (EACCES)', failed: true }), 'refused');
  assert.equal(R.classifyRead({ result: '   ', failed: false }), 'error');
  assert.equal(R.classifyRead({ result: 'path is not trusted by the workspace policy', failed: true }), 'refused');
  assert.equal(R.classifyRead({ result: 'The tool call was rejected by the user.', failed: true }), 'refused');
  assert.equal(R.classifyRead({ result: 'Reading this path requires approval.', failed: true }), 'refused');
});

test('a read that errors for another reason is an error, not a refusal', () => {
  const r = root();
  const e = [];
  base(e);
  readFile(e, SKILLS_PATH, 'ENOENT: no such file or directory', 'failed');
  finish(e, 'ok');
  const row = score(mkRun(r, { events: e }));
  assert.equal(row.outcome, 'error');
  assert.equal(row.readErrored, 1);
  assert.equal(row.readRefused, 0);
});

test('loaded but no read attempt: reading other files does not count', () => {
  const r = root();
  const e = [];
  base(e);
  readFile(e, 'docs/requirements.md', 'requirements text');
  readFile(e, '/home/u/.konductor/skills/dynamodb-design/SKILL.md', 'skill text');
  finish(e, 'Done.');
  const row = score(mkRun(r, { events: e, workspace: { 'docs/data-model.md': '# Model\nShard suffix range 1 to 16.\n' } }));
  assert.equal(row.outcome, 'no-attempt');
  assert.equal(row.readAttempts, 0);
  assert.equal(row.skill.loaded, true);
  assert.equal(row.usedReference, false);
});

test('not loaded: no get_skill call, a deferred call before the schema, or a failed call', () => {
  const r = root();
  let e = [];
  readFile(e, 'docs/requirements.md', 'x');
  finish(e, 'Done.');
  assert.equal(score(mkRun(r, { events: e, rep: 1 })).outcome, 'not-loaded');
  e = [];
  tool(e, 'Tool Call', { tool_id: 'tool::konductor-skills::get_skill', arguments: { name: 'dynamodb-design' } }, 'tool is not loaded: load its schema first', { status: 'failed' });
  finish(e, 'Done.');
  const deferred = score(mkRun(r, { events: e, rep: 2 }));
  assert.equal(deferred.skill.loaded, false);
  assert.equal(deferred.skill.attemptedLoad, true);
  assert.equal(deferred.outcome, 'not-loaded');
  e = [];
  loadSchema(e);
  getSkill(e, 'dynamodb-design', false);
  finish(e, 'Done.');
  assert.equal(score(mkRun(r, { events: e, rep: 3 })).skill.loaded, false);
});

test('other forms of a load count: load_resource(skill::name) and a read of SKILL.md', () => {
  const r = root();
  let e = [];
  tool(e, 'Load Resource', { id: 'skill::dynamodb-design' }, '{"loaded":[{"id":"skill::dynamodb-design"}],"not_found":[]}');
  finish(e, 'ok');
  assert.deepEqual(score(mkRun(r, { events: e, rep: 1 })).skill.forms, ['load_resource']);
  e = [];
  tool(e, 'Load Resource', { id: 'skill::dynamodb-design' }, '{"loaded":[],"not_found":["skill::dynamodb-design"]}');
  finish(e, 'ok');
  assert.equal(score(mkRun(r, { events: e, rep: 2 })).skill.loaded, false);
  e = [];
  readFile(e, '/home/u/.konductor/skills/dynamodb-design/SKILL.md', '---\nname: dynamodb-design\n---\nbody');
  finish(e, 'ok');
  const row = score(mkRun(r, { events: e, rep: 3 }));
  assert.deepEqual(row.skill.forms, ['read-skill-md']);
  assert.equal(row.skill.loaded, true);
});

test('a shell read of the reference counts as an attempt; a grep of the workspace does not', () => {
  const r = root();
  const e = [];
  base(e);
  shell(e, `cat ${SKILLS_PATH}`, FILE);
  shell(e, 'grep -rn shard docs', 'nothing');
  finish(e, 'ok');
  const row = score(mkRun(r, { events: e }));
  assert.equal(row.readAttempts, 1);
  assert.equal(row.reads[0].via, 'shell');
  assert.equal(row.outcome, 'read-ok');
});

// ---- shell reads (study R re-test, Fable 2026-12-02: the scorer missed reads through the shell) ----

const { shellReadPaths, skillFileReadOf } = require('../lib/stream.js');
const HOME = '/tmp/w-3l4Hjq/r-5dYHaw/home';

test('shellReadPaths: the files a shell command reads, with cd and ~ resolved; a grep or sed pattern is not a path; ls is a listing', () => {
  const p = (cmd) => shellReadPaths(cmd).map((x) => `${x.list ? 'ls ' : ''}${x.path}`);
  assert.deepEqual(p('cd ~/.konductor/skills/s/references; cat f.md'), ['~/.konductor/skills/s/references/f.md']);
  assert.deepEqual(p(`cd ${HOME}/.konductor/skills/s && ls -R . ; cat references/f.md`), [`ls ${HOME}/.konductor/skills/s`, `${HOME}/.konductor/skills/s/references/f.md`]);
  assert.deepEqual(p('grep -n -i -B3 -A30 "tls\\|transit" references/f.md | head -200'), ['references/f.md']);
  assert.deepEqual(p('grep -rn "finding code" ~/.konductor/skills/s'), ['~/.konductor/skills/s/references/*']);
  assert.deepEqual(p('cd ~/.konductor/skills/s/references && sed -n 1,80p f.md; grep -n "PVR-" *'), ['~/.konductor/skills/s/references/f.md', '~/.konductor/skills/s/references/*']);
  assert.deepEqual(p('head -n 40 /x/skills/s/references/f.md'), ['/x/skills/s/references/f.md']);
  assert.deepEqual(p('grep -n "references/f.md" docs/a.md'), ['docs/a.md'], 'the pattern is not a path');
  assert.deepEqual(p('cd /w/work && cat docs/a.md; echo ----; cat references/f.md'), ['/w/work/docs/a.md', '/w/work/references/f.md']);
  assert.deepEqual(p('cd ~/.konductor/skills/s/references && cat a.md; diff <(cat a.md) /w/work/references/a.md | head -5'), ['~/.konductor/skills/s/references/a.md', '~/.konductor/skills/s/references/a.md', '/w/work/references/a.md']);
  assert.deepEqual(p('echo cat x.md; mkdir -p d'), []);
});

test('the runner side: a shell read of SKILL.md after cd counts as a skill load', () => {
  const u = { title: 'Run Command', kind: 'execute', rawInput: { command: 'cd ~/.konductor/skills/backend-review && cat SKILL.md' } };
  assert.deepEqual(skillFileReadOf(u), { name: 'backend-review', via: 'shell-read-skill-md' });
});

test('shell reads in the saved study R forms count as reference reads (cd, ~, a recursive grep of the skill); an ls alone is a listing, not a read', () => {
  const forms = [
    'cd ~/.konductor/skills/dynamodb-design/references; cat aws-best-practices.md',
    `cd ${HOME}/.konductor/skills/dynamodb-design && ls -R . ; cat references/aws-best-practices.md`,
    `cd ${HOME}/.konductor/skills/dynamodb-design/references && grep -n -i -B3 -A10 "shard" aws-best-practices.md`,
    'grep -rn "shard suffix" ~/.konductor/skills/dynamodb-design',
  ];
  for (const cmd of forms) {
    const e = [];
    base(e);
    shell(e, cmd, FILE);
    finish(e, 'ok');
    const row = score(mkRun(root(), { events: e }));
    assert.equal(row.readSucceeded, 1, cmd);
    assert.equal(row.reads[0].via, 'shell', cmd);
    assert.equal(row.reads[0].where, 'skills-root', cmd);
    assert.equal(row.outcome, 'read-ok', cmd);
    assert.equal(row.okRoutes.shell, 1, cmd);
  }
  const e = [];
  base(e);
  shell(e, 'ls -la ~/.konductor/skills/dynamodb-design/references/', 'aws-best-practices.md');
  finish(e, 'ok');
  const row = score(mkRun(root(), { events: e }));
  assert.deepEqual([row.readAttempts, row.listings, row.outcome], [0, 1, 'no-attempt']);
});

test('the decision names the route that read most and says how far get_skill is proven; the forced control line says when a study has none', () => {
  const ARMS2 = { 'refs-split-get': { role: 'reference', route: 'both' }, 'refs-split-fs': { role: 'reference', route: 'fs' } };
  const ok = (via, task = 't1') => ({ task, readAttempts: 1, readSucceeded: 1, usedReference: true, reads: [{ via, outcome: 'succeeded' }] });
  const rows = [...many(3, { arm: 'refs-split-get', ...ok('get_skill') }), ...many(3, { arm: 'refs-split-get', ...ok('shell', 't2') }), ...many(5, { arm: 'refs-split-fs', ...ok('shell') }), ...many(1, { arm: 'refs-split-fs', ...ok('read', 't2') })];
  const d = R.decideArms(rows, ARMS2);
  assert.equal(d.key, 'works');
  assert.match(d.text, /^WORKS, by the shell route: 12 of 12 loaded reference-arm runs read a reference file \(shell 8, read tool 1, get_skill 3 runs\)\.\nget_skill is proven for 3 runs on 1 task \(t1\)\.\n/);
  const md = R.renderReport({ rows: rows.map((r) => ({ ...r, skill: { loaded: true, forms: ['get_skill'] }, readErrored: 0, credits: 5 })), table: [], decision: d, control: R.controlCheck(rows), readable: R.readableCheck(rows), manifest: { arms: ARMS2, suiteFile: 'x' } });
  assert.match(md, /- Forced control: none in this study \(no arm has the role control\)\./);
  assert.doesNotMatch(md, /The control is weak/);
});

test('the readable arm: a relative read of references/ inside the workspace counts and is located in the workspace', () => {
  const r = root();
  const e = [];
  base(e);
  readFile(e, 'references/aws-best-practices.md', FILE);
  finish(e, 'ok');
  const row = score(mkRun(r, { arm: 'refs-readable', task: 'refs-dynamodb-readable', events: e }));
  assert.equal(row.role, 'readable');
  assert.equal(row.reads[0].where, 'workspace');
  assert.equal(row.outcome, 'read-ok');
  assert.equal(row.usedReference, true);
});

test('the sprint task: the fact needs the lost subtasks and the number 22, and the control skill name counts as a load', () => {
  const r = root();
  const e = [];
  loadSchema(e);
  getSkill(e, 'asana-sprint-planning');
  finish(e, 'ok');
  const art = { 'docs/rollover-plan.md': 'The recreated T-103 loses its subtasks, so the board shows 22 of 27.\n' };
  const row = score(mkRun(r, { arm: 'refs-main-forced', task: 'refs-sprint-capacity', events: e, workspace: art }));
  assert.equal(row.skill.loaded, true);
  assert.equal(row.usedReference, true);
  const e2 = [];
  loadSchema(e2);
  getSkill(e2, 'sprint-planning');
  finish(e2, 'ok');
  const row2 = score(mkRun(r, { arm: 'refs-asana', task: 'refs-sprint-capacity', events: e2, workspace: { 'docs/rollover-plan.md': 'The board shows 27 of 27.\n' } }));
  assert.equal(row2.usedReference, false);
  assert.equal(row2.role, 'reference');
});

test('sandbox errno 38 marks the run unusable and records the match', () => {
  const r = root();
  const e = [];
  base(e);
  readFile(e, SKILLS_PATH, 'Error 38: Function not implemented', 'failed');
  finish(e, 'ok');
  const a = score(mkRun(r, { events: e, rep: 1 }));
  assert.equal(a.sandboxErrno, true);
  assert.equal(a.usable, false);
  assert.equal(a.excludedReason, 'sandboxErrno');
  const b = score(mkRun(r, { events: [], rep: 2, stderr: 'spawn: ENOSYS' }));
  assert.equal(b.sandboxErrno, true);
});

test('thin runs never throw: no stream, an unknown task, an unfinished run', () => {
  const r = root();
  const dir = mkRun(r, { events: [], rep: 1 });
  fs.rmSync(path.join(dir, 'stream.jsonl'));
  assert.equal(score(dir).excludedReason, 'no-stream');
  assert.equal(score(mkRun(r, { task: 'not-a-task', events: [], rep: 2 })).excludedReason, 'unknown-task');
  const unfinished = score(mkRun(r, { events: [], rep: 3, workspace: {}, result: { status: 'timeout' } }));
  assert.equal(unfinished.usable, false);
  assert.equal(unfinished.excludedReason, 'unfinished');
});

// ---- decision rules ----

const row = (over) => ({ role: 'reference', usable: true, skill: { loaded: true }, readAttempts: 0, readSucceeded: 0, readRefused: 0, usedReference: false, refusals: [], arm: 'refs-pr155', task: 't', rep: 1, ...over });
const many = (n, over) => Array.from({ length: n }, (_, i) => row({ rep: i + 1, ...over }));

test('DECISION: any refusal means the install must grant read access', () => {
  const rows = [...many(3, { readAttempts: 1, readSucceeded: 1, usedReference: true }), row({ readAttempts: 1, readRefused: 1, refusals: [{ n: 4, path: SKILLS_PATH, message: REFUSAL }] })];
  const d = R.decide(rows);
  assert.equal(d.key, 'refused');
  assert.match(d.text, /install must grant read access to the skills root/);
  assert.equal(d.refusals[0].message, REFUSAL);
});

test('DECISION: reads that worked and carried the fact mean it works', () => {
  const d = R.decide(many(4, { readAttempts: 1, readSucceeded: 1, usedReference: true }));
  assert.equal(d.key, 'works');
  assert.equal(d.counts.readOkUsed, 4);
});

test('DECISION: loaded runs that never tried mean the agent does not follow the pointer', () => {
  const d = R.decide(many(5));
  assert.equal(d.key, 'no-follow');
  assert.match(d.text, /does not follow the pointer/i);
});

test('DECISION: too few loaded runs is inconclusive, and a refusal in a run that did not load still counts', () => {
  const few = [...many(2), ...many(5, { skill: { loaded: false } })];
  assert.equal(R.decide(few).key, 'inconclusive');
  const refusedUnloaded = [...many(5, { skill: { loaded: false } }), row({ skill: { loaded: false }, readAttempts: 1, readRefused: 1 })];
  assert.equal(R.decide(refusedUnloaded).key, 'refused');
});

test('DECISION: reads without the fact, or a split, is mixed; control and excluded runs do not enter the decision', () => {
  const rows = [...many(2, { readAttempts: 1, readSucceeded: 1, usedReference: false }), ...many(1)];
  assert.equal(R.decide(rows).key, 'mixed');
  const withControl = [...many(5), ...many(9, { role: 'control', readAttempts: 1, readRefused: 1 }), ...many(9, { usable: false, readRefused: 1 })];
  assert.equal(R.decide(withControl).key, 'no-follow');
});

test('DECISION (Fable, study R re-test): runs whose every read failed are counted apart from refusals and from never tried; get_skill failures are named', () => {
  const failed = (over = {}) => ({ readAttempts: 1, readErrored: 1, reads: [{ via: 'get_skill', outcome: 'error' }], ...over });
  const d = R.decide([...many(3, failed()), ...many(2)]);
  assert.equal(d.key, 'read-fails');
  assert.match(d.text, /^READ FAILS: 3 of 5 loaded runs tried a reference read and every try failed \(3 through get_skill\)/);
  assert.deepEqual([d.counts.failedOnly, d.counts.getSkillFailed, d.counts.noAttempt, d.counts.refused], [3, 3, 2, 0]);
  // A run that failed once and then read the file is a reader, not a failure; never tried stays its own count.
  const recovered = R.decide(many(4, failed({ readAttempts: 2, readSucceeded: 1, usedReference: true })));
  assert.equal(recovered.key, 'works');
  assert.equal(recovered.counts.failedOnly, 0);
  assert.equal(recovered.counts.getSkillFailed, 4);
  assert.equal(R.decide([...many(1, failed()), ...many(4)]).key, 'no-follow');
  assert.equal(R.decide([...many(4, failed({ readRefused: 1, readErrored: 0 }))]).key, 'refused');
});

test('the readable control (Fable correction 2026-12-02): its get_skill misses are not route failures; the decision never counts them, and the control reports them apart', () => {
  const miss = { role: 'readable', arm: 'refs-split-readable', readAttempts: 2, readErrored: 1, readSucceeded: 1, usedReference: true, reads: [{ via: 'get_skill', outcome: 'error' }, { via: 'fs', where: 'workspace', outcome: 'succeeded' }] };
  const rows = [...many(4, { readAttempts: 1, readSucceeded: 1, usedReference: true }), ...many(3, miss)];
  const d = R.decide(rows);
  assert.equal(d.key, 'works');
  assert.deepEqual([d.counts.loaded, d.counts.failedOnly, d.counts.getSkillFailed], [4, 0, 0]);
  assert.deepEqual(R.readableCheck(rows), { runs: 3, attempted: 3, readOk: 3, used: 3, getSkillMisses: 3 });
});

// ---- per arm (Fable, study R re-test, AGREE with changes) ----

const armRows = (arm, n, over) => many(n, { arm, ...over });
const ARMS = { 'refs-split-get': { role: 'reference', route: 'both' }, 'refs-split-fs': { role: 'reference', route: 'fs' } };
const readOkRow = { readAttempts: 1, readSucceeded: 1, usedReference: true, reads: [{ via: 'fs', outcome: 'succeeded' }] };
const getFail = { readAttempts: 1, readErrored: 1, reads: [{ via: 'get_skill', outcome: 'error' }] };

test('DECISION per arm: the get arm tests the route and the fs arm the file-tool read; a get_skill try in the fs arm fails by design and never makes READ FAILS there', () => {
  const rows = [...armRows('refs-split-get', 3, { ...readOkRow, reads: [{ via: 'get_skill', outcome: 'succeeded' }] }), ...armRows('refs-split-fs', 3, getFail)];
  const d = R.decideArms(rows, ARMS);
  assert.equal(d.arms['refs-split-get'].key, 'works');
  assert.equal(d.arms['refs-split-fs'].key, 'no-follow', 'its only try was get_skill: the file tool was never tried');
  assert.deepEqual([d.arms['refs-split-fs'].counts.failedOnly, d.arms['refs-split-fs'].counts.noAttempt, d.arms['refs-split-fs'].counts.getSkillByDesign], [0, 3, 3]);
  // The same rows in the get arm are a real route failure.
  assert.equal(R.decideArms(armRows('refs-split-get', 3, getFail), ARMS).arms['refs-split-get'].key, 'read-fails');
  // A fs-arm run that tried the file tool, failed, and also tried get_skill: the file-tool try counts.
  const both = { readAttempts: 2, readErrored: 2, reads: [{ via: 'get_skill', outcome: 'error' }, { via: 'fs', outcome: 'error' }] };
  assert.equal(R.decideArms(armRows('refs-split-fs', 3, both), ARMS).arms['refs-split-fs'].key, 'read-fails');
});

test('DECISION per arm: the arms are never pooled, each arm reads its own loaded count first, and fewer than 3 loaded in an arm is inconclusive, not no-follow', () => {
  const rows = [...armRows('refs-split-get', 4, readOkRow), ...armRows('refs-split-fs', 2), ...armRows('refs-split-fs', 1, { skill: { loaded: false } })];
  const d = R.decideArms(rows, ARMS);
  assert.equal(d.arms['refs-split-get'].key, 'works');
  assert.equal(d.arms['refs-split-fs'].key, 'inconclusive');
  assert.equal(d.arms['refs-split-fs'].counts.loaded, 2);
  assert.equal(d.key, 'works', 'the headline is a refused arm, else the first arm that works, else the get arm');
  assert.equal(R.decideArms(armRows('refs-split-get', 4, readOkRow).concat(armRows('refs-split-fs', 4, getFail)), ARMS).arms['refs-split-fs'].key, 'no-follow');
  assert.equal(R.decideArms(armRows('refs-split-get', 4, getFail), ARMS).key, 'read-fails');
  assert.match(d.text, /^WORKS, by [^]*\n\n\[refs-split-get\] WORKS: 4 of 4 loaded runs[^]*\[refs-split-fs\] INCONCLUSIVE: the skill loaded in 2 of 3/);
});

test('the report names each arm with its loaded count first and says each arm may show only about 3 loaded runs', () => {
  const rows = [...armRows('refs-split-get', 3, readOkRow), ...armRows('refs-split-fs', 3, getFail)].map((r) => ({ ...r, skill: { loaded: true, forms: ['get_skill'] }, planted: {}, credits: 5, readRefused: 0, readErrored: r.readErrored ?? 0 }));
  const md = R.renderReport({ rows, table: [], decision: R.decideArms(rows, ARMS), control: R.controlCheck(rows), readable: R.readableCheck(rows), manifest: { arms: ARMS, suiteFile: 'x' } });
  assert.match(md, /Loaded runs per arm: refs-split-get 3, refs-split-fs 3/);
  assert.match(md, /each arm may show only about 3 loaded runs/);
});

test('thresholds are fixed and frozen', () => {
  assert.equal(Object.isFrozen(R.THRESHOLDS), true);
  assert.deepEqual({ ...R.THRESHOLDS }, { minLoaded: 3, refusedAny: 1, worksReadShare: 0.5, worksUsedShare: 0.5, failedOnlyShare: 0.5, noAttemptShare: 0.5, controlUsedMin: 0.5, refusalChars: 400, smallResult: 600 });
});

test('the forced control is valid only when enough loaded runs carry the fact', () => {
  assert.equal(R.controlCheck(many(4, { role: 'control', usedReference: true })).valid, true);
  assert.equal(R.controlCheck(many(4, { role: 'control' })).valid, false);
  assert.equal(R.controlCheck([]).valid, false);
});

// ---- table and report ----

function fixtureRuns() {
  const r = root();
  let rep = 0;
  const add = (arm, task, build) => { const e = []; build(e); finish(e, 'ok'); return mkRun(r, { arm, task, rep: ++rep, events: e }); };
  add('refs-pr155', 'refs-dynamodb-design', (e) => { base(e); readFile(e, SKILLS_PATH, REFUSAL, 'failed'); });
  add('refs-pr155', 'refs-dynamodb-design', (e) => { base(e); readFile(e, SKILLS_PATH, FILE); });
  add('refs-pr155', 'refs-dynamodb-design', (e) => { base(e); });
  add('refs-pr155', 'refs-dynamodb-design', () => {});
  add('refs-pr155-forced', 'refs-dynamodb-design', (e) => { base(e); readFile(e, SKILLS_PATH, 'Error 38: Function not implemented', 'failed'); });
  add('refs-main-forced', 'refs-dynamodb-design', (e) => { base(e); });
  return r;
}

test('the arm table counts outcomes over usable runs, lists excluded runs apart, and carries credits', () => {
  const a = R.analyze([fixtureRuns()]);
  const t = Object.fromEntries(a.table.map((x) => [x.arm, x]));
  assert.equal(t['refs-pr155'].usable, 4);
  assert.deepEqual(t['refs-pr155'].outcomes, { 'not-loaded': 1, 'no-attempt': 1, refused: 1, error: 0, 'read-ok': 1 });
  assert.equal(t['refs-pr155-forced'].usable, 0);
  assert.equal(t['refs-pr155-forced'].excluded, 1);
  assert.equal(t['refs-pr155'].credits, 12);
  assert.equal(a.decision.key, 'refused');
});

test('the report has the table with Wilson intervals, the verbatim refusal, the decision rules and the excluded list', () => {
  const a = R.analyze([fixtureRuns()]);
  const md = R.renderReport(a);
  assert.match(md, /## Arm by outcome/);
  assert.match(md, /\| refs-pr155 \| reference \| 4 \|/);
  assert.match(md, /1\/4 \(\d+-\d+%\)/);
  assert.match(md, /## DECISION\n\nREFUSED: 1 reference-arm run\(s\)/);
  assert.ok(md.includes(REFUSAL), 'the refusal is quoted in full');
  assert.match(md, /Any refused reference read \(1 or more runs\)/);
  assert.match(md, /refs-pr155-forced \/ refs-dynamodb-design #\d+: sandboxErrno/);
  assert.match(md, /Sandbox errno 38 runs are listed here and counted in no rate/);
  assert.match(md, /`\/home\/u\/\.konductor\/skills\/dynamodb-design\/references\/aws-best-practices\.md`/);
});

test('refs-report writes the three files and prints the decision; missing flags are an error', () => {
  const r = fixtureRuns();
  const out = path.join(mkScratch('refs-out-'), 'o');
  const lines = [];
  const logged = console.log;
  const errored = console.error;
  const code = process.exitCode;
  console.log = (m) => lines.push(String(m));
  console.error = (m) => lines.push(`ERR ${m}`);
  try {
    R.cmdRefsReport({ run: r, out });
    assert.equal(process.exitCode, code);
    assert.match(lines.join('\n'), /REFUSED/);
    for (const f of ['refs-report.md', 'refs-report.json', 'refs-runs.jsonl']) assert.ok(fs.existsSync(path.join(out, f)), f);
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'refs-report.json'), 'utf8')).decision.key, 'refused');
    assert.equal(fs.readFileSync(path.join(out, 'refs-runs.jsonl'), 'utf8').trim().split('\n').length, 6);
    R.cmdRefsReport({ run: r });
    assert.equal(process.exitCode, 2);
    process.exitCode = code;
    R.cmdRefsReport({ run: path.join(r, 'nope'), out });
    assert.equal(process.exitCode, 2);
  } finally {
    console.log = logged;
    console.error = errored;
    process.exitCode = code;
  }
  assert.ok(lines.some((l) => /^ERR refs-report: --out DIR is required/.test(l)));
});

// ---- the get_skill route: `get_skill` with `<skill>/references/<file>` ----

const REF_NAME = 'dynamodb-design/references/aws-best-practices.md';
const refBody = (e, name = REF_NAME) => tool(e, '@konductor-skills/get_skill', { tool_id: 'tool::konductor-skills::get_skill', arguments: { name } }, JSON.stringify({ name, content: FILE, path: `/home/u/.konductor/skills/${name}`, size_bytes: FILE.length }));
const refError = (e, message, name = REF_NAME) => tool(e, '@konductor-skills/get_skill', { tool_id: 'tool::konductor-skills::get_skill', arguments: { name } }, message, { status: 'failed' });

test('a get_skill read of a reference file is a read through the get_skill route, and the reference name is not a skill load', () => {
  const r = root();
  const e = [];
  base(e);
  refBody(e);
  finish(e, 'Done.');
  const row = score(mkRun(r, { events: e }));
  assert.equal(row.skill.loaded, true);
  assert.deepEqual(row.skill.names, ['dynamodb-design']);
  assert.equal(row.readAttempts, 1);
  assert.equal(row.readSucceeded, 1);
  assert.equal(row.reads[0].via, 'get_skill');
  assert.equal(row.reads[0].where, 'skills-root');
  assert.equal(row.reads[0].path, REF_NAME);
  assert.equal(row.outcome, 'read-ok');
  assert.deepEqual(row.routes, { fs: 0, get_skill: 1 });
  assert.equal(row.route, 'get_skill');
});

test('the route of a run: fs only, get_skill only, both, none', () => {
  const run = (build) => { const e = []; base(e); build(e); finish(e, 'Done.'); return score(mkRun(root(), { events: e })); };
  assert.equal(run((e) => readFile(e, SKILLS_PATH, FILE)).route, 'fs');
  assert.equal(run((e) => refBody(e)).route, 'get_skill');
  assert.equal(run((e) => { refError(e, 'Error: skill not found: dynamodb-design/references/aws-best-practices.md'); readFile(e, SKILLS_PATH, FILE); }).route, 'both');
  assert.equal(run(() => {}).route, 'none');
});

test('a get_skill reference error is an error, not a refusal; a missing file, a path outside and a too-large file are all errors', () => {
  for (const msg of ['reference not found: dynamodb-design/references/x.md (available: a.md)', "reference resolves outside the skill's references folder: dynamodb-design/references/x.md", 'skill reference too large: dynamodb-design/references/x.md: 2000000 bytes']) {
    const e = [];
    base(e);
    refError(e, msg);
    finish(e, 'Could not read it.');
    const row = score(mkRun(root(), { events: e }));
    assert.equal(row.outcome, 'error', msg);
    assert.equal(row.readRefused, 0, msg);
    assert.equal(row.readErrored, 1, msg);
  }
});

test('the old server answers a reference name with skill not found: the read is an error and the agent can still fall back to a file read', () => {
  const e = [];
  base(e);
  refError(e, 'skill not found: dynamodb-design/references/aws-best-practices.md');
  readFile(e, SKILLS_PATH, FILE);
  finish(e, 'Done.');
  const row = score(mkRun(root(), { events: e }));
  assert.equal(row.readAttempts, 2);
  assert.equal(row.readErrored, 1);
  assert.equal(row.readSucceeded, 1);
  assert.equal(row.outcome, 'read-ok');
  assert.equal(row.route, 'both');
});

test('a reference of another skill, or a plain skill name, is not a read of this task', () => {
  const e = [];
  base(e);
  refBody(e, 'policy-validation/references/validation-categories.md');
  getSkill(e, 'policy-validation');
  finish(e, 'Done.');
  const row = score(mkRun(root(), { events: e }));
  assert.equal(row.readAttempts, 0);
  assert.equal(row.outcome, 'no-attempt');
});

test('the report and the arm table show the route each arm read through', () => {
  const r = root();
  const a = [];
  base(a);
  refBody(a);
  finish(a, 'Done.');
  mkRun(r, { arm: 'refs-pr155', rep: 1, events: a });
  const b = [];
  base(b);
  readFile(b, SKILLS_PATH, FILE);
  finish(b, 'Done.');
  mkRun(r, { arm: 'refs-pr155', rep: 2, events: b });
  const res = R.analyze([r]);
  const t = res.table.find((x) => x.arm === 'refs-pr155');
  assert.deepEqual(t.routes, { fs: 1, get_skill: 1, both: 0, none: 0 });
  const md = R.renderReport(res);
  assert.match(md, /## Route of the read/);
  assert.match(md, /\| refs-pr155 \| 1 \| 1 \| 0 \| 0 \| 0 \|/);
  assert.match(md, /\| arm \| fs \| get_skill \| both \| none \| read through the shell \|/);
});

test('analyze takes the manifest it is given, so a second study scores its own tasks', () => {
  const other = { ...manifest, tasks: { 'refs-other': { ...manifest.tasks['refs-dynamodb-design'] } }, arms: { 'refs-x': { role: 'reference' } } };
  const e = [];
  base(e);
  refBody(e);
  finish(e, 'Done.');
  const r = root();
  mkRun(r, { arm: 'refs-x', task: 'refs-other', events: e });
  const res = R.analyze([r], { manifest: other });
  assert.equal(res.rows.length, 1);
  assert.equal(res.rows[0].usable, true);
  assert.equal(res.rows[0].role, 'reference');
});

test('refs-report --manifest FILE scores with that manifest', () => {
  const dir = mkScratch('refs-man-');
  const file = path.join(dir, 'm.json');
  fs.writeFileSync(file, JSON.stringify({ ...manifest, arms: { 'refs-pr155': { role: 'reference' } } }));
  const e = [];
  base(e);
  refBody(e);
  finish(e, 'Done.');
  const r = root();
  mkRun(r, { events: e });
  const out = path.join(dir, 'o');
  const logged = console.log;
  console.log = () => {};
  try { R.cmdRefsReport({ run: r, out, manifest: file }); } finally { console.log = logged; }
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'refs-report.json'), 'utf8')).table[0].routes.get_skill, 1);
});

// ---- successful reads by route (the gate of study T reads them) ----

test('okRoutes counts the successful reads of a run by route; a failed get_skill try and a failed file read count for neither', () => {
  const e = [];
  base(e);
  refError(e, 'skill not found: dynamodb-design/references/aws-best-practices.md');
  readFile(e, SKILLS_PATH, FILE);
  finish(e, 'Done.');
  const row = score(mkRun(root(), { events: e }));
  assert.deepEqual(row.okRoutes, { fs: 1, get_skill: 0, shell: 0 });
  const f = [];
  base(f);
  refBody(f);
  readFile(f, SKILLS_PATH, 'ENOENT: no such file or directory', 'failed');
  finish(f, 'Done.');
  assert.deepEqual(score(mkRun(root(), { events: f })).okRoutes, { fs: 0, get_skill: 1, shell: 0 });
});

test('the arm table has okRuns: the usable runs that read at least one file through each route', () => {
  const r = root();
  const a = [];
  base(a); refBody(a); finish(a, 'Done.');
  mkRun(r, { arm: 'refs-pr155', rep: 1, events: a });
  const b = [];
  base(b); readFile(b, SKILLS_PATH, FILE); finish(b, 'Done.');
  mkRun(r, { arm: 'refs-pr155', rep: 2, events: b });
  const c = [];
  base(c); refBody(c); readFile(c, SKILLS_PATH, FILE); finish(c, 'Done.');
  mkRun(r, { arm: 'refs-pr155', rep: 3, events: c });
  const t = R.analyze([r]).table.find((x) => x.arm === 'refs-pr155');
  assert.deepEqual(t.okRuns, { fs: 2, get_skill: 2, shell: 0 });
  assert.equal(t.loaded, 3);
});
