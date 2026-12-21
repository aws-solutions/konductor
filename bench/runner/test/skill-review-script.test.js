// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/ops/workspace/run-skill-review.sh: stage 1 step A, the second-family check of a set of skill baselines (pilot:
// 10 deepseek-3.2 calls; michael9: 18 amazon-ergo calls). Free checks only: the dry run lists each set's skills and worst
// case and creates nothing, a paid run needs a cap, and a bad set or reviewer is refused.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const SCRIPT = path.join(__dirname, '..', '..', 'ops', 'workspace', 'run-skill-review.sh');
const run = (args, env = {}) => spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });

test('the script is valid bash', () => {
  assert.equal(spawnSync('bash', ['-n', SCRIPT]).status, 0);
});

test('a paid run without --cap-credits, or with a bad one, exits 64 before anything runs', () => {
  const work = path.join(mkScratch('skill-review-'), 'w');
  for (const args of [[], ['--cap-credits', '0'], ['--cap-credits', 'x'], ['--bogus']]) {
    const r = run(args, { KP_REVIEW_WORK: work });
    assert.equal(r.status, 64, args.join(' '));
  }
  assert.equal(fs.existsSync(work), false);
});

test('--dry-run lists 2 calls for each of the 5 pilot skills, worst case 30 credits each (150 in all), and writes nothing', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const work = path.join(d, 'w');
  const r = run(['--dry-run'], { KP_REVIEW_WORK: work });
  if (/no kiro-cli file|not the pinned kiro-cli/.test(r.stdout)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.split('\n').filter((l) => l.startsWith('review-only '));
  assert.equal(lines.length, 5);
  for (const l of lines) assert.match(l, /2 call\(s\) by deepseek-3\.2, worst 30 counted credits/);
  assert.match(r.stdout, /--cap-credits 150/);
  assert.equal(fs.existsSync(work), false);
});

test('--set michael9 --dry-run lists 2 amazon-ergo calls for each of the 9 re-freeze skills, 270 in all, and writes nothing', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const work = path.join(d, 'w');
  const r = run(['--set', 'michael9', '--dry-run'], { KP_REVIEW_WORK: work });
  if (/no kiro-cli file|not the pinned kiro-cli/.test(r.stdout)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.split('\n').filter((l) => l.startsWith('review-only '));
  assert.equal(lines.length, 9);
  for (const l of lines) assert.match(l, /2 call\(s\) by amazon-ergo, worst 30 counted credits/);
  assert.match(r.stdout, /--set michael9 --cap-credits 270/);
  assert.equal(fs.existsSync(work), false);
});

test('--set michael21 --dry-run lists 2 amazon-ergo calls for each of the 4 #485 skills that re-freeze for free, 120 in all, and writes nothing', (t) => {
  // D-428: the other 17 of the 21 have rule quotes gone from SKILL.md and need a paid rewrite before any review.
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const work = path.join(d, 'w');
  const r = run(['--set', 'michael21', '--dry-run'], { KP_REVIEW_WORK: work });
  if (/no kiro-cli file|not the pinned kiro-cli/.test(r.stdout)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.split('\n').filter((l) => l.startsWith('review-only '));
  assert.equal(lines.length, 4);
  for (const l of lines) assert.match(l, /2 call\(s\) by amazon-ergo, worst 30 counted credits/);
  assert.match(r.stdout, /--set michael21 --cap-credits 120/);
  assert.equal(fs.existsSync(work), false);
});

test('--skill picks one skill of the set, --redo needs it, and a dry run names the batches still to call', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const work = path.join(d, 'w');
  assert.equal(run(['--set', 'michael9', '--skill', 'bogus', '--dry-run'], { KP_REVIEW_WORK: work }).status, 64);
  assert.equal(run(['--set', 'michael9', '--redo', 'rules-b4', '--dry-run'], { KP_REVIEW_WORK: work }).status, 64);
  const r = run(['--set', 'michael9', '--skill', 'risk-management', '--redo', 'rules-b4', '--dry-run'], { KP_REVIEW_WORK: work });
  if (/no kiro-cli file|not the pinned kiro-cli/.test(r.stdout)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout.split('\n').filter((l) => l.startsWith('review-only ')).length, 1);
  assert.match(r.stdout, /--skill risk-management --redo rules-b4 --cap-credits 15/);
  assert.equal(fs.existsSync(work), false);
});

// --against REF: the skill text is read from a detached worktree of REF that the launcher makes and removes. BENCH_JS
// swaps in a stub that only records its arguments, so no model is called.
const REPO = path.join(__dirname, '..', '..', '..');
const git = (...a) => spawnSync('git', ['-C', REPO, ...a], { encoding: 'utf8' }).stdout.trim();
const stubBench = (d) => {
  const file = path.join(d, 'stub-bench.js');
  fs.writeFileSync(file, [
    "'use strict';", "const fs = require('node:fs');", "const a = process.argv.slice(2);",
    "const root = a[a.indexOf('--repo-root') + 1];",
    "const head = require('node:child_process').spawnSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();",
    "console.log(`STUB root=${root} head=${head} skills=${fs.existsSync(root + '/skills')} queries=${fs.existsSync(root + '/bench/skill-evals')} args=${a.join(' ')}`);",
    "if (process.env.STUB_FAIL) process.exit(3);", ''].join('\n'));
  return file;
};
const stubRuns = (r) => r.stdout.split('\n').filter((l) => l.startsWith('STUB '));

test('--against REF passes a worktree of REF as --repo-root, records its commit, and removes it after', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const sha = git('rev-parse', 'HEAD');
  const r = run(['--set', 'michael21', '--skill', 'status-reporting', '--dry-run', '--against', 'HEAD'], { KP_REVIEW_WORK: path.join(d, 'w'), BENCH_JS: stubBench(d), TMPDIR: d });
  if (/no kiro-cli file|not the pinned kiro-cli/.test(r.stdout)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const [call] = stubRuns(r);
  assert.match(call, new RegExp(`head=${sha} skills=true queries=true`));
  assert.ok(!call.includes(`root=${REPO} `), 'the running checkout is not the root');
  assert.match(r.stdout, new RegExp(`skills read from HEAD \\(${sha}\\)`));
  assert.match(r.stdout, /--against HEAD --cap-credits/);
  assert.equal(fs.existsSync(call.match(/root=(\S+)/)[1]), false);
  assert.ok(!git('worktree', 'list').includes(d), 'the worktree is unregistered');
});

test('--against a release ref that has no bench/ still gives the run bench/skill-evals, linked from this checkout', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const REL = '4decaaf03';
  if (spawnSync('git', ['-C', REPO, 'cat-file', '-e', `${REL}:skills`]).status !== 0) return t.skip('the release commit is not in this clone');
  if (spawnSync('git', ['-C', REPO, 'cat-file', '-e', `${REL}:bench`]).status === 0) return t.skip('the release ref carries its own bench/');
  const r = run(['--set', 'group-g', '--dry-run', '--against', REL], { KP_REVIEW_WORK: path.join(d, 'w'), BENCH_JS: stubBench(d), TMPDIR: d });
  if (/no kiro-cli file|not the pinned kiro-cli/.test(r.stdout)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const l of stubRuns(r)) assert.match(l, /head=4decaaf03\w+ skills=true queries=true/);
});

test('without --against the running checkout is the root, and a failing run still removes the worktree', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const env = { KP_REVIEW_WORK: path.join(d, 'w'), BENCH_JS: stubBench(d), TMPDIR: d };
  const plain = run(['--set', 'michael21', '--skill', 'status-reporting', '--dry-run'], env);
  if (/no kiro-cli file|not the pinned kiro-cli/.test(plain.stdout)) return t.skip('the pinned kiro-cli is not on this host');
  assert.ok(stubRuns(plain)[0].includes(`root=${REPO} `));
  assert.doesNotMatch(plain.stdout, /skills read from/);
  const bad = run(['--set', 'michael21', '--skill', 'status-reporting', '--dry-run', '--against', 'HEAD'], { ...env, STUB_FAIL: '1' });
  assert.equal(bad.status, 3);
  assert.equal(fs.readdirSync(d).filter((f) => f.startsWith('skill-review-against')).length, 0);
});

// 12-21 03:20 row 71b: a skill's unreadable a.fix reply ended the set with exit 3, and the row record's stop line was
// the "ledger:" echo, which named no skill. A failed skill is now named in a last STOP line with what its exit means.
test('a skill that fails names it in a STOP line, last, with its exit code and what the code means', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const r = run(['--set', 'michael21', '--skill', 'status-reporting', '--dry-run'], { KP_REVIEW_WORK: path.join(d, 'w'), BENCH_JS: stubBench(d), TMPDIR: d, STUB_FAIL: '1' });
  if (/no kiro-cli file|not the pinned kiro-cli/.test(r.stdout)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 3);
  const last = r.stdout.trim().split('\n').pop();
  assert.match(last, /^STOP \(skill-author\): failed: status-reporting \(exit 3\); exit 3 = a reply could not be read \(a rerun asks it again\)/);
});

test('--against with a ref git does not know exits 64 and leaves no worktree', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const r = run(['--set', 'michael21', '--dry-run', '--against', 'no-such-ref-xyz'], { KP_REVIEW_WORK: path.join(d, 'w'), BENCH_JS: stubBench(d), TMPDIR: d });
  if (/no kiro-cli file|not the pinned kiro-cli/.test(r.stdout)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 64);
  assert.match(r.stderr, /--against no-such-ref-xyz/);
  assert.equal(fs.readdirSync(d).filter((f) => f.startsWith('skill-review-against')).length, 0);
});

// Stage 1 groups of the owner run sheet (rows 45 to 47): group-g re-freezes 2 signed skills (review only, like michael9);
// d-rewrite and group-e have no source, so they run the full author path (rules, write, review, fix, recheck: 9 calls).
const skillsOf = (r) => stubRuns(r).map((l) => l.match(/--skill (\S+)/)[1]);
const dry = (d, args, env = {}) => run([...args, '--dry-run'], { KP_REVIEW_WORK: path.join(d, 'w'), BENCH_JS: stubBench(d), TMPDIR: d, ...env });
const pinnedMissing = (r) => /no kiro-cli file|not the pinned kiro-cli/.test(r.stdout);

test('--set group-g reviews the 2 re-freeze sources by amazon-ergo, cap 60', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const r = dry(d, ['--set', 'group-g']);
  if (pinnedMissing(r)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(skillsOf(r), ['adversarial-design-review', 'doc-accuracy-analyzer']);
  for (const l of stubRuns(r)) {
    assert.match(l, /--review-only/);
    assert.match(l, /--from-source \S+\/skill-sources\/refreeze\/[a-z-]+\.json/);
    assert.match(l, /--cap 60 /);
    assert.match(l, /--reviewer amazon-ergo/);
  }
  assert.match(r.stdout, /--set group-g --cap-credits 60/);
});

for (const [set, count] of [['d-rewrite', 23], ['group-e', 23]]) {
  test(`--set ${set} runs the full author path for ${count} skills that exist in skills/, cap 3105`, (t) => {
    const d = mkScratch('skill-review-');
    t.after(() => fs.rmSync(d, { recursive: true, force: true }));
    const r = dry(d, ['--set', set]);
    if (pinnedMissing(r)) return t.skip('the pinned kiro-cli is not on this host');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const names = skillsOf(r);
    assert.equal(names.length, count);
    assert.equal(new Set(names).size, count);
    for (const n of names) assert.ok(fs.existsSync(path.join(REPO, 'skills', n, 'SKILL.md')), n);
    for (const l of stubRuns(r)) {
      assert.doesNotMatch(l, /--review-only|--from-source|--reviewer/);
      assert.match(l, /--cap 3105 /);
    }
    assert.match(r.stdout, new RegExp(`--set ${set} --cap-credits 3105`));
    assert.equal(fs.existsSync(path.join(d, 'w')), false);
  });
}

test('--set d-rewrite --rewrite-gone reads each frozen baseline, names amazon-ergo as reviewer, and caps at 1035 (3 calls x 23)', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const r = dry(d, ['--set', 'd-rewrite', '--rewrite-gone']);
  if (pinnedMissing(r)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const calls = stubRuns(r);
  assert.equal(calls.length, 23);
  for (const l of calls) {
    const n = l.match(/--skill (\S+)/)[1];
    assert.ok(l.includes(`--rewrite-gone ${REPO}/bench/baselines/${n} `), l);
    assert.ok(fs.existsSync(path.join(REPO, 'bench', 'baselines', n, 'rules.json')), `${n} has a frozen baseline`);
    assert.match(l, /--reviewer amazon-ergo/);
    assert.match(l, /--cap 1035 /);
    assert.doesNotMatch(l, /--from-source|--review-only/);
  }
  assert.match(r.stdout, /--set d-rewrite --rewrite-gone --cap-credits 1035/);
});

test('--rewrite-gone is refused for any set but d-rewrite, and with --against it reads skills from the worktree', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  for (const set of ['group-e', 'group-g', 'pilot']) assert.equal(dry(d, ['--set', set, '--rewrite-gone']).status, 64, set);
  const r = dry(d, ['--set', 'd-rewrite', '--rewrite-gone', '--against', 'HEAD']);
  if (pinnedMissing(r)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const l of stubRuns(r)) {
    assert.ok(!l.includes(`root=${REPO} `));
    assert.ok(l.includes(`--rewrite-gone ${REPO}/bench/baselines/`), 'the frozen baselines still come from this checkout');
  }
});

test('no two stage 1 sets name the same skill', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const all = [];
  for (const set of ['michael9', 'michael21', 'group-g', 'd-rewrite', 'group-e']) {
    const r = dry(d, ['--set', set]);
    if (pinnedMissing(r)) return t.skip('the pinned kiro-cli is not on this host');
    all.push(...skillsOf(r));
  }
  assert.equal(new Set(all).size, all.length);
});

test('--against works with an author set: the author step gets the worktree as --repo-root', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const r = dry(d, ['--set', 'group-e', '--against', 'HEAD']);
  if (pinnedMissing(r)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const l of stubRuns(r)) assert.ok(!l.includes(`root=${REPO} `));
  assert.match(r.stdout, /--set group-e --against HEAD --cap-credits 3105/);
});

test('--redo-batch SKILL:BATCH passes --redo-batch BATCH to that skill only, on an author set; a bad value exits 64 (12-15: row 46b)', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const r = dry(d, ['--set', 'group-e', '--redo-batch', 'progress-tracking:b', '--redo-batch', 'sdlc-navigator:a']);
  if (pinnedMissing(r)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const runs = stubRuns(r);
  const of = (s) => runs.find((l) => l.includes(`--skill ${s} `));
  assert.match(of('progress-tracking'), /--redo-batch b(\s|$)/);
  assert.match(of('sdlc-navigator'), /--redo-batch a(\s|$)/);
  assert.equal(runs.filter((l) => l.includes('--redo-batch')).length, 2, 'no other skill gets it');
  assert.match(r.stdout, /--set group-e --redo-batch progress-tracking:b --redo-batch sdlc-navigator:a --cap-credits 3105/);
  for (const bad of ['progress-tracking', 'progress-tracking:c', 'not-in-set:a']) {
    assert.equal(dry(d, ['--set', 'group-e', '--redo-batch', bad]).status, 64, bad);
  }
  assert.equal(dry(d, ['--set', 'michael9', '--redo-batch', 'status-reporting:a']).status, 64, 'a review set has no author batches');
});

test('an unknown set, or a reviewer of the writers\' family, makes no call', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const work = path.join(d, 'w');
  assert.equal(run(['--set', 'bogus', '--dry-run'], { KP_REVIEW_WORK: work }).status, 64);
  const r = run(['--set', 'michael9', '--reviewer', 'claude-sonnet-5.5', '--dry-run'], { KP_REVIEW_WORK: work });
  if (/no kiro-cli file|not the pinned kiro-cli/.test(r.stdout)) return t.skip('the pinned kiro-cli is not on this host');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not a calibrated reviewer/);
  assert.equal(fs.existsSync(work), false);
});

// D-475, row 71: the frozen baselines whose tasks a Claude model wrote (each task file's `model`), in the priority order
// stale and signed, stale, signed, the rest (stale: baselines-stale-allow.json; signed: cap/baseline-signoffs.json).
function claudeWrittenParts() {
  const dir = path.join(REPO, 'bench', 'baselines');
  const stale = new Set(JSON.parse(fs.readFileSync(path.join(__dirname, 'baselines-stale-allow.json'), 'utf8')).skills);
  const signed = JSON.parse(fs.readFileSync(path.join(REPO, 'bench', 'cap', 'baseline-signoffs.json'), 'utf8')).signoffs;
  // A baseline whose skill no longer ships (no skills/<s>/SKILL.md, 12-18: dynamodb-validation) has nothing to re-author.
  const claude = fs.readdirSync(dir).sort().filter((s) => fs.statSync(path.join(dir, s)).isDirectory()
    && fs.existsSync(path.join(REPO, 'skills', s, 'SKILL.md'))
    && fs.readdirSync(path.join(dir, s)).some((f) => /^tasks-.*\.json$/.test(f) && !f.endsWith('.buckets.json')
      && /claude|anthropic/i.test(JSON.parse(fs.readFileSync(path.join(dir, s, f), 'utf8')).model)));
  const part = (s) => (stale.has(s) ? (signed[s] ? 0 : 1) : signed[s] ? 2 : 3);
  return [0, 1, 2, 3].map((p) => claude.filter((s) => part(s) === p));
}

test('d475 leaves out a Claude-written baseline whose skill no longer ships (dynamodb-validation)', () => {
  assert.ok(fs.existsSync(path.join(REPO, 'bench', 'baselines', 'dynamodb-validation')));
  assert.ok(!fs.existsSync(path.join(REPO, 'skills', 'dynamodb-validation', 'SKILL.md')));
  const listed = spawnSync(process.execPath, [path.join(REPO, 'bench', 'cap', 'd475.js')], { encoding: 'utf8' }).stdout.trim().split('\n');
  assert.ok(!listed.includes('dynamodb-validation'));
  assert.deepEqual(listed.slice(1), claudeWrittenParts().flat());
});

test('--set d475 --vote authors the 55 Claude-written baselines in priority order with the vote, cap 2750 (row 71)', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const r = dry(d, ['--set', 'd475', '--vote']);
  if (pinnedMissing(r)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const parts = claudeWrittenParts();
  assert.deepEqual(parts.map((p) => p.length), [5, 43, 7, 0]);
  assert.deepEqual(skillsOf(r), parts.flat());
  for (const l of stubRuns(r)) {
    assert.match(l, / --vote /);
    assert.match(l, /--cap 2750 /);
    assert.doesNotMatch(l, /--review-only|--from-source|--rewrite-gone|--reviewer/);
  }
  assert.match(r.stdout, /--set d475 --vote --cap-credits 2750/);
  assert.match(r.stdout, /up to 3190 calls|3190 calls/, 'the dry run names the worst case, 58 calls a skill');
  assert.equal(fs.existsSync(path.join(d, 'w')), false);
});

// The parts share one ledger (the d475 work folder), whose total each call's reserve is checked against, so a part's cap
// is its share plus the shares of the parts before it: 250, +2100, +350, +50 (12-18, row 71).
test('--set d475-1 to d475-4 run one part each, capped at its share plus the earlier parts\' shares', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const parts = claudeWrittenParts();
  for (const [i, cap] of [[1, 250], [2, 2350], [3, 2700], [4, 2750]]) {
    const r = dry(d, ['--set', `d475-${i}`, '--vote']);
    if (pinnedMissing(r)) return t.skip('the pinned kiro-cli is not on this host');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(skillsOf(r), parts[i - 1], `part ${i}`);
    for (const l of stubRuns(r)) assert.match(l, new RegExp(`--cap ${cap} `));
  }
});

test('--vote is for author sets only, not with --rewrite-gone, and one skill of a voted set is capped at 870 (58 calls)', (t) => {
  const d = mkScratch('skill-review-');
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  for (const args of [['--set', 'pilot', '--vote'], ['--set', 'michael9', '--vote'], ['--set', 'd-rewrite', '--rewrite-gone', '--vote']]) {
    const r = dry(d, args);
    assert.equal(r.status, 64, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /--vote/);
  }
  const one = dry(d, ['--set', 'd475', '--vote', '--skill', 'verification']);
  if (pinnedMissing(one)) return t.skip('the pinned kiro-cli is not on this host');
  assert.equal(one.status, 0, one.stdout + one.stderr);
  assert.deepEqual(skillsOf(one), ['verification']);
  assert.match(stubRuns(one)[0], /--cap 870 /);
  const novote = dry(d, ['--set', 'group-e', '--skill', 'app-discovery']);
  if (!pinnedMissing(novote)) assert.doesNotMatch(stubRuns(novote)[0], / --vote /, 'no --vote unless asked');
});
