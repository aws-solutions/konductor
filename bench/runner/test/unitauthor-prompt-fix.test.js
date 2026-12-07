// SPDX-License-Identifier: Apache-2.0
'use strict';

// cap/unitauthor.js after Fable's ruling on the 8 agent baselines (reports/agent-baselines-fitness-fable-2026-12-05.md):
// D4, the prompts say which file a task must not quote (the one between the FILE markers, not a document the brief
// describes), carry the brief's facts into the task, and pass a Control brief; a rubric number or URL the answer cannot
// see is refused. D1, an unreadable reply exits 3, not the 2 of a dropped task. D2, ledgerCredits is the unit's own
// spend. D3, a clean baseline.json can be signed off in place. And the calibrated families write and review by default,
// with each step's model recorded, so a resumed unit names every model that worked on it. Free: a fake kiro-cli.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { tmp, write } = require('./helpers.js');
const ua = require('../../cap/unitauthor.js');
const { familyOf } = require('../../judge/family.js');

const FAKE = path.join(__dirname, 'fake-kp-kiro.js');
const FAKE_SHA = crypto.createHash('sha256').update(fs.readFileSync(FAKE)).digest('hex');
process.env.BENCH_PAID_ENV_KEEP = ['LOG'].map((n) => `FAKE_KP_${n}`).join(',');
const frame = { noun: 'agent definition', tasks: 'Each task is a brief.' };

test('D4 prompts: the file under test is the one between the FILE markers, the brief\'s facts go into the task, a Control brief passes', () => {
  const briefs = [{ id: 't01', section: 'S', situation: 'The attached PDF shows APAC 3.1M.', good: 'gives 3.1M' }];
  const w = ua.writePrompt(frame, 'U', briefs);
  const r = ua.reviewPrompt(frame, 'U', briefs, []);
  const f = ua.fixPrompt(frame, 'U', briefs, []);
  for (const p of [w, r, f]) {
    assert.match(p, /file under test \(the text between the FILE markers\)/);
    assert.match(p, /every fact of the brief's situation that the good answer needs: what a document shows, what a search returned, what the user pasted/);
    assert.match(p, /section Control tests that the file does no harm: pass it when its good answer is right without the file/);
  }
  assert.doesNotMatch(w, /It must not quote, name or hint at the file;/, 'the old wording that named no file is gone');
  assert.match(r, /the prompt leaves out a fact of the brief's situation that the good answer needs/);
});

test('D4 lint: a rubric number or URL from the brief that the prompt leaves out is refused; one the prompt or file carries passes', () => {
  const briefs = [
    { id: 't01', situation: 'The attached PDF shows a table: APAC 3.1M, EMEA 2.4M.', good: 'gives 3.1M' },
    { id: 't02', situation: 'Your search returned https://example.com/dynamo-tx and a docs page.', good: 'cites the blog' },
    { id: 't16', situation: 'What is 7 plus 15 percent?', good: 'answers 8.05 directly' },
  ];
  const ids = ['t01', 't02', 't16'];
  const rub = (x) => [x, 'The answer is short.', 'The answer has no preamble.'];
  const reply = (p1, p2) => ({ tasks: [
    { id: 't01', prompt: p1, rubric: rub('The answer gives 3.1M.') },
    { id: 't02', prompt: p2, rubric: rub('The answer cites https://example.com/dynamo-tx.') },
    { id: 't16', prompt: 'What is 7 plus 15 percent?', rubric: rub('The answer says 8.05.') },
  ] });
  const ctx = { unitText: 'Agent text with rule 1.', briefs };
  assert.throws(() => ua.readTasks(reply('From this PDF, what is the APAC revenue?', 'Your search returned https://example.com/dynamo-tx. Which?'), ids, ctx), /t01: the rubric names 3\.1, which the prompt does not carry/);
  assert.throws(() => ua.readTasks(reply('The PDF table shows APAC 3.1M and EMEA 2.4M. What is APAC?', 'Your search returned two pages. Which?'), ids, ctx), /t02: the rubric names https:\/\/example\.com\/dynamo-tx/);
  const ok = ua.readTasks(reply('The PDF table shows APAC 3.1M and EMEA 2.4M. What is APAC?', 'Your search returned https://example.com/dynamo-tx and a docs page. Which?'), ids, ctx);
  assert.equal(ok.length, 3, 'a derived answer (8.05, in the good answer only) passes');
  assert.deepEqual(ua.unsourcedFacts({ prompt: 'p', rubric: ['Says rule 1 applies.'] }, ctx.unitText, briefs[0]), [], 'a number the file has passes');
  assert.equal(ua.readTasks(reply('x', 'y'), ids, undefined).length, 3, 'with no context the shape check alone runs (the skill path)');
});

test('families: Ergo writes and luna reviews by default, two families, neither Claude', () => {
  assert.deepEqual(ua.DEFAULT_FAMILIES, { writer: 'amazon-ergo', reviewer: 'gpt-5.6-luna' });
  assert.equal(familyOf('amazon-ergo'), 'ergo');
  assert.equal(familyOf('gpt-5.6-luna'), 'gpt');
  assert.deepEqual(ua.familiesOf({}, 'f'), ua.DEFAULT_FAMILIES);
});

test('D2: unitSpent sums only the unit\'s own ledger lines', () => {
  const d = tmp();
  try {
    const l = path.join(d, 'ledger.jsonl');
    const line = (label, counted) => JSON.stringify({ label, counted });
    write(l, [line('agent:k-tpm b1.write', 15), line('agent:k-tpm b1.write', 0), line('agent:k-tpm-x b1.write', 15), line('agent:k-architect b1.review', 15), line('agent:k-tpm b2.review', 15), ''].join('\n'));
    assert.equal(ua.unitSpent(l, 'agent:k-tpm'), 30);
    assert.equal(ua.unitSpent(l, 'agent:k-architect'), 15);
    assert.equal(ua.unitSpent(path.join(d, 'none.jsonl'), 'agent:k-tpm'), 0);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

/** A repo with one context unit, its 16 briefs, and the paid options for the fake kiro-cli. */
function rig() {
  const root = tmp();
  const repo = path.join(root, 'repo');
  write(path.join(repo, 'agents', 'konductor.agent-spec.json'), JSON.stringify({ name: 'konductor', config: { description: 'd', systemPrompt: 'p' },
    dependencies: { skills: { skillNames: [] }, agentSops: { agentSopNames: [] }, context: { contextNames: ['k-rules.md'] }, subagents: { agentNames: [] } } }));
  write(path.join(repo, 'context', 'k-rules.md'), '# Rules\n\nHand a third note in a row back to the user.\n');
  const authDb = path.join(root, 'auth.sqlite3');
  write(authDb, 'fake');
  const briefs = (families) => {
    const f = path.join(root, `briefs-${families ? 'old' : 'new'}.json`);
    write(f, JSON.stringify({ unit: 'context:k-rules', ...(families ? { families } : {}), briefs: Array.from({ length: 16 }, (_, i) => ({ id: `t${String(i + 1).padStart(2, '0')}`, batch: i < 8 ? 'b1' : 'b2', section: 'Handoffs', situation: `case ${i + 1}`, good: 'asks the user' })) }));
    return f;
  };
  const paid = { cap: 1000, ledger: path.join(root, 'ledger.jsonl'), workDir: path.join(root, 'work'), bin: FAKE, sha: FAKE_SHA, authDb };
  return { root, repo, briefs, paid, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('a resumed unit records each step\'s model and its own credits; D3 signs a clean baseline.json in place, once', () => {
  const r = rig();
  try {
    const out = path.join(r.root, 'baseline', 'baseline.json');
    const args = { kind: 'context', name: 'k-rules', repo: r.repo, out, paid: r.paid };
    ua.authorUnit({ ...args, briefsFile: r.briefs({ writer: 'glm-5', reviewer: 'deepseek-3.2' }) });
    // The unit stopped after batch 1: batch 2 is asked again with the new default families.
    for (const s of ['b2.write', 'b2.review']) fs.rmSync(path.join(r.paid.workDir, 'steps', `${s}.json`));
    fs.rmSync(out);
    fs.appendFileSync(r.paid.ledger, `${JSON.stringify({ label: 'agent:other b1.write', counted: 15 })}\n`);
    // The dry run prices the resume: batch 1 is saved and passed, so its fix and recheck are not needed.
    const plan = ua.authorUnit({ ...args, briefsFile: r.briefs(null), dryRun: true });
    assert.deepEqual(plan.plan.map((p) => `${p.batch}.${p.step}:${p.done ? 'done' : p.skip ? 'skip' : 'left'}`), ['b1.write:done', 'b1.review:done', 'b1.fix:skip', 'b1.recheck:skip', 'b2.write:left', 'b2.review:left', 'b2.fix:left', 'b2.recheck:left']);
    assert.equal(plan.worst, 60);
    const res = ua.authorUnit({ ...args, briefsFile: r.briefs(null) });
    assert.equal(res.status, 'frozen');
    const b = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.deepEqual(b.source.steps, { 'b1.write': 'glm-5', 'b1.review': 'deepseek-3.2', 'b2.write': 'amazon-ergo', 'b2.review': 'gpt-5.6-luna' });
    assert.equal(b.source.writtenBy, 'glm-5, amazon-ergo');
    assert.equal(b.source.reviewedBy, 'deepseek-3.2, gpt-5.6-luna');
    assert.equal(b.source.ledgerCredits, 3, 'six calls of this unit at their real 0.5 credits, not the other unit\'s line');

    assert.throws(() => ua.signBaseline({ kind: 'context', name: 'k-rules', repo: r.repo, file: out, signedOffBy: ' ' }), /needs the name/);
    assert.equal(ua.signBaseline({ kind: 'context', name: 'k-rules', repo: r.repo, file: out, signedOffBy: 'owner' }), 16);
    const s = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(s.source.signedOffBy, 'owner');
    assert.match(s.source.signedOffAt, /^\d{4}-\d\d-\d\dT/);
    assert.deepEqual(s.batches, b.batches, 'the tasks are unchanged');
    assert.throws(() => ua.signBaseline({ kind: 'context', name: 'k-rules', repo: r.repo, file: out, signedOffBy: 'someone' }), /already signed off by owner/);

    // KP Block A ruling (2026-12-06): `cap unit-author --sign-off` reads no --work, so it does not ask for one.
    const fresh = path.join(r.root, 'baseline', 'fresh.json');
    fs.writeFileSync(fresh, JSON.stringify(b, null, 2));
    const log = console.log; const said = [];
    console.log = (m) => said.push(m);
    try { ua.cmdUnitAuthor({ kind: 'context', unit: 'k-rules', 'repo-root': r.repo, out: fresh, 'sign-off': 'owner' }); } finally { console.log = log; }
    assert.equal(JSON.parse(fs.readFileSync(fresh, 'utf8')).source.signedOffBy, 'owner');
    assert.match(said.join('\n'), /signed off .*fresh\.json: 16 tasks, by owner/);
    assert.throws(() => ua.cmdUnitAuthor({ kind: 'context', unit: 'k-rules', 'repo-root': r.repo, out: fresh }), /--work DIR is required/, 'an authoring run still needs --work');
  } finally { r.cleanup(); }
});

test('D1: an unreadable reply exits 3 from cap, any other error still 2', () => {
  const { cmdCap, SUB_DISPATCH } = require('../../cap/cli.js');
  const { ReplyUnreadable } = require('../../cap/paidcall.js');
  const saved = SUB_DISPATCH.units;
  const err = console.error;
  try {
    console.error = () => {};
    for (const [e, code] of [[new ReplyUnreadable('b2.fix: the reply could not be read'), 3], [new Error('briefs.json is not valid'), 2]]) {
      SUB_DISPATCH.units = () => { throw e; };
      process.exitCode = 0;
      cmdCap({ _: ['units'] });
      assert.equal(process.exitCode, code, e.message);
    }
  } finally { SUB_DISPATCH.units = saved; console.error = err; process.exitCode = 0; }
});
