// SPDX-License-Identifier: Apache-2.0
// The rules and vote jobs, end to end through job.js with the stub provider on a copy of the fixture repo: dry run,
// both steps, resume, the refusals, and the spend projection.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const job = require('../../../scripts/bench/job');
const helpers = require('./helpers');

const SKILLS = 'brew-log,pantry-note';

async function runJob(argv) {
  let out = '';
  let err = '';
  const code = await job.main(argv, {
    out: (text) => (out += text),
    err: (text) => (err += text),
  });
  const lines = out.trim().split('\n');
  return { code, out, err, last: JSON.parse(lines.at(-1) || '{}') };
}

const args = (name, root, extra = []) => [
  name,
  '--skills',
  SKILLS,
  '--run',
  'stub-writer',
  '--provider',
  'stub',
  '--root',
  root,
  ...extra,
];

test('rules then vote, on the stub: rules.json, every vote, vote.json and rule-list.md; a second run makes no call', () =>
  helpers.withTmpAsync(async (dir) => {
    fs.cpSync(helpers.fixtureRoot(), dir, { recursive: true });
    const dry = await runJob(args('rules', dir, ['--dry-run']));
    assert.equal(dry.code, 0, dry.err);
    assert.equal(dry.last.status, 'dry-run');
    assert.equal(dry.last.pending, 6);
    assert.ok(!fs.existsSync(path.join(dir, 'bench', 'out', 'writer')));

    const rules = await runJob(args('rules', dir));
    assert.equal(rules.code, 0, rules.err);
    assert.deepEqual(rules.last.results.written, ['brew-log', 'pantry-note']);
    const folder = path.join(dir, 'bench', 'out', 'writer', 'brew-log');
    const rulesText = fs.readFileSync(path.join(folder, 'rules.json'), 'utf8');

    const vote = await runJob(args('vote', dir));
    assert.equal(vote.code, 0, vote.err);
    assert.equal(vote.last.results.written, 48);
    assert.equal(vote.last.results.kept, 16);
    const summary = JSON.parse(
      fs.readFileSync(path.join(folder, 'vote.json'), 'utf8'),
    );
    assert.equal(summary.totals.kept, 8);
    assert.ok(
      fs
        .readFileSync(path.join(folder, 'rule-list.md'), 'utf8')
        .includes('## Kept'),
    );

    const rulesAgain = await runJob(args('rules', dir));
    assert.equal(rulesAgain.last.pending, 0);
    assert.deepEqual(rulesAgain.last.results, {});
    assert.equal(
      fs.readFileSync(path.join(folder, 'rules.json'), 'utf8'),
      rulesText,
    );
    const voteAgain = await runJob(args('vote', dir));
    assert.equal(voteAgain.code, 0);
    assert.equal(voteAgain.last.pending, 0);
  }));

test('vote refuses before any call when rules.json is missing or holds a leak', () =>
  helpers.withTmpAsync(async (dir) => {
    fs.cpSync(helpers.fixtureRoot(), dir, { recursive: true });
    const missing = await runJob(args('vote', dir));
    assert.equal(missing.code, 1);
    assert.match(missing.out, /run the extract step first/);
    await runJob(args('rules', dir));
    const file = path.join(
      dir,
      'bench',
      'out',
      'writer',
      'brew-log',
      'rules.json',
    );
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    data.rules[0].outcome = 'The konductor answer opens with the temperature.';
    fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
    const leak = await runJob(args('vote', dir));
    assert.equal(leak.code, 1);
    assert.match(leak.out, /cannot be voted on/);
    assert.ok(
      !fs.existsSync(
        path.join(dir, 'bench', 'out', 'writer', 'brew-log', 'votes'),
      ),
    );
  }));

test('a control skill is refused, and a projection above max_usd refuses the job', () =>
  helpers.withTmpAsync(async (dir) => {
    fs.cpSync(helpers.fixtureRoot(), dir, { recursive: true });
    // The fixture repo has no control skills; copy one in so --skills accepts the name.
    const controls = path.join(
      'scripts',
      'bench',
      'skills',
      'convention-control',
    );
    fs.cpSync(
      path.join(
        helpers.REPO_ROOT || path.resolve(__dirname, '..', '..', '..'),
        controls,
      ),
      path.join(dir, controls),
      {
        recursive: true,
      },
    );
    const control = await runJob([
      'rules',
      '--skills',
      'convention-control',
      '--run',
      'stub-writer',
      '--provider',
      'stub',
      '--root',
      dir,
    ]);
    assert.equal(control.code, 1);
    assert.match(control.out, /written by hand and committed/);
    const tooDear = await runJob(args('rules', dir, ['--max-usd', '0.01']));
    assert.equal(tooDear.code, 1);
    assert.match(tooDear.out, /above max_usd/);
    assert.ok(!fs.existsSync(path.join(dir, 'bench', 'out', 'writer')));
  }));
