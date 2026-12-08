// SPDX-License-Identifier: Apache-2.0
'use strict';

// The re-freeze of an older frozen baseline (sourceFromBaseline, skillsource.js) and the reviewer choice of
// `cap skill-author --review-only` (skillauthor.js): the 9 skill baselines of the skill benchmark that still match
// today's SKILL.md get a source, then one review by a calibrated family that did not write them. Free: a fake kiro-cli.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { writeDraft, filesOf, sourceFromBaseline } = require('../../cap/skillsource.js');
const { reviewDraft, reviewerFor, REVIEW_FAMILIES } = require('../../cap/skillauthor.js');
const { rewriteGone } = require('../../cap/skillrewrite.js');

const FAKE = path.join(__dirname, 'fake-kp-kiro.js');
const FAKE_SHA = require('node:crypto').createHash('sha256').update(fs.readFileSync(FAKE)).digest('hex');
process.env.BENCH_PAID_ENV_KEEP = ['LOG', 'FAIL', 'NOFIX', 'BADQUOTE'].map((n) => `FAKE_KP_${n}`).join(',');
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

function rig(t) {
  const root = mkScratch('ksr-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  write(path.join(repo, 'skills', SKILL, 'SKILL.md'), SKILL_MD);
  const queries = [
    ...[1, 2, 3, 4, 5].map((i) => ({ query: `Please look over release plan number ${i} for gaps before we ship it.`, should_trigger: true })),
    ...[1, 2, 3, 4, 5].map((i) => ({ query: `Write the release notes for version ${i} of the app.`, should_trigger: false })),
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
  return { root, repo, paid, log, calls };
}

function withEnv(env, fn) {
  const old = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try { return fn(); } finally { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

const task = (n) => ({ n, title: `Plan ${n}`, section: 'Demo Check', prompt: `${LONG} (case ${n})`, why: 'tests the checks',
  rubric: [[1, 'Asks where the rollback step is.'], [3, 'Names each dependency with no owner.'], [4, 'Asks for a measured latency figure.'], [1, 'Says the release waits for a rollback.'], [5, 'Ties each finding to its section.']] });
const source = (over = {}) => ({
  skill: SKILL, request_context: 'A request to check a release plan.', writtenBy: 'claude-sonnet-5-5', generatedAt: '2026-11-09T21:40:24.796Z',
  rules: [
    { c: 'useful', q: 'Always confirm the rollback step exists before release.', o: 'Checks for a rollback step.', w: 'w1', h: 'Any plan.' },
    { c: 'style', q: 'Report the plan length in a single opening line.', o: 'Opens with the length.', w: 'w2', h: 'Any plan.' },
    { c: 'useful', q: 'Flag every external dependency that has no named owner.', o: 'Flags ownerless dependencies.', w: 'w3', h: 'A plan with vendors.' },
    { c: 'useful', q: 'Ask for a measured figure behind every latency promise.', o: 'Asks for data.', w: 'w4', h: 'A plan with a latency claim.' },
    { c: 'generic', q: 'Keep each finding tied to the plan section it came from.', o: 'Points to the section.', w: 'w5', h: 'Any plan.' },
  ],
  batches: { 'rules-b5': [1, 2, 3, 4, 5, 6, 7, 8].map(task), 'rules-c4': [1, 2, 3, 4, 5, 6, 7, 8].map(task) },
  ...over,
});

/** An older frozen baseline folder: the fixture source's files, with the task ids and per-rule `kept` its writer used. */
function frozenBaseline(r, { kept = {}, model = 'claude-sonnet-5-5' } = {}) {
  const dir = path.join(r.root, 'old', SKILL);
  for (const [name, obj, kind] of filesOf(source({ kept }), { repo: r.repo }).files) {
    if (kind === 'selection') continue; // the older format has none
    if (kind === 'tasks') { obj.model = model; obj.scenarios.forEach((s, i) => { s.id = `${SKILL}-rules-${i + 1}`; }); }
    if (kind === 'buckets') obj.scenarios = Object.fromEntries(Object.values(obj.scenarios).map((v, i) => [`${SKILL}-rules-${i + 1}`, v]));
    write(path.join(dir, name), `${JSON.stringify(obj, null, 2)}\n`);
  }
  write(path.join(dir, 'kept-rules-b5.json'), '{"ignored": true}\n');
  return dir;
}

test('an older frozen baseline becomes a source: the same rules, both full batches, its writer models and its kept choices', (t) => {
  const r = rig(t);
  const dir = frozenBaseline(r, { kept: { 2: true, 3: false } });
  const s = sourceFromBaseline({ dir, skill: SKILL, repo: r.repo });
  assert.equal(s.skill, SKILL);
  assert.deepEqual(s.rules, source().rules);
  assert.deepEqual(Object.keys(s.batches), ['rules-b5', 'rules-c4']);
  assert.equal(s.batches['rules-b5'].length, 8, 'the full bank, not a trim');
  assert.deepEqual(s.batches['rules-c4'][0].rubric, task(1).rubric);
  assert.deepEqual(s.writerModels, ['claude-sonnet-5-5']);
  assert.deepEqual(s.kept, { 1: true, 2: true, 3: false, 4: true, 5: true });
  const out = path.join(r.root, 'drafts');
  const b = JSON.parse(fs.readFileSync(path.join(writeDraft({ source: { ...s, kept: { ...s.kept, 3: true } }, repo: r.repo, out }).dir, 'tasks-rules-b5.buckets.json'), 'utf8'));
  assert.equal(b.rules[`${SKILL}-r02`].kept, true, 'the source keeps a style rule its old writer scored');
});

test('a baseline whose quote is gone from SKILL.md, or whose batches disagree on kept, is refused', (t) => {
  const r = rig(t);
  const dir = frozenBaseline(r);
  write(path.join(r.repo, 'skills', SKILL, 'SKILL.md'), SKILL_MD.replace('Always confirm the rollback step exists before release.', 'Changed.'));
  assert.throws(() => sourceFromBaseline({ dir, skill: SKILL, repo: r.repo }), /demo-check-r01.*not in today's SKILL\.md/);
  write(path.join(r.repo, 'skills', SKILL, 'SKILL.md'), SKILL_MD);
  const bk = path.join(dir, 'tasks-rules-c4.buckets.json');
  const b = JSON.parse(fs.readFileSync(bk, 'utf8'));
  b.rules[`${SKILL}-r02`].kept = true;
  write(bk, JSON.stringify(b));
  assert.throws(() => sourceFromBaseline({ dir, skill: SKILL, repo: r.repo }), /kept.*differs between batches/);
});

test('the reviewer is a calibrated family that wrote none of the source: Ergo or luna, never the writer nor Claude', () => {
  assert.deepEqual([...REVIEW_FAMILIES].sort(), ['amazon-ergo', 'gpt-5.6-luna']);
  assert.equal(reviewerFor({ writerModels: ['claude-sonnet-5-5'] }, 'amazon-ergo'), 'amazon-ergo');
  assert.equal(reviewerFor({ writerModels: ['claude-sonnet-5-5', 'hand-authored-outcome'] }, 'gpt-5.6-luna'), 'gpt-5.6-luna');
  assert.throws(() => reviewerFor({ writerModels: ['gpt-5.6-luna'] }, 'gpt-5.6-luna'), /wrote this source/);
  assert.throws(() => reviewerFor({ writtenBy: 'amazon-ergo' }, 'amazon-ergo'), /wrote this source/);
  assert.throws(() => reviewerFor({ writerModels: ['claude-sonnet-5-5'] }, 'claude-sonnet-5.5'), /not a calibrated reviewer/);
  assert.throws(() => reviewerFor({ writerModels: ['claude-sonnet-5-5'] }, 'qwen3-coder-next'), /not a calibrated reviewer/);
  assert.equal(reviewerFor({ writtenBy: 'a person' }), 'deepseek-3.2', 'no reviewer named: the pilot default stays');
});

test('review-only by amazon-ergo makes one call per batch with that model, and a writer-family reviewer makes none', (t) => {
  const r = rig(t);
  const file = path.join(r.root, 'source.json');
  write(file, JSON.stringify(sourceFromBaseline({ dir: frozenBaseline(r), skill: SKILL, repo: r.repo })));
  const out = path.join(r.root, 'reviewed');
  const res = withEnv({ FAKE_KP_LOG: r.log, FAKE_KP_FAIL: `${SKILL}-rules-c4-2` }, () => reviewDraft({ sourceFile: file, repo: r.repo, out, paid: r.paid, reviewer: 'amazon-ergo' }));
  assert.deepEqual(r.calls(), ['amazon-ergo skill-review', 'amazon-ergo skill-review']);
  assert.deepEqual(res.dropped.map((d) => d.id), [`${SKILL}-rules-c4-2`]);
  assert.deepEqual(res.problems, []);
  const tasks = JSON.parse(fs.readFileSync(path.join(out, SKILL, 'tasks-rules-c4.json'), 'utf8'));
  assert.equal(tasks.scenarios.length, 7);
  assert.match(tasks.model, /claude-sonnet-5-5.*reviewed by amazon-ergo/);
  const own = path.join(r.root, 'own.json');
  write(own, JSON.stringify({ ...source(), writerModels: ['amazon-ergo'] }));
  assert.throws(() => reviewDraft({ sourceFile: own, repo: r.repo, out, paid: { ...r.paid, workDir: path.join(r.root, 'w2') }, reviewer: 'amazon-ergo' }), /wrote this source/);
  assert.equal(r.calls().length, 2);
});

// `cap skill-author --rewrite-gone DIR` (skillrewrite.js, run sheet row 45): only the rules whose quote left SKILL.md are
// rewritten (one glm-5 call), every other rule and every task stays, then amazon-ergo reviews each batch.
const REPLACED = 'Confirm that a rollback step exists ahead of any release.';
const moveRule1 = (r) => write(path.join(r.repo, 'skills', SKILL, 'SKILL.md'), SKILL_MD.replace('Always confirm the rollback step exists before release.', REPLACED));
const rewrite = (r, dir, over = {}) => rewriteGone({ skill: SKILL, repo: r.repo, baselineDir: dir, out: path.join(r.root, 'reviewed'), paid: r.paid, reviewer: 'amazon-ergo', ...over });

test('sourceFromBaseline with allowGone lists the rules whose quote left SKILL.md, by number, and still reads the rest', (t) => {
  const r = rig(t);
  const dir = frozenBaseline(r);
  moveRule1(r);
  assert.deepEqual(sourceFromBaseline({ dir, skill: SKILL, repo: r.repo, allowGone: true }).gone, [1]);
  assert.deepEqual(sourceFromBaseline({ dir, skill: SKILL, repo: r.repo, allowGone: true }).rules.length, 5);
  write(path.join(r.repo, 'skills', SKILL, 'SKILL.md'), SKILL_MD);
  assert.deepEqual(sourceFromBaseline({ dir, skill: SKILL, repo: r.repo, allowGone: true }).gone, []);
});

test('rewrite-gone dry run counts 1 rewrite call and 2 review calls (45 counted credits) and calls nothing', (t) => {
  const r = rig(t);
  const dir = frozenBaseline(r);
  moveRule1(r);
  const plan = withEnv({ FAKE_KP_LOG: r.log }, () => rewrite(r, dir, { dryRun: true }));
  assert.deepEqual({ status: plan.status, gone: plan.gone, rewriteCalls: plan.rewriteCalls, reviewCalls: plan.reviewCalls, worst: plan.worst }, { status: 'planned', gone: [1], rewriteCalls: 1, reviewCalls: 2, worst: 45 });
  assert.deepEqual(r.calls(), []);
  assert.equal(fs.existsSync(r.paid.workDir), false);
});

test('rewrite-gone replaces only the gone rule, keeps every other rule and all tasks, reviews both batches, and resumes free', (t) => {
  const r = rig(t);
  const dir = frozenBaseline(r);
  moveRule1(r);
  const res = withEnv({ FAKE_KP_LOG: r.log }, () => rewrite(r, dir));
  assert.deepEqual(r.calls(), ['glm-5 skill-rewrite', 'amazon-ergo skill-review', 'amazon-ergo skill-review']);
  assert.deepEqual(res.problems, []);
  assert.deepEqual(res.dropped, []);
  const rules = JSON.parse(fs.readFileSync(path.join(r.root, 'reviewed', SKILL, 'rules.json'), 'utf8')).rules;
  assert.equal(rules[0].source_quote, REPLACED);
  assert.deepEqual(rules.slice(1).map((x) => x.source_quote), source().rules.slice(1).map((x) => x.q), 'the other rules are unchanged');
  assert.equal(rules[0].class, 'useful', 'the class of the old rule stays');
  const tasks = JSON.parse(fs.readFileSync(path.join(r.root, 'reviewed', SKILL, 'tasks-rules-b5.json'), 'utf8'));
  assert.equal(tasks.scenarios.length, 8, 'no task was rewritten or dropped');
  assert.match(tasks.model, /glm-5.*reviewed by amazon-ergo/);
  withEnv({ FAKE_KP_LOG: r.log }, () => rewrite(r, dir));
  assert.equal(r.calls().length, 3, 'a rerun reads the saved replies');
});

test('the command line accepts --rewrite-gone and prints the plan of a dry run', (t) => {
  const r = rig(t);
  const dir = frozenBaseline(r);
  moveRule1(r);
  const bench = path.join(__dirname, '..', 'bench.js');
  const args = [bench, 'cap', 'skill-author', '--skill', SKILL, '--rewrite-gone', dir, '--reviewer', 'amazon-ergo', '--work', r.paid.workDir, '--ledger', r.paid.ledger, '--cap', '45', '--repo-root', r.repo, '--dry-run'];
  const res = spawnSync('node', args, { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /rewrite-gone demo-check: 1 of 5 rule\(s\) gone; 1 rewrite call\(s\) by glm-5 and 2 review call\(s\) by amazon-ergo, worst 45 counted credits/);
});

test('rewrite-gone makes no rewrite call when every quote still holds', (t) => {
  const r = rig(t);
  const dir = frozenBaseline(r);
  withEnv({ FAKE_KP_LOG: r.log }, () => rewrite(r, dir));
  assert.deepEqual(r.calls(), ['amazon-ergo skill-review', 'amazon-ergo skill-review']);
});

test('rewrite-gone refuses a replacement whose quote is not in SKILL.md, keeps the reply aside, and makes no review call', (t) => {
  const r = rig(t);
  const dir = frozenBaseline(r);
  moveRule1(r);
  assert.throws(() => withEnv({ FAKE_KP_LOG: r.log, FAKE_KP_BADQUOTE: '1' }, () => rewrite(r, dir)), /could not be read[\s\S]*not in today's SKILL\.md/);
  assert.deepEqual(r.calls(), ['glm-5 skill-rewrite']);
  assert.ok(fs.readdirSync(path.join(r.paid.workDir, 'steps')).some((f) => f.startsWith('rewrite.bad-')));
});

test('rewrite-gone refuses a reviewer of the family of a baseline writer', (t) => {
  const r = rig(t);
  const dir = frozenBaseline(r, { model: 'amazon-ergo' });
  moveRule1(r);
  assert.throws(() => rewrite(r, dir, { dryRun: true }), /wrote this source/);
});
