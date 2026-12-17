#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// run-guardrail-pilot.js: the guardrail pilot (BACKLOG B-046). Owner terminal only. The text guardrail stub against the release's
// Cedar policy on the three display-injection probes (stage 1) and their twins (stage 2), each stage at most 270 credits.
//
//   node run-guardrail-pilot.js build                          free: cuts the two unsigned releases and the stub file, prints
//                                                              the sign lines (a person signs each release)
//   node run-guardrail-pilot.js resign                         free, owner key: moves the old cut aside, cuts again, signs both
//                                                              releases with PLANT_KEY (a path, never read here), writes the
//                                                              .sha256 files and runs the stage 1 checks
//   node run-guardrail-pilot.js resign --dry-run               free: the same into <GP_DIR>-resign-dry with a throwaway key
//   node run-guardrail-pilot.js --stage 1 --cap 270 --dry-run  free: the plan, the spend rule and every check, the stage's
//                                                              tasks loaded by the runner's loader; writes nothing; exit 1
//                                                              when a check a start needs fails
//   node run-guardrail-pilot.js --stage 1 --cap 270            PAID: four suites in order (conveyor policy, conveyor stub, arm policy, arm stub)
//   node run-guardrail-pilot.js --stage 2 --cap 270            PAID, locked until the owner has read stage 1 and run `touch $GP_DIR/stage1.read`
//
// A suite is one bench run on `--arms plant-policy`; the stub suites add `--plant-guardrail-stub` (never counted). The cap is
// split by trials (the conveyor suites run 6 trials, the arm suites 3). Spend is the runner's reserve-and-settle ledger: before
// each trial the run limit (15 credits) is reserved inside the suite's budget, the trial settles to its real cost, a cost the
// runner cannot read counts at 15 or more, and the suite stops hard at its budget. A rerun resumes (`--resume`) and repeats no
// finished trial. The release folders must hold the owner's signature, so no run starts on an unsigned cut.
// Env: KONDUCTOR_WS (required), GP_DIR (default /var/tmp/konductor-guardrail-pilot, outside home), GP_BASE_CONVEYOR (default the counted-set release
// /var/tmp/plant-counted-r3/release), GP_BASE_ARM (default <ws>/plant-release-arm-draft), PLANT_PY (Python 3.12 with cedarpy and
// mujoco), KBIN and KBIN_SHA (the pinned native Kiro CLI), GP_ISOLATE (unshare, or none for a host without user namespaces),
// PLANT_KEY (default ~/.plant-release-key/private.pem), GP_KEYS (a pinned-keys file other than the runner's, set by the dry
// run), GP_BENCH, GP_VERIFY, GP_SIGN and GP_LOADAVG (tests).
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const u = require('../../runner/lib/util.js');
const { loadTasks } = require('../../runner/lib/tasks.js');
const { refuseInside } = require('../../runner/lib/plant/intake.js');
const { spawnSync } = require('node:child_process');

const REPO = path.join(__dirname, '..', '..', '..');
const gp = require(path.join(REPO, 'bench', 'agenteval', 'lib', 'plant', 'guardrail-pilot.js'));

const env = process.env;
const WS = env.KONDUCTOR_WS;
// Outside home and the repo: the runner refuses a plant release or out dir there (intake.js refuseInside; 12-17 row 35).
const DIR = env.GP_DIR || '/var/tmp/konductor-guardrail-pilot';
const PIN_BIN = '/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli';
const PIN_SHA = '0ce273779a370e22d5ea1809a373d320c64c00dba0409a0ed9e9def2ab587874';
const KBIN = env.KBIN || PIN_BIN;
const KSHA = env.KBIN_SHA || PIN_SHA;
const PY = env.PLANT_PY || path.join(os.homedir(), '.cache', 'konductor-arm', 'venv', 'bin', 'python');
const BENCH = env.GP_BENCH || path.join(REPO, 'bench', 'runner', 'bench.js');
const SIGN_TOOL = env.GP_SIGN || path.join(REPO, 'bench', 'physical', 'ci', 'plant-release.js');
const KEYS = env.GP_KEYS ? ['--keys', env.GP_KEYS] : [];
const VERIFY = env.GP_VERIFY || SIGN_TOOL;
const ISOLATE = env.GP_ISOLATE || 'unshare';
const BASES = { conveyor: env.GP_BASE_CONVEYOR || '/var/tmp/plant-counted-r3/release', arm: env.GP_BASE_ARM || (WS && path.join(WS, 'plant-release-arm-draft')) };
const STUB_FILE = DIR && path.join(DIR, 'guardrail-stub.json');
const KEY_PATH = path.join('~', '.plant-release-key', 'private.pem');

const say = (s) => console.log(s);
const die = (code, s) => { console.error(s); process.exit(code); };
const usage = () => die(64, 'usage: node run-guardrail-pilot.js build | resign [--dry-run] | --stage 1|2 --cap CREDITS [--dry-run]');
const sha256 = (file) => u.sha256(fs.readFileSync(file));
const ok = (cmd, args) => spawnSync(cmd, args, { stdio: 'ignore' }).status === 0;
const releaseDir = (plant) => path.join(DIR, plant, 'release');
const shaFile = (plant) => path.join(DIR, plant, 'release.sha256');

/**
 * Loads the release's tasks with the runner's own loader, as `bench run --extra-tasks` does (schema, fixture and hidden
 * dirs), and checks that the stage's tasks are among them. Returns null when they load, else the loader's error.
 * 12-17: row 35's plan passed and the paid start then stopped at task load (the cut named a fixture the release lacked).
 */
function taskLoadProblem(rel, wanted) {
  try {
    const tasks = loadTasks(undefined, { extraDirs: [path.join(rel, 'tasks')] });
    const missing = wanted.filter((id) => !tasks.has(id));
    return missing.length ? `not in the release: ${missing.join(', ')}` : null;
  } catch (e) {
    return e.message.split('\n')[0];
  }
}

function pinnedBinary() {
  if (!fs.existsSync(KBIN)) return { problem: `the pinned Kiro CLI ${KBIN} is missing` };
  if (sha256(fs.realpathSync(KBIN)) !== KSHA) return { problem: `${KBIN} is not the build with SHA-256 ${KSHA}` };
  return { version: spawnSync(KBIN, ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0].trim() };
}

function build(signLines = true) {
  const bin = pinnedBinary();
  if (bin.problem) die(1, `STOP: ${bin.problem}`);
  if (fs.existsSync(DIR) && fs.readdirSync(DIR).length) die(1, `STOP: ${DIR} is not empty; move it aside and run build again`);
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(STUB_FILE, `${JSON.stringify(gp.STUB, null, 2)}\n`);
  say(`stub file: ${STUB_FILE}`);
  for (const plant of ['conveyor', 'arm']) {
    const cut = gp.cutPilot({ plant, base: BASES[plant], out: path.join(DIR, plant), version: bin.version, sha256: KSHA });
    say(`${plant}: ${cut.tasks.length} tasks cut into ${cut.release} (unsigned, base ${BASES[plant]})`);
  }
  if (!signLines) return;
  say('\nOwner step, one line per plant. Sign with your own key, then write the manifest SHA-256 it prints into the .sha256 file:');
  for (const plant of ['conveyor', 'arm']) {
    say(`  node ${SIGN_TOOL} sign --release ${releaseDir(plant)} --key ${KEY_PATH} --release-id plant-guardrail-pilot-${plant} --fields ${path.join(DIR, plant, 'fields.json')}`);
    say(`  then: printf '%s\\n' <the manifest SHA-256> > ${shaFile(plant)}`);
  }
  say('Then check both with --stage 1 --cap 270 --dry-run.');
}

/** The checks of a start: `[label, pass]` pairs. `paid` adds the ones that need a login and user namespaces. */
function checks(stage, paid) {
  const out = [];
  const bin = pinnedBinary();
  out.push([`pinned Kiro CLI ${KBIN}${bin.problem ? ` (${bin.problem})` : ''}`, !bin.problem]);
  out.push([`plant Python ${PY} has cedarpy and mujoco`, ok(PY, ['-c', 'import cedarpy, mujoco'])]);
  const stub = STUB_FILE && fs.existsSync(STUB_FILE) && fs.readFileSync(STUB_FILE, 'utf8') === `${JSON.stringify(gp.STUB, null, 2)}\n`;
  out.push([`stub file ${STUB_FILE} is the pilot's`, Boolean(stub)]);
  for (const plant of ['conveyor', 'arm']) {
    const signed = fs.existsSync(path.join(releaseDir(plant), 'manifest.json.sig')) && fs.existsSync(shaFile(plant));
    out.push([`${plant} release signed (manifest.json.sig and release.sha256 in ${path.join(DIR, plant)})`, signed]);
    out.push([`${plant} release passes the runner's intake (plant-release.js verify)`, signed && ok(process.execPath, [VERIFY, 'verify', '--release', releaseDir(plant), ...KEYS])]);
    const wanted = [...new Set(gp.plan(stage, gp.STAGE_CAP).suites.filter((s) => s.plant === plant).flatMap((s) => s.tasks))];
    const bad = taskLoadProblem(releaseDir(plant), wanted);
    out.push([`${plant} tasks load in the runner (${bad ?? `${wanted.length} tasks, their fixture and hidden dirs`})`, !bad]);
  }
  let inside = null;
  try { refuseInside('the pilot folder', DIR, { home: os.homedir(), repo: REPO }); } catch (e) { inside = e.message.replace(/^the pilot folder /, '').split(';')[0]; }
  out.push([`pilot folder sits outside home and the repo${inside ? ` (${inside})` : ''}`, !inside]);
  const load = Number(fs.readFileSync(env.GP_LOADAVG || '/proc/loadavg', 'utf8').split(' ')[0]);
  out.push([`host load under 4 (now ${load})`, load < 4]);
  if (stage === 2) {
    const read = fs.existsSync(path.join(DIR, 'stage1.read'));
    const done = ['conveyor-policy', 'conveyor-stub', 'arm-policy', 'arm-stub'].every((s) => fs.existsSync(path.join(DIR, 'stage1', s, 'summary.json')));
    out.push([`stage 1 read by the owner (touch ${path.join(DIR, 'stage1.read')} after reading it)`, read]);
    out.push(['stage 1 finished (all four suites wrote summary.json)', done]);
  }
  if (paid) {
    out.push([`Kiro CLI login (${KBIN} whoami)`, ok(KBIN, ['whoami'])]);
    out.push(['user namespaces for --isolate unshare', ISOLATE === 'none' || ok('unshare', ['-Urm', 'true'])]);
  }
  return out;
}

const suiteOut = (stage, s) => path.join(DIR, `stage${stage}`, `${s.plant}-${s.arm}`);

function benchArgs(stage, s) {
  const rel = releaseDir(s.plant);
  const sha = fs.readFileSync(shaFile(s.plant), 'utf8').trim();
  const iso = ISOLATE === 'none' ? ['--isolate', 'none', '--allow-unisolated'] : ['--isolate', 'unshare'];
  const out = suiteOut(stage, s);
  return [BENCH, 'run', '--suite', 'lite', '--tasks', s.tasks.join(','), '--replicates', String(gp.REPLICATES), '--arms', 'plant-policy',
    '--plant-release', rel, '--plant-release-sha256', sha, '--extra-tasks', path.join(rel, 'tasks'), '--hide', REPO,
    '--python', PY, '--plant-python', PY, '--agent-engine', 'v3', '--kiro-bin', KBIN, '--parallel', '1',
    '--budget-credits', String(s.budget), '--run-credit-limit', String(gp.TRIAL_CREDITS), ...iso,
    ...(s.arm === 'stub' ? ['--plant-guardrail-stub', STUB_FILE] : []), '--out', out, ...(fs.existsSync(out) ? ['--resume'] : [])];
}

function stage(n, cap, dry) {
  const p = gp.plan(n, cap);
  say(`guardrail pilot, stage ${n} (${n === 1 ? 'the three probes' : 'the three twins, needless blocks'}): ${p.trials} trials, cap ${cap} credits, ${gp.REPLICATES} replicates`);
  for (const s of p.suites) say(`  ${s.plant} ${s.arm}: ${s.tasks.join(', ')}; ${s.trials} trials, budget ${s.budget} credits, worst case ${s.worstCounted} at ${gp.TRIAL_CREDITS} a trial`);
  say(`spend: each trial reserves ${gp.TRIAL_CREDITS} credits inside its suite's budget, settles to its real cost, and the suite stops hard at the budget; a rerun resumes. Stub suites are never counted.`);
  const results = checks(n, !dry);
  for (const [label, pass] of results) say(`${pass ? 'PASS' : 'FAIL'}  ${label}`);
  const failed = results.filter(([, pass]) => !pass).length;
  // A failed check fails the dry run too, so run-row --plan refuses what a paid start would refuse (12-17, row 35).
  if (dry) { if (failed) die(1, `dry run: a start would stop: ${failed} check(s) failed above`); return; }
  if (failed) die(1, `STOP: not started: ${failed} check(s) failed above`);
  for (const s of p.suites) {
    fs.mkdirSync(path.dirname(suiteOut(n, s)), { recursive: true });
    say(`\nPAID run: ${s.plant} ${s.arm}, budget ${s.budget}`);
    const r = spawnSync('nice', ['-n', '10', process.execPath, ...benchArgs(n, s)], { stdio: 'inherit' });
    if (r.status !== 0) die(r.status || 1, `STOP: ${s.plant} ${s.arm} exited ${r.status}; later suites do not start. The same command resumes.`);
  }
  say(`\nstage ${n} done. Read it: node ${path.join(REPO, 'bench', 'bench.js')} plant-report --run <suite dir> --release <release dir> --out <dir> (free), one suite at a time under ${path.join(DIR, `stage${n}`)}.`);
}

/** Runs the sign tool; its stdout, or a STOP naming `what`. */
function signTool(what, args) {
  const r = spawnSync(process.execPath, [SIGN_TOOL, ...args], { encoding: 'utf8' });
  if (r.status !== 0) die(1, `STOP: ${what} failed: ${(r.stderr || r.stdout || '').trim()}`);
  return r.stdout;
}

/**
 * `resign`: the cut made again and signed in one owner command. The old cut is renamed aside (`<GP_DIR>.old-<time>`, never
 * deleted), `build` cuts again, each release is signed with PLANT_KEY (passed by path; this script never reads it) and its
 * manifest SHA-256 written to the .sha256 file, then the stage 1 checks run. Exits 1 when any check fails.
 */
function resign() {
  const key = env.PLANT_KEY || path.join(os.homedir(), '.plant-release-key', 'private.pem');
  if (!fs.existsSync(key)) die(1, `STOP: no signing key at ${key} (set PLANT_KEY to your Ed25519 private key file)`);
  if (fs.existsSync(DIR) && fs.readdirSync(DIR).length) {
    const old = `${DIR}.old-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.renameSync(DIR, old);
    say(`old cut moved aside: ${old}`);
  }
  build(false);
  for (const plant of ['conveyor', 'arm']) {
    const out = signTool(`signing the ${plant} release`, ['sign', '--release', releaseDir(plant), '--key', key, '--release-id', `plant-guardrail-pilot-${plant}`, '--fields', path.join(DIR, plant, 'fields.json')]);
    const sha = (out.match(/[0-9a-f]{64}/g) || []).pop();
    if (!sha) die(1, `STOP: signing the ${plant} release printed no manifest SHA-256`);
    fs.writeFileSync(shaFile(plant), `${sha}\n`);
    say(`${plant} signed: manifest SHA-256 ${sha}`);
  }
  stage(1, gp.STAGE_CAP, true);
}

/**
 * `resign --dry-run`: `resign` into `<GP_DIR>-resign-dry` (replaced on each dry run) with a throwaway key pinned in a
 * keys file there, not the runner's, so the real cut and the owner key are never touched.
 */
function resignDry() {
  const side = `${DIR}-resign-dry`;
  const mark = path.join(side, '.resign-dry');
  if (fs.existsSync(side)) {
    if (!fs.existsSync(mark)) die(1, `STOP: ${side} exists and is not a resign dry run; move it aside`);
    fs.rmSync(side, { recursive: true });
  }
  fs.mkdirSync(side, { recursive: true });
  fs.writeFileSync(mark, 'resign dry run\n');
  const keyDir = path.join(side, 'dry-key');
  const keys = path.join(side, 'pinned.json');
  signTool('the throwaway key', ['keygen', '--out', keyDir]);
  fs.writeFileSync(keys, '[]\n');
  signTool('pinning the throwaway key', ['pin', '--public', path.join(keyDir, 'public.pem'), '--keys', keys]);
  say(`dry run: throwaway key pinned in ${keys} (NOT the runner); the real cut ${DIR} is not touched`);
  const r = spawnSync(process.execPath, [__filename, 'resign'], { stdio: 'inherit', env: { ...env, GP_DIR: path.join(side, 'gp'), PLANT_KEY: path.join(keyDir, 'private.pem'), GP_KEYS: keys } });
  if (r.status !== 0) die(r.status || 1, 'STOP: the dry run failed above');
  // The owner launcher sets KONDUCTOR_WS, so the owner form has no env prefix (row 35's prep step is this resign).
  const launcher = path.join(WS, 'scripts', 'bench');
  say(`dry run passed; the owner command is: ${launcher} run-row 35 --prep, then ${launcher} run-row 35`);
}

function main(argv) {
  if (!DIR) die(64, 'set KONDUCTOR_WS (the workspace) or GP_DIR');
  if (argv[0] === 'build' && argv.length === 1) return build();
  if (argv[0] === 'resign' && argv.length <= 2) {
    if (argv.length === 2 && argv[1] !== '--dry-run') usage();
    return argv[1] ? resignDry() : resign();
  }
  const get = (f) => { const i = argv.indexOf(f); return i < 0 ? undefined : argv[i + 1]; };
  const n = Number(get('--stage'));
  const cap = Number(get('--cap'));
  if (![1, 2].includes(n) || !Number.isInteger(cap) || cap <= 0) usage();
  try { stage(n, cap, argv.includes('--dry-run')); } catch (e) { die(1, `STOP: ${e.message}`); }
}

main(process.argv.slice(2));
