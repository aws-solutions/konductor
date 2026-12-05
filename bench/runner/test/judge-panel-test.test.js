// SPDX-License-Identifier: Apache-2.0
'use strict';

// The free helpers of ops/workspace/run-judge-panel-test.sh: rejudge.js counted (a live call never counts under its worst
// case), panel-test.js (items, stored prompt size, the agreement table with pass rates) and lib.sh's measured_of and
// copy_run_clean. The script itself has a stub test, ops/workspace/test-run-judge-panel-test.sh.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { counted, countedCredits, creditGuard, tokenGuard } = require('../../ops/prompt-fixes/rejudge.js');
const { items, storedPromptKb, tableRows, barLine, listedLine, seedStored, oddPanels } = require('../../ops/rating-sheet/panel-test.js');

const OPS = path.join(__dirname, '..', '..', 'ops');
const sh = (body) => spawnSync('sh', ['-c', `. "${path.join(OPS, 'lib.sh')}"; ${body}`], { encoding: 'utf8' });

test('counted: a live candidate call counts at the larger of its real cost and its worst case; cached calls and old lines are free', () => {
  const dir = mkScratch('panel-counted-');
  try {
    const d = path.join(dir, 'A', 'r1', 'judge', 'quality-pack');
    fs.mkdirSync(d, { recursive: true });
    const line = (at, judge, usd, cached = false) => JSON.stringify({ at, kind: 'judge', unit: 'usd', judge, usd, cached });
    fs.writeFileSync(path.join(d, 'credit-ledger.jsonl'), [
      line('2026-01-01T00:00:00.000Z', 'glm-5', 5), // before since: an old pass's line
      line('2026-12-01T10:00:00.000Z', 'glm-5', 0.02),
      line('2026-12-01T10:00:01.000Z', 'minimax-m2.5', 0), // a cost the backend reports as 0 is never free
      line('2026-12-01T10:00:02.000Z', 'glm-5', 0.07),
      line('2026-12-01T10:00:03.000Z', 'gpt-5.6-luna', 0.01, true),
      line('2026-12-01T10:00:04.000Z', 'deepseek-3.2', 0.003),
    ].join('\n'));
    assert.equal(counted(dir, '2026-12-01T00:00:00.000Z', { 'glm-5': 0.04, 'minimax-m2.5': 0.04 }), 0.153);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Ergo: opencode prices a model it does not know at USD 0, so a call is priced from its recorded tokens at the assumed rate.
const ERGO = { in: 3, out: 12 };
const ergoLedger = (dir, calls) => {
  const d = path.join(dir, 'A', 'r1', 'judge', 'quality-pack');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'credit-ledger.jsonl'), calls.map((c, i) => JSON.stringify({ at: `2026-12-05T10:00:0${i}.000Z`, kind: 'judge', unit: 'usd', judge: 'amazon-ergo', cached: false, ...c })).join('\n'));
};
const SINCE = '2026-12-05T00:00:00.000Z';

test('counted with a token price: usd 0 with tokens is priced from the tokens, never free; no tokens counts at the worst case', () => {
  const dir = mkScratch('panel-ergo-counted-');
  try {
    ergoLedger(dir, [
      { usd: 0, tokens: { input: 10000, output: 2000 } }, // 0.03 + 0.024
      { usd: 0, tokens: null }, // unpriced and no tokens: the worst case
      { usd: 0.2, tokens: { input: 1000, output: 100 } }, // a real cost above the token price counts as real
    ]);
    assert.equal(counted(dir, SINCE, { 'amazon-ergo': 0.18 }, { 'amazon-ergo': ERGO }), 0.434);
    assert.equal(counted(dir, SINCE, { 'amazon-ergo': 0.18 }), 0.56, 'without a price table every call counts at its worst case, as before');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('tokenGuard: a call over USD 0.18, over 26k in or 8k out, or with usd 0 and no tokens is a violation; a cached call is not', () => {
  const dir = mkScratch('panel-ergo-guard-');
  const lim = { in: 3, out: 12, maxUsd: 0.18, maxIn: 26000, maxOut: 8000 };
  try {
    ergoLedger(dir, [{ usd: 0, tokens: { input: 20000, output: 3000 } }, { usd: 0, cached: true, tokens: null }]);
    assert.deepEqual(tokenGuard(dir, SINCE, 'amazon-ergo', lim), []);
    ergoLedger(dir, [{ usd: 0, tokens: { input: 26001, output: 100 } }]);
    assert.match(tokenGuard(dir, SINCE, 'amazon-ergo', lim)[0], /26001 input tokens.*26000/);
    ergoLedger(dir, [{ usd: 0, tokens: { input: 1000, output: 8001 } }]);
    assert.match(tokenGuard(dir, SINCE, 'amazon-ergo', lim)[0], /8001 output tokens.*8000/);
    ergoLedger(dir, [{ usd: 0, tokens: { input: 25000, output: 7000 } }]); // 0.075 + 0.084 = 0.159: inside
    assert.deepEqual(tokenGuard(dir, SINCE, 'amazon-ergo', lim), []);
    ergoLedger(dir, [{ usd: 0, tokens: { input: 25900, output: 7990 } }, { usd: 0.19, tokens: { input: 100, output: 100 } }]); // 0.1737 inside; the real USD 0.19 is over
    assert.match(tokenGuard(dir, SINCE, 'amazon-ergo', lim).join('\n'), /USD 0\.19 .*0\.18/);
    ergoLedger(dir, [{ usd: 0, tokens: null }]);
    assert.match(tokenGuard(dir, SINCE, 'amazon-ergo', lim)[0], /no tokens recorded/);
    // a call Bedrock refused (model identifier invalid, 2026-12-04) is a failed call, said as such, not an unpriced one
    ergoLedger(dir, [{ usd: 0, tokens: null, ok: false }]);
    assert.match(tokenGuard(dir, SINCE, 'amazon-ergo', lim)[0], /a live call failed/);
    // a bad first reply whose one retry answered: the run has its answer, so only the token ceilings are checked
    ergoLedger(dir, [{ usd: 0, tokens: { input: 1000, output: 100 }, ok: false }, { usd: 0, tokens: { input: 1000, output: 100 } }]);
    assert.deepEqual(tokenGuard(dir, SINCE, 'amazon-ergo', lim), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Ergo on kiro-cli: the judge call is billed in credits and the call reports them (or not).
const creditLedger = (dir, calls) => {
  const d = path.join(dir, 'A', 'r1', 'judge', 'quality-pack');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'credit-ledger.jsonl'), calls.map((c, i) => JSON.stringify({ at: `2026-12-05T10:00:0${i}.000Z`, kind: 'judge', unit: 'credits', judge: 'amazon-ergo', cached: false, ok: true, ...c })).join('\n'));
};

test('countedCredits: a live call counts at its credits, an unknown cost at 15 or the highest seen, a cached call at 0, a USD line not at all', () => {
  const dir = mkScratch('panel-credits-counted-');
  try {
    creditLedger(dir, [
      { credits: 4.2 },
      { credits: null }, // unknown: 15
      { credits: 0, cached: true },
      { credits: 22 }, // a real cost above the worst case counts as real
      { credits: null }, // unknown after a 22: the highest seen
      { unit: 'usd', usd: 1 },
    ]);
    assert.equal(countedCredits(dir, SINCE, {}), 4.2 + 15 + 22 + 22);
    assert.equal(countedCredits(dir, SINCE, { 'amazon-ergo': 30 }), 30 * 4, 'a judge in worst counts at least its worst case per live call');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('creditGuard: a failed call or a call over the ceiling is a violation; a stored judge asked live only when it must be cached', () => {
  const dir = mkScratch('panel-credits-guard-');
  try {
    const anchors = ['gpt-5.6-luna', 'deepseek-3.2'];
    creditLedger(dir, [{ credits: 6 }, { judge: 'gpt-5.6-luna', credits: 0, cached: true }, { judge: 'deepseek-3.2', credits: 0, cached: true }]);
    assert.deepEqual(creditGuard(dir, SINCE, ['amazon-ergo'], anchors, 15), []);
    creditLedger(dir, [{ credits: 6 }, { judge: 'deepseek-3.2', credits: 0.3 }]);
    assert.match(creditGuard(dir, SINCE, ['amazon-ergo'], anchors, 15)[0], /deepseek-3\.2.*asked live.*cache missed/);
    assert.deepEqual(creditGuard(dir, SINCE, ['amazon-ergo'], [], 15), [], 'on kiro-cli the third judges run live by design');
    creditLedger(dir, [{ credits: 15.5 }]);
    assert.match(creditGuard(dir, SINCE, ['amazon-ergo'], [], 15)[0], /15\.5 credits.*ceiling 15/);
    creditLedger(dir, [{ credits: null, ok: false }]);
    assert.match(creditGuard(dir, SINCE, ['amazon-ergo'], [], 15)[0], /a live call failed/);
    // item-07 of 2026-12-05 14:52: Ergo's first reply did not pass the checks (ok false, 1.51 credits), the judge's one retry
    // answered (ok true). The item has its answer, so the step goes on; a run with only the failed attempt still stops.
    const call = (replicate, ok, credits) => ({ mode: 'quality-pack', arm: 'A', task: 't2', replicate, ok, credits });
    creditLedger(dir, [call(2, false, 1.51), call(2, true, 1.47)]);
    assert.deepEqual(creditGuard(dir, SINCE, ['amazon-ergo'], [], 15), [], 'a retry that answered clears the failed first attempt');
    creditLedger(dir, [call(1, true, 1.47), call(2, false, 1.51)]);
    assert.match(creditGuard(dir, SINCE, ['amazon-ergo'], [], 15)[0], /a live call failed/, 'another run\'s answer does not clear it');
    // the judges named are all checked: a third judge's failed or costly call stops the step too
    creditLedger(dir, [{ credits: 6 }, { judge: 'gpt-5.6-luna', credits: null, ok: false }, { judge: 'deepseek-3.2', credits: 16 }]);
    const bad = creditGuard(dir, SINCE, ['amazon-ergo', 'gpt-5.6-luna', 'deepseek-3.2'], [], 15).join('\n');
    assert.match(bad, /gpt-5\.6-luna: a live call failed/);
    assert.match(bad, /deepseek-3\.2: a call cost 16 credits/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Ergo on kiro-cli takes its two third-family judges from the stored panel (owner, 2026-12-04): their stored replies are copied into
// the run copy's judge cache under the kiro key, so the judge command serves them from the cache (credits 0) and never calls them.
test('seedStored: a stored reply is served by the kiro cache key for the same judge, prompt and view parts; other judges are not copied', () => {
  const { hasCachedReply } = require('../../judge/model.js');
  const dir = mkScratch('panel-seed-');
  try {
    const src = path.join(dir, 'stored'); const dst = path.join(dir, 'copy');
    fs.mkdirSync(path.join(src, 'judge', 'cache'), { recursive: true });
    const entry = (model, prompt, extra = {}) => ({ model, promptSha: 'salted-sha', prompt, response: `{"from":"${model}"}`, credits: 0, latencyMs: 9, backend: 'opencode', bedrockModelId: `b.${model}`, usd: 0.01, ...extra });
    fs.writeFileSync(path.join(src, 'judge', 'cache', 'a.json'), JSON.stringify(entry('gpt-5.6-luna', 'PROMPT-1')));
    fs.writeFileSync(path.join(src, 'judge', 'cache', 'b.json'), JSON.stringify(entry('deepseek-3.2', 'PROMPT-1', { cacheParts: ['view:read', 'sha:1'], viewRecord: { reads: 2 } })));
    fs.writeFileSync(path.join(src, 'judge', 'cache', 'c.json'), JSON.stringify(entry('qwen3-coder-next', 'PROMPT-1')));
    const r = seedStored(src, dst, ['gpt-5.6-luna', 'deepseek-3.2']);
    assert.deepEqual(r, { seeded: 2, skipped: 0 });
    const cache = path.join(dst, 'judge', 'cache');
    assert.equal(hasCachedReply(cache, { model: 'gpt-5.6-luna', prompt: 'PROMPT-1' }), true);
    assert.equal(hasCachedReply(cache, { model: 'deepseek-3.2', prompt: 'PROMPT-1', parts: ['view:read', 'sha:1'] }), true);
    assert.equal(hasCachedReply(cache, { model: 'gpt-5.6-luna', prompt: 'PROMPT-2' }), false, 'another prompt hash is a miss');
    assert.equal(hasCachedReply(cache, { model: 'deepseek-3.2', prompt: 'PROMPT-1' }), false, 'other view parts are a miss');
    assert.equal(hasCachedReply(cache, { model: 'qwen3-coder-next', prompt: 'PROMPT-1' }), false, 'a judge not named is not copied');
    const seededFiles = fs.readdirSync(cache).map((f) => JSON.parse(fs.readFileSync(path.join(cache, f), 'utf8')));
    for (const e of seededFiles) {
      assert.equal(e.reusedFrom.backend, 'opencode');
      assert.equal(e.reusedFrom.bedrockModelId, `b.${e.model}`);
      assert.equal(e.credits, 0);
    }
    assert.deepEqual(seededFiles.find((e) => e.model === 'deepseek-3.2').viewRecord, { reads: 2 });
    // a second seed overwrites nothing; the stored cache is left as it was
    assert.deepEqual(seedStored(src, dst, ['gpt-5.6-luna', 'deepseek-3.2']), { seeded: 0, skipped: 2 });
    assert.deepEqual(fs.readdirSync(path.join(src, 'judge', 'cache')).sort(), ['a.json', 'b.json', 'c.json']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('listedLine: a model in the kiro-cli list is ok, a missing one says so, no auth database or a failed listing is not checked', () => {
  const dir = mkScratch('panel-listed-');
  try {
    const auth = path.join(dir, 'data.sqlite3');
    const list = () => JSON.stringify({ models: [{ model_id: 'auto' }, { model_id: 'amazon-ergo' }] });
    assert.equal(listedLine('kiro', 'amazon-ergo', auth, list), 'not checked (no kiro-cli auth database)');
    fs.writeFileSync(auth, '');
    assert.equal(listedLine('kiro', 'amazon-ergo', auth, list), 'ok');
    assert.match(listedLine('kiro', 'amazon-ergo-2', auth, list), /^NOT listed/);
    assert.match(listedLine('kiro', 'amazon-ergo', auth, () => { throw new Error('boom\nmore'); }), /^not checked \(boom\)/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('panel-test items sorts by item number; size is the largest stored prompt in KB, 0 without a cache', () => {
  const key = { items: { 'item-10': { run: 'b' }, 'item-02': { run: 'a' } } };
  assert.deepEqual(items(key), [{ itemId: 'item-02', run: 'a' }, { itemId: 'item-10', run: 'b' }]);
  const dir = mkScratch('panel-size-');
  try {
    assert.equal(storedPromptKb(dir), 0);
    fs.mkdirSync(path.join(dir, 'judge', 'cache'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'judge', 'cache', 'a.json'), JSON.stringify({ prompt: 'x'.repeat(2049) }));
    fs.writeFileSync(path.join(dir, 'judge', 'cache', 'b.json'), JSON.stringify({ prompt: 'x'.repeat(100) }));
    assert.equal(storedPromptKb(dir), 3);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the table pairs each candidate with the owner and with Fable, with its pass rate, on the sheet pack only', () => {
  const dir = mkScratch('panel-table-');
  try {
    const runs = path.join(dir, 'runs');
    fs.mkdirSync(path.join(runs, 'r1'), { recursive: true });
    const rec = (judge, v, pack = 'P') => ({ judge, packRevision: pack, criteria: [{ id: 'c1', status: 'judged', verdict: v }, { id: 'c2', status: 'judged', verdict: 'fail' }] });
    fs.writeFileSync(path.join(runs, 'r1', 'judgments-quality.json'), JSON.stringify({ records: [rec('glm-5', 'pass'), rec('glm-5', 'fail', 'OLD'), rec('minimax-m2.5', 'partial')] }));
    fs.writeFileSync(path.join(runs, 'r1.judged'), '');
    // r2 was cut by a budget stop: it has records but no .judged mark, so the table leaves it out
    fs.mkdirSync(path.join(runs, 'r2'), { recursive: true });
    fs.writeFileSync(path.join(runs, 'r2', 'judgments-quality.json'), JSON.stringify({ records: [rec('glm-5', 'fail')] }));
    const sheet = (v) => ({ pack: 'P', items: ['item-01', 'item-02'].map((itemId) => ({ itemId, labels: { c1: { verdict: v }, c2: { verdict: 'fail' } } })) });
    const rows = tableRows({ sheet: sheet('pass'), fable: sheet('partial'), key: { root: dir, items: { 'item-01': { run: 'r1' }, 'item-02': { run: 'r2' } } }, runsRoot: runs, candidates: ['glm-5', 'minimax-m2.5'], stored: [] });
    assert.deepEqual(rows.map((r) => [r.judge, r.family, r.owner.n, r.owner.passRate, r.owner.agreement, r.fable.agreement]), [['glm-5', 'glm', 2, 0.5, 1, 0.5], ['minimax-m2.5', 'minimax', 2, 0, 0.5, 1]]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Fable on cf1ad4eb1 (2026-12-04): Ergo's numbers leave out the unblinded item-01 (kappa on the rest and, flagged, on all), the table
// names the items whose stored third judges are not the usual pair, and the result line records the system-prompt gap.
test('the Ergo table: --exclude leaves an item out of the main numbers and shows them with it flagged; odd panels and a note are printed', () => {
  const dir = mkScratch('panel-ergo-table-');
  try {
    const runs = path.join(dir, 'runs');
    const rec = (judge, v) => ({ judge, packRevision: 'P', criteria: [{ id: 'c1', status: 'judged', verdict: v }, { id: 'c2', status: 'judged', verdict: 'fail' }] });
    const runOf = { 'item-01': 'r1', 'item-02': 'r2', 'item-03': 'r3' };
    const thirds = { r1: ['gpt-5.6-luna', 'deepseek-3.2'], r2: ['gpt-5.6-luna', 'deepseek-3.2'], r3: ['deepseek-3.2', 'qwen3-coder-next'] };
    for (const [r, t] of Object.entries(thirds)) {
      fs.mkdirSync(path.join(runs, r), { recursive: true });
      // Ergo agrees with the owner on r2 and r3 and not on r1 (the item that is left out)
      fs.writeFileSync(path.join(runs, r, 'judgments-quality.json'), JSON.stringify({ records: [rec('amazon-ergo', r === 'r1' ? 'fail' : 'pass'), ...t.map((j) => rec(j, 'pass'))] }));
      fs.writeFileSync(path.join(runs, `${r}.judged`), '');
    }
    const sheet = (v) => ({ pack: 'P', items: Object.keys(runOf).map((itemId) => ({ itemId, labels: { c1: { verdict: v }, c2: { verdict: 'fail' } } })) });
    const key = { root: dir, items: Object.fromEntries(Object.entries(runOf).map(([i, r]) => [i, { run: r }])) };
    const base = { sheet: sheet('pass'), fable: sheet('pass'), key, runsRoot: runs, candidates: ['amazon-ergo'], stored: [] };
    const all = tableRows(base)[0];
    const kept = tableRows({ ...base, exclude: ['item-01'] })[0];
    assert.equal(all.owner.n, 6);
    assert.equal(kept.owner.n, 4);
    assert.equal(kept.owner.agreement, 1);
    assert.ok(all.owner.agreement < 1);
    assert.deepEqual(oddPanels({ key, runsRoot: runs, candidates: ['amazon-ergo'] }), [{ itemId: 'item-03', panel: ['deepseek-3.2', 'qwen3-coder-next'] }]);
    const out = spawnSync('node', [path.join(OPS, 'rating-sheet', 'panel-test.js'), 'table', path.join(dir, 'sheet'), path.join(dir, 'key.json'), runs, 'amazon-ergo', '--exclude', 'item-01', '--note', 'system prompt: none on kiro-cli; the stored third judges had the opencode one-line prompt'], { encoding: 'utf8', cwd: dir, input: '' });
    assert.equal(out.status, 1, 'no sheet dir yet');
    fs.mkdirSync(path.join(dir, 'sheet'));
    fs.writeFileSync(path.join(dir, 'sheet', 'sheet.json'), JSON.stringify(sheet('pass')));
    fs.writeFileSync(path.join(dir, 'sheet', 'sheet-fable.json'), JSON.stringify(sheet('pass')));
    fs.writeFileSync(path.join(dir, 'key.json'), JSON.stringify(key));
    const ok = spawnSync('node', [path.join(OPS, 'rating-sheet', 'panel-test.js'), 'table', path.join(dir, 'sheet'), path.join(dir, 'key.json'), runs, 'amazon-ergo', '--exclude', 'item-01', '--note', 'system prompt: none on kiro-cli; the stored third judges had the opencode one-line prompt'], { encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /left out of the numbers: item-01/);
    assert.match(ok.stdout, /\| amazon-ergo \| ergo \| candidate \| 4 \|/);
    assert.match(ok.stdout, /with item-01 \(flagged\): amazon-ergo: 6 ratings vs owner, agreement 83%, kappa vs owner [-0-9.n/a]+; agreement vs Fable 83%, kappa vs Fable [-0-9.n/a]+/);
    assert.match(ok.stdout, /item-03: panel: deepseek, qwen/);
    assert.match(ok.stdout, /^bar \(kappa vs Fable 0\.4 or more/m);
    assert.match(ok.stdout, /result note: system prompt: none on kiro-cli; the stored third judges had the opencode one-line prompt/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a stored root with records and no .judged marks still gives the stored judges their cells (D-353)', () => {
  const dir = mkScratch('panel-stored-');
  try {
    const cand = path.join(dir, 'cand');
    const stored = path.join(dir, 'stored');
    for (const root of [cand, stored]) fs.mkdirSync(path.join(root, 'r1'), { recursive: true });
    const rec = (judge) => ({ judge, packRevision: 'P', criteria: [{ id: 'c1', status: 'judged', verdict: 'pass' }] });
    fs.writeFileSync(path.join(cand, 'r1', 'judgments-quality.json'), JSON.stringify({ records: [rec('glm-5')] }));
    fs.writeFileSync(path.join(stored, 'r1', 'judgments-quality.json'), JSON.stringify({ records: [rec('luna')] }));
    const sheet = { pack: 'P', items: [{ itemId: 'item-01', labels: { c1: { verdict: 'pass' } } }] };
    const key = { root: dir, items: { 'item-01': { run: 'r1' } } };
    const rows = tableRows({ sheet, fable: sheet, key, runsRoot: cand, candidates: ['glm-5'], stored: ['luna'], storedRoot: stored });
    // the candidate item has no .judged mark, so it stays out; the stored root is read as it is
    assert.deepEqual(rows.map((r) => [r.judge, r.owner?.n ?? 0]), [['glm-5', 0], ['luna', 1]]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a rescore on a new pack: candidates are read on that revision, the stored panel on the sheet pack; the bar line marks kappa vs Fable 0.4', () => {
  const dir = mkScratch('panel-newpack-');
  try {
    const cand = path.join(dir, 'cand');
    const stored = path.join(dir, 'stored');
    for (const root of [cand, stored]) fs.mkdirSync(path.join(root, 'r1'), { recursive: true });
    fs.writeFileSync(path.join(cand, 'r1.judged'), '');
    const rec = (judge, pack, v) => ({ judge, packRevision: pack, criteria: [{ id: 'c1', status: 'judged', verdict: v }, { id: 'c2', status: 'judged', verdict: 'fail' }] });
    fs.writeFileSync(path.join(cand, 'r1', 'judgments-quality.json'), JSON.stringify({ records: [rec('deepseek-3.2', 'NEW', 'fail'), rec('deepseek-3.2', 'P', 'pass')] }));
    fs.writeFileSync(path.join(stored, 'r1', 'judgments-quality.json'), JSON.stringify({ records: [rec('deepseek-3.2', 'P', 'pass'), rec('deepseek-3.2', 'NEW', 'fail')] }));
    const sheet = { pack: 'P', items: [{ itemId: 'item-01', labels: { c1: { verdict: 'fail' }, c2: { verdict: 'pass' } } }] };
    const key = { root: dir, items: { 'item-01': { run: 'r1' } } };
    const rows = tableRows({ sheet, fable: sheet, key, runsRoot: cand, candidates: ['deepseek-3.2'], stored: ['deepseek-3.2'], storedRoot: stored, candidatePack: 'NEW' });
    assert.deepEqual(rows.map((r) => [r.role, r.owner.passRate, r.owner.agreement]), [['candidate', 0, 0.5], ['stored panel', 0.5, 0]]);
    assert.match(barLine(rows), /^bar \(kappa vs Fable 0\.4 or more; Fable is a Claude-family rater, so this is agreement with a Claude reader\): deepseek-3\.2 candidate [-\d.n/a]+ (keep|below)/);
    const out = spawnSync(process.execPath, [path.join(OPS, 'rating-sheet', 'panel-test.js'), 'table', dir, path.join(dir, 'key.json'), cand, 'deepseek-3.2', stored, '--pack-rev', 'NEW'], { encoding: 'utf8' });
    assert.notEqual(out.status, 0, 'no sheet files here: the command still parses --pack-rev before reading');
    assert.doesNotMatch(out.stderr, /usage/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('lib.sh measured_of: the own line, else the highest of the kind and size, else of the kind; copy_run_clean drops records and raw', () => {
  const dir = mkScratch('panel-lib-');
  try {
    const m = path.join(dir, 'm.txt');
    fs.writeFileSync(m, '# x\nglm-5 judge-usd small 0.04 a\ndeepseek-3.2 judge-usd small 0.03 b\nglm-5 recheck large 111 c\n');
    const of = (a) => sh(`measured_of "${m}" ${a}`).stdout;
    assert.equal(of('glm-5 judge-usd small'), '0.04');
    assert.equal(of('minimax-m2.5 judge-usd small'), '0.04');
    assert.equal(of('minimax-m2.5 judge-usd large'), '0.04');
    assert.equal(of('minimax-m2.5 write small'), '0');
    const src = path.join(dir, 'src');
    fs.mkdirSync(path.join(src, 'judge', 'raw'), { recursive: true });
    fs.mkdirSync(path.join(src, 'judge', 'cache'), { recursive: true });
    for (const f of ['judgments.json', 'judgments-quality.json', 'summary.json', 'judge/raw/x.jsonl', 'judge/cache/c.json']) fs.writeFileSync(path.join(src, f), '{}');
    const dst = path.join(dir, 'out', 'r1');
    const r = sh(`copy_run_clean "${src}" "${dst}"`);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(fs.existsSync(path.join(dst, 'summary.json')) && fs.existsSync(path.join(dst, 'judge', 'cache', 'c.json')));
    assert.ok(!fs.existsSync(path.join(dst, 'judgments.json')) && !fs.existsSync(path.join(dst, 'judgments-quality.json')) && !fs.existsSync(path.join(dst, 'judge', 'raw')));
    assert.ok(!fs.existsSync(`${dst}.part`));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
