// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-444: a redo on a new pack revision (row 48b) met "model temporarily unavailable" from Ergo on 2 of 31 bundles and counted them failed.
// Cause: the failed record never replaced the old record of the earlier revision (mergeRecords kept it, as it holds no error), so the pool
// saw a missing judge with no error and could not tell an outage from a bad reply. Here a stub kiro-cli drives the real caller, the real
// pack pass and the real pool: one outage then a valid reply must score; an outage that never ends must fail only after the backoff tries.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { tmp, write, makeBench, makeRun } = require('./helpers.js');
const { mergeRecords } = require('../../judge/merge.js');
const { makeKiroCaller } = require('../../judge/model.js');
const { runPackJudging, FILE } = require('../../judge/packrun.js');
const { runBundlePool } = require('../../judge/bundle-pool.js');
const { loadPack } = require('../../judge/pack/index.js');
const { compileRedactions, DEFAULT_REDACTIONS } = require('../../judge/redact.js');

const pack = loadPack('quality');
const JUDGES = ['gpt-test', 'deepseek-test'];
const DESIGN = '# Hold service design\n\nThis document says how holds work and what a librarian can do with them.\n\n## Testing\n\nTwo returns at once: exactly one hold becomes reserved.\n';
const OUTAGE = "Internal error (code -32603): Encountered an error in the response stream: The model you've selected is temporarily unavailable. Please use '/model' to select a different model and try again. (request_id: 02bfb6b9-5c5d-488c-87fb-ab99f17d08ad)";

test('mergeRecords: a record that holds a result by the caller\'s own test is kept; one that does not (an older pack revision) is replaced by the failed one', () => {
  const rec = (o) => ({ judge: 'j', armId: 'a', taskId: 't', replicate: 1, judgeError: null, ...o });
  const old = rec({ packRevision: 'old', dimensions: { a: 1 } });
  const failed = rec({ judgeError: 'outage', dimensions: null, packRevision: 'new' });
  assert.deepEqual(mergeRecords([old], [failed]), [old], 'default: a record without an error is a result');
  assert.deepEqual(mergeRecords([old], [failed], (r) => r.packRevision === 'new'), [failed]);
  const fresh = rec({ packRevision: 'new', dimensions: { a: 2 } });
  assert.deepEqual(mergeRecords([fresh], [failed], (r) => r.packRevision === 'new'), [fresh]);
});

// A stand-in kiro-cli: the first call to take the marker answers with the stream's runError and exits 1, every other call replies in full.
// Each call logs its HOME and argv, so the test can see that none resumed an earlier session.
function stubBin(root, mode) {
  const bin = path.join(root, 'kiro-cli');
  fs.writeFileSync(bin, `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const prompt = fs.readFileSync(0, 'utf8');
fs.appendFileSync(${JSON.stringify(path.join(root, 'calls.jsonl'))}, JSON.stringify({ home: process.env.HOME, args: process.argv.slice(2) }) + '\\n');
const down = () => { process.stdout.write(JSON.stringify({ type: 'runError', data: { stage: 'prompt', message: ${JSON.stringify(OUTAGE)} } }) + '\\n'); process.exit(1); };
if (${JSON.stringify(mode)} === 'always') down();
if (${JSON.stringify(mode)} === 'once') { try { fs.writeFileSync(${JSON.stringify(path.join(root, 'down.marker'))}, '', { flag: 'wx' }); down(); } catch (e) { if (e.code !== 'EEXIST') throw e; } }
const ids = ((/exactly one entry for each criterion id: (.+)\\.$/m.exec(prompt) || [])[1] || '').split(', ');
const finalText = JSON.stringify({ criteria: ids.map((id) => ({ id, verdict: 'pass', evidence: 'Hold service design' })) });
process.stdout.write(JSON.stringify({ type: 'runFinished', data: { status: 'success', stopReason: 'end_turn', finalText } }) + '\\n');
`, { mode: 0o755 });
  return bin;
}

// A run folder scored once on an older pack revision, then judged again by the pool on the current one.
async function redo(mode) {
  const root = tmp();
  const kiro = mkScratch('stale-outage-');
  try {
    const bench = makeBench(path.join(root, 'bench'));
    const t1 = JSON.parse(fs.readFileSync(path.join(bench, 'tasks/t1.json'), 'utf8'));
    write(path.join(bench, 'tasks/d1.json'), JSON.stringify({ ...t1, id: 'd1', class: 'design', prompt: 'Write a design for the hold service.' }));
    const runDir = makeRun(path.join(root, 'run'), bench, [{ arm: 'vanilla', task: 'd1', files: { 'docs/design.md': DESIGN } }], { taskIds: ['t1', 'd1'] });
    const authDb = path.join(kiro, 'data.sqlite3');
    fs.writeFileSync(authDb, '');
    const common = {
      runDir, benchDir: bench, judges: JUDGES, concurrency: 2, budgetCredits: null, limits: { maxFileChars: 6000, maxBundleChars: 24000 },
      redactions: compileRedactions(DEFAULT_REDACTIONS), log: () => {}, pack, noCache: true,
    };
    const earlier = async ({ prompt }) => {
      const ids = (/exactly one entry for each criterion id: (.+)\.$/m.exec(prompt) ?? [])[1].split(', ');
      return { text: JSON.stringify({ criteria: ids.map((id) => ({ id, verdict: 'pass', evidence: 'Hold service design' })) }), credits: 0.1, latencyMs: 1 };
    };
    await runPackJudging({ ...common, caller: earlier });
    const file = path.join(runDir, FILE);
    const q = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...q, records: q.records.map((r) => ({ ...r, packRevision: 'old' })) }));

    const caller = makeKiroCaller({ authDb, timeoutMs: 20000, scratchRoot: kiro, kiroBin: stubBin(kiro, mode) });
    const unit = { id: 'run', dir: runDir, done: path.join(root, 'run.judged') };
    const waits = [];
    let t = Date.parse('2026-12-10T18:00:00Z');
    const result = await runBundlePool({
      units: [unit], parallel: 1, caps: { usd: 1, credits: 100 }, full: { usd: 0, credits: 0 }, judges: JUDGES, packRevision: pack.revision,
      spentOf: () => ({ usd: 0, credits: 0 }), ledgerOf: () => ({ usd: 0, credits: 0 }), backoffMs: [2, 5, 10], now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; },
      launch: async () => { await runPackJudging({ ...common, caller }); return { ok: true }; },
    });
    const calls = fs.readFileSync(path.join(kiro, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    return { result, waits, calls };
  } finally { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(kiro, { recursive: true, force: true }); }
}

test('one "temporarily unavailable" runError, then a valid reply: the bundle is judged after one backoff wait, not failed', async () => {
  const { result, waits, calls } = await redo('once');
  assert.deepEqual([result.done, result.failed, result.stopped], [1, [], null]);
  assert.deepEqual(waits, [2], 'one wait of the first backoff step');
  assert.equal(calls.length, 3, 'two judges, then only the one that failed is asked again');
});

test('an outage that never ends fails the bundle only after the 2, 5 and 10 min retries, each a fresh session', async () => {
  const { result, waits, calls } = await redo('always');
  assert.deepEqual(waits, [2, 5, 10]);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].service, true);
  assert.match(result.stopped, /^STOP: .* unavailable since/);
  assert.equal(calls.length, 2 + 2 * 3, 'both judges at first, then both again on each of the 3 retries');
  assert.equal(new Set(calls.map((c) => c.home)).size, calls.length, 'every call has its own HOME');
  assert.ok(calls.every((c) => !c.args.some((a) => /resume|continue/i.test(a))), 'no call resumes a session');
});
