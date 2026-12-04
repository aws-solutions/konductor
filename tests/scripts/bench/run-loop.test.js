// SPDX-License-Identifier: Apache-2.0
// scripts/bench/run-loop.sh: the Quickstart loop as a script. It runs with the stub provider on a copy of the fixture
// repo down to a written report, refuses to start without its settings, and is read in full before it runs.
'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const helpers = require('./helpers');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'bench', 'run-loop.sh');
const hasBash = spawnSync('bash', ['-c', 'exit 0']).status === 0;
const needsBash = { skip: hasBash ? false : 'bash is not installed' };

const runScript = (env) =>
  spawnSync('bash', [SCRIPT], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`,
      ...env,
    },
    timeout: 120000,
  });

test(
  'run-loop.sh, run with the stub provider on the fixture repo, goes to done and a written report',
  needsBash,
  () =>
    helpers.withTmp((dir) => {
      const root = path.join(dir, 'repo');
      fs.cpSync(helpers.fixtureRoot(), root, { recursive: true });
      const run = 'stub-run-loop';
      const ran = runScript({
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
      assert.ok(!ran.stdout.includes('STOP'));
      assert.ok(!ran.stdout.includes('NO PROGRESS'));
      assert.match(lines[0], new RegExp(`^=== run ${run} start `));
      assert.match(lines.at(-1), new RegExp(`^=== run ${run} end `));
      const report = JSON.parse(lines.at(-2));
      assert.equal(report.report, 'written');
      assert.ok(
        fs.existsSync(path.join(root, 'bench', 'out', run, 'report.md')),
      );
    }),
);

test(
  'run-loop.sh refuses to start without SKILLS, RUN, MAX_USD or MAX_MINUTES',
  needsBash,
  () => {
    const full = {
      SKILLS: helpers.SKILL,
      RUN: 'stub-x',
      MAX_USD: '1',
      MAX_MINUTES: '1',
    };
    for (const name of Object.keys(full)) {
      const env = { ...full, [name]: '' };
      const ran = runScript(env);
      assert.notEqual(ran.status, 0, name);
      assert.match(ran.stderr, new RegExp(`set ${name}`), name);
      assert.ok(!ran.stdout.includes('=== run'), name);
    }
  },
);

test('run-loop.sh keeps its whole body in one function and exits after it, so an edit during a run cannot reach it', () => {
  const text = fs.readFileSync(SCRIPT, 'utf8');
  const lines = text.trimEnd().split('\n');
  assert.deepEqual(lines.slice(-2), ['run_loop', 'exit $?']);
  const body = lines.slice(lines.indexOf('run_loop() {'), -2);
  assert.ok(body.length > 10);
  assert.equal(body.at(-2), '}');
  const outside = lines
    .slice(0, lines.indexOf('run_loop() {'))
    .filter((line) => line.trim() && !line.startsWith('#'));
  assert.deepEqual(outside, []);
});
