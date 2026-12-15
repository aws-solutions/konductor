// SPDX-License-Identifier: Apache-2.0
// scripts/bench/run-loop.sh: the Quickstart loop as a script. It runs with the stub provider on a copy of the fixture
// repo down to a written report. Against a stub bench.js it ends each way it can, with its own exit status. An edit
// to the file during a run does not reach the run.
'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const helpers = require('./helpers');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'bench', 'run-loop.sh');
const hasBash = spawnSync('bash', ['-c', 'exit 0']).status === 0;
const needsBash = { skip: hasBash ? false : 'bash is not installed' };
const nodePath = `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`;
const SETTINGS = { RUN: 'stub-x', MAX_USD: '1', MAX_MINUTES: '1' };

const runScript = (script, env, cwd = REPO_ROOT) =>
  spawnSync('bash', [script], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, PATH: nodePath, ...env },
    timeout: 120000,
  });

// A stand-in for bench.js. `next` answers from the MODE the test sets, counting its calls in a file next to it;
// `report` prints a written report. The job commands it names are `node -e` one-liners.
const STUB_BENCH = String.raw`'use strict';
const fs = require('fs');
const path = require('path');
const [command] = process.argv.slice(2);
if (command === 'report') {
  if (process.env.REPORT_FAILS) {
    process.stderr.write('error: the run folder cannot be read\n');
    process.exit(74);
  }
  process.stdout.write('{"report":"written"}\n');
  process.exit(0);
}
const counter = path.join(__dirname, 'calls');
const calls = (fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0) + 1;
fs.writeFileSync(counter, String(calls));
const job = (pending, exitCode, extra = {}) => ({
  next: 'job',
  job: 'judge',
  pending,
  command: ['node', '-e', 'process.exit(' + exitCode + ')'],
  ...extra,
});
const print = (result, code = 0) => {
  process.stdout.write(JSON.stringify(result) + '\n');
  process.exit(code);
};
switch (process.env.MODE) {
  case 'shrinking':
    if (calls > 3) print({ next: 'done', status: 'done' });
    print(job(4 - calls, 3));
    break;
  case 'repeat':
    print(job(5, 3));
    break;
  case 'growing':
    print(job(calls, 0));
    break;
  case 'no-command':
    print({ next: 'job', job: 'judge', pending: 1 });
    break;
  case 'job-fails':
    print(job(1, 5));
    break;
  case 'job-exits-21':
    print(job(1, 21));
    break;
  case 'null':
    process.stdout.write('null\n');
    process.exit(0);
    break;
  case 'stop':
    print({ next: 'stop', kind: 'spend', reason: 'max_usd is reached' }, 1);
    break;
  case 'next-fails':
    process.stderr.write('error: --max-minutes must be a number\n');
    process.exit(64);
    break;
  case 'partial-done':
    print({ next: 'done', status: 'partial' });
    break;
  case 'not-json':
    process.stdout.write('not json at all\n');
    process.exit(0);
    break;
  case 'empty':
    process.exit(0);
    break;
  case 'killed':
    print({ ...job(1, 0), command: ['node', '-e', 'process.kill(process.pid, "SIGTERM")'] });
    break;
  case 'cannot-start':
    print({ ...job(1, 0), command: ['no-such-command-for-run-loop'] });
    break;
  case 'record':
    fs.writeFileSync(path.join(__dirname, 'argv'), JSON.stringify(process.argv.slice(2)));
    print({ next: 'done', status: 'done' });
    break;
  case 'slow':
    if (calls > 1) print({ next: 'done', status: 'done' });
    print({ ...job(1, 0), command: ['node', '-e', 'setTimeout(() => {}, 1500)'] });
    break;
}
`;

/** A checkout that holds only run-loop.sh, a stub bench.js and a job.js, so the script runs against the stub. */
function stubCheckout(dir) {
  const bench = path.join(dir, 'scripts', 'bench');
  fs.mkdirSync(bench, { recursive: true });
  fs.copyFileSync(SCRIPT, path.join(bench, 'run-loop.sh'));
  fs.writeFileSync(path.join(bench, 'bench.js'), STUB_BENCH);
  fs.writeFileSync(path.join(bench, 'job.js'), '');
  return path.join(bench, 'run-loop.sh');
}

const statusLines = (stdout) =>
  stdout
    .trim()
    .split('\n')
    .filter((line) => line.startsWith('=== run '));

test(
  'run-loop.sh, run with the stub provider on the fixture repo, goes to done, a written report and exit 0',
  needsBash,
  () =>
    helpers.withTmp((dir) => {
      const root = path.join(dir, 'repo');
      fs.cpSync(helpers.fixtureRoot(), root, { recursive: true });
      const run = 'stub-run-loop';
      const ran = runScript(SCRIPT, {
        SKILLS: helpers.SKILL,
        RUN: run,
        MAX_USD: '25',
        MAX_MINUTES: '60',
        OPTS: `--root ${root} --provider stub`,
      });
      assert.equal(ran.status, 0, ran.stderr);
      const lines = ran.stdout.trim().split('\n');
      const jobs = lines
        .filter((line) => line.startsWith('{"next":"job"'))
        .map((line) => {
          const step = JSON.parse(line);
          return step.scale ? `${step.job} ${step.scale}` : step.job;
        });
      assert.deepEqual(jobs, [
        'pairs',
        'judge items',
        'checklists',
        'judge outcome',
      ]);
      assert.ok(lines.some((line) => line.startsWith('{"next":"done"')));
      assert.match(lines[0], new RegExp(`^=== run ${run} start `));
      assert.match(
        lines.at(-1),
        new RegExp(`^=== run ${run} end .* status 0$`),
      );
      assert.equal(JSON.parse(lines.at(-2)).report, 'written');
      assert.ok(
        fs.existsSync(path.join(root, 'bench', 'out', run, 'report.md')),
      );
    }),
);

test(
  'run-loop.sh ends each way it can with its own status line and exit status',
  needsBash,
  () => {
    const cases = [
      {
        mode: 'shrinking',
        status: 0,
        lines: [
          'job partial 3, continuing',
          'job partial 3, continuing',
          'job partial 3, continuing',
        ],
      },
      {
        mode: 'repeat',
        status: 12,
        lines: [
          'job partial 3, continuing',
          'no progress: next named the same job again',
        ],
      },
      {
        mode: 'growing',
        status: 17,
        lines: ['pass limit: 4 passes made, restart to continue'],
        env: { MAX_PASSES: '4' },
      },
      {
        mode: 'no-command',
        status: 13,
        lines: ['next named a job with no command to run'],
      },
      { mode: 'killed', status: 13, lines: ['the job was killed by SIGTERM'] },
      {
        mode: 'cannot-start',
        status: 13,
        lines: [/^the job could not start: .*ENOENT/],
      },
      {
        mode: 'not-json',
        status: 11,
        lines: ['next printed a line that is not JSON'],
      },
      { mode: 'empty', status: 11, lines: ['next printed nothing'] },
      { mode: 'partial-done', status: 15, lines: [] },
      {
        mode: 'shrinking',
        status: 16,
        lines: [
          'job partial 3, continuing',
          'job partial 3, continuing',
          'job partial 3, continuing',
          'report failed',
        ],
        env: { REPORT_FAILS: '1' },
        report: false,
      },
      { mode: 'job-fails', status: 13, lines: ['job exit 5'] },
      { mode: 'job-exits-21', status: 13, lines: ['job exit 21'] },
      {
        mode: 'null',
        status: 13,
        lines: ['next named a job with no command to run'],
      },
      {
        mode: 'partial-done',
        status: 16,
        lines: ['report failed'],
        env: { REPORT_FAILS: '1' },
        report: false,
      },
      {
        mode: 'stop',
        status: 10,
        lines: [/^STOP \{"next":"stop","kind":"spend"/, 'report failed'],
        env: { REPORT_FAILS: '1' },
        report: false,
      },
      {
        mode: 'next-fails',
        status: 11,
        lines: ['next exit 64', 'report failed'],
        env: { REPORT_FAILS: '1' },
        report: false,
      },
      {
        mode: 'growing',
        status: 17,
        lines: [
          'pass limit: 2 passes made, restart to continue',
          'report failed',
        ],
        env: { MAX_PASSES: '2', REPORT_FAILS: '1' },
        report: false,
      },
      {
        mode: 'stop',
        status: 10,
        lines: [/^STOP \{"next":"stop","kind":"spend"/],
      },
      { mode: 'next-fails', status: 11, lines: ['next exit 64'] },
    ];
    for (const { mode, status, lines, env = {}, report = true } of cases)
      helpers.withTmp((dir) => {
        const script = stubCheckout(dir);
        const ran = runScript(script, {
          SKILLS: 's',
          ...SETTINGS,
          MODE: mode,
          ...env,
        });
        assert.equal(ran.status, status, `${mode}: ${ran.stderr}`);
        const seen = statusLines(ran.stdout).map((line) =>
          line.replace(/^=== run stub-x /, ''),
        );
        assert.match(seen[0], /^start /, mode);
        assert.doesNotMatch(ran.stderr, /TypeError|at Object/, mode);
        assert.match(
          seen.at(-1),
          new RegExp(`^end .* status ${status}$`),
          mode,
        );
        const middle = seen.slice(1, -1);
        assert.equal(
          middle.length,
          lines.length,
          `${mode}: ${middle.join(' | ')}`,
        );
        lines.forEach((expected, index) =>
          expected instanceof RegExp
            ? assert.match(middle[index], expected, mode)
            : assert.equal(middle[index], expected, mode),
        );
        if (report)
          assert.match(
            ran.stdout,
            /\{"report":"written"\}/,
            `${mode}: the report is still written`,
          );
      });
  },
);

test(
  'run-loop.sh refuses to start without SKILLS, RUN, MAX_USD or MAX_MINUTES, and exits 1',
  needsBash,
  () => {
    const full = { SKILLS: helpers.SKILL, ...SETTINGS };
    for (const name of Object.keys(full)) {
      const ran = runScript(SCRIPT, { ...full, [name]: '' });
      assert.equal(ran.status, 1, name);
      assert.match(ran.stderr, new RegExp(`set ${name}`), name);
      assert.ok(!ran.stdout.includes('=== run'), name);
    }
  },
);

test(
  'run-loop.sh refuses a MAX_PASSES that is not a whole number from 1 to 999999999, and exits 1',
  needsBash,
  () =>
    helpers.withTmp((dir) => {
      const script = stubCheckout(dir);
      for (const value of [
        'abc',
        '0',
        '-1',
        '1.5',
        '07',
        '1000000000',
        '9223372036854775808',
      ]) {
        const ran = runScript(script, {
          SKILLS: 's',
          ...SETTINGS,
          MODE: 'shrinking',
          MAX_PASSES: value,
        });
        assert.equal(ran.status, 1, value);
        assert.match(
          ran.stderr,
          /MAX_PASSES must be a whole number from 1 to 999999999/,
          value,
        );
        assert.ok(!ran.stdout.includes('=== run'), value);
      }
    }),
);

test('run-loop.sh finds the checkout through a symlink to it', needsBash, () =>
  helpers.withTmp((dir) => {
    const script = stubCheckout(path.join(dir, 'checkout'));
    const link = path.join(dir, 'run-loop-link.sh');
    fs.symlinkSync(script, link);
    const ran = runScript(
      link,
      { SKILLS: 's', ...SETTINGS, MODE: 'shrinking' },
      dir,
    );
    assert.equal(ran.status, 0, ran.stderr);
  }),
);

test(
  'run-loop.sh runs from the repository root whatever the current folder, and refuses outside a checkout',
  needsBash,
  () =>
    helpers.withTmp((dir) => {
      const script = stubCheckout(path.join(dir, 'checkout'));
      const elsewhere = path.join(dir, 'elsewhere');
      fs.mkdirSync(elsewhere);
      const ran = runScript(
        script,
        { SKILLS: 's', ...SETTINGS, MODE: 'shrinking' },
        elsewhere,
      );
      assert.equal(ran.status, 0, ran.stderr);
      fs.rmSync(path.join(dir, 'checkout', 'scripts', 'bench', 'job.js'));
      const refused = runScript(
        script,
        { SKILLS: 's', ...SETTINGS, MODE: 'shrinking' },
        elsewhere,
      );
      assert.equal(refused.status, 14);
      assert.match(refused.stderr, /no scripts\/bench\/job\.js/);
      assert.ok(!refused.stdout.includes('=== run'));
    }),
);

test('run-loop.sh does not expand a file pattern in OPTS', needsBash, () =>
  helpers.withTmp((dir) => {
    const script = stubCheckout(dir);
    const bench = path.join(dir, 'scripts', 'bench', 'bench.js');
    // A bench.js that records its arguments, so the test sees what OPTS became.
    fs.writeFileSync(
      bench,
      "require('fs').writeFileSync(__dirname + '/args', JSON.stringify(process.argv.slice(2))); process.stdout.write('{\"next\":\"done\"}\\n');",
    );
    const ran = runScript(
      script,
      { SKILLS: 's', ...SETTINGS, OPTS: '--root *' },
      dir,
    );
    assert.equal(ran.status, 0, ran.stderr);
    const args = JSON.parse(
      fs.readFileSync(path.join(dir, 'scripts', 'bench', 'args'), 'utf8'),
    );
    assert.deepEqual(args.slice(-2), ['--root', '*']);
  }),
);

test(
  'an edit to run-loop.sh during a run does not reach that run',
  needsBash,
  () =>
    helpers.withTmpAsync(async (dir) => {
      const script = stubCheckout(dir);
      const child = spawn('bash', [script], {
        cwd: dir,
        env: {
          ...process.env,
          PATH: nodePath,
          SKILLS: 's',
          ...SETTINGS,
          MODE: 'slow',
        },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => (stdout += chunk));
      child.stderr.on('data', (chunk) => (stderr += chunk));
      const ended = new Promise((resolve) => child.on('close', resolve));
      // Wait until the slow job runs, then rewrite the file in place (same inode) with lines added at the top.
      while (!stdout.includes('"job":"judge"') && child.exitCode === null)
        await new Promise((resolve) => setTimeout(resolve, 20));
      assert.ok(stdout.includes('"job":"judge"'), stderr);
      const text = fs.readFileSync(script, 'utf8');
      const handle = fs.openSync(script, 'r+');
      fs.writeSync(handle, `# one\n# two\n# three\necho EDIT-RAN\n${text}`, 0);
      fs.closeSync(handle);
      const status = await ended;
      assert.equal(status, 0, stderr);
      assert.ok(!stdout.includes('EDIT-RAN'), stdout);
      assert.doesNotMatch(stderr, /syntax error/);
    }),
);

test('run-loop.sh keeps its body in one function, with the call and the exit on the last line', () => {
  const text = fs.readFileSync(SCRIPT, 'utf8');
  const lines = text.trimEnd().split('\n');
  assert.equal(lines.at(-1), 'run_loop; exit $?');
  const opening = lines.indexOf('run_loop() {');
  assert.ok(opening > 0);
  assert.equal(lines.at(-3), '}');
  const outside = [...lines.slice(0, opening), lines.at(-2)].filter(
    (line) => line.trim() && !line.startsWith('#'),
  );
  assert.deepEqual(outside, []);
});

for (const signal of ['SIGTERM', 'SIGHUP'])
  test(
    `run-loop.sh removes its temp file when ${signal} ends it`,
    needsBash,
    () =>
      helpers.withTmpAsync(async (dir) => {
        const script = stubCheckout(dir);
        const tmp = path.join(dir, 'tmp');
        fs.mkdirSync(tmp);
        const child = spawn('bash', [script], {
          cwd: dir,
          env: {
            ...process.env,
            PATH: nodePath,
            TMPDIR: tmp,
            SKILLS: 's',
            ...SETTINGS,
            MODE: 'slow',
          },
        });
        let stdout = '';
        child.stdout.on('data', (chunk) => (stdout += chunk));
        const ended = new Promise((resolve) => child.on('close', resolve));
        while (!stdout.includes('"job":"judge"') && child.exitCode === null)
          await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(
          fs.readdirSync(tmp).length,
          1,
          'the temp file exists while the job runs',
        );
        child.kill(signal);
        await ended;
        assert.deepEqual(fs.readdirSync(tmp), []);
      }),
  );

test(
  'run-loop.sh adds the controls the repository has to a selection that names a skill, and NO_CONTROLS=1 leaves them out',
  needsBash,
  () =>
    helpers.withTmp((dir) => {
      const script = stubCheckout(dir);
      fs.mkdirSync(
        path.join(dir, 'scripts', 'bench', 'controls', 'convention-control'),
        {
          recursive: true,
        },
      );
      fs.mkdirSync(path.join(dir, 'scripts', 'bench', 'controls'), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(dir, 'scripts', 'bench', 'controls', 'dose-ladder-v1.json'),
        '{}\n',
      );
      const skillsOf = (env) => {
        const ran = runScript(
          script,
          { ...SETTINGS, MODE: 'record', ...env },
          dir,
        );
        assert.equal(ran.status, 0, ran.stderr);
        const argv = JSON.parse(
          fs.readFileSync(path.join(dir, 'scripts', 'bench', 'argv'), 'utf8'),
        );
        return {
          skills: argv[argv.indexOf('--skills') + 1],
          stdout: ran.stdout,
        };
      };
      const added = skillsOf({ SKILLS: 'brew-log' });
      assert.equal(added.skills, 'brew-log,convention-control,dose-ladder');
      assert.match(
        added.stdout,
        /=== run stub-x added the controls convention-control dose-ladder; NO_CONTROLS=1 leaves them out/,
      );
      assert.equal(
        skillsOf({ SKILLS: 'brew-log,dose-ladder' }).skills,
        'brew-log,dose-ladder,convention-control',
      );
      assert.equal(
        skillsOf({ SKILLS: 'brew-log', NO_CONTROLS: '1' }).skills,
        'brew-log',
      );
      assert.equal(
        skillsOf({ SKILLS: 'convention-control' }).skills,
        'convention-control',
        'a selection of controls alone is left as it is',
      );
      // A --root without the controls gets none added, in either spelling of the flag.
      const other = path.join(dir, 'other');
      fs.mkdirSync(other);
      assert.equal(
        skillsOf({ SKILLS: 'brew-log', OPTS: `--root ${other}` }).skills,
        'brew-log',
      );
      assert.equal(
        skillsOf({ SKILLS: 'brew-log', OPTS: `--root=${other}` }).skills,
        'brew-log',
      );
    }),
);
