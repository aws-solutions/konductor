// SPDX-License-Identifier: Apache-2.0
// The kiro judge call of one seat (scripts/bench/lib/kiro-judge-call.js): which calls go through the pinned kiro-cli,
// and that each call is a fresh session. Moved out of judge-job.js (D-443 part 5); the behaviour is unchanged.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const kiroJudge = require('../../../scripts/bench/lib/kiro-judge');
const { judgeCallFor, pinnedKiroCaller } = require('../../../scripts/bench/lib/kiro-judge-call');
const helpers = require('./helpers');

test('judgeCallFor routes a kiro seat to the kiro judge with the layout credit ledger and cap; other seats keep the default call', () => {
  const layout = { outDir: '/tmp/out' };
  const config = { judge_backend_by_seat: { ergo: 'kiro' }, kiro_cap_credits: 675 };
  const fallback = async () => 'opencode';
  assert.equal(judgeCallFor({ seat: 'openai', config, layout, judgeCall: fallback }), fallback);
  const routed = judgeCallFor({ seat: 'ergo', config, layout, judgeCall: fallback, kiroCaller: async () => ({ text: 't', credits: 1 }) });
  assert.notEqual(routed, fallback);
  assert.equal(routed.backend, 'kiro');
  assert.equal(routed.ledgerFile, path.join('/tmp/out', 'kiro-ledger.jsonl'));
  assert.equal(routed.capCredits, 675);
});

test('the kiro judge is a fresh session per call: each call of the real caller gets its own HOME and no resume flag', () =>
  helpers.withTmpAsync(async (dir) => {
    const seen = path.join(dir, 'seen.jsonl');
    const bin = path.join(dir, 'kiro-cli');
    // The stub records the HOME and the arguments it was started with, and ends the turn with a reply.
    helpers.write(bin, `#!/usr/bin/env node
const fs = require('fs');
fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ home: process.env.HOME, args: process.argv.slice(2) }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'runFinished', data: { status: 'success', finalText: 'ok' } }) + '\\n');
`);
    fs.chmodSync(bin, 0o755);
    const authDb = path.join(dir, 'data.sqlite3');
    helpers.write(authDb, '');
    const call = pinnedKiroCaller(20000, { kiroBin: bin, authDb, scratchRoot: dir });
    assert.equal((await call({ model: 'm', prompt: 'same prompt' })).text, 'ok');
    assert.equal((await call({ model: 'm', prompt: 'same prompt' })).text, 'ok');
    const calls = fs.readFileSync(seen, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(calls.length, 2, 'the same prompt twice is two live runs, none served from a store');
    assert.notEqual(calls[0].home, calls[1].home);
    for (const c of calls) assert.ok(!c.args.some((a) => /resume|continue/.test(a)), `no resume flag: ${c.args.join(' ')}`);
    assert.equal(kiroJudge.FRESH_SESSION, true);
  }));
