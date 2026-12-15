// SPDX-License-Identifier: Apache-2.0
// The extract step of the rules writer, on a stub call: the prompt, the repair loop, never overwriting a rules file,
// the evidence files, the stops, and the breaker.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const extract = require('../../../scripts/bench/lib/rules-extract');
const { createLayout } = require('../../../scripts/bench/lib/layout');
const fixture = require('./writer-fixture');
const helpers = require('./helpers');

const canTestPermissions =
  process.platform !== 'win32' && process.getuid?.() !== 0;
const permissionSkip = {
  skip: canTestPermissions
    ? false
    : 'a permission test needs a user who cannot write everywhere, and Windows ignores chmod',
};

const goodReply = () => {
  const { request_context: requestContext, rules } = fixture.rulesFile();
  return JSON.stringify({ request_context: requestContext, rules });
};
const job = () => ({ skill: fixture.SKILL, skillMd: fixture.SKILL_MD });
const ok = (text, usd = 0.02) => ({ ok: true, text, usd, ms: 5, error: null });
const failed = (error, usd = 0) => ({ ok: false, text: '', usd, ms: 5, error });
const noSleep = async () => {};

/** A call that answers from `replies` in order and records what it was given. */
function scriptedCall(replies) {
  const seen = [];
  const call = async (callJob, attempt, prompt, meta) => {
    seen.push({ skill: callJob.skill, attempt, prompt, meta });
    const next = replies[Math.min(seen.length - 1, replies.length - 1)];
    return typeof next === 'function' ? next() : next;
  };
  return { call, seen };
}

const run = (layout, call, options = {}) =>
  extract.runExtract({
    jobs: [job()],
    layout,
    call,
    sleep: noSleep,
    ...options,
  });

test('the prompt holds the SKILL.md, the id range, the forbidden words and the body-only labels, and a repair adds the reply and problems', () => {
  const skillMd = `${fixture.SKILL_MD}\nMark it PENDINGREVIEW when unsure.\n`;
  const prompt = extract.buildPrompt({ skill: fixture.SKILL, skillMd });
  assert.ok(prompt.includes('=== SKILL.md ===\n---\nname: zephyr-ledger'));
  assert.ok(prompt.includes(`${fixture.SKILL}-r01 to ${fixture.SKILL}-r12`));
  assert.ok(prompt.includes('konductor'));
  assert.ok(prompt.includes('"PENDINGREVIEW"'));
  assert.ok(!prompt.includes('previous reply was rejected'));
  const repair = extract.buildPrompt(
    { skill: fixture.SKILL, skillMd },
    {
      previous: {
        text: '{"bad":1}',
        problems: ['first problem', 'second problem'],
      },
    },
  );
  assert.ok(repair.includes('=== Your previous reply was rejected ==='));
  assert.ok(repair.includes('- first problem\n- second problem'));
  assert.ok(repair.includes('{"bad":1}'));
});

test('a repair prompt lists at most 40 problems and counts the rest', () => {
  const problems = Array.from({ length: 45 }, (_, index) => `problem ${index}`);
  const prompt = extract.buildPrompt(job(), {
    previous: { text: 'x', problems },
  });
  assert.ok(prompt.includes('- problem 39'));
  assert.ok(!prompt.includes('- problem 40'));
  assert.ok(prompt.includes('- ... and 5 more'));
});

test('a good first reply writes rules.json, the check file and one call record', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    const { call, seen } = scriptedCall([ok(goodReply())]);
    const results = await run(layout, call);
    assert.deepEqual(results.written, [fixture.SKILL]);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].meta, undefined);
    const paths = extract.writerPaths(layout, fixture.SKILL);
    const written = JSON.parse(fs.readFileSync(paths.rules, 'utf8'));
    assert.deepEqual(written, fixture.rulesFile());
    const check = JSON.parse(fs.readFileSync(paths.check, 'utf8'));
    assert.deepEqual(check.counts, { useful: 5, generic: 2, style: 1 });
    const record = JSON.parse(fs.readFileSync(paths.rawFile(1), 'utf8'));
    assert.equal(record.accepted, true);
    assert.equal(record.problems.length, 0);
    assert.ok(!fs.existsSync(paths.failed));
    assert.equal(results.usd, 0.02);
  }));

test('a reply with problems gets a repair call that carries it, and the repaired reply is written', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    const { call, seen } = scriptedCall([
      ok('not json at all'),
      ok(goodReply()),
    ]);
    const results = await run(layout, call);
    assert.deepEqual(results.written, [fixture.SKILL]);
    assert.equal(seen.length, 2);
    assert.deepEqual(seen[1].meta, { repair: true });
    assert.ok(seen[1].prompt.includes('not json at all'));
    const paths = extract.writerPaths(layout, fixture.SKILL);
    const first = JSON.parse(fs.readFileSync(paths.rawFile(1), 'utf8'));
    assert.equal(first.accepted, false);
    assert.ok(first.problems.length > 0);
    assert.equal(first.reply, 'not json at all');
  }));

test('three rejected replies leave no rules file and write the failed file; a later run goes on with the numbering', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    const { call, seen } = scriptedCall([ok('{}')]);
    const results = await run(layout, call);
    assert.equal(seen.length, extract.ATTEMPTS);
    assert.deepEqual(results.written, []);
    assert.equal(results.failed[0].skill, fixture.SKILL);
    const paths = extract.writerPaths(layout, fixture.SKILL);
    assert.ok(!fs.existsSync(paths.rules));
    assert.ok(fs.existsSync(paths.failed));
    const again = scriptedCall([ok(goodReply())]);
    await run(layout, again.call);
    assert.ok(fs.existsSync(paths.rawFile(4)));
    assert.ok(fs.existsSync(paths.rules));
    assert.ok(!fs.existsSync(paths.failed));
  }));

test('a skill that has a rules file gets no call, and the file is never replaced', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    const paths = extract.writerPaths(layout, fixture.SKILL);
    fs.mkdirSync(paths.dir, { recursive: true });
    fs.writeFileSync(paths.rules, 'a person edited this\n');
    const { call, seen } = scriptedCall([ok(goodReply())]);
    const results = await run(layout, call);
    assert.equal(seen.length, 0);
    assert.deepEqual(results.exists, [fixture.SKILL]);
    assert.equal(
      fs.readFileSync(paths.rules, 'utf8'),
      'a person edited this\n',
    );
  }));

test('skillState: pending without a file, done for the same SKILL.md, stale for another, and a stale file gets no call', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    const paths = extract.writerPaths(layout, fixture.SKILL);
    assert.equal(
      extract.skillState(layout, fixture.SKILL, fixture.SKILL_MD),
      'pending',
    );
    extract.writeRulesFile({
      paths,
      skill: fixture.SKILL,
      data: fixture.rulesFile(),
      skillMd: fixture.SKILL_MD,
    });
    assert.equal(
      extract.skillState(layout, fixture.SKILL, fixture.SKILL_MD),
      'done',
    );
    const changed = `${fixture.SKILL_MD}\nA new line.\n`;
    assert.equal(extract.skillState(layout, fixture.SKILL, changed), 'stale');
    const before = fs.readFileSync(paths.rules, 'utf8');
    const { call, seen } = scriptedCall([ok(goodReply())]);
    const logged = [];
    const results = await extract.runExtract({
      jobs: [{ skill: fixture.SKILL, skillMd: changed }],
      layout,
      call,
      sleep: noSleep,
      log: (line) => logged.push(line),
    });
    assert.equal(seen.length, 0);
    assert.deepEqual(results.exists, [fixture.SKILL]);
    assert.match(logged.join('\n'), /made from another SKILL\.md/);
    assert.equal(fs.readFileSync(paths.rules, 'utf8'), before);
  }));

test('writeRulesFile refuses to replace a file that appeared between the check and the write', () =>
  helpers.withTmp((dir) => {
    const layout = createLayout({ root: dir });
    const paths = extract.writerPaths(layout, fixture.SKILL);
    fs.mkdirSync(paths.dir, { recursive: true });
    fs.writeFileSync(paths.rules, 'kept\n');
    const result = extract.writeRulesFile({
      paths,
      skill: fixture.SKILL,
      data: fixture.rulesFile(),
      skillMd: fixture.SKILL_MD,
    });
    assert.deepEqual(result, { written: false, reason: 'exists' });
    assert.equal(fs.readFileSync(paths.rules, 'utf8'), 'kept\n');
    assert.deepEqual(
      fs.readdirSync(paths.dir).filter((name) => name.startsWith('.extract-')),
      [],
    );
  }));

test('writeRulesFile refuses data that fails the checks and leaves nothing behind', () =>
  helpers.withTmp((dir) => {
    const layout = createLayout({ root: dir });
    const paths = extract.writerPaths(layout, fixture.SKILL);
    const data = fixture.rulesFile();
    data.rules[0].outcome = 'The konductor answer says who owns each choice.';
    assert.throws(
      () =>
        extract.writeRulesFile({
          paths,
          skill: fixture.SKILL,
          data,
          skillMd: fixture.SKILL_MD,
        }),
      /fail their checks/,
    );
    assert.ok(!fs.existsSync(paths.rules));
    assert.deepEqual(fs.readdirSync(paths.dir), []);
  }));

test('a credential failure stops the step at once and is fatal', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    const { call, seen } = scriptedCall([
      failed(
        'ExpiredTokenException: the security token included in the request is expired',
      ),
    ]);
    await assert.rejects(run(layout, call), (error) => {
      assert.equal(error.name, 'CallError');
      assert.equal(error.kind, 'credential');
      assert.equal(error.fatal, true);
      assert.ok(error.partial);
      return true;
    });
    assert.equal(seen.length, 1);
  }));

test('a provider block ends the skill without a second call; a transient failure takes the next attempt', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    const blocked = scriptedCall([failed('the provider blocked the response')]);
    const results = await run(layout, blocked.call);
    assert.equal(blocked.seen.length, 1);
    assert.equal(results.failed.length, 1);
    const other = createLayout({ root: path.join(dir, 'second') });
    const flaky = scriptedCall([failed('socket hang up'), ok(goodReply())]);
    const second = await run(other, flaky.call);
    assert.equal(flaky.seen.length, 2);
    assert.equal(
      flaky.seen[1].meta,
      undefined,
      'a retry after a failed call is not a repair',
    );
    assert.deepEqual(second.written, [fixture.SKILL]);
  }));

test('skills with no reply at all trip the breaker; a skill whose replies fail their checks does not', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    const jobs = ['alpha-one', 'alpha-two', 'alpha-three'].map((skill) => ({
      skill,
      skillMd: fixture.SKILL_MD,
    }));
    const down = scriptedCall([failed('socket hang up')]);
    await assert.rejects(
      extract.runExtract({
        jobs,
        layout,
        call: down.call,
        sleep: noSleep,
        systemicAfter: 2,
      }),
      (error) => error.name === 'SystemicFailureError',
    );
    const other = createLayout({ root: path.join(dir, 'second') });
    const rejected = scriptedCall([ok('{}')]);
    const results = await extract.runExtract({
      jobs,
      layout: other,
      call: rejected.call,
      sleep: noSleep,
      systemicAfter: 2,
    });
    assert.equal(results.failed.length, 3);
  }));

test('a reply that holds a secret is redacted in its call record', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    const secret = 'AKIAIOSFODNN7EXAMPLE';
    const { call } = scriptedCall([ok(`key ${secret}`)]);
    await run(layout, call);
    const paths = extract.writerPaths(layout, fixture.SKILL);
    const text = fs.readFileSync(paths.rawFile(1), 'utf8');
    assert.ok(!text.includes(secret));
  }));

test('stored evidence masks a 12-digit number and a home path', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    const { call } = scriptedCall([
      ok('account 123456789012 in /home/someone/notes and /Users/someone/x'),
    ]);
    await run(layout, call);
    const text = fs.readFileSync(
      extract.writerPaths(layout, fixture.SKILL).rawFile(1),
      'utf8',
    );
    assert.ok(!text.includes('123456789012'));
    assert.ok(!text.includes('/home/someone'));
    assert.ok(!text.includes('/Users/someone'));
    assert.ok(text.includes('<12-digit number>'));
  }));

test('a repair prompt carries back at most REPAIR_REPLY_CHARS of the rejected reply', () => {
  const long = 'y'.repeat(30000);
  const prompt = extract.buildPrompt(job(), {
    previous: { text: long, problems: ['p'] },
  });
  assert.ok(!prompt.includes('y'.repeat(12001)));
  assert.ok(prompt.includes('y'.repeat(12000)));
});

test('a prompt above the call limit is never sent: the skill fails with the reason and no call is made', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    const { call, seen } = scriptedCall([ok(goodReply())]);
    const huge = {
      skill: fixture.SKILL,
      skillMd: `${fixture.SKILL_MD}${'word '.repeat(30000)}`,
    };
    const results = await extract.runExtract({
      jobs: [huge],
      layout,
      call,
      sleep: noSleep,
    });
    assert.equal(seen.length, 0);
    assert.match(results.failed[0].reason, /above the \d+-byte limit/);
  }));

test('a Windows home path written inside JSON is masked too', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    const { call } = scriptedCall([
      ok('{"path": "C:\\\\Users\\\\bob\\\\notes"}'),
    ]);
    await run(layout, call);
    const text = fs.readFileSync(
      extract.writerPaths(layout, fixture.SKILL).rawFile(1),
      'utf8',
    );
    assert.ok(!/Users\\+bob/.test(text), text);
  }));

test('a repair prompt clips each listed problem, so it stays inside the repair allowance', () => {
  const first = extract.buildPrompt(job());
  const problems = Array.from({ length: 60 }, () => 'q'.repeat(2000));
  const repair = extract.buildPrompt(job(), {
    previous: { text: 'r'.repeat(40000), problems },
  });
  assert.ok(!repair.includes('q'.repeat(301)));
  assert.ok(
    Buffer.byteLength(repair) - Buffer.byteLength(first) <=
      extract.REPAIR_ALLOWANCE_BYTES,
  );
});

test('provider blocks do not trip the breaker; each blocked skill fails after one call', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    const jobs = Array.from({ length: 6 }, (_, index) => ({
      skill: `blocked-${index}`,
      skillMd: fixture.SKILL_MD,
    }));
    const { call, seen } = scriptedCall([
      failed('the provider blocked the response'),
    ]);
    const results = await extract.runExtract({
      jobs,
      layout,
      call,
      sleep: noSleep,
      systemicAfter: 4,
    });
    assert.equal(results.failed.length, 6);
    assert.equal(seen.length, 6);
  }));

test(
  'a rules folder that cannot be written stops the step at once with a WriterWriteError',
  permissionSkip,
  () =>
    helpers.withTmpAsync(async (dir) => {
      const layout = createLayout({ root: dir });
      const writer = path.join(layout.outDir, 'writer');
      fs.mkdirSync(writer, { recursive: true });
      fs.chmodSync(writer, 0o555);
      try {
        const jobs = ['first-skill', 'second-skill', 'third-skill'].map(
          (skill) => ({ skill, skillMd: fixture.SKILL_MD }),
        );
        const { call, seen } = scriptedCall([ok(goodReply())]);
        await assert.rejects(
          extract.runExtract({ jobs, layout, call, sleep: noSleep }),
          (error) =>
            error.name === 'WriterWriteError' &&
            error.fatal === true &&
            Boolean(error.partial),
        );
        assert.equal(seen.length, 1, 'no call is made after the failed write');
      } finally {
        fs.chmodSync(writer, 0o755);
      }
    }),
);

test('the evidence mask covers a lowercase Windows path with forward slashes and leaves a URL path alone', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    const { call } = scriptedCall([
      ok('see c:/users/bob/notes and GET /users/42/orders'),
    ]);
    await run(layout, call);
    const text = fs.readFileSync(
      extract.writerPaths(layout, fixture.SKILL).rawFile(1),
      'utf8',
    );
    assert.ok(!text.includes('users/bob'), text);
    assert.ok(text.includes('GET /users/42/orders'), text);
  }));

test('a failed read-back of the staged rules.json is a WriterWriteError, not a problem with the reply', () =>
  helpers.withTmp((dir) => {
    const layout = createLayout({ root: dir });
    const paths = extract.writerPaths(layout, fixture.SKILL);
    const original = fs.readFileSync;
    fs.readFileSync = (file, ...rest) => {
      if (String(file).includes(`${path.sep}.extract-`)) {
        const error = new Error('EIO: i/o error');
        error.code = 'EIO';
        throw error;
      }
      return original(file, ...rest);
    };
    try {
      assert.throws(
        () =>
          extract.writeRulesFile({
            paths,
            skill: fixture.SKILL,
            data: fixture.rulesFile(),
            skillMd: fixture.SKILL_MD,
          }),
        (error) =>
          error.name === 'WriterWriteError' &&
          /^cannot read back /.test(error.message),
      );
    } finally {
      fs.readFileSync = original;
    }
    assert.ok(!fs.existsSync(paths.rules));
  }));
