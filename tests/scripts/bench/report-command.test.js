// SPDX-License-Identifier: Apache-2.0
// The driver's `report` command (scripts/bench/bench.js, scripts/bench/lib/run-report.js): its usage errors, that it
// writes report.json, report.md and report.html and nothing else, NO DATA for a skill with no judgments or no baseline, and that
// convention-control goes to the controls check and never to the label table. The full stubbed loop down to a labeled
// report is in stub-run.test.js. No model, AWS or network call is made.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const bench = require('../../../scripts/bench/bench');
const job = require('../../../scripts/bench/job');
const { createLayout } = require('../../../scripts/bench/lib/layout');
const { LABELS, VERDICTS } = require('../../../scripts/bench/lib/labels');
const helpers = require('./helpers');

const NOW = () => Date.parse('2026-11-12T12:00:00.000Z');
const README = path.join(
  __dirname,
  '..',
  '..',
  '..',
  'scripts',
  'bench',
  'README.md',
);

const capture = () => {
  const io = { text: '', errors: '' };
  io.out = (text) => {
    io.text += text;
  };
  io.err = (text) => {
    io.errors += text;
  };
  return io;
};
const report = (args, nextOptions = {}) => {
  const io = capture();
  const code = bench.main(
    ['report', ...args],
    io,
    {},
    { now: NOW, ...nextOptions },
  );
  return { code, io };
};
/** What a report of run r1 writes into a fixture copy, sorted. */
const WRITTEN = [
  'bench/out/r1/report.html',
  'bench/out/r1/report.json',
  'bench/out/r1/report.md',
];
/** Every file under `dir`, relative and sorted. */
const filesUnder = (dir) =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(dir, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join('/'),
    )
    .sort();

test('report: usage errors exit 64 with one line and a hint', () =>
  helpers.withFixtureCopy((dir) => {
    const cases = [
      [['--root', dir], /--skills is required: name the skills to report/],
      [
        ['--skills', 'brew-log', '--root', dir, '--max-usd', '5'],
        /--max-usd is not an option of report: it spends nothing/,
      ],
      [
        ['--skills', 'brew-log', '--root', dir, '--max-minutes', '5'],
        /--max-minutes is not an option of report/,
      ],
      [
        ['--skills', 'brew-log', '--root', dir, '--started-at', '2026-11-12'],
        /--started-at is not an option of report: it spends nothing/,
      ],
      [
        ['--skills', 'brew-log', '--root', dir, '--json'],
        /report always prints JSON; --json is an option of plan/,
      ],
      [
        ['--skills', 'no-such-skill', '--root', dir],
        /unknown skill\(s\) in --skills: no-such-skill/,
      ],
      [
        ['--skills', 'brew-log', '--root', dir, '--provider', 'stub'],
        /only in a run whose id is "stub"/,
      ],
    ];
    for (const [args, message] of cases) {
      const { code, io } = report(args);
      assert.equal(code, 64, args.join(' '));
      assert.match(io.errors, message);
      assert.match(io.errors, /Run with --help for usage\./);
      assert.equal(io.text, '');
    }
    assert.deepEqual(
      filesUnder(dir).filter((name) => name.startsWith('bench/out/')),
      [],
      'a refused report writes nothing',
    );
    const unknown = capture();
    assert.equal(bench.main(['reprot'], unknown, {}), 64);
    assert.match(unknown.errors, /the commands are plan, next, report/);
  }));

test('report: a run with no judgments yet writes report.json, report.md and report.html, every skill NO DATA, and nothing else', () =>
  helpers.withFixtureCopy((dir) => {
    const before = filesUnder(dir);
    const { code, io } = report([
      '--skills',
      'brew-log,pantry-note',
      '--root',
      dir,
      '--run',
      'r1',
    ]);
    assert.equal(code, 0, io.errors);
    assert.equal(io.errors, '');
    const layout = createLayout({ root: dir, runId: 'r1' });
    const line = JSON.parse(io.text);
    assert.deepEqual(line, {
      report: 'written',
      run_id: 'r1',
      report_json: layout.reportJson,
      report_md: layout.reportMd,
      report_html: layout.reportHtml,
      controls_status: 'NONE',
      labels_published: true,
      labels: { 'brew-log': 'NO DATA', 'pantry-note': 'NO DATA' },
    });
    assert.deepEqual(
      filesUnder(dir).filter((name) => !before.includes(name)),
      WRITTEN,
    );
    const summary = helpers.readJson(layout.reportJson);
    const bySkill = Object.fromEntries(
      summary.skills.map((entry) => [entry.skill, entry]),
    );
    assert.deepEqual(bySkill['brew-log'].no_data, [
      "A counts 0 of the skill's 5 tasks, below 4 (12 of every 16)",
      "B counts 0 of the skill's 5 tasks, below 4 (12 of every 16)",
    ]);
    assert.deepEqual(bySkill['pantry-note'].no_data, [
      'the skill could not be read: plan does not run it: no baseline',
    ]);
    // 4 outcome tasks x 3 seats x 2 arms: one judge job per answer.
    assert.equal(bySkill['brew-log'].coverage.A.waiting, 24);
    assert.equal(bySkill['brew-log'].no_data_reason, 'judging not finished');
    // Every with answer waits, so nothing is known about whether the skill loaded.
    assert.deepEqual(bySkill['brew-log'].with_loaded, {
      loaded: 0,
      attempted: 4,
      unknown: 4,
    });
    assert.equal(bySkill['pantry-note'].no_data_reason, 'not read');
    assert.equal(bySkill['pantry-note'].with_loaded, null);
    assert.deepEqual(bySkill['brew-log'].trims, []);
    assert.equal(summary.spend.ledger_calls, 0);
    const markdown = fs.readFileSync(layout.reportMd, 'utf8');
    assert.match(markdown, /\| `brew-log` \| \*\*NO DATA\*\* \|/);
    assert.match(
      markdown,
      /\| `brew-log` \| \*\*NO DATA\*\* \| no data \| judging not finished \| 0 of 4, 4 unknown \|/,
    );
    assert.match(
      markdown,
      /\| `pantry-note` \| \*\*NO DATA\*\* \| no data \| not read \| n\/a \|/,
    );
    assert.doesNotMatch(markdown, /- Trims:/, 'no trim, no line');
    assert.match(markdown, /NO DATA because:\n\n- A counts 0 of/);
    if (process.platform !== 'win32')
      for (const file of [
        layout.reportJson,
        layout.reportMd,
        layout.reportHtml,
      ])
        assert.equal(fs.statSync(file).mode & 0o777, 0o600, file);
    // A second report replaces the first and still writes nothing else.
    assert.equal(
      report(['--skills', 'brew-log', '--root', dir, '--run', 'r1']).code,
      0,
    );
    assert.deepEqual(
      helpers.readJson(layout.reportJson).skills.map((entry) => entry.skill),
      ['brew-log'],
    );
    assert.deepEqual(
      filesUnder(dir).filter((name) => !before.includes(name)),
      WRITTEN,
    );
  }));

test('report: a secret-shaped string from a record is redacted in all three files', () =>
  helpers.withFixtureCopy((dir) => {
    const exclusions = helpers.readJson(
      path.join(dir, 'bench', 'exclusions.json'),
    );
    const keyId = ['AKIA', 'ABCDEFGHIJKLMNOP'].join('');
    exclusions.batches.b1.scenarios[0].reason = `blocked, key ${keyId} in the reply`;
    helpers.write(path.join(dir, 'bench', 'exclusions.json'), exclusions);
    const { code, io } = report(['--skills', 'brew-log', '--root', dir]);
    assert.equal(code, 0, io.errors);
    const layout = createLayout({ root: dir });
    for (const file of [
      layout.reportJson,
      layout.reportMd,
      layout.reportHtml,
    ]) {
      const text = fs.readFileSync(file, 'utf8');
      assert.ok(!text.includes(keyId), file);
      assert.match(text, /\[REDACTED_AWS_KEY_ID\]/, file);
    }
    assert.equal(
      JSON.parse(fs.readFileSync(layout.reportJson, 'utf8')).version,
      1,
    );
  }));

test('report: a tag, a quote and a secret in a record reach report.html escaped or redacted, and the page holds no script', () =>
  helpers.withFixtureCopy((dir) => {
    const exclusions = helpers.readJson(
      path.join(dir, 'bench', 'exclusions.json'),
    );
    const keyId = ['AKIA', 'ABCDEFGHIJKLMNOP'].join('');
    exclusions.batches.b1.scenarios[0].reason = `<script>alert(1)</script> "onerror=x </details> ${keyId}`;
    helpers.write(path.join(dir, 'bench', 'exclusions.json'), exclusions);
    const { code, io } = report(['--skills', 'brew-log', '--root', dir]);
    assert.equal(code, 0, io.errors);
    const layout = createLayout({ root: dir });
    const html = fs.readFileSync(layout.reportHtml, 'utf8');
    assert.ok(!html.includes(keyId));
    assert.match(html, /\[REDACTED_AWS_KEY_ID\]/);
    assert.ok(!html.includes('<script'));
    assert.match(
      html,
      /Reason: &lt;script&gt;alert\(1\)&lt;\/script&gt; &quot;onerror=x &lt;\/details&gt; \[REDACTED_AWS_KEY_ID\]/,
    );
    assert.equal(
      (html.match(/<details/g) || []).length,
      (html.match(/<\/details>/g) || []).length,
      'an injected closing tag does not unbalance the cards',
    );
  }));

test('report: an account id and an email address in a record are masked in report.html', () =>
  helpers.withFixtureCopy((dir) => {
    const exclusions = helpers.readJson(
      path.join(dir, 'bench', 'exclusions.json'),
    );
    exclusions.batches.b1.scenarios[0].reason =
      'owner nurse.test@clinic.example, table arn:aws:dynamodb:eu-west-1:210987654321:table/T, docs 123456789012';
    helpers.write(path.join(dir, 'bench', 'exclusions.json'), exclusions);
    const { code, io } = report(['--skills', 'brew-log', '--root', dir]);
    assert.equal(code, 0, io.errors);
    const html = fs.readFileSync(
      createLayout({ root: dir }).reportHtml,
      'utf8',
    );
    assert.ok(!html.includes('nurse.test@clinic.example'));
    assert.ok(!html.includes('210987654321'));
    assert.match(
      html,
      /Reason: owner \[EMAIL\], table arn:aws:dynamodb:eu-west-1:\[ACCOUNT_ID\]:table\/T, docs 123456789012/,
    );
  }));

test('report: a page that cannot be built still leaves report.json and report.md, with a warning, report_html null and exit 0', () =>
  helpers.withFixtureCopy((dir) => {
    const layout = createLayout({ root: dir, runId: 'r1' });
    const { code, io } = report(
      ['--skills', 'brew-log', '--root', dir, '--run', 'r1'],
      {
        renderPage: () => {
          throw new TypeError('page bug');
        },
      },
    );
    assert.equal(code, 0, io.errors);
    assert.match(
      io.errors,
      /^warning: report\.html was not written \(TypeError: page bug\); report\.json and report\.md are written, and no report\.html is left beside them\n$/,
    );
    const line = JSON.parse(io.text);
    assert.equal(line.report, 'written');
    assert.equal(line.report_html, null);
    assert.equal(line.report_html_error, 'TypeError: page bug');
    assert.equal(line.report_md, layout.reportMd);
    assert.deepEqual(
      filesUnder(dir).filter((file) => file.startsWith('bench/out/r1/')),
      ['bench/out/r1/report.json', 'bench/out/r1/report.md'],
    );
    assert.equal(helpers.readJson(layout.reportJson).version, 1);
    assert.deepEqual(temporaryFiles(dir), []);
    // The next run with a working renderer writes the page.
    assert.equal(
      report(['--skills', 'brew-log', '--root', dir, '--run', 'r1']).code,
      0,
    );
    assert.ok(fs.existsSync(layout.reportHtml));
  }));

test('report: a page that cannot be built deletes the report.html of an earlier report, and leaves a folder at that path alone', () =>
  helpers.withFixtureCopy((dir) => {
    const layout = createLayout({ root: dir, runId: 'r1' });
    const args = ['--skills', 'brew-log', '--root', dir, '--run', 'r1'];
    const broken = {
      renderPage: () => {
        throw new TypeError('page bug');
      },
    };
    assert.equal(report(args).code, 0);
    assert.ok(fs.existsSync(layout.reportHtml));
    const { code, io } = report(args, broken);
    assert.equal(code, 0, io.errors);
    assert.equal(JSON.parse(io.text).report_html, null);
    assert.ok(!fs.existsSync(layout.reportHtml));
    assert.deepEqual(
      filesUnder(dir).filter((file) => file.startsWith('bench/out/r1/')),
      ['bench/out/r1/report.json', 'bench/out/r1/report.md'],
    );
    fs.mkdirSync(path.join(layout.reportHtml, 'keep'), { recursive: true });
    assert.equal(report(args, broken).code, 0);
    assert.ok(fs.statSync(layout.reportHtml).isDirectory());
    assert.deepEqual(temporaryFiles(dir), []);
  }));

test('report: a report.html that cannot be replaced fails before report.json changes; the exit is 74 and no temporary file stays', () =>
  helpers.withFixtureCopy((dir) => {
    const layout = createLayout({ root: dir, runId: 'r1' });
    const args = ['--skills', 'brew-log', '--root', dir, '--run', 'r1'];
    assert.equal(report(args).code, 0);
    const json = fs.readFileSync(layout.reportJson, 'utf8');
    const markdown = fs.readFileSync(layout.reportMd, 'utf8');
    fs.rmSync(layout.reportHtml);
    fs.mkdirSync(path.join(layout.reportHtml, 'keep'), { recursive: true });
    const { code, io } = report([
      ...args.slice(0, 1),
      'brew-log,pantry-note',
      ...args.slice(2),
    ]);
    assert.equal(code, 74, io.errors);
    assert.equal(
      io.errors,
      `error: cannot write file: it is a folder, not a file (${layout.reportHtml})\n`,
    );
    assert.equal(fs.readFileSync(layout.reportJson, 'utf8'), json);
    assert.equal(fs.readFileSync(layout.reportMd, 'utf8'), markdown);
    assert.deepEqual(temporaryFiles(dir), []);
  }));

test('report: a rename of report.html that fails after the other two is exit 74 and leaves no temporary file', (t) => {
  helpers.withFixtureCopy((dir) => {
    const layout = createLayout({ root: dir, runId: 'r1' });
    let renames = 0;
    const real = fs.renameSync;
    t.mock.method(fs, 'renameSync', (from, to) => {
      renames += 1;
      if (renames === 3)
        throw Object.assign(new Error('ENOSPC: no space left on device'), {
          code: 'ENOSPC',
          syscall: 'rename',
        });
      return real(from, to);
    });
    const { code, io } = report([
      '--skills',
      'brew-log',
      '--root',
      dir,
      '--run',
      'r1',
    ]);
    t.mock.restoreAll();
    assert.equal(code, 74, io.errors);
    assert.ok(io.errors.includes(layout.reportHtml), io.errors);
    assert.deepEqual(temporaryFiles(dir), []);
    assert.equal(
      report(['--skills', 'brew-log', '--root', dir, '--run', 'r1']).code,
      0,
    );
    assert.deepEqual(
      filesUnder(dir).filter((name) => name.startsWith('bench/out/')),
      WRITTEN,
    );
  });
});

test('report: a quoted secret is redacted in report.json too, where JSON writes the quote as \\"', () =>
  helpers.withFixtureCopy((dir) => {
    const exclusions = helpers.readJson(
      path.join(dir, 'bench', 'exclusions.json'),
    );
    const secret = 'Q'.repeat(40);
    exclusions.batches.b1.scenarios[0].reason = `blocked, aws_secret_access_key="${secret}" in the reply`;
    helpers.write(path.join(dir, 'bench', 'exclusions.json'), exclusions);
    const { code, io } = report(['--skills', 'brew-log', '--root', dir]);
    assert.equal(code, 0, io.errors);
    const layout = createLayout({ root: dir });
    for (const file of [
      layout.reportJson,
      layout.reportMd,
      layout.reportHtml,
    ]) {
      const text = fs.readFileSync(file, 'utf8');
      assert.ok(
        text.includes('aws_secret_access_key'),
        `${file} keeps the name`,
      );
      assert.ok(!text.includes(secret), file);
    }
  }));

/** The fixture copy with brew-log renamed to convention-control everywhere but its SKILL.md text. */
function asConventionControl(dir) {
  const control = 'convention-control';
  fs.renameSync(
    path.join(dir, 'skills', 'brew-log'),
    path.join(dir, 'skills', control),
  );
  fs.renameSync(
    path.join(dir, 'bench', 'baselines', 'brew-log'),
    path.join(dir, 'bench', 'baselines', control),
  );
  for (const name of filesUnder(dir).filter((file) => file.endsWith('.json'))) {
    const file = path.join(dir, name);
    fs.writeFileSync(
      file,
      fs.readFileSync(file, 'utf8').split('brew-log').join(control),
    );
  }
  return control;
}

test('report: convention-control is a control, never a labeled skill; not run, it makes the controls FAIL', () =>
  helpers.withFixtureCopy((dir) => {
    const control = asConventionControl(dir);
    const { code, io } = report(['--skills', control, '--root', dir]);
    assert.equal(code, 0, io.errors);
    const line = JSON.parse(io.text);
    assert.equal(line.controls_status, 'FAIL');
    assert.equal(line.labels_published, false);
    assert.deepEqual(line.labels, {});
    const layout = createLayout({ root: dir });
    const summary = helpers.readJson(layout.reportJson);
    assert.deepEqual(summary.skills, []);
    assert.equal(summary.controls[control].status, 'NOT RUN');
    const markdown = fs.readFileSync(layout.reportMd, 'utf8');
    assert.ok(
      markdown.indexOf('**controls: FAIL**') < markdown.indexOf('## Labels'),
    );
    assert.match(
      markdown,
      /\| `convention-control` \| \*\*NOT RUN\*\* \| missing: /,
    );
  }));

test('report: a text that already starts with a redaction marker is not taken for a text too long to scan', () =>
  helpers.withFixtureCopy((dir) => {
    const file = path.join(dir, 'bench', 'exclusions.json');
    const exclusions = helpers.readJson(file);
    const reason = '[REDACTED: an earlier step removed text here] and more';
    exclusions.batches.b1.scenarios[0].reason = reason;
    helpers.write(file, exclusions);
    const { code, io } = report(['--skills', 'brew-log', '--root', dir]);
    assert.equal(code, 0, io.errors);
    const layout = createLayout({ root: dir });
    for (const name of [layout.reportJson, layout.reportMd])
      assert.ok(fs.readFileSync(name, 'utf8').includes(reason), name);
  }));

/** Every `.tmp-` file under `dir`: a failed write must leave none. */
const temporaryFiles = (dir) =>
  filesUnder(dir).filter((name) => name.includes('.tmp-'));

test('report: a text too long to scan is a usage error (64) that names the field, and nothing is written', () =>
  helpers.withFixtureCopy((dir) => {
    // An exclusion reason cannot be that long (formats.js), but a target_section of a task can: the warning that names
    // it, which the report carries, is the long text.
    const file = path.join(
      dir,
      'bench',
      'baselines',
      'brew-log',
      'tasks-b1.json',
    );
    const tasks = helpers.readJson(file);
    tasks.scenarios[0].target_section = 'x'.repeat(5000001);
    helpers.write(file, tasks);
    const { code, io } = report(['--skills', 'brew-log', '--root', dir]);
    assert.equal(code, 64, io.errors);
    assert.equal(io.text, '');
    assert.match(
      io.errors,
      /^error: report\.json field warnings\[\d+\] is a text of \d{7} characters, too long for the redactor to scan \(the limit is 5000000\); shorten it in the file it comes from\nRun with --help for usage\.\n$/,
    );
    assert.doesNotMatch(io.errors, /bug in the benchmark/);
    assert.deepEqual(
      filesUnder(dir).filter((name) => name.startsWith('bench/out/')),
      [],
    );
  }));

test('report: a report.md that cannot be replaced fails before report.json changes; the exit is 74, "cannot write", and no temporary file stays', () =>
  helpers.withFixtureCopy((dir) => {
    const layout = createLayout({ root: dir, runId: 'r1' });
    const args = ['--skills', 'brew-log', '--root', dir, '--run', 'r1'];
    assert.equal(report(args).code, 0);
    const json = fs.readFileSync(layout.reportJson, 'utf8');
    // A folder where report.md should be: the old json must stay beside the old state of the markdown.
    fs.rmSync(layout.reportMd);
    fs.mkdirSync(path.join(layout.reportMd, 'keep'), { recursive: true });
    // A second skill makes the new report.json differ from the old one, so a json that was replaced is seen.
    const { code, io } = report([
      ...args.slice(0, 1),
      'brew-log,pantry-note',
      ...args.slice(2),
    ]);
    assert.equal(code, 74, io.errors);
    assert.equal(
      io.errors,
      `error: cannot write file: it is a folder, not a file (${layout.reportMd})\n`,
    );
    assert.equal(io.text, '');
    assert.equal(fs.readFileSync(layout.reportJson, 'utf8'), json);
    assert.deepEqual(temporaryFiles(dir), []);
  }));

test('report: a rename that fails after the first one is exit 74 "cannot write" and leaves no temporary file', (t) => {
  helpers.withFixtureCopy((dir) => {
    const layout = createLayout({ root: dir, runId: 'r1' });
    let renames = 0;
    const real = fs.renameSync;
    t.mock.method(fs, 'renameSync', (from, to) => {
      renames += 1;
      if (renames === 2)
        throw Object.assign(new Error('ENOSPC: no space left on device'), {
          code: 'ENOSPC',
          syscall: 'rename',
        });
      return real(from, to);
    });
    const { code, io } = report([
      '--skills',
      'brew-log',
      '--root',
      dir,
      '--run',
      'r1',
    ]);
    t.mock.restoreAll();
    assert.equal(code, 74, io.errors);
    assert.match(io.errors, /^error: cannot write file: /);
    assert.ok(io.errors.includes(layout.reportMd), io.errors);
    assert.equal(io.text, '');
    assert.equal(renames, 2, 'the first rename happened, the second failed');
    assert.deepEqual(temporaryFiles(dir), []);
    // Running the command again replaces the files.
    assert.equal(
      report(['--skills', 'brew-log', '--root', dir, '--run', 'r1']).code,
      0,
    );
    assert.ok(
      fs.existsSync(layout.reportJson) && fs.existsSync(layout.reportMd),
    );
  });
});

test('report: when a control fails, the line on stdout withholds the labels as report.md does', () =>
  helpers.withFixtureCopy((dir) => {
    // A control with no baseline is NOT RUN, so the controls FAIL beside a skill that is read.
    fs.cpSync(
      path.join(dir, 'skills', 'brew-log'),
      path.join(dir, 'skills', 'convention-control'),
      { recursive: true },
    );
    const { code, io } = report([
      '--skills',
      'brew-log,convention-control',
      '--root',
      dir,
    ]);
    assert.equal(code, 0, io.errors);
    const line = JSON.parse(io.text);
    assert.equal(line.controls_status, 'FAIL');
    assert.equal(line.labels_published, false);
    assert.deepEqual(line.labels, { 'brew-log': 'withheld (controls: FAIL)' });
    const markdown = fs.readFileSync(
      createLayout({ root: dir }).reportMd,
      'utf8',
    );
    assert.match(markdown, /\| `brew-log` \| withheld \(controls: FAIL\) \|/);
  }));

/**
 * Adds convention-control to the fixture repo at `root` as a copy of brew-log (its SKILL.md, baseline and agent
 * declaration), so a stubbed run can judge it. The copy's rules.json and tasks file name the new skill and carry the
 * hashes of the new files, so `plan` finds it ready. The files go where the layout of `root` puts a control, so the
 * helper works wherever the layout keeps its control skills and baselines.
 */
function addDerivedControl(root) {
  const control = 'convention-control';
  const layout = createLayout({ root });
  const sha = (file) =>
    crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  fs.cpSync(layout.skillDir('brew-log'), layout.skillDir(control), {
    recursive: true,
  });
  fs.cpSync(layout.baselineDir('brew-log'), layout.baselineDir(control), {
    recursive: true,
  });
  const folder = layout.baselineDir(control);
  for (const name of fs.readdirSync(folder)) {
    const file = path.join(folder, name);
    fs.writeFileSync(
      file,
      fs.readFileSync(file, 'utf8').split('brew-log').join(control),
    );
  }
  helpers.update(layout.rulesFile(control), (rules) => {
    rules.skill_md_sha256 = sha(layout.skillMd(control));
  });
  helpers.update(layout.tasksFile(control, 'b1'), (tasks) => {
    tasks.rules_sha256 = sha(layout.rulesFile(control));
  });
  // Where the layout has no fixed agent for a control, an agent has to declare it.
  helpers.update(
    path.join(root, 'agents', 'k-developer.agent-spec.json'),
    (agent) => agent.dependencies.skills.skillNames.push(control),
  );
  return control;
}

/** Runs `next` and the job it names, over and over, until `next` says done: a stubbed run of `skills`. */
async function runStubbed({ root, configFile, runId, skills }) {
  const common = [
    '--skills',
    skills,
    '--run',
    runId,
    '--root',
    root,
    '--config',
    configFile,
    '--provider',
    'stub',
    '--max-usd',
    '30',
  ];
  for (let round = 0; round < 60; round += 1) {
    const io = capture();
    const code = await bench.main(['next', ...common], io, {});
    assert.equal(io.errors, '', io.errors);
    const result = JSON.parse(io.text);
    if (result.next !== 'job') {
      assert.equal(result.next, 'done', `next exit ${code}: ${io.text}`);
      return;
    }
    const jobIo = capture();
    assert.equal(await job.main(result.command.slice(2), jobIo), 0, jobIo.text);
  }
  assert.fail('the stubbed run did not finish within 60 rounds');
}

/** Runs `report` for `skills` over a stubbed run and returns the one-line result the command prints. */
function reportStubbed({ root, configFile, runId, skills }) {
  const io = capture();
  const code = bench.main(
    [
      'report',
      '--skills',
      skills,
      '--run',
      runId,
      '--root',
      root,
      '--config',
      configFile,
      '--provider',
      'stub',
    ],
    io,
    {},
    { now: NOW },
  );
  assert.equal(code, 0, io.errors);
  return JSON.parse(io.text);
}

test('report: a failed convention-control in the run is read though --skills leaves it out, so the labels are withheld', () =>
  helpers.withTmpAsync(async (dir) => {
    const root = path.join(dir, 'repo');
    fs.cpSync(helpers.fixtureRoot(), root, { recursive: true });
    const control = addDerivedControl(root);
    const configFile = path.join(dir, 'settings.json');
    helpers.write(
      configFile,
      helpers.settingsWith({ subject_concurrency: 1 }),
    );
    const runId = 'stub-control';
    await runStubbed({ root, configFile, runId, skills: control });
    const reportOf = (skills) =>
      reportStubbed({ root, configFile, runId, skills });
    const layout = createLayout({ root, runId });

    // The control, named: the stub judgments give B a gain, but A's interval is also above 0, so it fails.
    const named = reportOf(`brew-log,${control}`);
    assert.equal(named.controls_status, 'FAIL');
    const namedControl = helpers.readJson(layout.reportJson).controls[control];
    assert.equal(namedControl.status, 'FAIL');
    assert.equal(
      namedControl.checks.find((entry) => entry.name === 'A interval contains 0')
        .ok,
      false,
    );
    const namedWarnings = helpers.readJson(layout.reportJson).warnings;
    assert.ok(
      !namedWarnings.some((line) => /not named in --skills/.test(line)),
      'a control that is named gets no warning',
    );

    // The control, left out of --skills: the run still holds its data, so it is read, fails and withholds the labels.
    const left = reportOf('brew-log');
    assert.equal(left.controls_status, 'FAIL');
    assert.equal(left.labels_published, false);
    assert.deepEqual(left.labels, { 'brew-log': 'withheld (controls: FAIL)' });
    const leftReport = helpers.readJson(layout.reportJson);
    assert.deepEqual(leftReport.controls[control], namedControl);
    assert.deepEqual(
      leftReport.skills.map((entry) => entry.skill),
      ['brew-log'],
      'the control is never in the label table',
    );
    assert.ok(
      leftReport.warnings.some(
        (line) =>
          line.startsWith(`${control}: read from the run`) &&
          /not named in --skills/.test(line),
      ),
      `a warning says the control was read from the run: ${leftReport.warnings}`,
    );
    const markdown = fs.readFileSync(layout.reportMd, 'utf8');
    assert.match(markdown, /\*\*controls: FAIL\*\*/);
    assert.match(markdown, /\| `brew-log` \| withheld \(controls: FAIL\) \|/);
    assert.match(markdown, /not named in --skills/);
  }));

test('report: a convention-control that passes, left out of --skills, is read with the controls PASS, the labels shown and the warning', () =>
  helpers.withTmpAsync(async (dir) => {
    const root = path.join(dir, 'repo');
    fs.cpSync(helpers.fixtureRoot(), root, { recursive: true });
    const control = addDerivedControl(root);
    const configFile = path.join(dir, 'settings.json');
    helpers.write(
      configFile,
      helpers.settingsWith({ subject_concurrency: 1 }),
    );
    const runId = 'stub-control-pass';
    await runStubbed({ root, configFile, runId, skills: control });
    const layout = createLayout({ root, runId });
    // The stub judge scores the with and without answers apart on both scales, so the control would fail rule (a) of
    // A. Give every without judgment of the outcome scale the labels of the with judgment of the same seat: the gap of
    // A is then 0 in every task, its interval contains 0, and B keeps the gain the stub gave it.
    const outcomeDir = path.join(
      layout.runDir,
      'judgments',
      'outcome',
      control,
    );
    const withoutFiles = fs
      .readdirSync(outcomeDir, { recursive: true })
      .filter((name) => name.endsWith('.without.json'));
    assert.ok(withoutFiles.length > 0, 'the run holds outcome judgments');
    for (const name of withoutFiles) {
      const withoutFile = path.join(outcomeDir, name);
      const withFile = withoutFile.replace(/\.without\.json$/, '.with.json');
      const withRecord = helpers.readJson(withFile);
      helpers.update(withoutFile, (record) => {
        record.labels = withRecord.labels;
        record.score = withRecord.score;
        record.guard = withRecord.guard;
      });
    }
    const reportOf = (skills) =>
      reportStubbed({ root, configFile, runId, skills });

    // The control, named: it passes and the labels are published.
    const named = reportOf(`brew-log,${control}`);
    assert.equal(named.controls_status, 'PASS');
    assert.equal(named.labels_published, true);
    assert.equal(
      helpers.readJson(layout.reportJson).controls[control].status,
      'PASS',
    );

    // The control, left out of --skills: read from the run, it passes, so the labels are shown, and the warning says
    // it was read from the run.
    const left = reportOf('brew-log');
    assert.equal(left.controls_status, 'PASS');
    assert.equal(left.labels_published, true);
    assert.deepEqual(Object.keys(left.labels), ['brew-log']);
    assert.doesNotMatch(left.labels['brew-log'], /withheld/);
    const leftReport = helpers.readJson(layout.reportJson);
    assert.equal(leftReport.controls[control].status, 'PASS');
    assert.ok(
      leftReport.warnings.some(
        (line) =>
          line.startsWith(`${control}: read from the run`) &&
          /not named in --skills/.test(line),
      ),
      `a warning says the control was read from the run: ${leftReport.warnings}`,
    );
    const markdown = fs.readFileSync(layout.reportMd, 'utf8');
    assert.match(markdown, /Controls: \*\*PASS\*\*/);
    assert.doesNotMatch(markdown, /controls: FAIL/);
    assert.match(markdown, /not named in --skills/);
  }));

test('report: a convention-control that the run holds no data for is not read: the controls stay NONE, with the labels shown', () =>
  helpers.withFixtureCopy((dir) => {
    // The control exists in the repo (skill, baseline, agent), but this run never ran it.
    const control = addDerivedControl(dir);
    const { code, io } = report(['--skills', 'brew-log', '--root', dir]);
    assert.equal(code, 0, io.errors);
    const line = JSON.parse(io.text);
    assert.equal(line.controls_status, 'NONE');
    assert.equal(line.labels_published, true);
    assert.deepEqual(line.labels, { 'brew-log': 'NO DATA' });
    const layout = createLayout({ root: dir });
    const summary = helpers.readJson(layout.reportJson);
    assert.deepEqual(summary.controls, {});
    assert.ok(!summary.warnings.some((entry) => entry.includes(control)));
    const markdown = fs.readFileSync(layout.reportMd, 'utf8');
    assert.match(
      markdown,
      /Controls: \*\*NONE\*\* \(no control was read in this report, so the readings are not trusted\)/,
    );
    assert.match(markdown, /No control was read in this report\./);
  }));

test('report: a run folder that cannot be written fails with "cannot write" (74), names report.json and leaves no temporary file', (t) => {
  if (process.platform === 'win32' || process.getuid?.() === 0)
    return t.skip('needs a user that file modes apply to');
  return helpers.withFixtureCopy((dir) => {
    const layout = createLayout({ root: dir, runId: 'r1' });
    fs.mkdirSync(layout.runDir, { recursive: true });
    fs.chmodSync(layout.runDir, 0o500);
    try {
      const { code, io } = report([
        '--skills',
        'brew-log',
        '--root',
        dir,
        '--run',
        'r1',
      ]);
      assert.equal(code, 74, io.errors);
      assert.equal(
        io.errors,
        `error: cannot write file: permission denied (${layout.reportJson})\n`,
      );
      assert.deepEqual(temporaryFiles(dir), []);
      assert.ok(!fs.existsSync(layout.reportJson));
    } finally {
      fs.chmodSync(layout.runDir, 0o700);
    }
  });
});

test('report: a spend ledger that cannot be read gives spend null and a warning in the files, and exit 0', () =>
  helpers.withFixtureCopy((dir) => {
    const layout = createLayout({ root: dir, runId: 'r1' });
    fs.mkdirSync(path.dirname(layout.ledgerFile), { recursive: true });
    fs.writeFileSync(layout.ledgerFile, '{"type":"reserve"}\nnot json\n');
    const { code, io } = report([
      '--skills',
      'brew-log',
      '--root',
      dir,
      '--run',
      'r1',
    ]);
    assert.equal(code, 0, io.errors);
    const summary = helpers.readJson(layout.reportJson);
    assert.equal(summary.spend, null);
    const warning = summary.warnings.find((line) =>
      line.startsWith('the spend ledger could not be read: '),
    );
    assert.ok(warning, summary.warnings.join('\n'));
    assert.match(
      fs.readFileSync(layout.reportMd, 'utf8'),
      /The spend ledger could not be read\./,
    );
  }));

test("report: the run's reservations are told from expired ones by the command's clock", () =>
  helpers.withFixtureCopy((dir) => {
    const layout = createLayout({ root: dir, runId: 'r1' });
    const row = (id, usd, expires) =>
      JSON.stringify({
        type: 'reserve',
        id,
        ts: '2026-11-12T11:00:00.000Z',
        run: 'r1',
        label: `call ${id}`,
        usd,
        expires,
      });
    fs.mkdirSync(path.dirname(layout.ledgerFile), { recursive: true });
    // The command's clock is 12:00. `a` runs until 13:00 and is still reserved; `b` ended at 11:30 unsettled, so it is
    // counted as spent. A clock that is not the command's would call both expired.
    fs.writeFileSync(
      layout.ledgerFile,
      `${row('a', 0.25, '2026-11-12T13:00:00.000Z')}\n${row('b', 0.5, '2026-11-12T11:30:00.000Z')}\n`,
    );
    const { code, io } = report([
      '--skills',
      'brew-log',
      '--root',
      dir,
      '--run',
      'r1',
    ]);
    assert.equal(code, 0, io.errors);
    const { spend } = helpers.readJson(layout.reportJson);
    assert.equal(spend.run_reserved_usd, 0.25);
    assert.equal(spend.run_spent_usd, 0.5);
  }));

test('report: the warnings of the judge plans reach the report, and a skill that is not ready names its plan status', () =>
  helpers.withFixtureCopy((dir) => {
    // The rules heading is renamed: SKILL.md changed after the baseline (rules stale), and the tasks that exercise
    // `Rules` no longer find that heading, which only the task set of a judge plan says.
    const skillMd = path.join(dir, 'skills', 'brew-log', 'SKILL.md');
    fs.writeFileSync(
      skillMd,
      fs.readFileSync(skillMd, 'utf8').replace('## Rules', '## Steps'),
    );
    const { code, io } = report([
      '--skills',
      'brew-log',
      '--root',
      dir,
      '--run',
      'r1',
    ]);
    assert.equal(code, 0, io.errors);
    const { warnings } = helpers.readJson(
      createLayout({ root: dir, runId: 'r1' }).reportJson,
    );
    assert.ok(warnings.includes('brew-log: rules stale'), warnings.join('\n'));
    assert.ok(
      warnings.some((line) =>
        /^brew-log: b1\/\S+: target_section "Rules" is not a heading of SKILL\.md$/.test(
          line,
        ),
      ),
      warnings.join('\n'),
    );
  }));

test('report: the trims in the task files of a skill reach report.json and one line of report.md', () =>
  helpers.withFixtureCopy((dir) => {
    const layout = createLayout({ root: dir, runId: 'r1' });
    const file = layout.tasksFile('brew-log', 'b1');
    const tasks = helpers.readJson(file);
    // Two trims of one batch, as two runs would leave them, and ids that are not among the tasks.
    tasks.trims = [
      {
        run_id: 'run-a',
        threshold: 4.8,
        min_per_batch: 5,
        date: '2026-11-17',
        dropped: ['brew-log-old-1', 'brew-log-old-2'],
      },
      {
        run_id: 'run-b',
        threshold: 4.9,
        min_per_batch: 6,
        date: '2026-12-02',
        dropped: ['brew-log-old-3'],
      },
    ];
    helpers.write(file, tasks);
    const { code, io } = report([
      '--skills',
      'brew-log',
      '--root',
      dir,
      '--run',
      'r1',
    ]);
    assert.equal(code, 0, io.errors);
    const [entry] = helpers.readJson(layout.reportJson).skills;
    assert.deepEqual(entry.trims, [
      {
        run_id: 'run-a',
        date: '2026-11-17',
        threshold: 4.8,
        min_per_batch: 5,
        dropped: { b1: ['brew-log-old-1', 'brew-log-old-2'] },
      },
      {
        run_id: 'run-b',
        date: '2026-12-02',
        threshold: 4.9,
        min_per_batch: 6,
        dropped: { b1: ['brew-log-old-3'] },
      },
    ]);
    const markdown = fs.readFileSync(layout.reportMd, 'utf8');
    assert.ok(
      markdown.includes(
        "- Trims: run `run-a` on 2026-11-17 dropped 2 tasks (threshold 4.8, at least 5 per batch); run `run-b` on 2026-12-02 dropped 1 task (threshold 4.9, at least 6 per batch).\n",
      ),
      markdown,
    );
  }));

test('the README table of the label rules lists the four labels in the order the code checks them', () => {
  const text = fs.readFileSync(README, 'utf8');
  const start = text.indexOf('## Labels and the report');
  const section = text.slice(
    start,
    text.indexOf('Each skill also gets a suggested verdict', start),
  );
  const listed = [...section.matchAll(/^\| (\d) +\| `([^`]+)`/gm)].map(
    (match) => [Number(match[1]), match[2]],
  );
  assert.deepEqual(listed, [
    [1, LABELS.helps],
    [2, LABELS.harm],
    [3, LABELS.conventions],
    [4, LABELS.none],
  ]);
});

test('the README table of the suggested verdict rules lists the verdicts in the order the code checks them', () => {
  const text = fs.readFileSync(README, 'utf8');
  const start = text.indexOf('Each skill also gets a suggested verdict');
  assert.ok(start > 0, 'the README has the suggested verdict rules');
  const section = text.slice(start, text.indexOf('`lib/report.js`', start));
  const listed = [...section.matchAll(/^\| (\d) +\| `([^`]+)`/gm)].map(
    (match) => [Number(match[1]), match[2]],
  );
  assert.deepEqual(listed, [
    [1, VERDICTS.keep],
    [2, VERDICTS.prune],
    [3, VERDICTS.leanKeep],
    [4, VERDICTS.leanPrune],
    [5, VERDICTS.closeCall],
  ]);
});
