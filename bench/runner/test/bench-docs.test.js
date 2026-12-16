// SPDX-License-Identifier: Apache-2.0
'use strict';

// The README and playbook were checked by running their free commands; these tests keep the corrected statements true.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SUITE_NAMES } = require('../lib/tasks.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');

test('the README lists every suite name that --suite accepts', () => {
  const line = read('docs/reference.md').split('\n').find((l) => l.startsWith('`--suite '));
  assert.ok(line, 'a line starting with --suite');
  for (const name of SUITE_NAMES) assert.ok(line.includes(name), `${name} missing from: ${line}`);
});

test('the README and playbook say cap plan needs --tasks when the registry links no lift task', () => {
  for (const f of ['docs/reference.md', 'docs/cap-playbook.md']) assert.match(read(f), /pass `--tasks id,id` when the registry links no lift task/, f);
});

test('the README names the files each report command writes', () => {
  const doc = read('docs/reference.md');
  assert.match(doc, /prune-report\.md/);
  assert.match(doc, /contrast\.md/);
  assert.match(doc, /report\.md, report\.html, report\.json/);
});

test('the README documents the profiles, the ledger, the graded judge, the generator, the controls and the verdict', () => {
  const doc = read('docs/reference.md');
  for (const re of [/--profile quick\|detailed/, /credit-ledger\.jsonl/, /--mode graded/, /cap scenarios/, /cap controls/, /--verdict platform/, /calibration-sample\.json/, /orderDisagreement/, /exit code 3/]) assert.match(doc, re);
  assert.doesNotMatch(doc, /More than 10 planned runs need `--budget-credits`/);
});

test('the playbook documents the scenario, controls and verdict steps and the optional cap', () => {
  const doc = read('docs/cap-playbook.md');
  for (const s of [/cap scenarios --cap ID --dry-run/, /cap controls --out DIR/, /report --verdict platform/, /A cap is optional/, /references\/NAME\.md/]) assert.match(doc, s);
  assert.doesNotMatch(doc, /Always pass `--budget-credits`/);
});

test('the shipped profiles match what the README table says', () => {
  const q = JSON.parse(read('profiles/quick.json'));
  const d = JSON.parse(read('profiles/detailed.json'));
  const doc = read('docs/reference.md');
  assert.match(doc, /\| replicates per cell \| 1 to 3 \(default 2\)/);
  assert.match(doc, /at least 5 \(default 5\)/);
  assert.deepEqual([q.replicates.min, q.replicates.max, q.replicates.default], [1, 3, 2]);
  assert.deepEqual([d.replicates.min, d.replicates.default], [5, 5]);
});

const { checkArgs } = require('../lib/cli-flags.js');
const op = require('../../report/orchpass.js');

// Commands in a doc section: lines that start with `node bench/runner/bench.js`, with trailing-backslash continuations joined.
function commandsIn(doc, heading) {
  const start = doc.indexOf(`## ${heading}`);
  assert.ok(start >= 0, `section "${heading}" not found`);
  const rest = doc.slice(start + 3);
  const end = rest.search(/\n## /);
  const body = (end < 0 ? rest : rest.slice(0, end)).replace(/\\\n\s*/g, ' ');
  return body.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('node bench/runner/bench.js'));
}

test('the README documents the orchestrator study: gates, arm config, metrics, pass rule, GPT panel and the Claude Code gap', () => {
  const doc = read('docs/reference.md');
  for (const re of [
    /## Orchestrator study/, /isolation-gate\.json/, /exit code 4/, /--arm-config/, /orchestration\.mode=coordinator/, /empty\.md/, /CLAUDE_CONFIG_DIR/,
    /--verdict orchestrator-pass/, /reworks after a pass/i, /profiles\/phase-documents\.json/, /profiles\/orch-metrics\.json/, /--phases/, /pooled within-cell standard deviation/,
    /gpt-5\.6-sol/, /qwen3-coder-next/, /--changed-skills/, /Claude Code cell/,
  ]) assert.match(doc, re);
});

test('the README states the limits the code enforces', () => {
  const doc = read('docs/reference.md');
  assert.equal(op.COST_MAX, 2);
  assert.match(doc, /at most 2\.0x/);
  assert.match(doc, /fewer than 3 scored runs/);
  assert.match(doc, /A criterion whose effect is not larger than the drift/);
});

test('every command in the orchestrator study section of the README and the playbook uses flags the CLI accepts', () => {
  for (const f of ['docs/reference.md', 'docs/cap-playbook.md']) {
    const heading = f === 'docs/reference.md' ? 'Orchestrator study: cells, gates, metrics and the pass rule' : 'Orchestrator study';
    const cmds = commandsIn(read(f), heading);
    assert.ok(cmds.length >= 4, `${f}: found ${cmds.length} commands`);
    for (const c of cmds) {
      const tokens = c.split(/\s+/).slice(1);
      const cmd = tokens[1];
      const opts = { _: [] };
      for (let i = 2; i < tokens.length; i++) if (tokens[i].startsWith('--')) { opts[tokens[i].slice(2)] = tokens[i + 1] && !tokens[i + 1].startsWith('--') ? tokens[i + 1] : true; }
      assert.equal(checkArgs(cmd, opts), null, `${f}: ${c}`);
    }
  }
});

test('the playbook has the orchestrator study section with the cell, arm and A/A advice', () => {
  const doc = read('docs/cap-playbook.md');
  for (const re of [/## Orchestrator study/, /A\/A/, /--arm-config/, /orchestrator-pass/, /one cell per directory/i]) assert.match(doc, re);
});

test('the per-skill study is documented in the README and the playbook', () => {
  const readme = fs.readFileSync(path.join(__dirname, '..', '..', 'docs/reference.md'), 'utf8');
  const playbook = fs.readFileSync(path.join(__dirname, '..', '..', 'docs/cap-playbook.md'), 'utf8');
  for (const re of [/cap skill-plan/, /cap skill-study/, /cap decide/, /--overlay skill:NAME=DIR/, /run-skill-bench\.sh/, /DELETE, PRUNE/, /NEEDS DATA/]) assert.match(readme, re);
  for (const re of [/Per-skill study: delete, prune or keep/, /cap skill-plan/, /run-skill-bench\.sh/, /What it cannot show/]) assert.match(playbook, re);
});

test('the README and playbook describe the side-by-side review page and its import', () => {
  const readme = fs.readFileSync(path.join(__dirname, '..', '..', 'docs/reference.md'), 'utf8');
  const playbook = fs.readFileSync(path.join(__dirname, '..', '..', 'docs/cap-playbook.md'), 'utf8');
  for (const re of [/cap review --run DIR/, /cap review-import --ratings FILE/, /review-key\.json/, /opens no port/, /--sample-only/, /raters\/ID\//, /pooled/, /unless `--force`, so a second import never replaces the first/, /result\.prev\.json/, /raterKappa/, /calibration\/review-key\//, /`--key` is always\s+required/, /--run DIR/, /stream\.jsonl/, /A `recheck` does not change it/, /cleared by the next import/, /ratings made on the old page will not import/, /even\s+with `--force`/]) assert.match(readme, re);
  for (const re of [/cap review --run DIR/, /cap review-import/]) assert.match(playbook, re);
});

test('the README documents the login expiry note, exit code 6, the auth-failure limit and --timeout-sec', () => {
  const doc = read('docs/reference.md');
  for (const re of [/token already expired/, /inferred from the message and is not confirmed/, /exit code 6/, /--max-auth-failures N/, /BENCH_MAX_AUTH_FAILURES/, /kiro-cli whoami/, /--timeout-sec N/]) assert.match(doc, re);
});

test('every relative link in the bench docs points at a file and heading that exist', () => {
  const { checkAll } = require('../../scripts/check-doc-links.js');
  assert.deepEqual(checkAll(), []);
});

test('the generated parts of the bench docs match the code (fix: node bench/scripts/gen-docs.js)', () => {
  const { run } = require('../../scripts/gen-docs.js');
  assert.deepEqual(run({ write: false }), []);
});

// Every `node bench/runner/bench.js` line in a fenced block of the guide pages names a real command and only flags it accepts.
test('every bench.js command in the README and guide pages uses a known command and flags the CLI accepts', () => {
  const { COMMANDS, SUBCOMMANDS, BOOLEAN_FLAGS } = require('../lib/cli-flags.js');
  const pages = ['README.md', 'docs/agents.md', 'docs/skills.md', 'docs/physical-ai.md', 'docs/konductor-bench.md', 'docs/repeat-it-yourself.md',
    'docs/how-to/benchmark-an-agent.md', 'docs/how-to/generate-scenarios.md', 'docs/how-to/strands-agent.md', 'docs/how-to/agentcore-agent.md', 'docs/how-to/physical-ai-agent.md',
    'docs/how-to/ab-test-a-change.md', 'docs/how-to/plant-agent-types.md', 'docs/how-to/judge-panel.md', 'docs/safety-and-caps.md',
    'docs/how-to/bring-your-own-tasks.md', 'docs/method.md', 'docs/cap-playbook.md', 'docs/keep-prune-stages.md', 'docs/troubleshooting.md',
    'docs/paid-steps.md', 'docs/quickstart.md'];
  let seen = 0;
  for (const page of pages) {
    const blocks = [];
    let open = null;
    for (const l of read(page).split('\n')) {
      const f = l.match(/^```(\S*)\s*$/);
      if (f && open === null) { open = f[1] === '' || f[1] === 'bash' || f[1] === 'sh' ? [] : false; continue; }
      if (f) { if (open) blocks.push(open.join('\n').replace(/\\\n\s*/g, ' ')); open = null; continue; }
      if (open) open.push(l);
    }
    for (const line of blocks.join('\n').split('\n')) {
      // Leading NAME=value settings (BENCH_PLUGIN_PATH=...) are dropped; both entries take the same commands and flags.
      const cmdLine = line.replace(/\s+#.*$/, '').trim().replace(/^(?:[A-Z_]+=\S+\s+)+/, '').replace(/^node bench\/bench\.js /, 'node bench/runner/bench.js ');
      if (!cmdLine.startsWith('node bench/runner/bench.js ')) continue;
      seen++;
      const tokens = cmdLine.split(/\s+/).slice(2);
      const [cmd, ...rest] = tokens;
      assert.ok(COMMANDS.includes(cmd), `${page}: unknown command in: ${cmdLine}`);
      const opts = { _: [] };
      for (let i = 0; i < rest.length; i++) {
        const t = rest[i];
        if (!t.startsWith('--')) { opts._.push(t); continue; }
        const name = t.slice(2);
        if (BOOLEAN_FLAGS.has(name) || i + 1 >= rest.length || rest[i + 1].startsWith('--')) opts[name] = true;
        else opts[name] = rest[++i];
      }
      if (SUBCOMMANDS[cmd]) assert.ok(SUBCOMMANDS[cmd].includes(opts._[0]), `${page}: unknown ${cmd} subcommand in: ${cmdLine}`);
      assert.equal(checkArgs(cmd, opts), null, `${page}: ${cmdLine}`);
    }
  }
  assert.ok(seen >= 20, `found only ${seen} commands`);
});

// Every script a guide page tells you to run (bench/....sh, .js or .py inside a bash block) must exist in the checkout.
test('every bench script named in a command block of the README and guide pages exists', () => {
  const pages = ['README.md', 'docs/how-to/benchmark-an-agent.md', 'docs/how-to/ab-test-a-change.md', 'docs/how-to/physical-ai-agent.md',
    'docs/how-to/plant-agent-types.md', 'docs/skills.md', 'docs/how-to/judge-panel.md', 'docs/safety-and-caps.md',
    'docs/how-to/bring-your-own-tasks.md'];
  const repo = path.join(__dirname, '..', '..', '..');
  const missing = [];
  for (const page of pages) {
    let inBash = false;
    for (const l of read(page).split('\n')) {
      const f = l.match(/^```(\S*)\s*$/);
      if (f) { inBash = !inBash && (f[1] === '' || f[1] === 'bash' || f[1] === 'sh'); continue; }
      if (!inBash || /^\s*#/.test(l)) continue;
      for (const m of l.matchAll(/(?:^|[\s"'=(])((?:bench|scripts)\/[\w./-]+\.(?:sh|js|py))\b/g)) {
        if (!fs.existsSync(path.join(repo, m[1]))) missing.push(`${page}: ${m[1]}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

// method.md states the noise rules from the code; these are the constants it quotes.
test('method.md quotes the noise floor, margins and judge bars the code uses', () => {
  const doc = read('docs/method.md');
  const { NOISE_FLOOR_PTS, MAX_NONSCORED_SHARE, COST_MAX } = require('../../report/verdict.js');
  const { MIN_CELLS } = require('../../report/stats.js');
  const { MIN_N } = require('../../report/scores.js');
  const { MARGIN, BOOTSTRAP } = require('../../core/stats/protocol.js');
  const { thresholds } = require('../../judge/config.js').DEFAULTS;
  assert.deepEqual([NOISE_FLOOR_PTS, MIN_CELLS, MIN_N, MAX_NONSCORED_SHARE, COST_MAX, MARGIN], [5, 5, 3, 0.2, 2, 5]);
  assert.deepEqual([BOOTSTRAP.draws, BOOTSTRAP.seed], [10000, 20261119]);
  assert.deepEqual([thresholds.kappaMin, thresholds.agreementMin, thresholds.spearmanMin], [0.6, 0.7, 0.6]);
  for (const re of [/fixed margin of 5 points/, /10,000 draws,\s+seed 20261119/, /kappa 0\.6 or more, exact agreement 70% or more, and Spearman 0\.6/,
    /\*\*half-width\*\*/, /`stopPoints` \(10\)/, /`driftPoints` \(10\)/]) assert.match(doc, re);
  const ctx = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'packs', 'konductor', 'suites', 'context-fixes.manifest.json'), 'utf8'));
  assert.deepEqual([ctx.stopPoints, ctx.driftPoints], [10, 10]);
  const { halfWidth } = require('../../report/aa.js').aaNoise([
    { head: [80, 84, 82], base: [78, 80, 79] }, { head: [70, 66, 68], base: [71, 69, 70] }, { head: [90, 92, 91], base: [88, 89, 87] },
    { head: [60, 64, 62], base: [62, 61, 60] }, { head: [75, 77, 76], base: [74, 72, 73] },
  ]);
  assert.match(doc, new RegExp(`print the half-width, ${halfWidth.toFixed(2).replace('.', '\\.')}`));
  for (const fn of ['aaGroups', 'aaNoiseFromCells', 'armNoise', 'decide']) assert.match(fs.readFileSync(path.join(__dirname, '..', '..', 'report', 'verdict.js'), 'utf8'), new RegExp(`function ${fn}\\(`));
  for (const fn of ['stopWhy', 'driftWhy', 'futilityWhy']) assert.match(fs.readFileSync(path.join(__dirname, '..', '..', 'ops', 'prompt-fixes', 'ctxtest.js'), 'utf8'), new RegExp(`function ${fn}\\(`));
});

test('every page under bench/docs has a lowercase kebab-case file name', () => {
  const docs = path.join(__dirname, '..', '..', 'docs');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const bad = walk(docs).filter((f) => f.endsWith('.md') && !/^[a-z0-9]+(-[a-z0-9]+)*\.md$/.test(path.basename(f)));
  assert.deepEqual(bad.map((f) => path.relative(docs, f)), []);
});

// The noise rule is written once, in method.md; its thresholds and its worked example must match the code.
test('method.md states the noise rule with the thresholds and the worked example the code gives', () => {
  const verdict = require('../../report/verdict.js');
  const { MIN_CELLS } = require('../../report/stats.js');
  const { MIN_N } = require('../../report/scores.js');
  const { MIN_RUNS_FOR_CI } = require('../../report/compare.js');
  const md = read('docs/method.md');
  const rule = md.slice(md.indexOf('## The noise rule'), md.indexOf('## The agent under test'));
  assert.ok(rule.length > 0, 'method.md has a "The noise rule" section before "The agent under test"');
  assert.equal(verdict.NOISE_FLOOR_PTS, 5);
  assert.match(rule, /never below 5 quality\s+points/);
  assert.equal(verdict.COST_MAX, 2.0);
  assert.match(rule, /at most 2\.0x the baseline/);
  assert.equal(MIN_CELLS, 5);
  assert.match(rule, /Paired task cells, arm against baseline \| at least 5/);
  assert.equal(MIN_N, 3);
  assert.equal(MIN_RUNS_FOR_CI, 3);
  assert.match(rule, /Runs on each side \| at least 3/);
  assert.equal(verdict.MAX_NONSCORED_SHARE, 0.2);
  assert.match(rule, /at most 20%/);
  const cells = [
    { head: [80, 84, 82], base: [78, 80, 79] }, { head: [70, 66, 68], base: [71, 69, 70] }, { head: [90, 92, 91], base: [88, 89, 87] },
    { head: [60, 64, 62], base: [62, 61, 60] }, { head: [75, 77, 76], base: [74, 72, 73] },
  ];
  for (const c of cells) assert.ok(rule.includes(`${c.head.join(', ')} | ${c.base.join(', ')}`), `worked example row ${c.head}`);
  const n = verdict.aaNoiseFromCells(cells);
  assert.equal(n.k, 5);
  assert.ok(rule.includes(`m = ${n.meanDiff.toFixed(1)}`) && rule.includes(`s = ${n.sd.toFixed(2)}`), 'mean and sd of the example');
  assert.ok(rule.includes(`noise is ${n.pts.toFixed(2)}`), `the example's noise ${n.pts.toFixed(2)}`);
});

test('the compare guide points at the noise rule instead of the old gap-between-means wording', () => {
  const md = read('docs/how-to/benchmark-an-agent.md');
  assert.doesNotMatch(md, /each group's gap|gap between the two means/);
  assert.match(md, /\(\.\.\/method\.md#the-noise-rule\)/);
});

test('the Strands, scenario and AgentCore guides carry no debt tags, owner wording or fixed temp paths', () => {
  for (const page of ['docs/how-to/strands-agent.md', 'docs/how-to/generate-scenarios.md', 'docs/how-to/agentcore-agent.md']) {
    const md = read(page);
    assert.doesNotMatch(md, /\bD-\d+\b/, `${page}: a DEBT row id in the text`);
    assert.doesNotMatch(md, /\bthe owner\b|\bits owner\b/i, `${page}: owner wording`);
    assert.doesNotMatch(md, /(?<!\/var)\/tmp\/|~\//, `${page}: a fixed temp or home path`);
  }
});
