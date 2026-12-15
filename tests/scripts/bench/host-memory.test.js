// SPDX-License-Identifier: Apache-2.0
// The host-memory guard (owner 12-11: the host hit critically low memory with 12 grok and 3 luna OpenCode judges at
// once, each about 1.2 to 1.5 GB). A job's peak memory is its concurrency times the measured memory of one call; a
// start is refused when the host's available memory cannot hold that plus 4 GB, and the plan prints the peak.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const mem = require('../../../scripts/bench/lib/host-memory');
const { memoryRefusal } = require('../../../scripts/bench/job');
const helpers = require('./helpers');

const config = {
  models: { subject: 's', judges: { luna: 'l', ergo: 'e', grok: 'g' }, rubric_writer: 'l' },
  judge_concurrency: 2,
  judge_concurrency_by_seat: { grok: 4 },
  judge_backend_by_seat: { ergo: 'kiro' },
  subject_concurrency: 6,
  checklist_concurrency: 4,
  subject_backend: 'claude',
};

test('peak memory: each judge seat is its concurrency times the measured call of its backend; pairs and checklists likewise', () => {
  const { opencode, kiro, claude } = mem.CALL_RSS_MB;
  const judge = mem.peakRssMb('judge', config);
  assert.equal(judge.mb, 2 * opencode + 2 * kiro + 4 * opencode);
  assert.deepEqual(judge.parts, [
    { what: 'judge luna', calls: 2, mb: 2 * opencode },
    { what: 'judge ergo', calls: 2, mb: 2 * kiro },
    { what: 'judge grok', calls: 4, mb: 4 * opencode },
  ]);
  assert.equal(mem.peakRssMb('pairs', config).mb, 6 * claude);
  assert.equal(mem.peakRssMb('pairs', { ...config, subject_backend: 'kiro', subject_concurrency: 3 }).mb, 3 * kiro);
  // The checklist job width is the checklist_concurrency setting (konductor #547 by michaelin-96), 4 by default.
  assert.equal(mem.peakRssMb('checklists', config).mb, config.checklist_concurrency * opencode);
  assert.equal(mem.peakRssMb('checklists', { ...config, checklist_concurrency: 2 }).mb, 2 * opencode);
});

test('the plan prints the peak memory of the judges and the answers, and what a start needs', () =>
  helpers.withTmp((dir) => {
    const { loadConfig } = require('../../../scripts/bench/lib/config');
    const { createLayout } = require('../../../scripts/bench/lib/layout');
    const { buildPlan, renderPlan } = require('../../../scripts/bench/lib/plan');
    const file = path.join(dir, 'settings.json');
    helpers.write(file, helpers.settingsWith({ judge_concurrency: 2, judge_concurrency_by_seat: { xai: 4 }, judge_backend_by_seat: { xai: 'kiro' }, kiro_cap_credits: 100 }));
    const text = renderPlan(buildPlan({ layout: createLayout({ root: helpers.fixtureRoot(), runId: 'mem-plan' }), config: loadConfig({ file }), skills: ['brew-log'] }));
    const { opencode, kiro, claude } = mem.CALL_RSS_MB;
    const judges = 2 * opencode + 2 * opencode + 4 * kiro;
    assert.match(text, new RegExp(`^  peak memory: judges ${judges} MB \\(anthropic 2 x ${opencode}, openai 2 x ${opencode}, xai 4 x ${kiro}\\), answers ${6 * claude} MB \\(6 x ${claude}\\); a start needs the job's peak plus ${mem.HEADROOM_MB} MB available$`, 'm'));
  }));

test('available memory is read from MemAvailable in /proc/meminfo', () =>
  helpers.withTmp((dir) => {
    const file = path.join(dir, 'meminfo');
    fs.writeFileSync(file, 'MemTotal:       32480000 kB\nMemFree:  100 kB\nMemAvailable:    8388608 kB\n');
    assert.equal(mem.availableMb(file), 8192);
    fs.writeFileSync(file, 'MemTotal: 1 kB\n');
    assert.equal(mem.availableMb(file), null, 'no MemAvailable line: unknown');
  }));

test('job.js main refuses a live start it cannot hold, exit 1, before any call; the command line reads the host', async () => {
  const job = require('../../../scripts/bench/job');
  const out = [];
  const code = await job.main(
    ['judge', '--scale', 'outcome', '--skills', helpers.SKILL, '--root', helpers.fixtureRoot(), '--run', 'mem-guard'],
    { out: (text) => out.push(text), err: (text) => out.push(text) },
    { availableMb: () => 100, judgeOptions: { judgeCall: async () => { throw new Error('no call may start'); } } },
  );
  assert.equal(code, 1, out.join(''));
  assert.match(out.join(''), /^refused: host memory: 100 MB available, the judge job needs \d+ MB/m);
  assert.match(fs.readFileSync(require.resolve('../../../scripts/bench/job'), 'utf8'), /availableMb: \(\) => hostMemory\.availableMb\(\)/);
});

test('a start is refused when available memory is below the peak plus 4 GB, with a line that names the numbers', () => {
  const peak = mem.peakRssMb('judge', config).mb;
  assert.equal(memoryRefusal('judge', config, peak + mem.HEADROOM_MB), null);
  const why = memoryRefusal('judge', config, peak + mem.HEADROOM_MB - 1);
  assert.match(why, /^host memory: \d+ MB available, the judge job needs \d+ MB \(peak \d+ MB: judge luna 2 x \d+, judge ergo 2 x \d+, judge grok 4 x \d+, plus 4096 MB headroom\); lower judge_concurrency or judge_concurrency_by_seat, or wait for memory to free$/);
  assert.equal(memoryRefusal('judge', config, null), null, 'unknown memory (not Linux): no refusal');
});
