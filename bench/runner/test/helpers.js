// SPDX-License-Identifier: Apache-2.0
'use strict';

// Builds a tiny bench dir and run dir on disk for judge and report tests.

const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');

const RUBRIC = [
  { id: 'c1', criterion: 'Does the first thing.', weight: 1 },
  { id: 'c2', criterion: 'Does the second thing.', weight: 3 },
];

function tmp() {
  return mkScratch('benchtest-');
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/**
 * A scratch git repo whose skills/ is this checkout's skills/ at `ref`, so a test reads a pinned skill tree and a merge of
 * main into the bench branch does not change what it checks (12-16: verification/SKILL.md moved under a frozen draft).
 * @param {string} ref a commit of this checkout (CI checks out full history)
 * @returns {string} the repo root; the caller removes it
 */
function skillsRepoAt(ref) {
  const repo = path.resolve(__dirname, '..', '..', '..');
  const { treeAt } = require('../../cap/against.js');
  const { skillsDir } = treeAt(repo, ref);
  const root = path.dirname(skillsDir);
  const { spawnSync } = require('node:child_process');
  const env = { ...process.env, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@localhost', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@localhost' };
  for (const args of [['init', '-q'], ['add', 'skills'], ['commit', '-q', '-m', `skills at ${ref}`]]) {
    const r = spawnSync('git', ['-C', root, ...args], { env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args[0]} in the pinned skills repo failed: ${r.stderr}`);
  }
  return root;
}

function makeBench(root, { cls = 'simple', taskId = 't1' } = {}) {
  write(path.join(root, 'fixtures/fx/a.txt'), 'alpha\n');
  write(path.join(root, 'fixtures/fx/b.txt'), 'bravo\n');
  write(path.join(root, 'fixtures/fx/.bench-answer-key.md'), 'KEY: the seeded defect is in a.txt\n');
  const task = {
    id: taskId, class: cls, target: null, prompt: 'Fix the thing.', fixture: 'fx', timeoutSec: 60,
    checks: [{ type: 'file_exists', path: 'a.txt' }], rubric: RUBRIC, tiers: ['lite'],
  };
  write(path.join(root, `tasks/${taskId}.json`), JSON.stringify(task));
  return root;
}

function mkResult(o = {}) {
  return {
    armId: 'vanilla', armLabel: 'vanilla', ref: null, commitSha: null, harness: 'none',
    model: 'claude-sonnet-5.5', effort: 'high', taskId: 't1', replicate: 1, status: 'success',
    exitCode: 0, runFinishedStatus: 'success', wallClockMs: 1000, turnDurationMs: 900, credits: 1,
    modelCalls: { meteringEntries: 2, totalRequestCount: 2 }, toolCalls: 3, subagentCalls: 0,
    contextUsagePercentage: 1, transcriptBytes: 100, estTokens: { value: 100, isEstimate: true },
    checks: [{ type: 'file_exists', path: 'a.txt', passed: true }],
    kiroCliVersion: 'kiro-cli 2.35.1', modelListSnapshotPath: null, isolation: 'unshare', comparable: true, ...o,
  };
}

// specs: [{arm, task, rep, finalText, files, ...resultOverrides}]
function makeRun(runDir, benchDir, specs, config = {}) {
  for (const s of specs) {
    const { arm, task = 't1', rep = 1, finalText = 'done', files = {}, segments = null, ...over } = s;
    const dir = path.join(runDir, arm, task, String(rep));
    write(path.join(dir, 'result.json'), JSON.stringify(mkResult({ armId: arm, armLabel: arm, taskId: task, replicate: rep, ...over })));
    // `segments`: the agent's messages in order, each followed by a tool call, as the kiro-cli stream has them (the last one has none).
    const upd = (u) => ({ type: 'sessionUpdate', data: { sessionId: 's1', update: u } });
    const chunks = (segments ?? []).flatMap((t, i) => [
      ...[t.slice(0, Math.ceil(t.length / 2)), t.slice(Math.ceil(t.length / 2))].map((x) => upd({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: x } })),
      ...(i < segments.length - 1 ? [upd({ sessionUpdate: 'tool_call', toolCallId: `t${i}` }), upd({ sessionUpdate: 'tool_call_update', toolCallId: `t${i}`, status: 'completed' })] : []),
    ]);
    const events = [
      { type: 'sessionUpdate', data: { update: { sessionUpdate: 'tool_call', toolCallId: 'x', _meta: { kiro: { toolName: 'subagent' } } } } },
      ...chunks,
      { type: 'runFinished', data: { status: 'success', finalText: segments ? segments.join('\n') : finalText } },
    ];
    write(path.join(dir, 'stream.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    for (const f of ['a.txt', 'b.txt']) write(path.join(dir, 'workspace', f), fs.readFileSync(path.join(benchDir, 'fixtures/fx', f), 'utf8'));
    for (const [f, text] of Object.entries(files)) {
      if (text === null) fs.rmSync(path.join(dir, 'workspace', f), { force: true });
      else write(path.join(dir, 'workspace', f), text);
    }
  }
  write(path.join(runDir, 'run-config.json'), JSON.stringify({
    suite: 'lite', model: 'claude-sonnet-5.5', effort: 'high', taskIds: ['t1'], ...config,
  }));
  return runDir;
}

// Fake agents finish in milliseconds; BENCH_TEST_MODE keeps the under-one-second infra check from rejecting those runs.
const testModeEnv = (env) => ({ ...env, BENCH_TEST_MODE: '1' });

/**
 * Polls `fn` every 50 ms until it returns a truthy value, which it resolves to; throws after `ms` (default 30 s, sized for
 * a loaded host, DEBT D-96). Use it instead of a fixed sleep before an assertion: the wait ends as soon as the event happens.
 */
async function waitFor(fn, ms = 30000, what = 'the condition') {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() >= end) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * The first symlink under `dirs` of `root` whose target is missing on this machine, or null. A pack hash reads the bytes
 * behind each link, so a link into a host path (the e2e CDK node_modules) gives another hash where that path is absent.
 * @param {string} root  the pack folder
 * @param {string[]} dirs  the folders under it to look in
 */
function danglingLink(root, dirs) {
  const visit = (abs) => {
    const st = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (!st) return null;
    if (st.isSymbolicLink()) return fs.existsSync(abs) ? null : abs;
    if (!st.isDirectory()) return null;
    for (const n of fs.readdirSync(abs)) { const hit = visit(path.join(abs, n)); if (hit) return hit; }
    return null;
  };
  for (const d of dirs) { const hit = visit(path.join(root, d)); if (hit) return path.relative(root, hit); }
  return null;
}

let groupKillWorks;
/**
 * Whether `timeout -s KILL` ends a command and the process it left behind within a few seconds on this machine. The
 * hang tests rely on it; where it does not hold (seen on a GitHub runner) they skip with this as the reason.
 * Costs about one second, once.
 */
function timeoutEndsTheGroup() {
  if (groupKillWorks === undefined) {
    const t0 = Date.now();
    require('node:child_process').spawnSync('timeout', ['-s', 'KILL', '1', 'sh', '-c', 'sleep 8 & sleep 8'], { stdio: 'pipe', timeout: 6000 });
    groupKillWorks = Date.now() - t0 < 4000;
  }
  return groupKillWorks;
}
const NO_GROUP_KILL = 'timeout -s KILL does not end a command and its child promptly on this machine';

module.exports = { RUBRIC, tmp, write, skillsRepoAt, makeBench, makeRun, mkResult, testModeEnv, waitFor, danglingLink, timeoutEndsTheGroup, NO_GROUP_KILL };

function addTask(bench, id, cls) {
  const t = JSON.parse(fs.readFileSync(path.join(bench, 'tasks/t1.json'), 'utf8'));
  write(path.join(bench, `tasks/${id}.json`), JSON.stringify({ ...t, id, class: cls }));
}

/**
 * A hand-written rubric record with both quote views set equal to what it already says, so the report reads it the same under
 * either rule. Without this a record counts as one from before the dual view, and its lenient view is matched again against
 * the run's output, which the made-up quotes of a fixture do not appear in.
 */
function withViews(rec) {
  const criteria = (rec.criteria || []).map((c) => {
    const found = c.evidenceFound !== false;
    return { ...c, verdictStrict: c.verdict, verdictLenient: c.verdict, quoteFound: { strict: found, lenient: found } };
  });
  return { ...rec, criteria, scoreStrict: rec.score ?? null, scoreLenient: rec.score ?? null };
}

// recs: [{judge, arm, task, rep, score, criteria?: {c1:'pass',...}, error?}]
function writeJudgments(runDir, { judges, rubric = [], pairwise = [] }) {
  const R = rubric.map((r) => withViews({
    kind: 'rubric', judge: r.judge, armId: r.arm, taskId: r.task || 't1', replicate: r.rep || 1,
    score: r.score ?? null, criteria: Object.entries(r.criteria || {}).map(([id, verdict]) => ({ id, verdict, evidence: 'e', evidenceFound: true })),
    judgeError: r.error ?? null, parseFailures: 0, calls: [{ credits: 0.1, latencyMs: 100, cached: false, ok: true }], redactionsFired: {},
  }));
  const P = pairwise.map((p) => ({
    kind: 'pairwise', judge: p.judge, armId: p.arm, baselineId: 'vanilla', taskId: p.task || 't1', replicate: p.rep || 1,
    verdict: p.verdict, positionInconsistent: Boolean(p.pi), orderings: [p.verdict, p.verdict], judgeError: p.error ?? null,
    parseFailures: 0, calls: [{ credits: 0.2, latencyMs: 200, cached: false, ok: true }], redactionsFired: {},
  }));
  write(path.join(runDir, 'judgments.json'), JSON.stringify({ schemaVersion: 1, baseline: 'vanilla', judges, modes: ['rubric', 'pairwise'], rubric: R, pairwise: P }));
}

module.exports.addTask = addTask;
module.exports.writeJudgments = writeJudgments;
module.exports.withViews = withViews;
