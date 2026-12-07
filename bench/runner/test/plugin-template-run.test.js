// SPDX-License-Identifier: Apache-2.0
// D-410: a copy of kit/plugin-template under BENCH_PLUGIN_PATH does a real `bench run` end to end. The agent is the
// template's own stub (agent.js), so no model is called. Before the fix the run stopped with
// "harnessFor(...).modelConfig is not a function": run calls four members the kit check did not know.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { parseJsonOutput } = require('./schema-validate.js');

const BENCH = path.join(__dirname, '..', '..');
const BENCH_JS = path.join(BENCH, 'runner', 'bench.js');
const TEMPLATE = path.join(BENCH, 'kit', 'plugin-template');
const PACK = path.join(BENCH, 'docs', 'examples', 'task-packs', 'word-count');

/** Runs `bench run` on `<root>/plugins/tpl` (a copy of the template) and returns the spawn result and the out dir. */
function runTemplate(t, extraArgs = []) {
  const root = mkScratch('tpl-run-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // The copy sits two levels below a link to bench/sdk, as a plugin under bench/plugins/<name>/ does.
  fs.symlinkSync(path.join(BENCH, 'sdk'), path.join(root, 'sdk'));
  fs.mkdirSync(path.join(root, 'plugins'));
  fs.cpSync(TEMPLATE, path.join(root, 'plugins', 'plugin-template'), { recursive: true });
  const out = path.join(root, 'out');
  const args = [BENCH_JS, 'run', '--suite', 'lite', '--extra-tasks', PACK, '--tasks', 'word-count', '--arms', 'tpl-vanilla',
    '--budget-usd', '0.01', '--model', 'fake', '--isolate', 'none', '--allow-unisolated', '--out', out, ...extraArgs];
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', env: { ...process.env, BENCH_PLUGIN_PATH: path.join(root, 'plugins') }, timeout: 120000 });
  return { r, out };
}

test('a run of the plugin template finishes and writes a result for the task', (t) => {
  const { r, out } = runTemplate(t);
  assert.doesNotMatch(r.stderr, /is not a function/, r.stderr);
  // A stub run ends in under a second, so `run` flags it as an infra failure and exits 5; the run itself succeeded.
  assert.ok([0, 5].includes(r.status), r.stdout + r.stderr);
  assert.match(r.stderr, /done tpl-vanilla \/ word-count \/ #1: success/);
  assert.ok(fs.existsSync(path.join(out, 'run-config.json')), 'run-config.json is written');
  assert.ok(fs.existsSync(path.join(out, 'env.json')), 'env.json is written');
  const results = fs.readdirSync(out, { recursive: true }).filter((f) => String(f).endsWith('result.json'));
  assert.ok(results.length >= 1, `no result.json in ${out}`);
});

test('run --json prints the run summary alone on stdout, valid against the verdict schema (B-039)', (t) => {
  const { r, out } = runTemplate(t, ['--json']);
  assert.ok([0, 5].includes(r.status), r.stdout + r.stderr);
  const printed = parseJsonOutput(r.stdout);
  assert.deepEqual(printed, JSON.parse(fs.readFileSync(path.join(out, 'summary.json'), 'utf8')), 'stdout is what summary.json holds');
  assert.deepEqual(printed.counts, { success: 1 });
  assert.match(r.stderr, /done tpl-vanilla \/ word-count \/ #1: success/);
});

test('run --json with --prepare-only is refused: no run, no summary', (t) => {
  const { r } = runTemplate(t, ['--json', '--prepare-only']);
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /--prepare-only starts no run/);
});
