// SPDX-License-Identifier: Apache-2.0
'use strict';

// `cap skill-author` (BACKLOG B-027), tested free: a hand-written source becomes a draft baseline folder that the frozen
// verifier passes (skillsource.js), and the paid path writes one with two families on a fake kiro-cli
// (fake-kp-kiro.js), with the one-fix rule and a review-only check of a hand draft (skillauthor.js). No model, no spend.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { writeDraft, defaultSelection } = require('../../cap/skillsource.js');
const { authorSkill, reviewDraft, reviewPlan, planOf, readRules, votePlan, formatNotes, rulesPrompt: rulesPromptText, fixPrompt: fixPromptText, writePrompt: writePromptText } = require('../../cap/skillauthor.js');
const { normalizeForMatch } = require('../../cap/baselineformats.js');
const { verifyBaselines } = require('../../cap/baselineverify.js');

const FAKE = path.join(__dirname, 'fake-kp-kiro.js');
const FAKE_SHA = require('node:crypto').createHash('sha256').update(fs.readFileSync(FAKE)).digest('hex');
process.env.BENCH_PAID_ENV_KEEP = ['LOG', 'FAIL', 'NOFIX', 'SHORT', 'HOMEPATH', 'REJECT', 'STYLE', 'VOTE_LOG', 'BROKEN', 'BROKEN_FIRST', 'COUNTER', 'COPYA', 'UNAVAILABLE', 'LEAKY_RC', 'NOREPLACE', 'STYLECHECK', 'PROMPT_LOG'].map((n) => `FAKE_KP_${n}`).join(',');
const SKILL = 'demo-check';
const SKILL_MD = [
  '---', `name: ${SKILL}`, 'description: Use when asked to check a demo plan before release.', '---', '', '# Demo Check', '',
  'Always confirm the rollback step exists before release.',
  'Report the plan length in a single opening line.',
  'Flag every external dependency that has no named owner.',
  'Ask for a measured figure behind every latency promise.',
  'Keep each finding tied to the plan section it came from.', '',
].join('\n');
const LONG = 'Our team is about to release a small change to the billing service next Tuesday, and the plan below lists the steps, the people involved, the systems it touches and the checks we intend to run before and after the switch. Please look it over and tell us what is missing.';

const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const git = (repo, ...a) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' });

/** A git repo with one skill and its skill-evals queries, a drafts folder, a work dir and a fake sign-in db. */
function rig(t) {
  const root = mkScratch('ksa-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  write(path.join(repo, 'skills', SKILL, 'SKILL.md'), SKILL_MD);
  const queries = [
    ...[1, 2, 3, 4, 5, 6].map((i) => ({ query: `Please look over release plan number ${i} for gaps before we ship it.`, should_trigger: true })),
    { query: `Run ${SKILL} on this plan right now please.`, should_trigger: true },
    ...[1, 2, 3, 4, 5, 6].map((i) => ({ query: `Write the release notes for version ${i} of the app.`, should_trigger: false })),
  ];
  write(path.join(repo, 'bench', 'skill-evals', 'skills', SKILL, 'queries.json'), JSON.stringify(queries));
  git(repo, 'init', '-q');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'fixture');
  const authDb = path.join(root, 'auth.sqlite3');
  write(authDb, 'fake');
  const log = path.join(root, 'calls.log');
  const paid = { cap: 1000, ledger: path.join(root, 'ledger.jsonl'), workDir: path.join(root, 'work'), bin: FAKE, sha: FAKE_SHA, authDb };
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => l.split(' ').slice(0, 2).join(' ')) : []);
  return { root, repo, out: path.join(root, 'drafts'), paid, log, calls };
}

function withEnv(env, fn) {
  const old = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try { return fn(); } finally { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

const task = (n) => ({ title: `Plan ${n}`, section: 'Demo Check', prompt: `${LONG} (case ${n})`, why: 'tests the checks',
  rubric: [[1, 'Asks where the rollback step is.'], [3, 'Names each dependency with no owner.'], [4, 'Asks for a measured latency figure.'], [1, 'Says the release waits for a rollback.'], [5, 'Ties each finding to its section.']] });
const source = (over = {}) => ({
  skill: SKILL, request_context: 'A request to check a release plan.', writtenBy: 'a person',
  rules: [
    { c: 'useful', q: 'Always confirm the rollback step exists before release.', o: 'Checks for a rollback step.', h: 'Any plan.' },
    { c: 'style', q: 'Report the plan length in a single opening line.', o: 'Opens with the length.', h: 'Any plan.' },
    { c: 'useful', q: 'Flag every external dependency that has no named owner.', o: 'Flags ownerless dependencies.', h: 'A plan with vendors.' },
    { c: 'useful', q: 'Ask for a measured figure behind every latency promise.', o: 'Asks for data.', h: 'A plan with a latency claim.' },
    { c: 'generic', q: 'Keep each finding tied to the plan section it came from.', o: 'Points to the section.', h: 'Any plan.' },
  ],
  batches: { a: [1, 2, 3, 4, 5, 6, 7, 8].map(task), b: [9, 10, 11, 12, 13, 14, 15, 16].map(task) },
  ...over,
});

test('a hand-written source becomes a draft folder the frozen verifier passes, with buckets derived from rule numbers', (t) => {
  const r = rig(t);
  const res = writeDraft({ source: source(), repo: r.repo, out: r.out });
  assert.deepEqual(res.problems, []);
  const v = verifyBaselines({ dir: r.out, skillsDir: path.join(r.repo, 'skills') });
  assert.deepEqual(v.problems, []);
  const b = JSON.parse(fs.readFileSync(path.join(r.out, SKILL, 'tasks-a.buckets.json'), 'utf8'));
  assert.equal(b.scenarios[`${SKILL}-a-1`]['2'].rule_id, `${SKILL}-r03`);
  assert.equal(b.rules[`${SKILL}-r02`].kept, false, 'the style rule is not kept');
  assert.equal(v.manifest.sources[SKILL].subject_sha256, v.skills.get(SKILL).rules.source.subject.sha256);
});

test('a source that fails the format writes nothing and names the problem', (t) => {
  const r = rig(t);
  const bad = source();
  bad.rules[0].q = 'This line is not in the skill at all.';
  bad.batches.a[0].rubric[0] = [2, 'Checks the opening line.'];
  assert.throws(() => writeDraft({ source: bad, repo: r.repo, out: r.out }), /does not appear in SKILL\.md[\s\S]*dropped/);
  assert.equal(fs.existsSync(path.join(r.out, SKILL)), false);
});

test('with no selection given, the first 5 of each kind that do not name the skill are taken', (t) => {
  const r = rig(t);
  const sel = defaultSelection({ repo: r.repo, skill: SKILL });
  assert.deepEqual(sel, { load: [0, 1, 2, 3, 4], none: [7, 8, 9, 10, 11] });
  assert.throws(() => writeDraft({ source: source({ selection: { load: [6, 0, 1, 2, 3], none: [7, 8, 9] } }), repo: r.repo, out: r.out }), /names "demo-check"/);
});

test('the paid author plans at most 16 calls (13 steps with a replacement round a batch, 1 rules repair and 1 write repair a batch) and makes none on a dry run', (t) => {
  const r = rig(t);
  assert.equal(planOf(['a', 'b']).length, 13);
  const plan = withEnv({ FAKE_KP_LOG: r.log }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid, dryRun: true }));
  assert.equal(plan.status, 'planned');
  assert.equal(plan.worst, 240, 'each repair try is counted at 15 like any call until a reply of its step is saved');
  assert.equal(plan.plan[1].step, 'rules.repair1');
  assert.deepEqual(plan.plan.filter((p) => /\.write\.repair1$/.test(p.step)).map((p) => p.step), ['a.write.repair1', 'b.write.repair1']);
  assert.deepEqual(r.calls(), []);
});

test('the paid author writes a verified draft with two families, and resumes free', (t) => {
  const r = rig(t);
  const res = withEnv({ FAKE_KP_LOG: r.log }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(res.status, 'written');
  assert.deepEqual(r.calls(), ['glm-5 rules', 'glm-5 skill-write', 'deepseek-3.2 skill-review', 'glm-5 skill-write', 'deepseek-3.2 skill-review']);
  assert.deepEqual(verifyBaselines({ dir: r.out, skillsDir: path.join(r.repo, 'skills') }).problems, []);
  const rules = JSON.parse(fs.readFileSync(path.join(r.out, SKILL, 'rules.json'), 'utf8'));
  assert.equal(rules.rules.length, 5);
  withEnv({ FAKE_KP_LOG: r.log }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(r.calls().length, 5, 'a rerun reads the saved replies');
});

test('a task that fails its review gets one fix, and one that fails again is dropped and recorded', (t) => {
  const r = rig(t);
  const res = withEnv({ FAKE_KP_LOG: r.log, FAKE_KP_FAIL: `${SKILL}-a-2,${SKILL}-a-5`, FAKE_KP_NOFIX: `${SKILL}-a-5` }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(res.status, 'dropped');
  assert.deepEqual(res.dropped.map((d) => d.id), [`${SKILL}-a-5`]);
  assert.equal(r.calls().filter((c) => c.endsWith('skill-fix')).length, 1);
  const tasks = JSON.parse(fs.readFileSync(path.join(r.out, SKILL, 'tasks-a.json'), 'utf8'));
  assert.equal(tasks.scenarios.length, 7);
  assert.deepEqual(verifyBaselines({ dir: r.out, skillsDir: path.join(r.repo, 'skills') }).problems, []);
});

test('a fix that leaves a format error is caught on the recheck and dropped, so the draft is still written (12-15: row 46b cmux-dispatch)', (t) => {
  // The format check of a fixed subset alone stops at the batch size, so it must run on the batch with the fixes in it.
  const r = rig(t);
  const res = withEnv({ FAKE_KP_LOG: r.log, FAKE_KP_SHORT: `${SKILL}-b-7` }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(res.status, 'dropped');
  assert.deepEqual(res.dropped.map((d) => d.id), [`${SKILL}-b-7`]);
  assert.match(res.dropped[0].note, /prompt/);
  const tasks = JSON.parse(fs.readFileSync(path.join(r.out, SKILL, 'tasks-b.json'), 'utf8'));
  assert.equal(tasks.scenarios.length, 7);
  assert.deepEqual(verifyBaselines({ dir: r.out, skillsDir: path.join(r.repo, 'skills') }).problems, []);
});

test('a task whose text the frozen verifier would refuse (a home-directory path) goes to the fix step, so the draft verifies (12-15: row 46b)', (t) => {
  const r = rig(t);
  const res = withEnv({ FAKE_KP_LOG: r.log, FAKE_KP_HOMEPATH: `${SKILL}-a-3` }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.deepEqual(res.problems, [], 'the draft passes the verifier');
  assert.equal(res.status, 'written');
  assert.equal(r.calls().filter((c) => c.endsWith('skill-fix')).length, 1, 'the task was sent to the fix');
  const tasks = JSON.parse(fs.readFileSync(path.join(r.out, SKILL, 'tasks-a.json'), 'utf8'));
  assert.ok(!tasks.scenarios.some((s) => s.prompt.includes('/home/')));
});

test('format notes name the prompt problems even when another task has a shape error, so the one fix sees them all (12-16: row 46b mux-dispatch)', (t) => {
  // A shape error (a 4-entry rubric) skips the frozen cross-check, so a prompt naming the skill or too short went unnoted,
  // passed the fix untouched and was dropped on the recheck with no fix (mux-dispatch batch b: 8 of 8 dropped).
  const r = rig(t);
  const tasks = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ id: `${SKILL}-a-${n}`, ...task(n) }));
  tasks[1].rubric = tasks[1].rubric.slice(0, 4);
  tasks[4].prompt = `${LONG} Our tool lives at /srv/app/skills/${SKILL}.`;
  tasks[6].prompt = 'Check this short plan.';
  const s = source();
  const notes = formatNotes({ skill: SKILL, repo: r.repo, ruleSet: { request_context: s.request_context, rules: s.rules }, tasks });
  assert.match(notes.get(`${SKILL}-a-2`), /rubric: needs at least 5/);
  assert.match(notes.get(`${SKILL}-a-5`), new RegExp(`names "${SKILL}"`));
  assert.match(notes.get(`${SKILL}-a-7`), /needs at least 45 words/);
  assert.equal(notes.get(`${SKILL}-a-7`).split('needs at least 45 words').length, 2, 'each problem is named once');
  assert.equal(notes.has(`${SKILL}-a-1`), false);
});

test('redo of a failed batch sets its saved replies aside and asks them fresh; a passed batch is never redone (12-15: row 46b)', (t) => {
  const r = rig(t);
  const failing = [1, 2, 3, 4].map((n) => `${SKILL}-a-${n}`).join(',');
  // Batch a keeps 4 of 8 tasks, under the 5 a batch needs, and its replacements fail too, so the draft write fails.
  assert.throws(() => withEnv({ FAKE_KP_LOG: r.log, FAKE_KP_FAIL: failing, FAKE_KP_NOFIX: failing, FAKE_KP_NOREPLACE: '1' }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid })), /baseline format/);
  const before = r.calls().length;
  const steps = path.join(r.paid.workDir, 'steps');
  const bFiles = fs.readdirSync(steps).filter((f) => f.startsWith('b.'));

  const passed = withEnv({ FAKE_KP_LOG: r.log }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid, redo: 'b', dryRun: true }));
  assert.equal(passed.redo, 'not redone: batch b passed with 8 tasks');
  assert.ok(passed.plan.filter((p) => p.step.startsWith('b.write') || p.step.startsWith('b.review')).every((p) => p.done), 'a passed batch stays done');

  const plan = withEnv({ FAKE_KP_LOG: r.log }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid, redo: 'a', dryRun: true }));
  assert.ok(plan.plan.filter((p) => p.step.startsWith('a.')).every((p) => !p.done), 'the dry run counts batch a as to do');
  assert.ok(fs.existsSync(path.join(steps, 'a.write.json')), 'a dry run moves nothing');

  const res = withEnv({ FAKE_KP_LOG: r.log }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid, redo: 'a' }));
  assert.equal(res.status, 'written');
  assert.deepEqual(r.calls().slice(before), ['glm-5 skill-write', 'deepseek-3.2 skill-review'], 'only batch a is asked again');
  assert.ok(fs.readdirSync(path.join(steps, 'superseded')).some((f) => f.startsWith('a.write.')), 'the old replies are kept aside');
  assert.deepEqual(fs.readdirSync(steps).filter((f) => f.startsWith('b.')), bFiles, 'batch b is untouched');
  assert.deepEqual(verifyBaselines({ dir: r.out, skillsDir: path.join(r.repo, 'skills') }).problems, []);
});

test('redo of a passed batch the freeze check refuses (a home-directory path, a batch b repeat), and of two batches at once (12-16: row 46b)', (t) => {
  const r = rig(t);
  assert.equal(withEnv({ FAKE_KP_LOG: r.log }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid })).status, 'written');
  const sourceFile = path.join(r.paid.workDir, 'source.json');
  const clean = fs.readFileSync(sourceFile, 'utf8');
  const todo = (res, b) => res.plan.filter((p) => p.step === `${b}.write` || p.step === `${b}.review`).every((p) => !p.done);
  const dry = (redo) => withEnv({ FAKE_KP_LOG: r.log }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid, redo, dryRun: true }));

  assert.equal(dry('b').redo, 'not redone: batch b passed with 8 tasks', 'a clean passed batch is still never redone');
  const src = JSON.parse(clean);
  src.batches.a[2].prompt += ' The repo is at /home/dev/app.';
  src.batches.b[0].prompt = src.batches.a[0].prompt;
  fs.writeFileSync(sourceFile, JSON.stringify(src));
  const home = dry('a');
  assert.equal(home.redo, 'redone');
  assert.ok(todo(home, 'a'), 'a batch with a home-directory path is written again');
  const both = dry('a,b');
  assert.equal(both.redo, 'a: redone; b: redone');
  assert.ok(todo(both, 'a') && todo(both, 'b'), 'both batches are written again');

  src.batches.a[2].prompt = JSON.parse(clean).batches.a[2].prompt;
  fs.writeFileSync(sourceFile, JSON.stringify(src));
  assert.equal(dry('a').redo, 'not redone: batch a passed with 8 tasks');
  assert.ok(todo(dry('b'), 'b'), 'a batch b task that repeats batch a is written again');
});

// The second-batch check (cap/taskavoid.js), ported from konductor #675 by michaelin-96 (rules-tasks.js avoidProblems).
test('second-batch check: a reworded copy of a batch a task is refused, a different situation passes', () => {
  const { avoidProblems } = require('../../cap/taskavoid.js');
  const a = [{ id: 'x-a-1', title: 'Release plan gaps', prompt: `${LONG} (case 1)` }];
  assert.equal(avoidProblems([{ id: 'x-b-1', title: 'Other', prompt: `${LONG.replace('next Tuesday', 'on Friday')} (case 9)` }], a).length, 1);
  assert.match(avoidProblems([{ id: 'x-b-2', title: 'Release plan gaps', prompt: 'A short and wholly different request about cooking dinner for six people with one oven and two pans tonight.' }], a)[0], /same title/);
  assert.deepEqual(avoidProblems([{ id: 'x-b-3', title: 'Payroll move', prompt: 'An operator copied rollout notes for moving a payroll database onto new hardware next month, and asks which gaps worry you most.' }], a), []);
});

test('paid author: a batch b task that repeats batch a goes to the fix, and is dropped with the reason when the fix repeats it again', (t) => {
  const r = rig(t);
  const fixed = withEnv({ FAKE_KP_LOG: r.log, FAKE_KP_COPYA: `${SKILL}-b-2` }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(fixed.status, 'written');
  assert.equal(r.calls().filter((c) => c.endsWith('skill-fix')).length, 1, 'b-2 went to the fix');
  assert.deepEqual(verifyBaselines({ dir: r.out, skillsDir: path.join(r.repo, 'skills') }).problems, []);
  const r2 = rig(t);
  const kept = withEnv({ FAKE_KP_LOG: r2.log, FAKE_KP_COPYA: `${SKILL}-b-2`, FAKE_KP_NOFIX: `${SKILL}-b-2` }, () => authorSkill({ skill: SKILL, repo: r2.repo, out: r2.out, paid: r2.paid }));
  assert.equal(kept.status, 'dropped');
  assert.deepEqual(kept.dropped.map((d) => d.id), [`${SKILL}-b-2`]);
  assert.match(kept.dropped[0].note, /too close to first-set task demo-check-a-/);
});

// The rules repair loop, ported from konductor #674 by michaelin-96 (rules-extract.js).
test('a rules reply that cannot be read goes back once with its problems; the repair is a counted call and is read back on a rerun', (t) => {
  const r = rig(t);
  const counter = path.join(r.root, 'count');
  const env = { FAKE_KP_LOG: r.log, FAKE_KP_BROKEN_FIRST: 'rules:1', FAKE_KP_COUNTER: counter, FAKE_KP_VOTE_LOG: path.join(r.root, 'prompts.jsonl') };
  const res = withEnv(env, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(res.status, 'written');
  assert.deepEqual(r.calls().slice(0, 2), ['glm-5 rules', 'glm-5 rules'], 'the rules call and one repair');
  const steps = path.join(r.paid.workDir, 'steps');
  assert.ok(fs.existsSync(path.join(steps, 'rules.bad-1.json')) && fs.existsSync(path.join(steps, 'rules.repair1.json')));
  const settled = fs.readFileSync(r.paid.ledger, 'utf8').split('\n').filter(Boolean).map(JSON.parse).filter((e) => e.type === 'settle' && /rules/.test(e.label));
  assert.equal(settled.length, 2, 'both tries are in the ledger');
  const n = r.calls().length;
  withEnv({ FAKE_KP_LOG: r.log }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(r.calls().length, n, 'a rerun reads the repair back');
});

// D-474 (12-17, row 46b): glm-5's mux-dispatch a.write was broken JSON, so the skill stopped and batch b never ran.
test('a batch write that cannot be read goes back once to the writer; the repair is read back on a rerun', (t) => {
  const r = rig(t);
  const env = { FAKE_KP_LOG: r.log, FAKE_KP_BROKEN_FIRST: 'skill-write:1', FAKE_KP_COUNTER: path.join(r.root, 'count') };
  const res = withEnv(env, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(res.status, 'written');
  assert.deepEqual(r.calls().filter((c) => c === 'glm-5 skill-write'), ['glm-5 skill-write', 'glm-5 skill-write', 'glm-5 skill-write'], 'a.write, its repair, b.write');
  const steps = path.join(r.paid.workDir, 'steps');
  assert.ok(fs.existsSync(path.join(steps, 'a.write.bad-1.json')) && fs.existsSync(path.join(steps, 'a.write.repair1.json')));
  const n = r.calls().length;
  withEnv({ FAKE_KP_LOG: r.log }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(r.calls().length, n, 'a rerun reads the repair back');
});

// 12-19 row 71b: program-decision-docs' b.write and its repair both closed the last task with a stray ']', so batch b
// had 0 tasks and the replacement round never ran (it ran only after a recheck). An empty batch now gets it too.
test('a batch write that fails its repair too goes to the replacement round, which writes the batch, and a rerun reads it back', (t) => {
  const r = rig(t);
  const env = { FAKE_KP_LOG: r.log, FAKE_KP_BROKEN_FIRST: 'skill-write:2', FAKE_KP_COUNTER: path.join(r.root, 'count') };
  const res = withEnv(env, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(res.status, 'written', JSON.stringify(res));
  const steps = path.join(r.paid.workDir, 'steps');
  assert.ok(['a.write.bad-1.json', 'a.write.repair1.bad-1.json', 'a.replace.json', 'a.rereview.json'].every((f) => fs.existsSync(path.join(steps, f))));
  assert.deepEqual(r.calls().filter((c) => c === 'glm-5 skill-write').length, 4, 'a.write, its repair, a.replace, b.write: no hand fix');
  assert.ok(!fs.existsSync(path.join(steps, 'a.fix.json')), 'the replacement round has no fix after it');
  const n = r.calls().length;
  withEnv({ FAKE_KP_LOG: r.log }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(r.calls().length, n, 'a rerun reads the replacement back');
});

// 12-21 02:11 row 71b: adversarial-code-review-pass-integrity's a.fix reply was prose with no JSON ("Looking at the
// failed tasks, each needs one additional check ..."), and the skill stopped with exit 3. The fix now gets one repair:
// the same prompt, the reply and why it failed, asking for the JSON object only. No hand edit.
test('a fix reply that is prose goes back once to the writer as a.fix.repair1, asking for JSON only, and the skill is written', (t) => {
  const r = rig(t);
  const prompts = path.join(r.root, 'prompts.jsonl');
  const env = { FAKE_KP_LOG: r.log, FAKE_KP_FAIL: 'demo-check-a-1', FAKE_KP_BROKEN_FIRST: 'skill-fix:1', FAKE_KP_COUNTER: path.join(r.root, 'count'), FAKE_KP_PROMPT_LOG: prompts };
  const res = withEnv(env, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(res.status, 'written', JSON.stringify(res));
  const steps = path.join(r.paid.workDir, 'steps');
  assert.ok(fs.existsSync(path.join(steps, 'a.fix.bad-1.json')) && fs.existsSync(path.join(steps, 'a.fix.repair1.json')));
  const fixes = fs.readFileSync(prompts, 'utf8').trim().split('\n').map((l) => JSON.parse(l).prompt).filter((p) => p.startsWith('You fix'));
  assert.equal(fixes.length, 2, 'the fix and its one repair');
  assert.match(fixes[1].replace(/\s+/g, ' '), /Your last reply could not be used\. .*Reply with the JSON object only, with no words before or after it/);
  const n = r.calls().length;
  withEnv({ FAKE_KP_LOG: r.log }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(r.calls().length, n, 'a rerun reads the repair back');
});

test('a fix whose repair is prose too stops the skill with the reply named, after 2 fix calls', (t) => {
  const r = rig(t);
  const env = { FAKE_KP_LOG: r.log, FAKE_KP_FAIL: 'demo-check-a-1', FAKE_KP_BROKEN_FIRST: 'skill-fix:2', FAKE_KP_COUNTER: path.join(r.root, 'count') };
  assert.throws(() => withEnv(env, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid })), /a\.fix\.repair1: the reply of glm-5 could not be read/);
  assert.equal(r.calls().filter((c) => c === 'glm-5 skill-fix').length, 2);
});

test('a batch whose write, repair and replacement all fail to read stops the skill, and nothing is written', (t) => {
  const r = rig(t);
  const env = { FAKE_KP_LOG: r.log, FAKE_KP_BROKEN_FIRST: 'skill-write:3', FAKE_KP_COUNTER: path.join(r.root, 'count') };
  assert.throws(() => withEnv(env, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid })), /a\.replace: the reply of glm-5 could not be read/);
  assert.deepEqual(r.calls().filter((c) => c === 'glm-5 skill-write').length, 3, 'a.write, its repair, a.replace: no fourth try');
  assert.ok(!fs.existsSync(path.join(r.out, SKILL)), 'no draft');
});

// 12-18 row 71: glm-5 wrote "This skill is for ..." as the request_context of 2 skills, which the vote's leak gate
// refuses, so the skill stopped after one call. The gate stays; the rules step's own repair now gets the problem.
test('a request_context that fails the leak gate goes back to the writer once as a rules repair, and the vote then runs', (t) => {
  const r = rig(t);
  const env = { FAKE_KP_LOG: r.log, FAKE_KP_LEAKY_RC: '1', FAKE_KP_VOTE_LOG: path.join(r.root, 'prompts.jsonl') };
  const res = withEnv(env, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid, vote: true }));
  assert.equal(res.status, 'written', JSON.stringify(res.problems));
  assert.deepEqual(r.calls().slice(0, 2), ['glm-5 rules', 'glm-5 rules'], `the rules call and its repair: ${r.calls().slice(0, 4)}`);
  const bad = JSON.parse(fs.readFileSync(path.join(r.paid.workDir, 'steps', 'rules.bad-1.json'), 'utf8'));
  assert.match(bad.text, /This skill is for/);
  const seen = fs.readFileSync(path.join(r.root, 'prompts.jsonl'), 'utf8');
  assert.doesNotMatch(seen, /This skill is for/, 'no seat sees the leaky context');
  const repair = JSON.parse(fs.readFileSync(path.join(r.paid.workDir, 'steps', 'rules.repair1.json'), 'utf8'));
  assert.ok(repair.text.includes('A request to review'));
});

// 12-20 row 71b: ui-text-validation's request_context said "AWS style conventions", a body-only term the leak gate
// refuses, in 2 rules replies and their repairs. The gate stays; the rules prompt now lists the skill's own body-only
// terms as words the request_context never uses, as it does for the skill's name.
test('the rules prompt lists the skill\'s body-only terms as words the request_context never uses; description words are not listed', () => {
  const md = ['---', 'name: demo-ui', 'description: Use when checking console text against Cloudscape guidance.', '---', '',
    'Follow AWS style conventions in every label.', 'Keep `max_label_len` under the limit.', 'Use Cloudscape alerts for errors.', ''].join('\n');
  const p = rulesPromptText(md).replace(/\s+/g, ' ');
  assert.match(p, /The request_context never uses these terms from the skill's own text: \[[^\]]*"AWS style conventions"/);
  assert.match(p, /"max_label_len"/);
  assert.doesNotMatch(p.slice(p.indexOf('never uses these terms')), /"Cloudscape"/, 'a description word is free to use');
  assert.doesNotMatch(rulesPromptText('x'), /never uses these terms/, 'no line when the skill has no such term');
});

test('the rules prompt tells the writer the request_context must not name the skill or the benchmark', () => {
  assert.match(rulesPromptText('x'), /request_context.*never uses the words skill or benchmark/s);
});

// 12-18 row 71: the b.fix of task-decomposition removed checks on style rules and left 3 or 4, so all 8 b tasks failed
// the 5-check floor on the recheck. The fix prompt now says to replace a removed check.
test('the fix prompt says a removed check is replaced, so a rubric keeps at least 5', () => {
  assert.match(fixPromptText('x', [], []).replace(/\s+/g, ' '), /replace it with a check on a rule whose class is not style, so every rubric keeps at least 5/);
});

// 12-18 21:57 row 71: adversarial-design-review's b.fix kept 'adversarial' in 6 prompts the review had failed for it
// ("hints at the skill by asking for 'adversarial review'"), so the recheck failed them again and batch b kept 2.
test('the write and fix prompts name the skill and tell the writer to drop the words a note quotes', () => {
  const write = writePromptText('x', [], ['adversarial-design-review-b-1'], [], 'adversarial-design-review').replace(/\s+/g, ' ');
  assert.match(write, /The skill's name is "adversarial-design-review": a prompt never uses a word of it that names the method being tested/);
  const fix = fixPromptText('x', [], [], 'adversarial-design-review').replace(/\s+/g, ' ');
  assert.match(fix, /The skill's name is "adversarial-design-review"/);
  assert.match(fix, /When a note quotes words of the prompt, the fixed prompt no longer contains them/);
  assert.match(fix, /keep every list at or above its floor/);
});

// 12-19 row 71b: the recheck left batch a of 2 skills with 3 and 4 tasks (under 5), so the whole skill failed. A batch
// under the floor now gets one replacement round: fresh tasks for the dropped ids, one review, keep what passes.
test('a batch left under 5 tasks after its recheck asks the writer once for replacements, and the skill is written', (t) => {
  const r = rig(t);
  const drop = ['demo-check-a-1', 'demo-check-a-2', 'demo-check-a-3', 'demo-check-a-4'];
  const res = withEnv({ FAKE_KP_LOG: r.log, FAKE_KP_FAIL: drop.join(','), FAKE_KP_NOFIX: drop.join(',') }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(res.status, 'written', JSON.stringify(res));
  assert.ok(fs.existsSync(path.join(r.paid.workDir, 'steps', 'a.replace.json')) && fs.existsSync(path.join(r.paid.workDir, 'steps', 'a.rereview.json')));
  assert.ok(!fs.existsSync(path.join(r.paid.workDir, 'steps', 'b.replace.json')), 'a batch at or over the floor asks no replacement');
  const n = r.calls().length;
  withEnv({ FAKE_KP_LOG: r.log }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(r.calls().length, n, 'a rerun reads the replacement back');
});

// 12-19 row 71b: glm-5 kept putting checks on a style rule (r07, r10: "findings with severity, file and line"), so the
// write, the fix and the replacement round all failed the format check. The writer is no longer shown style rules.
test('the write, fix and replacement prompts show no style rule, so a writer that checks every rule it sees still passes', (t) => {
  const r = rig(t);
  const res = withEnv({ FAKE_KP_LOG: r.log, FAKE_KP_STYLECHECK: '1' }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(res.status, 'written', JSON.stringify(res));
  const tasks = JSON.parse(fs.readFileSync(path.join(r.out, SKILL, 'tasks-a.json'), 'utf8')).scenarios;
  assert.ok(tasks.every((s) => s.rubric.every((i) => !/-r02$/.test(i.rule_id))), 'no check on the style rule 2');
  const rules = [{ q: 'q one long enough', c: 'useful', o: 'o1' }, { q: 'q two long enough', c: 'style', o: 'o2' }, { q: 'q three long enough', c: 'useful', o: 'o3' }];
  for (const p of [writePromptText('x', rules, ['i'], []), fixPromptText('x', rules, [])]) {
    assert.doesNotMatch(p, /"class": "style"/);
    assert.match(p, /"n": 3/, 'the other rules keep their own numbers');
  }
});

test('a rules reply that fails its repair too stops the skill after 2 calls, with the problems named', (t) => {
  const r = rig(t);
  assert.throws(() => withEnv({ FAKE_KP_LOG: r.log, FAKE_KP_BROKEN: 'rules' }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid })), /rules\.repair1: the reply of glm-5 could not be read/);
  assert.deepEqual(r.calls(), ['glm-5 rules', 'glm-5 rules']);
});

// The blind rule vote (cap/rulevote.js), ported from konductor #674 by michaelin-96.
const rv = require('../../cap/rulevote.js');
const SEATS3 = ['gpt-5.6-luna', 'amazon-ergo', 'grok-4.7'];
const ruleSet = (rules) => ({ request_context: 'A request to check a release plan before it ships.', rules, dropped: [] });
const rr = (q, o, h = 'A plan with steps.') => ({ q, c: 'useful', o, w: 'it matters', h });
/** A stub `call` (callerOf's shape) that votes from `table` (model -> outcome text -> {endorse, style_only}) and records prompts. */
const stubVote = (table = {}) => {
  const seen = [];
  const call = (step, model, prompt, parse) => {
    seen.push({ step, model, prompt });
    const outcome = prompt.slice(prompt.indexOf('The outcome in question:\n') + 25).split('\n')[0];
    const v = Object.entries(table[model] || {}).find(([t]) => outcome.includes(t))?.[1] || {};
    return parse({ endorse: v.endorse ?? true, style_only: v.style_only ?? false, reason: `${model} says so` });
  };
  return { call, seen };
};
const FIVE = [
  rr('Always confirm the rollback step exists before release.', 'Checks for a rollback step.'),
  rr('Report the plan length in a single opening line.', 'Opens with the length of the plan.'),
  rr('Flag every external dependency that has no named owner.', 'Flags each dependency with no owner.'),
  rr('Ask for a measured figure behind every latency promise.', 'Asks for a measured latency figure.'),
  rr('Keep each finding tied to the plan section it came from.', 'Points each finding to its section.'),
];

test('rule vote: kept on 2 of 3 endorsements with fewer than 2 style votes; votes and reasons saved per rule; a list for a person', (t) => {
  const r = rig(t);
  fs.mkdirSync(r.paid.workDir, { recursive: true });
  const { call } = stubVote({
    'gpt-5.6-luna': { 'rollback': { endorse: false }, 'length': { style_only: true } },
    'amazon-ergo': { 'rollback': { endorse: false }, 'length': { style_only: true }, 'owner': { endorse: false } },
  });
  const res = rv.voteRules({ skill: SKILL, skillMd: SKILL_MD, ruleSet: ruleSet(FIVE), call, seats: SEATS3, workDir: r.paid.workDir });
  assert.deepEqual(res.rules.map((x) => x.o), ['Flags each dependency with no owner.', 'Asks for a measured latency figure.', 'Points each finding to its section.']);
  assert.deepEqual(res.dropped.map((x) => x.why), ['vote: endorsed by 1 of 3', 'vote: style only for 2 of 3']);
  const vote = JSON.parse(fs.readFileSync(path.join(r.paid.workDir, 'vote.json'), 'utf8'));
  assert.equal(vote.rules.length, 5);
  assert.deepEqual(Object.keys(vote.rules[0].votes), SEATS3);
  assert.equal(vote.rules[0].votes['grok-4.7'].reason, 'grok-4.7 says so');
  assert.equal(vote.rules[2].kept, true, 'one seat against still keeps it');
  assert.equal(vote.writer_family, 'glm');
  assert.ok(!('approved' in vote) && !vote.rules.some((x) => 'approved' in x), 'the vote approves nothing');
  const md = fs.readFileSync(path.join(r.paid.workDir, 'rule-list.md'), 'utf8');
  assert.match(md, /3 kept, 2 dropped/);
  assert.match(md, /amazon-ergo: no\. amazon-ergo says so/);
  assert.match(md, /signed approval/);
});

test('rule vote: a seat of the writer\'s family, or fewer than 3 families, is refused before any call (fix of #674 issue 1)', (t) => {
  const r = rig(t);
  for (const seats of [['glm-5', 'amazon-ergo', 'grok-4.7'], ['gpt-5.6-luna', 'gpt-5.6-luna', 'grok-4.7'], ['amazon-ergo', 'grok-4.7']]) {
    const { call, seen } = stubVote();
    assert.throws(() => rv.voteRules({ skill: SKILL, skillMd: SKILL_MD, ruleSet: ruleSet(FIVE), call, seats, workDir: r.paid.workDir }), /three judge families|family of the writer/);
    assert.equal(seen.length, 0);
  }
  assert.deepEqual(rv.voteSeats(), SEATS3, 'the default seats are the calibrated panel');
});

test('rule vote: a seat sees only the request context, the hint and the outcome; a rule whose hint names the skill is dropped unseen', (t) => {
  const r = rig(t);
  fs.mkdirSync(r.paid.workDir, { recursive: true });
  const rules = [...FIVE.slice(0, 4), rr('Keep each finding tied to the plan section it came from.', 'Points each finding to its section.', 'A run of demo-check on a plan.')];
  const { call, seen } = stubVote();
  const res = rv.voteRules({ skill: SKILL, skillMd: SKILL_MD, ruleSet: ruleSet(rules), call, seats: SEATS3, workDir: r.paid.workDir });
  assert.equal(res.rules.length, 4);
  assert.match(res.dropped[0].why, /^leak gate: /);
  assert.equal(seen.length, 12, 'no seat was shown the leaking rule');
  for (const s of seen) {
    assert.ok(!s.prompt.includes(SKILL) && !s.prompt.includes('Always confirm the rollback step'), 'no skill name, no source quote');
    assert.match(s.prompt, /A request to check a release plan/);
  }
  const { call: c2, seen: s2 } = stubVote();
  assert.throws(() => rv.voteRules({ skill: SKILL, skillMd: SKILL_MD, ruleSet: { ...ruleSet(FIVE), request_context: 'Run demo-check on this plan.' }, call: c2, seats: SEATS3, workDir: r.paid.workDir }), /request_context/);
  assert.equal(s2.length, 0, 'a leaking request context refuses the skill before any call');
});

test('vote plan: a rule the leak gate drops is never asked, so it plans no vote calls (12-16: row 46c listed 6 phantom calls)', (t) => {
  const r = rig(t);
  const steps = path.join(r.paid.workDir, 'steps');
  fs.mkdirSync(steps, { recursive: true });
  const rules = [...FIVE.slice(0, 4), rr('Keep each finding tied to the plan section it came from.', 'Points each finding to its section.', 'A run of demo-check on a plan.')];
  fs.writeFileSync(path.join(steps, 'rules.json'), JSON.stringify({ model: 'glm-5', text: JSON.stringify(ruleSet(rules)) }));
  const planned = votePlan(steps, SKILL_MD, SEATS3, SKILL);
  assert.equal(planned.length, 12, 'four voted rules, three seats each');
  assert.ok(!planned.some((p) => p.step.startsWith('vote.r05.')), 'the leaking rule 5 plans no call');
});

test('paid author with the vote: the draft keeps only the voted rules, the votes are spend-checked calls, and it never approves', (t) => {
  const r = rig(t);
  const res = withEnv({ FAKE_KP_LOG: r.log, FAKE_KP_REJECT: 'gpt-5.6-luna:line 3,grok-4.7:line 3' }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid, vote: true }));
  assert.equal(res.status, 'written');
  assert.equal(r.calls().filter((c) => c.endsWith('skill-vote')).length, 15, '5 rules x 3 seats');
  const rules = JSON.parse(fs.readFileSync(path.join(r.out, SKILL, 'rules.json'), 'utf8'));
  assert.equal(rules.rules.length, 4);
  assert.ok(!rules.rules.some((x) => /Flag every external dependency/.test(x.source_quote)));
  assert.ok(fs.existsSync(path.join(r.paid.workDir, 'rule-list.md')));
  assert.deepEqual(verifyBaselines({ dir: r.out, skillsDir: path.join(r.repo, 'skills') }).problems, []);
  const again = r.calls().length;
  withEnv({ FAKE_KP_LOG: r.log }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid, vote: true }));
  assert.equal(r.calls().length, again, 'a rerun reads the saved votes');
});

// A provider outage at a vote seat (row 46c, 12-16: Ergo 'temporarily unavailable' ended the row with a generic exit 2)
// is waited out as a judge seat waits (bench/judge/outage.js: 2, 5, 10 min), each ask a new counted call.
test('paid author with the vote: a seat that is unavailable twice is waited out (2 and 5 min) and the vote ends; each try is counted', (t) => {
  const r = rig(t);
  const waits = [];
  const env = { FAKE_KP_LOG: r.log, FAKE_KP_UNAVAILABLE: 'amazon-ergo:2', FAKE_KP_COUNTER: path.join(r.root, 'counter') };
  const res = withEnv(env, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid, vote: true, sleep: (ms) => waits.push(ms) }));
  assert.equal(res.status, 'written');
  assert.deepEqual(waits, [2 * 60000, 5 * 60000]);
  assert.equal(r.calls().filter((c) => c === 'amazon-ergo unavailable').length, 2);
  assert.equal(r.calls().filter((c) => c.endsWith('skill-vote')).length, 15, 'every vote is in');
  const settles = fs.readFileSync(r.paid.ledger, 'utf8').trim().split('\n').map(JSON.parse).filter((l) => l.type === 'settle' && /vote/.test(l.label));
  assert.equal(settles.length, 17, '15 votes and the 2 failed tries, each its own counted call');
  assert.equal(settles.filter((l) => !l.finished).every((l) => l.callCounted === 15), true, 'a failed try is counted at the 15 reserve');
});

test('paid author with the vote: a seat that never comes back stops cleanly with the judge outage exit code and a resume message', (t) => {
  const r = rig(t);
  const waits = [];
  const env = { FAKE_KP_LOG: r.log, FAKE_KP_UNAVAILABLE: 'amazon-ergo:all', FAKE_KP_COUNTER: path.join(r.root, 'counter') };
  const err = (() => { try { withEnv(env, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid, vote: true, sleep: (ms) => waits.push(ms) })); } catch (e) { return e; } return null; })();
  assert.ok(err instanceof rv.SeatOutage, `an outage stop, not ${err && err.message}`);
  assert.equal(err.exitCode, require('../../../scripts/bench/job.js').STOP_EXIT_CODES.systemic, 'the exit code of a judge seat\'s outage stop');
  assert.match(err.message, /amazon-ergo unavailable after waits of 2, 5 and 10 min .*vote\.r01\.amazon-ergo.*temporarily unavailable.*a rerun resumes/);
  assert.deepEqual(waits, [2, 5, 10].map((m) => m * 60000));
  assert.equal(r.calls().filter((c) => c === 'amazon-ergo unavailable').length, 4, 'the first ask and 3 after the waits');
  assert.ok(!fs.existsSync(path.join(r.paid.workDir, 'vote.json')), 'no vote record from a stopped vote');
  // The provider is back: a rerun asks only what is not saved and finishes.
  const before = r.calls().filter((c) => c.endsWith('skill-vote')).length;
  const res = withEnv({ FAKE_KP_LOG: r.log }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid, vote: true }));
  assert.equal(res.status, 'written');
  assert.equal(r.calls().filter((c) => c.endsWith('skill-vote')).length - before, 14, 'the saved luna vote of rule 1 is read back');
});

test('cap skill-author: an outage stop sets the outage exit code and says how to resume', (t) => {
  const r = rig(t);
  const { cmdSkillAuthor } = require('../../cap/skillauthor.js');
  const lines = [];
  const err = console.error;
  console.error = (l) => lines.push(String(l));
  const env = { FAKE_KP_UNAVAILABLE: 'amazon-ergo:all', FAKE_KP_COUNTER: path.join(r.root, 'counter') };
  const sleep = rv.clock.sleep;
  rv.clock.sleep = () => {};
  t.after(() => { rv.clock.sleep = sleep; });
  try {
    withEnv(env, () => cmdSkillAuthor({ skill: SKILL, 'repo-root': r.repo, out: r.out, vote: true, cap: '1000', ledger: r.paid.ledger, work: r.paid.workDir, 'kiro-bin': FAKE, 'kiro-sha': FAKE_SHA, 'auth-db': r.paid.authDb }));
    assert.equal(process.exitCode, 9);
  } finally { console.error = err; process.exitCode = 0; }
  assert.ok(lines.some((l) => /^outage: seat amazon-ergo unavailable/.test(l) && /a rerun resumes/.test(l)), lines.join('\n'));
});

// 12-21 00:35 row 71b: all 43 skills of part 2 were written, some with tasks dropped above the floor, yet skill-author
// exited 2 for each such skill, so the set ended 2 and part 3 never started. A drop above the floor is not a failure.
test('cap skill-author: a skill written with tasks dropped above the floor exits 0 and prints the drop count', (t) => {
  const r = rig(t);
  const { cmdSkillAuthor } = require('../../cap/skillauthor.js');
  const lines = [];
  const log = console.log;
  console.log = (l) => lines.push(String(l));
  const drop = ['demo-check-a-1', 'demo-check-a-2'];
  try {
    process.exitCode = 0;
    withEnv({ FAKE_KP_LOG: r.log, FAKE_KP_FAIL: drop.join(','), FAKE_KP_NOFIX: drop.join(',') }, () => cmdSkillAuthor({ skill: SKILL, 'repo-root': r.repo, out: r.out, cap: '1000', ledger: r.paid.ledger, work: r.paid.workDir, 'kiro-bin': FAKE, 'kiro-sha': FAKE_SHA, 'auth-db': r.paid.authDb }));
    assert.equal(process.exitCode || 0, 0);
  } finally { console.log = log; process.exitCode = 0; }
  assert.ok(lines.some((l) => l === `dropped ${SKILL}: 2 task(s) dropped; verifier problems: 0`), lines.join('\n'));
  assert.ok(fs.existsSync(path.join(r.out, SKILL, 'tasks-a.json')), 'the draft is written');
});

// Row 46c (12-16 19:40): --repo-root was a konductor main tree, which has skills/ but no bench/ folder, so the format check
// after batch a's review threw ENOENT on bench/skill-evals/.../queries.json (exit 2, after 7 paid calls).
test('skill source: a skills tree with no bench/ folder reads the trigger queries of this bench checkout', (t) => {
  const { defaultSelection } = require('../../cap/skillsource.js');
  const bare = mkScratch('ksa-bare-');
  t.after(() => fs.rmSync(bare, { recursive: true, force: true }));
  const own = defaultSelection({ repo: path.join(__dirname, '..', '..', '..'), skill: 'code-review' });
  assert.deepEqual(defaultSelection({ repo: bare, skill: 'code-review' }), own);
  assert.ok(own.load.length && own.none.length);
});

test('paid author: --vote on a skill whose tasks were written without a vote is refused, not mixed', (t) => {
  const r = rig(t);
  withEnv({ FAKE_KP_LOG: r.log }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  const before = r.calls().length;
  assert.throws(() => withEnv({ FAKE_KP_LOG: r.log }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid, vote: true })), /written without a vote/);
  assert.equal(r.calls().length, before);
});

test('bench.js accepts --redo-batch for cap skill-author (the flag list is checked before the command runs)', () => {
  const { FLAGS } = require('../../runner/lib/cli-flags.js');
  assert.ok(FLAGS['cap skill-author'].includes('redo-batch'));
});

test('a rule quote that drops only the markdown marks of SKILL.md is kept as the verbatim SKILL.md text; a changed word is not (12-15: D-457)', () => {
  const md = [
    '# Demo', '',
    '- **SendMessage targets ONLY agents you spawned via `Agent()`.** You never message others.',
    '- Use background agents (`run_in_background: true`) when _two_ subtasks are independent.',
    '- Plain line that needs no marks at all here.', '',
  ].join('\n');
  const rule = (q) => ({ q, c: 'useful', o: 'does it', h: 'a case' });
  const r = readRules({ request_context: 'ctx', rules: [
    rule('SendMessage targets ONLY agents you spawned via Agent(). You never message others.'),
    rule('Use background agents (run_in_background: true) when two subtasks are independent.'),
    rule('Plain line that needs no marks at all here.'),
    rule('SendMessage targets ONLY agents you created via Agent().'),
    rule('Use background agents (runinbackground: true) when two subtasks'),
  ] }, md);
  assert.deepEqual(r.rules.map((x) => x.q), [
    'SendMessage targets ONLY agents you spawned via `Agent()`.** You never message others.',
    'Use background agents (`run_in_background: true`) when _two_ subtasks are independent.',
    'Plain line that needs no marks at all here.',
  ]);
  assert.deepEqual(r.dropped.map((x) => x.q.slice(0, 30)), ['SendMessage targets ONLY agent', 'Use background agents (runinba']);
  for (const x of r.rules) assert.ok(normalizeForMatch(md).includes(normalizeForMatch(x.q)), 'the stored quote is in SKILL.md as written');
});

// 12-20 row 71b: ui-text-validation's rules reply and its repair joined list items with '; ' in every quote, so 0 rules
// were usable twice and the repair was told only the count. The prompt now says one line, and the error names the quotes.
test('the rules prompt says a quote is one line, and a reply with too few usable rules names the quotes not found', () => {
  assert.match(rulesPromptText('x').replace(/\s+/g, ' '), /copied exactly from one line of the skill: never join list items or lines/);
  const md = ['# Demo', '', '**Never use:**', '', '- "Please", "thank you", or "sorry"', '- Exclamation points', ''].join('\n');
  const joined = { q: 'Never use: "Please", "thank you", or "sorry"; Exclamation points', c: 'useful', o: 'o', h: 'h' };
  assert.throws(() => readRules({ request_context: 'ctx', rules: [joined] }, md), (e) => /0 usable rules/.test(e.message) && e.message.includes('not found in the skill: "Never use: \\"Please\\"'));
});

// 12-20 row 71b: smithy-modeling's vote kept 1 rule a writer may check, so b.write gave 1 or 2 checks a task, its fix made
// up rule numbers 2 to 5 (style or not in the list), and the replacement went back to 1. Batch a had put 5 checks on rule 1.
test('the write and fix prompts say checks may share a rule number and only listed numbers count', () => {
  for (const p of [writePromptText('x', [], ['i'], []), fixPromptText('x', [], [])]) {
    assert.match(p.replace(/\s+/g, ' '), /Several checks may use the same rule number, and a number not in the list below is refused/);
  }
});

// 12-20 04:53 row 71b: program-decision-docs (4 rules a writer may check) did reach the replacement round from its saved
// unreadable b.write and repair, but glm-5 gave every replacement one check per rule, 4, under the floor of 5. With
// fewer rules than the floor, the write, fix and replacement prompts now say how many there are and to double some up.
test('with fewer checkable rules than the rubric floor, the prompts say to give some rules 2 or more checks', () => {
  const rules = [1, 2, 3, 4].map((i) => ({ q: `quote number ${i} long`, c: 'useful', o: `o${i}` }));
  for (const p of [writePromptText('x', rules, ['i'], []), fixPromptText('x', rules, [])]) {
    assert.match(p.replace(/\s+/g, ' '), /Only 4 rules are listed and every rubric needs at least 5 checks, so give some rules 2 or more checks/);
  }
  const many = [1, 2, 3, 4, 5].map((i) => ({ q: `quote number ${i} long`, c: 'useful', o: `o${i}` }));
  assert.doesNotMatch(writePromptText('x', many, ['i'], []), /Only \d+ rules are listed/);
});

test('from program-decision-docs\' saved state (batch b write and repair unreadable, 4 checkable rules), the rerun reaches the replacement round and its prompt names the floor', (t) => {
  const r = rig(t);
  const env = { FAKE_KP_LOG: r.log, FAKE_KP_COUNTER: path.join(r.root, 'count') };
  // A first run writes the rules and batch a; then batch b's files are replaced by what program-decision-docs held before
  // 04:53: an unreadable b.write and repair (kept as .bad-1, as on 12-19 23:03), no b.replace, and no draft.
  withEnv(env, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  const steps = path.join(r.paid.workDir, 'steps');
  for (const f of fs.readdirSync(steps).filter((x) => x.startsWith('b.'))) fs.rmSync(path.join(steps, f));
  fs.rmSync(r.out, { recursive: true, force: true });
  fs.writeFileSync(path.join(steps, 'b.write.bad-1.json'), JSON.stringify({ model: 'glm-5', text: '{"tasks": [{"id": 1}]}]}' }));
  fs.writeFileSync(path.join(steps, 'b.write.repair1.bad-1.json'), JSON.stringify({ model: 'glm-5', text: '{"tasks": [{"id": 1}]}]}' }));
  const prompts = path.join(r.root, 'prompts.jsonl');
  const res = withEnv({ ...env, FAKE_KP_PROMPT_LOG: prompts }, () => authorSkill({ skill: SKILL, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(res.status, 'written', JSON.stringify(res));
  const seen = fs.readFileSync(prompts, 'utf8').trim().split('\n').map((l) => JSON.parse(l).prompt);
  const replace = seen.filter((p) => p.includes('Replacement tasks'));
  assert.equal(replace.length, 1, 'one replacement call, for batch b');
  assert.ok(!seen.some((p) => p.startsWith('You write') && !p.includes('Replacement tasks')), 'no fresh b.write: the saved unreadable repair stands');
  assert.match(replace[0].replace(/\s+/g, ' '), /Only 4 rules are listed and every rubric needs at least 5 checks/);
});

test('review-only checks a hand draft with one other family: 2 calls, a failed task dropped with no fix', (t) => {
  const r = rig(t);
  const file = path.join(r.root, 'source.json');
  write(file, JSON.stringify(source()));
  const res = withEnv({ FAKE_KP_LOG: r.log, FAKE_KP_FAIL: `${SKILL}-b-3` }, () => reviewDraft({ sourceFile: file, repo: r.repo, out: r.out, paid: r.paid }));
  assert.deepEqual(r.calls(), ['deepseek-3.2 skill-review', 'deepseek-3.2 skill-review']);
  assert.deepEqual(res.dropped.map((d) => d.id), [`${SKILL}-b-3`]);
  const tasks = JSON.parse(fs.readFileSync(path.join(r.out, SKILL, 'tasks-b.json'), 'utf8'));
  assert.equal(tasks.scenarios.length, 7);
  assert.match(tasks.model, /reviewed by deepseek-3\.2/);
});

test('review-only --redo BATCH makes one new call, sets the old reply aside, and the plan counts only the calls left', (t) => {
  const r = rig(t);
  const file = path.join(r.root, 'source.json');
  write(file, JSON.stringify(source()));
  withEnv({ FAKE_KP_LOG: r.log }, () => reviewDraft({ sourceFile: file, repo: r.repo, out: r.out, paid: r.paid }));
  assert.equal(r.calls().length, 2);
  assert.deepEqual(reviewPlan({ sourceFile: file, paid: r.paid }), { calls: 0, batches: [] }, 'both replies are on disk');
  assert.deepEqual(reviewPlan({ sourceFile: file, paid: r.paid, redo: 'b' }), { calls: 1, batches: ['b'] });
  withEnv({ FAKE_KP_LOG: r.log }, () => reviewDraft({ sourceFile: file, repo: r.repo, out: r.out, paid: r.paid, redo: 'b' }));
  assert.equal(r.calls().length, 3, 'one new call');
  const steps = path.join(r.paid.workDir, 'steps');
  assert.ok(fs.readdirSync(path.join(steps, 'superseded')).some((f) => f.startsWith('review-only.b.')), 'the old reply is kept, not deleted');
  assert.throws(() => reviewPlan({ sourceFile: file, paid: r.paid, redo: 'zz' }), /no batch zz/);
});

test('review-only keeps the source kept map: a task scoring a kept style rule is not dropped as a format fail', (t) => {
  const r = rig(t);
  const file = path.join(r.root, 'source.json');
  const styled = (n) => ({ ...task(n), rubric: [...task(n).rubric, [2, 'Opens with the plan length.']] });
  const kept = { 1: true, 2: true, 3: true, 4: true, 5: true };
  write(file, JSON.stringify(source({ kept, batches: { a: [1, 2, 3, 4, 5, 6, 7, 8].map(styled), b: [9, 10, 11, 12, 13, 14, 15, 16].map(task) } })));
  const res = withEnv({ FAKE_KP_LOG: r.log }, () => reviewDraft({ sourceFile: file, repo: r.repo, out: r.out, paid: r.paid }));
  assert.deepEqual(res.dropped, []);
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.out, SKILL, 'tasks-a.json'), 'utf8')).scenarios.length, 8);
});
