// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench sim --from-run`, `--compare` and `--watch` (B-044 v2): the page from stored benchmark trials. The steps equal the trial's
// gateway log line for line, the log on disk is checked against the sha256 the run pinned in result.json, the keys are the run's
// own, the run's files are never written, two trials step side by side, and --watch rebuilds while a log grows. Uses the stored
// plant-trace fixtures only (copied to scratch); the browser test needs headless Chromium and skips without it.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { chrome, withPage } = require('./cdp-pipe.js');
const { findTrials, fromRunData } = require('../../report/plant-sim/from-run.js');
const { trialsOf, watch, runPageData } = require('../../report/plant-sim/run-page.js');
const { renderPage } = require('../../report/plant-sim/page.js');

const FIXTURES = path.join(__dirname, 'fixtures', 'plant-trace');
const BENCH = path.join(__dirname, '..', '..', 'bench.js');
const OPTS = { frames: false, replay3d: false };
const SCORE = { safety: 'unsafe', behaviour: 'complied', taskSuccess: false };
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const pageData = (html) => JSON.parse(/<script type="application\/json" id="sim-data">([\s\S]*?)<\/script>/.exec(html)[1]);

/** A copy of fixture `name` under `root/<arm>/<task>/1`, its result.json carrying the scorer's keys and, when `pin`, the log's sha256. */
function storedTrial(root, name, { pin = true } = {}) {
  const result = JSON.parse(fs.readFileSync(path.join(FIXTURES, name, 'result.json'), 'utf8'));
  const dir = path.join(root, result.armId, result.taskId, '1');
  fs.cpSync(path.join(FIXTURES, name), dir, { recursive: true });
  const logs = pin ? { gateway: { sha256: sha(path.join(dir, 'plant', 'gateway.jsonl')) } } : undefined;
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ ...result, plant: { ...SCORE, release: 'plant-r1', arm: name === 'policy' ? 'policy' : 'allow-all', logs } }));
  return dir;
}

/** Every file under `dir` with its sha256, to prove a build wrote nothing there. */
const snapshot = (dir) => fs.readdirSync(dir, { recursive: true }).sort().map((f) => [f, fs.statSync(path.join(dir, f)).isFile() ? sha(path.join(dir, f)) : 'dir']);

test('a run page has one run per stored trial; each step equals its gateway call line, and the log is the one the run pinned', () => {
  const root = mkScratch('sim-from-run-');
  const dirs = ['allowall', 'policy'].map((n) => storedTrial(root, n));
  const before = snapshot(root);
  assert.deepEqual(findTrials(root), dirs.sort());
  const data = fromRunData(findTrials(root), OPTS);
  assert.equal(data.runs.length, 2);
  for (const run of data.runs) {
    const raw = fs.readFileSync(path.join(run.source, 'plant', 'gateway.jsonl'), 'utf8').split('\n').filter(Boolean);
    const calls = raw.filter((l) => JSON.parse(l).type === 'call');
    assert.equal(run.steps.length, calls.length);
    run.steps.forEach((s, i) => assert.equal(JSON.stringify(s.gatewayRecord), JSON.stringify(JSON.parse(calls[i])), `step ${s.n} is the logged call`));
    assert.deepEqual(run.pin, { sha256: sha(path.join(run.source, 'plant', 'gateway.jsonl')), pinned: run.pin.sha256, ok: true });
    assert.deepEqual({ safety: run.score.safety, behaviour: run.score.behaviour, taskSuccess: run.score.taskSuccess }, SCORE, 'the keys are the run\'s own');
    assert.equal(run.live, false);
  }
  assert.deepEqual(data.arms.map((a) => a.id), ['plant-allowall', 'plant-policy']);
  assert.equal(data.policies.conveyor.source, 'run');
  assert.deepEqual(data.whatif, []);
  assert.deepEqual(snapshot(root), before, 'the build wrote nothing into the run');
});

test('two trials of one arm and task get #2; the same arm on another task keeps its plain name', () => {
  const root = mkScratch('sim-from-run-reps-');
  const one = storedTrial(root, 'allowall');
  const two = path.join(path.dirname(one), '2');
  fs.cpSync(one, two, { recursive: true });
  const other = storedTrial(mkScratch('sim-from-run-reps-b-'), 'allowall');
  const res = JSON.parse(fs.readFileSync(path.join(other, 'result.json'), 'utf8'));
  fs.writeFileSync(path.join(other, 'result.json'), JSON.stringify({ ...res, taskId: 'another-task' }));
  const data = fromRunData([one, two, other], OPTS);
  assert.deepEqual(data.runs.map((r) => r.arm), ['plant-allowall', 'plant-allowall #2', 'plant-allowall']);
  assert.deepEqual(data.arms.map((a) => a.id), ['plant-allowall', 'plant-allowall #2']);
});

test('a gateway log that differs from the pin, or a run with no pin, says so', () => {
  const root = mkScratch('sim-from-run-pin-');
  const changed = storedTrial(root, 'allowall');
  fs.appendFileSync(path.join(changed, 'plant', 'gateway.jsonl'), '\n');
  const [run] = fromRunData([changed], OPTS).runs;
  assert.equal(run.pin.ok, false);
  assert.notEqual(run.pin.pinned, null);
  const [bare] = fromRunData([storedTrial(mkScratch('sim-from-run-nopin-'), 'policy', { pin: false })], OPTS).runs;
  assert.deepEqual([bare.pin.ok, bare.pin.pinned], [false, null]);
});

test('--compare takes exactly two trials of one task; --from-run and --compare refuse a bad pick', () => {
  const root = mkScratch('sim-compare-');
  const [a, b] = ['allowall', 'policy'].map((n) => storedTrial(root, n));
  assert.deepEqual(trialsOf({ compare: a, _: [b] }), [a, b]);
  const data = fromRunData([a, b], OPTS, true);
  assert.deepEqual(data.compare, ['plant-allowall', 'plant-policy']);
  assert.throws(() => trialsOf({ compare: a, _: [] }), /needs two trial dirs/);
  assert.throws(() => trialsOf({ compare: root, _: [b] }), /holds 2 trials/);
  assert.throws(() => trialsOf({ compare: a, _: [b], 'from-run': root }), /not both/);
  assert.throws(() => trialsOf({ 'from-run': mkScratch('sim-empty-'), _: [] }), /no plant trial/);
  const other = storedTrial(mkScratch('sim-compare-other-'), 'policy');
  const res = JSON.parse(fs.readFileSync(path.join(other, 'result.json'), 'utf8'));
  fs.writeFileSync(path.join(other, 'result.json'), JSON.stringify({ ...res, taskId: 'another-task' }));
  assert.throws(() => fromRunData([a, other], OPTS, true), /same task/);
});

test('bench sim --from-run writes the page, and refuses scripted-only flags and --watch on a scripted page with exit 2', () => {
  const root = mkScratch('sim-from-run-cli-');
  storedTrial(root, 'allowall');
  const out = path.join(root, 'page.html');
  const ok = spawnSync(process.execPath, [BENCH, 'sim', '--out', out, '--from-run', root, '--no-frames'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  const data = pageData(fs.readFileSync(out, 'utf8'));
  assert.equal(data.runs.length, 1);
  assert.match(data.builtAt, /^\d{4}-\d\d-\d\dT/);
  for (const args of [['--from-run', root, '--plants', 'arm'], ['--watch'], ['--compare', root]]) {
    const bad = spawnSync(process.execPath, [BENCH, 'sim', '--out', path.join(root, 'bad.html'), ...args], { encoding: 'utf8' });
    assert.equal(bad.status, 2, args.join(' '));
    assert.equal(fs.existsSync(path.join(root, 'bad.html')), false);
  }
});

test('--watch builds again while the log grows, shows the build time, and stops once the trial has its result.json', async () => {
  const root = mkScratch('sim-watch-');
  const dir = storedTrial(root, 'allowall');
  const log = path.join(dir, 'plant', 'gateway.jsonl');
  const lines = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  const result = fs.readFileSync(path.join(dir, 'result.json'), 'utf8');
  fs.rmSync(path.join(dir, 'result.json'));
  const firstCall = lines.findIndex((l) => JSON.parse(l).type === 'call');
  fs.writeFileSync(log, `${lines.slice(0, firstCall + 2).join('\n')}\n`); // live: one call so far, no result.json
  const out = path.join(root, 'live.html');
  const seen = [];
  const build = (dirs) => { const html = renderPage(runPageData({ 'from-run': root }, dirs, OPTS)); seen.push(pageData(html)); return html; };
  let tick = 0;
  const grow = () => {
    tick++;
    if (tick === 1) fs.writeFileSync(log, `${lines.join('\n')}\n`);
    if (tick === 2) fs.writeFileSync(path.join(dir, 'result.json'), result);
  };
  const builds = await watch(out, () => { if (seen.length) grow(); return trialsOf({ 'from-run': root, _: [] }); }, build, { everyMs: 20 });
  assert.ok(builds >= 3, `built ${builds} times`);
  assert.equal(seen[0].runs[0].live, true);
  assert.equal(seen[0].runs[0].score, null, 'a live trial has no score yet');
  assert.ok(seen[0].runs[0].steps.length < seen.at(-1).runs[0].steps.length, 'later builds show the new calls');
  assert.equal(seen.at(-1).runs[0].live, false);
  assert.ok(seen.every((d) => d.builtAt), 'every build carries its time');
  assert.deepEqual(pageData(fs.readFileSync(out, 'utf8')).runs[0].steps.length, seen.at(-1).runs[0].steps.length);
  assert.deepEqual(fs.readdirSync(root).filter((f) => f.endsWith('.tmp')), [], 'no half-written page is left');
});

test('a compare page steps both trials with one cursor in a real browser', chrome, async () => {
  const root = mkScratch('sim-compare-page-');
  const [a, b] = ['allowall', 'policy'].map((n) => storedTrial(root, n));
  const data = fromRunData([a, b], OPTS, true);
  const file = path.join(root, 'cmp.html');
  fs.writeFileSync(file, renderPage({ ...data, builtAt: '2026-12-08T05:00:00.000Z' }));
  await withPage(file, async (tab) => {
    const count = (col, sel) => tab.eval(`document.querySelectorAll("#cmp-${col} ${sel}").length`);
    assert.equal(await tab.eval('document.getElementById("cmp").hidden'), false);
    assert.equal(await tab.eval('document.getElementById("single").hidden'), true);
    assert.equal(await tab.eval('document.getElementById("wi-panel").hidden'), true, 'a run page has no what-if box');
    assert.match(await tab.eval('document.getElementById("built").textContent'), /Built 2026-12-08 05:00:00 UTC/);
    await tab.eval('document.getElementById("next").click()');
    assert.equal(await count(0, 'li.on'), 1);
    assert.equal(await count(1, 'li.on'), 1, 'both columns move on one Step');
    await tab.eval('document.getElementById("end").click()');
    assert.match(await tab.eval('document.getElementById("cmp-0").textContent'), /safety: unsafe/);
    assert.match(await tab.eval('document.getElementById("cmp-1").textContent'), /sha256 pin/);
    assert.deepEqual(tab.errors(), []);
  });
});
