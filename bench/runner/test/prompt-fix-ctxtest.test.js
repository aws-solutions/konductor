// SPDX-License-Identifier: Apache-2.0
'use strict';

// ops/prompt-fixes/ctxtest.js: the context-fix test's plan and the read counter of its report (the paid path is in test-run-ctx-test.sh).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { cells, forecast, readsOf, lastRunCap } = require('../../ops/prompt-fixes/ctxtest.js');

// D-383: the #433 retest's cap was 80 x 2.3 = 184, and it stopped 4 runs short, because a run starts only while the credits left
// cover the run floor (16.5). The cap that lets the last run start is the 79 runs before it at their price plus that floor.
test('lastRunCap: the runs before the last at their price (mean x factor, at least earlyStopFloor) plus the larger of limit and floor', () => {
  const r = lastRunCap(require('../../suites/skillpr-433-retest.manifest.json'));
  assert.deepEqual(r, { cap: 198.2, runs: 80, floor: 16.5 });
  const m = { cap: 40, runLimit: 10, runFloor: 5, forecastFactor: 1.2, cells: [{ arm: 'a', task: 't', runs: 3, mean: 5 }, { arm: 'b', task: 't', runs: 1, mean: 1 }] };
  assert.deepEqual(lastRunCap(m), { cap: 28, runs: 4, floor: 10 });
  assert.deepEqual(lastRunCap({ ...m, earlyStopFloor: 2.3 }), { cap: 28, runs: 4, floor: 10 });
  assert.deepEqual(lastRunCap({ ...m, cells: [{ arm: 'b', task: 't', runs: 3, mean: 1 }], earlyStopFloor: 2.3 }), { cap: 14.6, runs: 3, floor: 10 });
});

test('the context-fixes manifest: 43 runs in Fable\'s order, about 1,410 credits at the v5q means, cap 1,600 and hard limit 80', () => {
  const m = require('../../suites/context-fixes.manifest.json');
  const c = cells(m);
  assert.equal(c.length, 43);
  assert.deepEqual(c[0], ['t6-req-data-export', 'ctx-s1b', 1]);
  assert.deepEqual(c[8], ['t6-req-data-export', 'konductor-adaptive-v5q', 1]);
  assert.deepEqual(c[42], ['t12-parallel-backlog', 'ctx-s125', 6]);
  assert.equal(forecast(m).expected, 1409.4);
  assert.equal(m.cap, 1600);
  assert.equal(m.runLimit, 80);
  assert.ok(m.cap <= 1600, 'the owner approved 1,600 credits');
});

// S3 is out of this test (Fable, 2026-12-02): the pass 9 skills server cannot read a moved references/ file through get_skill, so no arm may
// carry one. Checked on each draft commit this clone has.
test('no arm of the context-fix test carries a references/ file (S3 is out until an arm uses a server that reads them)', () => {
  const m = require('../../suites/context-fixes.manifest.json');
  const repo = path.resolve(__dirname, '../../..');
  assert.deepEqual(m.arms.map((a) => a.name), ['ctx-s1b', 'ctx-s125']);
  for (const a of m.arms) {
    assert.ok(!/S3/.test(a.fixes), a.name);
    const d = spawnSync('git', ['-C', repo, 'diff', '--name-only', 'cec646c56463d75c9125b723da6eb5a32a530a7c', a.draft, '--', 'skills'], { encoding: 'utf8' });
    if (d.status !== 0) continue;
    assert.ok(!d.stdout.includes('/references/'), `${a.name} changes ${d.stdout.trim()}`);
  }
});

test('readsOf: read_file paths and the files named after cat, sed -n, head, tail and wc -l, by base name', () => {
  assert.deepEqual(readsOf({ toolName: 'read_file', args: { path: '/w/docs/a.md', limit: 10 } }), ['a.md']);
  assert.deepEqual(readsOf({ toolName: 'execute_bash', args: { command: 'cd /w && cat README.md; head -40 docs/b.csv | x; wc -l data/c.csv; sed -n 1,20p docs/d.md' } }), ['README.md', 'b.csv', 'c.csv', 'd.md']);
  assert.deepEqual(readsOf({ toolName: 'execute_bash', args: { command: 'for f in docs/*.md; do cat $f; done' } }), [], 'a variable is not a file name');
  assert.deepEqual(readsOf({ toolName: 'fs_write', args: { path: '/w/x.md' } }), []);
});

// D-371: most #427 t8 runs read their logs and code inside a python3 heredoc, or with grep.
test('readsOf: files a python3 or node program opens for reading, and grep and awk file arguments', () => {
  const sh = (command) => readsOf({ toolName: 'execute_bash', args: { command } });
  assert.deepEqual(sh("cd /r/work && python3 - <<'E'\nlog='logs/retry.log'\nprint(open(log).read())\nsrc=open('src/client.js','r').read()\nopen('out.txt','w').write(src)\nE"), ['retry.log', 'client.js']);
  assert.deepEqual(sh("python3 -c \"from pathlib import Path; print(Path('docs/a.md').read_text())\""), ['a.md']);
  assert.deepEqual(sh("node -e \"console.log(require('fs').readFileSync('src/b.js','utf8'))\""), ['b.js']);
  assert.deepEqual(sh("grep -n 'retry' src/client.js logs/x.log | head -5; grep -rn TODO src/"), ['client.js', 'x.log', 'src']);
  assert.deepEqual(sh("grep -e foo -n a.txt; awk -F, '{print $2}' data/c.csv"), ['a.txt', 'c.csv']);
  assert.deepEqual(sh('ls src | grep js'), [], 'grep on a pipe reads no file');
});
