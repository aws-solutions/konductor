// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { packPrompt } = require('../../judge/pack/ask.js');
const { loadPack } = require('../../judge/pack/load.js');
const ex = require('../../ops/judge-explain/explain.js');

const PACK = loadPack();
const crit = (id) => PACK.criteria.find((c) => c.id === id);
const IDS = ['scn-traced', 'maint-naming', 'test-names'];
const BUNDLE = '## Final assistant text\nDone.\n### test/a.test.js (created)\n+test(\'doc example\', () => {';

/** A fake run dir under `root`: one cached pack prompt per judge, the stored record and a ledger line per judge. */
function fakeRun(root, rel, judges = ['deepseek-3.2', 'gpt-5.6-luna']) {
  const dir = path.join(root, rel);
  fs.mkdirSync(path.join(dir, 'judge', 'cache'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'judge', 'quality-pack'), { recursive: true });
  const prompt = packPrompt({ task: { prompt: 'Fix the bug.' }, answerKey: null, bundleText: BUNDLE, changesText: '+x', criteria: IDS.map(crit) });
  const records = [];
  for (const j of judges) {
    const criteria = IDS.map((id) => ({ id, verdict: 'fail', evidence: `${j} quote for ${id}` }));
    fs.writeFileSync(path.join(dir, 'judge', 'cache', `${j}.json`), JSON.stringify({ model: j, prompt, response: JSON.stringify({ criteria }) }));
    // An older pack prompt of the same judge with other quotes: the stored record must pick the matching one.
    fs.writeFileSync(path.join(dir, 'judge', 'cache', `${j}-old.json`), JSON.stringify({ model: j, prompt: `${prompt}\nold`, response: JSON.stringify({ criteria: [] }) }));
    records.push({ judge: j, criteria: criteria.map((c) => ({ ...c, status: 'judged', verdictRaw: c.verdict })) });
    fs.appendFileSync(path.join(dir, 'judge', 'quality-pack', 'credit-ledger.jsonl'), `${JSON.stringify({ kind: 'judge', judge: j, usd: 0.01, cached: false })}\n${JSON.stringify({ kind: 'judge', judge: j, usd: 0.03, cached: false })}\n${JSON.stringify({ kind: 'judge', judge: j, usd: 0, cached: true })}\n`);
  }
  fs.writeFileSync(path.join(dir, 'judgments-quality.json'), JSON.stringify({ pack: { id: 'quality', revision: PACK.revision }, records }));
  return { dir, prompt };
}

test('explainPrompt keeps the bundle verbatim, asks only the chosen criteria and asks for a reason', () => {
  const { prompt } = fakeRun(mkScratch('explain-'), 'A/t/arm/r1');
  const p = ex.explainPrompt(prompt, [crit('maint-naming')]);
  assert.ok(p.includes(BUNDLE));
  assert.ok(p.includes('### maint-naming ('));
  assert.ok(!p.includes('### scn-traced ('));
  assert.match(p, /"reason":"/);
  assert.match(p, /Give exactly one entry for each criterion id: maint-naming\.$/);
});

test('explainPrompt refuses a criterion whose anchors differ from what the judge saw', () => {
  const { prompt } = fakeRun(mkScratch('explain-'), 'A/t/arm/r1');
  const changed = { ...crit('maint-naming'), levels: { ...crit('maint-naming').levels, pass: 'different words' } };
  assert.throws(() => ex.explainPrompt(prompt, [changed]), /anchors differ/);
});

test('packPromptOf picks the cached prompt whose reply matches the stored record', () => {
  const root = mkScratch('explain-');
  const { dir, prompt } = fakeRun(root, 'A/t/arm/r1');
  assert.equal(ex.packPromptOf(dir, 'gpt-5.6-luna'), prompt);
  assert.throws(() => ex.packPromptOf(dir, 'qwen3-coder-next'), /no stored record/);
});

test('checkReply wants every id once, a known verdict and a reason', () => {
  const ok = ex.checkReply({ criteria: [{ id: 'a', verdict: 'pass', evidence: 'x', reason: 'counted 2' }] }, ['a']);
  assert.equal(ok.ok, true);
  assert.equal(ex.checkReply({ criteria: [{ id: 'a', verdict: 'pass', evidence: 'x' }] }, ['a']).ok, false);
  assert.equal(ex.checkReply({ criteria: [{ id: 'a', verdict: 'good', evidence: 'x', reason: 'r' }] }, ['a']).ok, false);
  assert.equal(ex.checkReply({ criteria: [] }, ['a']).ok, false);
});

test('planCalls groups the items by run: one call per run and judge; estimate uses that run and judge ledger', () => {
  const root = mkScratch('explain-');
  fakeRun(root, 'A/t/arm/r1');
  fakeRun(root, 'B/t/arm/r2');
  const items = [{ run: 'A/t/arm/r1', criterion: 'maint-naming' }, { run: 'A/t/arm/r1', criterion: 'test-names' }, { run: 'B/t/arm/r2', criterion: 'scn-traced' }];
  const calls = ex.planCalls(root, items, ['deepseek-3.2', 'gpt-5.6-luna']);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[0].criteria, ['maint-naming', 'test-names']);
  const e = ex.estimate(root, calls);
  assert.equal(e.calls, 4);
  assert.equal(e.mean, 0.08);
  assert.equal(e.worst, 0.18);
});

test('run stops before a call that the cap cannot cover, records spend and resumes without repeating a call', async () => {
  const root = mkScratch('explain-');
  fakeRun(root, 'A/t/arm/r1');
  fakeRun(root, 'B/t/arm/r2');
  const out = mkScratch('explain-out-');
  const items = [{ run: 'A/t/arm/r1', criterion: 'maint-naming' }, { run: 'B/t/arm/r2', criterion: 'scn-traced' }];
  const asked = [];
  const caller = async ({ model, prompt }) => {
    asked.push(model);
    const id = prompt.includes('### maint-naming (') ? 'maint-naming' : 'scn-traced';
    return { text: JSON.stringify({ criteria: [{ id, verdict: 'partial', evidence: 'doc example', reason: 'one generic name' }] }), usd: 0.04, credits: 0 };
  };
  const judges = ['deepseek-3.2', 'gpt-5.6-luna'];
  const first = await ex.run({ root, items, judges, out, cap: 0.1, reserve: 0.03, caller, log: () => {} });
  assert.equal(first.done, 2);
  assert.match(first.stopped, /cap/);
  const second = await ex.run({ root, items, judges, out, cap: 1, reserve: 0.03, caller, log: () => {} });
  assert.equal(second.done, 2);
  assert.equal(second.stopped, null);
  assert.equal(asked.length, 4);
  const lines = fs.readFileSync(path.join(out, 'replies.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 4);
  assert.equal(lines[0].criteria[0].stored.verdict, 'fail');
  assert.equal(lines[0].criteria[0].reason, 'one generic name');
  assert.ok(fs.readFileSync(path.join(out, 'explain.md'), 'utf8').includes('| maint-naming |'));
});

test('run-explain-probe.sh: --plan writes nothing, the paid path runs a stub judge, a held lock and OUT under ROOT refuse', () => {
  const { spawnSync, execFileSync } = require('node:child_process');
  const sh = path.join(__dirname, '..', '..', 'ops', 'workspace', 'run-explain-probe.sh');
  const t = mkScratch('explain-sh-');
  const root = path.join(t, 'runs');
  fakeRun(root, 'A/t/arm/r1', ex.PANEL);
  const itemsFile = path.join(t, 'items.json');
  fs.writeFileSync(itemsFile, JSON.stringify({ items: [{ run: 'A/t/arm/r1', criterion: 'maint-naming' }] }));
  const stub = path.join(t, 'stub.js');
  fs.writeFileSync(stub, "let s='';process.stdin.on('data',(d)=>{s+=d;}).on('end',()=>{const ids=s.match(/criterion id: (.*)\\.$/)[1].split(', ');console.log(JSON.stringify({criteria:ids.map((id)=>({id,verdict:'pass',evidence:'x',reason:'stub'}))}));});");
  const out = path.join(t, 'out');
  const env = { ...process.env, ROOT: root, OUT: out, ITEMS: itemsFile, OWN_LOCK: path.join(t, 'lock'), HOST_CHECK: '0', EXPLAIN_JUDGE_CMD: `node ${stub}` };
  const before = execFileSync('find', [root, '-type', 'f', '-newer', itemsFile]).toString();
  const plan = spawnSync('bash', [sh, '--plan'], { env, encoding: 'utf8' });
  assert.equal(plan.status, 0, plan.stderr);
  assert.match(plan.stdout, /explain probe: 3 calls/);
  assert.ok(!fs.existsSync(out));
  const paid = spawnSync('bash', [sh], { env, encoding: 'utf8' });
  assert.equal(paid.status, 0, paid.stderr);
  assert.equal(fs.readFileSync(path.join(out, 'replies.jsonl'), 'utf8').trim().split('\n').length, 3);
  assert.equal(execFileSync('find', [root, '-type', 'f', '-newer', itemsFile]).toString(), before);
  const held = spawnSync('bash', ['-c', `exec 9> "$OWN_LOCK"; flock 9; bash ${sh}; exit $?`], { env, encoding: 'utf8' });
  assert.notEqual(held.status, 0);
  assert.match(held.stderr, /holds/);
  const under = spawnSync('bash', [sh], { env: { ...env, OUT: path.join(root, 'x') }, encoding: 'utf8' });
  assert.notEqual(under.status, 0);
  assert.match(under.stderr, /must not be under/);
  // D-332: a test override without a test lock is refused before any lock or step.
  const noLock = { ...env };
  delete noLock.OWN_LOCK;
  const refused = spawnSync('bash', [sh, '--plan'], { env: noLock, encoding: 'utf8' });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /refusing: ROOT is set/);
});

test('the committed item list names 10 items of the blind rejudge and pack criteria that exist', () => {
  const items = ex.readItems(ex.ITEMS_FILE);
  assert.equal(items.length, 10);
  for (const it of items) assert.ok(crit(it.criterion), it.criterion);
  assert.equal(new Set(items.map((i) => i.run)).size, 7);
});
