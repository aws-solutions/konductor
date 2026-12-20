// SPDX-License-Identifier: Apache-2.0
'use strict';

// A mistyped or unknown flag must never start work. --help and -h print usage and exit 0 for every command.
// Every spawn gets a scratch HOME; a fake kiro-cli on PATH records any launch in a marker file.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmp, write, makeBench, makeRun } = require('./helpers.js');
const { parseArgs, DISPATCH: RUNNER_DISPATCH } = require('../bench.js');
// The top entry merges the runner's table with the report-side commands (D-342); together they run every command.
const { DISPATCH, REPORT_DISPATCH } = require('../../bench.js');
const { FLAGS, BOOLEAN_FLAGS, checkArgs, COMMANDS } = require('../lib/cli-flags.js');

const BENCH_JS = path.join(__dirname, '..', 'bench.js');
const COMMAND_NAMES = ['run', 'pack', 'plugins', 'judge', 'report', 'report-2x2', 'compare', 'contrast', 'pr-plan', 'recheck', 'backfill', 'skills', 'calibrate', 'list-arms', 'cap', 'explain', 'trace', 'refs-report', 'probe-report', 'spec-probe-check', 'spec-probe-sign', 'measures-report', 'canary-report', 'plant-report', 'plant-trace', 'sim', 'plant-policy-test', 'plant-host-check', 'rows', 'run-row', 'gc', 'archive', 'scenarios', 'quickstart', 'init-agent', 'tasks', 'runs', 'run-queue', 'regrade'];
const SCENARIO_SUBS = ['lint', 'coverage', 'prereg'];
const CAP_SUBS = ['list', 'audit', 'variant', 'plan', 'prune-report', 'scenarios', 'controls', 'skill-plan', 'skill-study', 'decide'];

function sandbox() {
  const root = tmp();
  const bin = path.join(root, 'bin');
  const marker = path.join(root, 'launched');
  write(path.join(bin, 'kiro-cli'), `#!/bin/sh\ntouch "${marker}"\nexit 1\n`);
  fs.chmodSync(path.join(bin, 'kiro-cli'), 0o755);
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const tmpdir = path.join(root, 'tmp');
  fs.mkdirSync(tmpdir);
  const env = { PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: home, TMPDIR: tmpdir };
  const cli = (args) => spawnSync(process.execPath, [BENCH_JS, ...args], { env, encoding: 'utf8', cwd: root });
  return { root, marker, home, tmpdir, cli };
}

const untouched = (s) => assert.deepEqual([fs.existsSync(s.marker), fs.readdirSync(s.home), fs.readdirSync(s.tmpdir)], [false, [], []]);

test('the command table covers exactly the documented commands', () => {
  assert.deepEqual([...COMMANDS].sort(), [...COMMAND_NAMES].sort());
});

test('the dispatch table runs exactly the commands the flag table accepts, so no accepted command falls through to usage (B-016)', () => {
  assert.deepEqual(Object.keys(DISPATCH).sort(), [...COMMANDS].sort());
  for (const [name, run] of Object.entries(DISPATCH)) assert.equal(typeof run, 'function', name);
  assert.deepEqual(Object.keys(RUNNER_DISPATCH).filter((n) => Object.hasOwn(REPORT_DISPATCH, n)), [], 'a command is wired in both entries');
});

test('every report-side command is wired in the top entry, and the import baseline has no runner/bench.js -> report/ line (D-342)', () => {
  const report = ['refs-report', 'probe-report', 'spec-probe-check', 'spec-probe-sign', 'measures-report', 'canary-report', 'plant-report', 'plant-trace', 'sim'];
  assert.deepEqual(Object.keys(REPORT_DISPATCH).sort(), [...report].sort());
  const { imports } = JSON.parse(fs.readFileSync(path.join(__dirname, 'import-layers-baseline.json'), 'utf8'));
  assert.deepEqual(imports.filter((l) => l.startsWith('runner/bench.js -> report/')), []);
});

test('runner/bench.js points a report-side command to the top entry and exits 2 without running it (D-342)', () => {
  const s = sandbox();
  for (const cmd of Object.keys(REPORT_DISPATCH)) {
    const r = s.cli([cmd]);
    assert.equal(r.status, 2, cmd);
    assert.match(r.stderr, new RegExp(`node bench/bench\\.js ${cmd}`), cmd);
  }
  untouched(s);
});

test('cap and scenarios each run exactly the subcommands the flag table accepts, from one name-to-function table (B-016)', () => {
  const { SUBCOMMANDS } = require('../lib/cli-flags.js');
  for (const [cmd, file] of [['cap', '../../cap/cli.js'], ['scenarios', '../../authoring/cli.js']]) {
    const { SUB_DISPATCH } = require(file);
    assert.deepEqual(Object.keys(SUB_DISPATCH).sort(), [...SUBCOMMANDS[cmd]].sort(), cmd);
    for (const [name, run] of Object.entries(SUB_DISPATCH)) assert.equal(typeof run, 'function', `${cmd} ${name}`);
  }
});

test('every command and every cap and scenarios subcommand has a usage line and a reference.md entry (B-016)', () => {
  const { USAGE } = require('../bench.js');
  const reference = fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'reference.md'), 'utf8');
  const names = [...Object.keys(DISPATCH)];
  for (const [cmd, file] of [['cap', '../../cap/cli.js'], ['scenarios', '../../authoring/cli.js']]) {
    for (const sub of Object.keys(require(file).SUB_DISPATCH)) names.push(`${cmd} ${sub}`);
  }
  for (const name of names) {
    const entry = Object.hasOwn(REPORT_DISPATCH, name) ? 'bench/bench.js' : 'bench/runner/bench.js';
    assert.ok(USAGE.includes(`node ${entry} ${name}`), `usage has no line for "${name}" on ${entry}`);
    assert.ok(reference.includes(name), `reference.md does not name "${name}"`);
  }
});

test('--help and -h print usage on stdout and exit 0 without doing anything, for every command and with other flags', () => {
  const s = sandbox();
  try {
    for (const cmd of COMMAND_NAMES) {
      for (const h of ['--help', '-h']) {
        for (const extra of [[], ['--suite', 'lite', '--arms', 'vanilla', '--out', path.join(s.root, 'out')]]) {
          const r = s.cli([cmd, h, ...extra]);
          assert.equal(r.status, 0, `${cmd} ${h}: ${r.stderr}`);
          assert.match(r.stdout, /^Usage:/, `${cmd} ${h}`);
          assert.equal(r.stderr, '', `${cmd} ${h}`);
        }
      }
      // A flag that takes no value must not swallow -h.
      const swallow = s.cli([cmd, '--prepare-only', '-h']);
      assert.equal(swallow.status, 0, `${cmd}: ${swallow.stderr}`);
    }
    for (const top of [['--help'], ['-h'], ['help']]) {
      const r = s.cli(top);
      assert.equal(r.status, 0, top.join(' '));
      assert.match(r.stdout, /^Usage:/);
    }
    untouched(s);
    assert.equal(fs.existsSync(path.join(s.root, 'out')), false);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test('no command prints usage and exits 0; an unknown command exits 2', () => {
  const s = sandbox();
  try {
    assert.equal(s.cli([]).status, 0);
    const r = s.cli(['frobnicate']);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /Usage:/);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test('an unknown flag exits 2 and lists the known flags of that command, for every command', () => {
  const s = sandbox();
  try {
    const calls = [...COMMAND_NAMES.filter((c) => !['calibrate', 'cap', 'scenarios', 'pack', 'tasks', 'runs'].includes(c)).map((c) => [c]), ['calibrate', 'export'], ['calibrate', 'score'], ['pack', 'check'], ['pack', 'write'], ['tasks', 'export'], ['tasks', 'import'], ['runs', 'index'], ...CAP_SUBS.map((c) => ['cap', c]), ...SCENARIO_SUBS.map((c) => ['scenarios', c])];
    for (const call of calls) {
      const r = s.cli([...call, '--bogus-flag']);
      const label = call.join(' ');
      assert.equal(r.status, 2, `${label}: ${r.stderr}`);
      assert.match(r.stderr, /unknown flag --bogus-flag/, label);
      const known = FLAGS[call.join(' ')];
      assert.ok(known && known.length, label);
      for (const f of known) assert.ok(r.stderr.includes(`--${f}`), `${label} lists --${f}`);
      assert.equal(r.stdout, '', label);
    }
    untouched(s);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test('run: a typo next to otherwise valid flags launches nothing and creates no output directory', () => {
  const s = sandbox();
  try {
    const out = path.join(s.root, 'out');
    const base = ['run', '--budget-credits', '1000', '--suite', 'lite', '--arms', 'vanilla', '--replicates', '1', '--out', out];
    for (const typo of [['--arm', 'vanilla'], ['--replicate', '1'], ['--budget-credit', '3'], ['--parallell', '1'], ['--arms=vanilla'], ['--prepare_only'], ['-arms', 'vanilla'], ['-s', 'lite']]) {
      const r = s.cli([...base, ...typo]);
      assert.equal(r.status, 2, `${typo.join(' ')}: ${r.stderr}`);
      assert.match(r.stderr, /unknown flag/, typo.join(' '));
    }
    const stray = s.cli([...base, 'vanilla']);
    assert.equal(stray.status, 2);
    assert.match(stray.stderr, /unexpected argument "vanilla"/);
    untouched(s);
    assert.equal(fs.existsSync(out), false);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test('a close misspelling gets a suggestion, and --flag=value gets a hint about the space', () => {
  const s = sandbox();
  try {
    const near = s.cli(['run', '--suite', 'lite', '--replicate', '1']);
    assert.match(near.stderr, /did you mean --replicates\?/);
    const eq = s.cli(['run', '--suite=lite']);
    assert.match(eq.stderr, /unknown flag --suite=lite/);
    assert.match(eq.stderr, /--suite lite/);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test('report, contrast, recheck, skills, compare and judge refuse an unknown flag before writing or calling anything', () => {
  const s = sandbox();
  try {
    const bench = makeBench(path.join(s.root, 'bench'));
    const run = makeRun(path.join(s.root, 'r1'), bench, ['vanilla', 'k'].map((arm) => ({ arm })));
    const run2 = makeRun(path.join(s.root, 'r2'), bench, ['vanilla', 'k'].map((arm) => ({ arm })));
    const before = fs.readdirSync(run).sort();
    const judgeCmd = `touch ${s.marker}`;
    const cases = [
      ['report', '--run', run, '--bench-dir', bench, '--baselin', 'k'],
      ['contrast', '--run', run, '--bench-dir', bench, '--bse', 'vanilla'],
      ['recheck', '--run', run, '--bench-dir', bench, '--dryrun'],
      ['skills', '--run', run, '--bench-dir', bench, '--jsno'],
      ['compare', '--base', run, '--head', run2, '--bench-dir', bench, '--minrel', '0.1'],
      ['judge', '--run', run, '--bench-dir', bench, '--judge-cmd', judgeCmd, '--judges', 'gpt-test', '--allow-small-panel', '--concurency', '2'],
      ['calibrate', 'export', '--run', run, '--bench-dir', bench, '--nn', '3'],
      ['pr-plan', '--ref', 'x=main', '--suit', 'lite'],
    ];
    for (const c of cases) {
      const r = s.cli(c);
      assert.equal(r.status, 2, `${c[0]}: ${r.stderr}`);
      assert.match(r.stderr, /unknown flag/, c[0]);
    }
    assert.deepEqual(fs.readdirSync(run).sort(), before, 'no file was written into the run directory');
    assert.equal(fs.existsSync(s.marker), false);
    assert.equal(fs.existsSync(path.join(run, 'calibration')), false);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test('calibrate takes exactly one subcommand; the flags of the other subcommand are unknown', () => {
  const s = sandbox();
  try {
    const wrong = s.cli(['calibrate', 'score', '--run', 'x']);
    assert.equal(wrong.status, 2);
    assert.match(wrong.stderr, /unknown flag --run/);
    const wrong2 = s.cli(['calibrate', 'export', '--labels', 'x']);
    assert.equal(wrong2.status, 2);
    const none = s.cli(['calibrate']);
    assert.notEqual(none.status, 0);
    assert.match(none.stderr, /export, export-reference or score/);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test('every flag in the usage text is accepted, and every accepted flag is in the usage text', () => {
  const usage = spawnSync(process.execPath, [BENCH_JS, '--help'], { env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, HOME: tmp() }, encoding: 'utf8' }).stdout;
  const entry = String.raw`node bench/(?:runner/)?bench\.js `; // the runner entry or the top entry (D-342)
  const blocks = usage.split(new RegExp(String.raw`\n(?=  ${entry})`)).filter((b) => new RegExp(`^  ${entry}`).test(b));
  const documented = {};
  // Built from the subcommand table, longest name first so `review-import` is tried before `review`.
  const { SUBCOMMANDS } = require('../lib/cli-flags.js');
  const subs = Object.entries(SUBCOMMANDS).map(([cmd, names]) => `${cmd} (?:${[...names].sort((a, b) => b.length - a.length).join('|')})`);
  const head = new RegExp(`^ {2}${entry}(${subs.join('|')}|[a-z0-9-]+)`);
  for (const b of blocks) {
    const m = b.match(head);
    const key = m[1];
    const flags = new Set([...b.matchAll(/--([a-z][a-z0-9-]*)/g)].map((x) => x[1]).filter((f) => f !== 'help'));
    documented[key] = new Set([...(documented[key] || []), ...flags]);
  }
  for (const [key, flags] of Object.entries(documented)) {
    const known = new Set(FLAGS[key]);
    assert.ok(FLAGS[key], `no flag table for "${key}"`);
    assert.deepEqual([...flags].filter((f) => !known.has(f)), [], `${key}: documented but rejected`);
    assert.deepEqual([...known].filter((f) => !flags.has(f)), [], `${key}: accepted but not documented`);
  }
  for (const key of Object.keys(FLAGS)) assert.ok(documented[key], `${key} is not in the usage text`);
});

test('checkArgs accepts each command with all of its flags, valued or boolean', () => {
  for (const [key, flags] of Object.entries(FLAGS)) {
    const [cmd, sub] = key.split(' ');
    const argv = [...(sub ? [sub] : [])];
    for (const f of flags) argv.push(`--${f}`, ...(BOOLEAN_FLAGS.has(f) ? [] : ['v']));
    assert.equal(checkArgs(cmd, parseArgs(argv)), null, key);
  }
});

test('parseArgs: booleans never take a value, -h is a help flag, and --help wins over its neighbours', () => {
  assert.deepEqual(parseArgs(['--prepare-only', 'x']), { _: ['x'], 'prepare-only': true });
  assert.equal(parseArgs(['-h']).help, true);
  assert.equal(parseArgs(['--cargo-online', '-h']).help, true);
  assert.equal(parseArgs(['--help']).help, true);
  assert.deepEqual(parseArgs(['--seed', '-1']), { _: [], seed: '-1' });
});

test('a repeated cap variant list flag keeps every value, comma-joined (DEBT D-294: the last one used to win silently)', () => {
  const { parseArgs } = require('../bench.js');
  const o = parseArgs(['cap', 'variant', '--replace', 'context:a=/f1', '--replace', 'agent:b=/f2,context:c=/f3', '--add', 'context:d=/f4', '--to-agent', 'x', '--to-agent', 'y']);
  assert.equal(o.replace, 'context:a=/f1,agent:b=/f2,context:c=/f3');
  assert.equal(o.add, 'context:d=/f4');
  assert.equal(o['to-agent'], 'x,y');
  // 12-16: run-skill-review.sh passes one --redo-batch per batch of a skill (row 46b redoes mux-dispatch a and b).
  assert.equal(parseArgs(['cap', 'skill-author', '--redo-batch', 'a', '--redo-batch', 'b'])['redo-batch'], 'a,b');
  assert.equal(parseArgs(['--seed', '1', '--seed', '2']).seed, '2', 'other flags are unchanged');
});
