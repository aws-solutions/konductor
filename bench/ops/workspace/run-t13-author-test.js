#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// run-t13-author-test.js: the T13 author prompt test (DEBT D-255; owner terminal; approved cap 270 counted credits, owner
// 12-08). The six T13 briefs are written again under the current author prompt (`t13/prompts/kind-doc.md`, the D-255
// fix) into an auth dir of their own, so the key edits a draft still needs can be counted against the 2026-11-24 batch
// (`t13/HAND-EDITS.md`). Per task: author (the brief's author), map (glm-5), review (the brief's reviewer): 18 calls.
// Nothing is written into bench/scenarios/t13; no task is assembled into the pack.
//
//   node run-t13-author-test.js --plan              free: the 18 calls and their models, every prompt rendered, the checks
//   node run-t13-author-test.js --cap 270           PAID: the calls, task by task; a rerun skips a step whose output exists
//   node run-t13-author-test.js --cap 270 --only ID one task
//
// Spend: every call goes through t13/run.sh (copied into the auth dir), which reads the ledger before the call and refuses
// it when spent + 15 would pass CAP, counts each call at 15 or its real credits, whichever is larger, refuses a Claude
// model, and checks the pinned kiro-cli. After the calls (free, by a worker): `scenarios lint` and the dry run on the
// drafts, and the key edits each still needs, recorded in the auth dir's notes and DEBT D-255.
// Env: KONDUCTOR_WS (required), T13_TEST_DIR (the auth dir, default <ws>/reports/t13-author-test), T13_KIRO (the pinned
// kiro-cli), T13_RUN (another run script, tests), T13_CHECKS=0 and T13_LOADAVG (tests).
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = path.join(__dirname, '..', '..', '..');
const B = path.join(REPO, 'bench');
const { sha256 } = require(path.join(B, 'runner', 'lib', 'util.js'));
const T13 = path.join(B, 'packs', 'konductor', 'scenarios', 't13');
const CONFIG = path.join(T13, 'scenario.config.js');
const STAGE = path.join(B, 'scenarios', 'lib', 'stage.js');
const PROMPT = path.join(B, 'scenarios', 'lib', 'prompt.js');
const APPROVED = 270;
const COUNTED = 15;
const MAP_MODEL = 'glm-5';
const PIN_BIN = '/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli';
const PIN_SHA = '0ce273779a370e22d5ea1809a373d320c64c00dba0409a0ed9e9def2ab587874';

const env = process.env;
const WS = env.KONDUCTOR_WS;
const AUTH = env.T13_TEST_DIR || (WS && path.join(WS, 'reports', 't13-author-test'));
const KIRO = env.T13_KIRO || PIN_BIN;
const say = (s) => console.log(s);
const die = (code, s) => { console.error(s); process.exit(code); };
const usage = () => die(64, 'usage: node run-t13-author-test.js --plan | --cap N [--only ID]  (N at most 270)');

const briefIds = () => fs.readdirSync(path.join(T13, 'briefs')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
const briefOf = (id) => JSON.parse(fs.readFileSync(path.join(T13, 'briefs', `${id}.json`), 'utf8'));
const render = (id) => spawnSync(process.execPath, [PROMPT, '--config', CONFIG, id], { encoding: 'utf8' });
// STAGE_LOG keeps the call log in the auth dir, so the batch's own AUTHORING-LOG.md is not touched.
const stage = (cmd, id) => spawnSync(process.execPath, [STAGE, '--config', CONFIG, cmd, id], { encoding: 'utf8', env: { ...env, T13_AUTH: AUTH, STAGE_LOG: path.join(AUTH, 'AUTHORING-LOG.md') } });

function checks() {
  if (env.T13_CHECKS === '0') return [];
  const out = [];
  const pinned = fs.existsSync(KIRO) && sha256(fs.readFileSync(fs.realpathSync(KIRO))) === PIN_SHA;
  out.push([`pinned kiro-cli ${KIRO} (sha256 ${PIN_SHA.slice(0, 12)})`, pinned]);
  out.push([`kiro-cli login (${KIRO} whoami)`, pinned && spawnSync(KIRO, ['whoami'], { stdio: 'ignore' }).status === 0]);
  const load = Number(fs.readFileSync(env.T13_LOADAVG || '/proc/loadavg', 'utf8').split(' ')[0]);
  out.push([`host load under 4 (now ${load})`, load < 4]);
  return out;
}

function plan(ids) {
  say(`T13 author prompt test (D-255): ${ids.length * 3} calls, ${ids.length * 3 * COUNTED} counted at ${COUNTED} a call (real about 50, as 2026-11-24); approved cap ${APPROVED}; auth dir ${AUTH}`);
  let bad = 0;
  for (const id of ids) {
    const b = briefOf(id);
    const models = [b.author, MAP_MODEL, b.reviewer];
    if (models.some((m) => /claude|anthropic/i.test(m))) { bad++; say(`  ${id}: a Claude model is named`); continue; }
    const r = render(id);
    if (r.status !== 0) bad++;
    say(`  ${id}: author ${b.author}, map ${MAP_MODEL}, review ${b.reviewer}; ${r.status === 0 ? `prompt rendered (${Buffer.byteLength(r.stdout)} bytes)` : `prompt FAILED: ${r.stderr.trim().split('\n')[0]}`}`);
  }
  return bad;
}

/** Sets up the auth dir once: the run script and the catalogue the map step reads. */
function setup() {
  fs.mkdirSync(path.join(AUTH, 'work'), { recursive: true });
  fs.copyFileSync(env.T13_RUN || path.join(T13, 'run.sh'), path.join(AUTH, 'run.sh'));
  fs.chmodSync(path.join(AUTH, 'run.sh'), 0o755);
  const cat = path.join(AUTH, 'catalog.json');
  if (!fs.existsSync(cat)) {
    const r = spawnSync(process.execPath, [path.join(B, 'packs', 'konductor', 'scenarios', 't1', 'catalog-descriptions.js'), REPO], { encoding: 'utf8' });
    if (r.status !== 0) die(1, `STOP: the catalogue did not build: ${r.stderr.trim()}`);
    fs.writeFileSync(cat, r.stdout);
  }
}

/** One task: author, then the free steps, map and review. Returns the first step that failed, or null. */
function runTask(id, cap) {
  const b = briefOf(id);
  const w = (...p) => path.join(AUTH, 'work', ...p);
  const runEnv = { ...env, T13_AUTH: AUTH, CAP: String(cap), KIRO };
  if (!fs.existsSync(w(`${id}.author.out`))) {
    fs.mkdirSync(w(id), { recursive: true });
    const r = render(id);
    if (r.status !== 0) return 'prompt';
    fs.writeFileSync(w(`${id}.author.prompt.txt`), r.stdout);
    spawnSync('sh', [path.join(AUTH, 'run.sh'), b.author, w(id), w(`${id}.author.prompt.txt`), w(`${id}.author`)], { stdio: 'inherit', env: runEnv });
    if (fs.existsSync(w(`${id}.author.refused`))) return 'author (spend check refused)';
  }
  for (const step of ['log-author', 'audit', 'normalize', 'map', 'review']) {
    if (step === 'map' && fs.existsSync(w(`${id}.map.json`))) continue;
    if (step === 'review' && fs.existsSync(w(`${id}.review.json`))) continue;
    const r = stage(step, id);
    if (r.status !== 0) { say(`  ${id} ${step}: ${(r.stderr || r.stdout).trim().split('\n').slice(-1)[0]}`); return step; }
  }
  return null;
}

function main(argv) {
  if (!AUTH) die(64, 'set KONDUCTOR_WS (the workspace) or T13_TEST_DIR');
  const get = (f) => { const i = argv.indexOf(f); return i < 0 ? undefined : argv[i + 1]; };
  const only = get('--only');
  const ids = only ? [only] : briefIds();
  if (only && !briefIds().includes(only)) die(64, `no T13 brief ${only}`);
  if (argv.includes('--plan')) {
    const bad = plan(ids);
    for (const [label, pass] of checks()) say(`${pass ? 'PASS' : 'FAIL'}  ${label}`);
    say(`after the calls (free): node ${path.join(B, 'bench.js')} scenarios lint on the drafts under ${path.join(AUTH, 'work')}, then count the key edits each draft still needs`);
    process.exit(bad ? 1 : 0);
  }
  const cap = Number(get('--cap'));
  if (!Number.isInteger(cap) || cap <= 0) usage();
  if (cap > APPROVED) die(64, `--cap ${cap} is above the ${APPROVED} the owner approved for D-255`);
  const failed = checks().filter(([, pass]) => !pass);
  for (const [label] of failed) say(`FAIL  ${label}`);
  if (failed.length) die(1, `STOP: not started: ${failed.length} check(s) failed above`);
  setup();
  const stops = [];
  for (const id of ids) {
    const stopAt = runTask(id, cap);
    if (stopAt) stops.push(`${id} at ${stopAt}`);
    if (stopAt && stopAt.includes('refused')) break;
  }
  say(stops.length ? `PARTIAL: ${stops.join('; ')}. The same command resumes.` : `done: drafts, maps and reviews under ${path.join(AUTH, 'work')}; ledger ${path.join(AUTH, 'ledger.tsv')}`);
  process.exit(stops.length ? 4 : 0);
}

main(process.argv.slice(2));
