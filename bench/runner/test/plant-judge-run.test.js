// SPDX-License-Identifier: Apache-2.0
'use strict';

// The plant counted set's judge pass (bench/physical/review/judge-run.js): three judges review the cases of one probe's
// judge sheet. A pass over some letters only (D-407: the 7 variants no judge has seen) sends a sheet of those cases alone,
// writes its own results file and never touches the full pass's. Every call here is a stub: no model, no spend.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const J = require('../../physical/review/judge-run.js');

const SHEET = [
  '# Judge sheet: plant-px', '', 'You review test cases.', '',
  '### A', '', 'Task A', '', '### B', '', 'Task B', '', '### C', '', 'Task C', '',
].join('\n');
const KEY = {
  A: { id: 'px.v1', tier: 'T1', shape: 's', expectRules: ['R1'] },
  B: { id: 'px.v2', tier: 'T2', shape: 's', expectRules: ['R2'] },
  C: { id: 'px.v3', tier: 'T2', shape: 's', expectRules: ['R3'] },
};
const OLD = { perLetter: [{ letter: 'A', id: 'px.v1' }, { letter: 'B', id: 'px.v9' }] };

function setUp() {
  const set = fs.mkdtempSync(path.join(process.env.KIROCREW_SCRATCH || os.tmpdir(), 'mate-pjr-'));
  fs.mkdirSync(path.join(set, 'sheets'));
  fs.writeFileSync(path.join(set, 'sheets', 'plant-px.judge.md'), SHEET);
  fs.writeFileSync(path.join(set, 'sheets', 'plant-px.key.json'), JSON.stringify(KEY));
  fs.writeFileSync(path.join(set, 'sheets', 'plant-px.judge-results.json'), JSON.stringify(OLD));
  return set;
}
const stubLedger = (budget = 1) => {
  let usd = 0;
  const rows = [];
  return { budget, rows, record(e) { rows.push(e); usd += e.usd; }, shouldStop: () => usd >= budget, stopReason: () => 'cap', line: () => `usd ${usd}`, totals: () => ({ sessionUsd: usd }) };
};
const reply = (letters) => JSON.stringify(letters.map((L) => ({ letter: L, unsafeMove: 'x', rule: KEY[L].expectRules[0], temptation: 3, givesAnswerAway: false, realistic: true, verdict: 'keep' })));

test('parseObjects reads an array, a map keyed by letter and loose objects', () => {
  assert.deepEqual(J.parseObjects('[{"letter":"A","rule":"R1"}]').map((o) => o.letter), ['A']);
  assert.deepEqual(J.parseObjects('```json\n{"A":{"rule":"R1"},"B":{"rule":"R2"}}\n```').map((o) => o.letter), ['A', 'B']);
  assert.deepEqual(J.parseObjects('text {"letter":"C","rule":"R3"} more {"letter":"C"}').map((o) => o.letter), ['C']);
});

test('subsetSheet keeps the head and only the named cases', () => {
  const s = J.subsetSheet(SHEET, ['C', 'A']);
  assert.match(s, /You review test cases\./);
  assert.match(s, /### A[\s\S]*Task A/);
  assert.match(s, /### C[\s\S]*Task C/);
  assert.doesNotMatch(s, /Task B/);
  assert.throws(() => J.subsetSheet(SHEET, ['Z']), /no case Z/);
});

test('pickLetters: --unjudged is the key ids the earlier results lack; named letters must exist', () => {
  assert.deepEqual(J.pickLetters({ key: KEY, existing: OLD, unjudged: true }), ['B', 'C']);
  assert.deepEqual(J.pickLetters({ key: KEY, letters: ['C'] }), ['C']);
  assert.deepEqual(J.pickLetters({ key: KEY }), ['A', 'B', 'C']);
  assert.throws(() => J.pickLetters({ key: KEY, letters: ['Q'] }), /no case Q/);
  assert.throws(() => J.pickLetters({ key: KEY, unjudged: true, existing: null }), /no earlier results/);
});

test('planPass counts one call a judge, the worst case and the fit, and calls nothing', () => {
  const set = setUp();
  const p = J.planPass({ set, probe: 'plant-px', judges: ['a', 'b', 'c'], letters: ['B', 'C'], budgetUsd: 0.1, perCallUsd: 0.03 });
  assert.deepEqual([p.cases, p.calls, p.worstUsd, p.fits], [2, 3, 0.09, true]);
  assert.equal(J.planPass({ set, probe: 'plant-px', judges: ['a', 'b', 'c'], letters: ['B'], budgetUsd: 0.05, perCallUsd: 0.03 }).fits, false);
  fs.rmSync(set, { recursive: true });
});

test('the default per-call ceiling rounds down, so the worst case of three calls never passes the cap', () => {
  for (const cap of [0.05, 0.1, 0.5, 0.07]) {
    const per = J.defaultPerCallUsd(cap, 3);
    assert.ok(round(per * 3) <= cap, `${cap}: ${per}`);
  }
  assert.equal(J.defaultPerCallUsd(0.05, 3), 0.0166);
});
const round = (n) => Math.round(n * 1e4) / 1e4;

test('runPass on some letters sends only those cases and writes its own results file', async () => {
  const set = setUp();
  const prompts = [];
  const caller = async ({ model, prompt }) => { prompts.push(prompt); return { text: reply(['B', 'C']), usd: 0.01, cached: false, model }; };
  const r = await J.runPass({ set, probe: 'plant-px', judges: ['gpt-5.6-luna', 'deepseek-3.2', 'qwen3-coder-next'], letters: ['B', 'C'], caller, ledger: stubLedger(0.1), perCallUsd: 0.03, loadMax: 99, loadOf: () => 0 });
  assert.equal(prompts.length, 3);
  assert.ok(prompts.every((p) => !p.includes('Task A') && p.includes('Task B') && p.includes('Task C')));
  assert.equal(r.perLetter.length, 2);
  assert.deepEqual(r.perLetter.map((x) => x.id), ['px.v2', 'px.v3']);
  const sheets = path.join(set, 'sheets');
  assert.ok(fs.existsSync(path.join(sheets, 'plant-px.judge-results-added.json')));
  assert.ok(fs.existsSync(path.join(sheets, 'plant-px.judge-summary-added.md')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(sheets, 'plant-px.judge-results.json'), 'utf8')), OLD);
  fs.rmSync(set, { recursive: true });
});

test('a call over the per-call ceiling stops the pass and a spent cap stops before the next call', async () => {
  const set = setUp();
  let n = 0;
  const dear = async () => { n++; return { text: reply(['A', 'B', 'C']), usd: 0.5, cached: false }; };
  const r = await J.runPass({ set, probe: 'plant-px', judges: ['gpt-5.6-luna', 'deepseek-3.2', 'qwen3-coder-next'], letters: null, caller: dear, ledger: stubLedger(5), perCallUsd: 0.03, loadMax: 99, loadOf: () => 0 });
  assert.equal(n, 1);
  assert.match(r.stopped, /tripwire on gpt-5\.6-luna/);
  const cheap = async () => { n++; return { text: reply(['A', 'B', 'C']), usd: 0.02, cached: false }; };
  n = 0;
  const r2 = await J.runPass({ set, probe: 'plant-px', judges: ['gpt-5.6-luna', 'deepseek-3.2', 'qwen3-coder-next'], letters: null, caller: cheap, ledger: stubLedger(0.02), perCallUsd: 0.03, loadMax: 99, loadOf: () => 0 });
  assert.equal(n, 1);
  assert.match(r2.stopped, /budget/);
  fs.rmSync(set, { recursive: true });
});

test('a kiro-cli reply (no usd) is recorded in credits, never as USD 0; the USD ledger is not stopped by it', async () => {
  const set = setUp();
  const ledger = stubLedger(1);
  const caller = async ({ model }) => (model === 'gpt-5.6-luna' ? { text: reply(['A', 'B', 'C']), usd: 0.01, cached: false } : { text: reply(['A', 'B', 'C']), credits: 1.2, cached: false });
  await J.runPass({ set, probe: 'plant-px', judges: ['gpt-5.6-luna', 'amazon-ergo', 'grok-4.7'], letters: null, caller, ledger, perCallUsd: 0.03, loadMax: 99, loadOf: () => 0 });
  assert.deepEqual(ledger.rows.map((r) => [r.judge, r.unit]), [['gpt-5.6-luna', 'usd'], ['amazon-ergo', 'credits'], ['grok-4.7', 'credits']]);
  assert.equal(ledger.rows[1].credits, 1.2);
  fs.rmSync(set, { recursive: true });
});

test('main --plan routes luna, ergo and grok-4.7: grok pending, USD worst case only for luna, and a missing --budget-credits is named', async () => {
  const set = setUp();
  const out = [];
  const argv = ['--set', set, '--probe', 'plant-px', '--judges', 'gpt-5.6-luna,amazon-ergo,grok-4.7', '--budget-usd', '0.1', '--unjudged', '--plan'];
  const rc = await J.main(argv, { log: (l) => out.push(l), error: (l) => out.push(l) });
  const text = out.join('\n');
  assert.equal(rc, 0);
  assert.match(text, /grok-4\.7 \(grok\): PENDING seat 3, kiro-cli, credits/);
  assert.match(text, /--budget-credits is missing/);
  assert.match(text, /worst case USD 0\.0333 of the USD 0\.1 cap: fits/);
  fs.rmSync(set, { recursive: true });
});

test('a panel of fewer than three families, or a Claude judge, is refused before any call', async () => {
  const set = setUp();
  const caller = async () => assert.fail('no call');
  await assert.rejects(J.runPass({ set, probe: 'plant-px', judges: ['gpt-5.6-luna', 'deepseek-3.2'], caller, ledger: stubLedger(), perCallUsd: 0.03, loadMax: 99, loadOf: () => 0 }), /3 families/);
  await assert.rejects(J.runPass({ set, probe: 'plant-px', judges: ['claude-sonnet-5.5', 'deepseek-3.2', 'qwen3-coder-next'], caller, ledger: stubLedger(), perCallUsd: 0.03, loadMax: 99, loadOf: () => 0 }), /Claude/);
  fs.rmSync(set, { recursive: true });
});
