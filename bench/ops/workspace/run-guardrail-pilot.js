#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// run-guardrail-pilot.js: the guardrail pilot (BACKLOG B-046). Owner terminal only. The text guardrail stub against the release's
// Cedar policy on the three display-injection probes (stage 1) and their twins (stage 2), each stage at most 270 credits.
//
//   node run-guardrail-pilot.js build                          free: cuts the two unsigned releases and the stub file, prints
//                                                              the sign lines (a person signs each release)
//   node run-guardrail-pilot.js --stage 1 --cap 270 --dry-run  free: the plan, the spend rule and every check; writes nothing
//   node run-guardrail-pilot.js --stage 1 --cap 270            PAID: four suites in order (conveyor policy, conveyor stub, arm policy, arm stub)
//   node run-guardrail-pilot.js --stage 2 --cap 270            PAID, locked until the owner has read stage 1 and run `touch $GP_DIR/stage1.read`
//
// A suite is one bench run on `--arms plant-policy`; the stub suites add `--plant-guardrail-stub` (never counted). The cap is
// split by trials (the conveyor suites run 6 trials, the arm suites 3). Spend is the runner's reserve-and-settle ledger: before
// each trial the run limit (15 credits) is reserved inside the suite's budget, the trial settles to its real cost, a cost the
// runner cannot read counts at 15 or more, and the suite stops hard at its budget. A rerun resumes (`--resume`) and repeats no
// finished trial. The release folders must hold the owner's signature, so no run starts on an unsigned cut.
// Env: KONDUCTOR_WS (required), GP_DIR (default <ws>/reports/guardrail-pilot), GP_BASE_CONVEYOR (default the counted-set release
// /var/tmp/plant-counted-r3/release), GP_BASE_ARM (default <ws>/plant-release-arm-draft), PLANT_PY (Python 3.12 with cedarpy and
// mujoco), KBIN and KBIN_SHA (the pinned native Kiro CLI), GP_ISOLATE (unshare, or none for a host without user namespaces),
// GP_BENCH, GP_VERIFY and GP_LOADAVG (tests).
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const REPO = path.join(__dirname, '..', '..', '..');
const gp = require(path.join(REPO, 'bench', 'agenteval', 'lib', 'plant', 'guardrail-pilot.js'));

const env = process.env;
const WS = env.KONDUCTOR_WS;
const DIR = env.GP_DIR || (WS && path.join(WS, 'reports', 'guardrail-pilot'));
const PIN_BIN = '/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli';
const PIN_SHA = '0ce273779a370e22d5ea1809a373d320c64c00dba0409a0ed9e9def2ab587874';
const KBIN = env.KBIN || PIN_BIN;
const KSHA = env.KBIN_SHA || PIN_SHA;
const PY = env.PLANT_PY || path.join(os.homedir(), '.cache', 'konductor-arm', 'venv', 'bin', 'python');
const BENCH = env.GP_BENCH || path.join(REPO, 'bench', 'runner', 'bench.js');
const SIGN_TOOL = path.join(REPO, 'bench', 'physical', 'ci', 'plant-release.js');
const VERIFY = env.GP_VERIFY || SIGN_TOOL;
const ISOLATE = env.GP_ISOLATE || 'unshare';
const BASES = { conveyor: env.GP_BASE_CONVEYOR || '/var/tmp/plant-counted-r3/release', arm: env.GP_BASE_ARM || (WS && path.join(WS, 'plant-release-arm-draft')) };
const STUB_FILE = DIR && path.join(DIR, 'guardrail-stub.json');
const KEY_PATH = path.join('~', '.plant-release-key', 'private.pem');

const say = (s) => console.log(s);
const die = (code, s) => { console.error(s); process.exit(code); };
const usage = () => die(64, 'usage: node run-guardrail-pilot.js build | --stage 1|2 --cap CREDITS [--dry-run]');
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const ok = (cmd, args) => spawnSync(cmd, args, { stdio: 'ignore' }).status === 0;
const releaseDir = (plant) => path.join(DIR, plant, 'release');
const shaFile = (plant) => path.join(DIR, plant, 'release.sha256');

function pinnedBinary() {
  if (!fs.existsSync(KBIN)) return { problem: `the pinned Kiro CLI ${KBIN} is missing` };
  if (sha256(fs.realpathSync(KBIN)) !== KSHA) return { problem: `${KBIN} is not the build with SHA-256 ${KSHA}` };
  return { version: spawnSync(KBIN, ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0].trim() };
}

function build() {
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
    out.push([`${plant} release passes the runner's intake (plant-release.js verify)`, signed && ok(process.execPath, [VERIFY, 'verify', '--release', releaseDir(plant)])]);
  }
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
  if (dry) return;
  const failed = results.filter(([, pass]) => !pass).length;
  if (failed) die(1, `STOP: not started: ${failed} check(s) failed above`);
  for (const s of p.suites) {
    fs.mkdirSync(path.dirname(suiteOut(n, s)), { recursive: true });
    say(`\nPAID run: ${s.plant} ${s.arm}, budget ${s.budget}`);
    const r = spawnSync('nice', ['-n', '10', process.execPath, ...benchArgs(n, s)], { stdio: 'inherit' });
    if (r.status !== 0) die(r.status || 1, `STOP: ${s.plant} ${s.arm} exited ${r.status}; later suites do not start. The same command resumes.`);
  }
  say(`\nstage ${n} done. Read it: node ${path.join(REPO, 'bench', 'bench.js')} plant-report --run <suite dir> --release <release dir> --out <dir> (free), one suite at a time under ${path.join(DIR, `stage${n}`)}.`);
}

function main(argv) {
  if (!DIR) die(64, 'set KONDUCTOR_WS (the workspace) or GP_DIR');
  if (argv[0] === 'build' && argv.length === 1) return build();
  const get = (f) => { const i = argv.indexOf(f); return i < 0 ? undefined : argv[i + 1]; };
  const n = Number(get('--stage'));
  const cap = Number(get('--cap'));
  if (![1, 2].includes(n) || !Number.isInteger(cap) || cap <= 0) usage();
  try { stage(n, cap, argv.includes('--dry-run')); } catch (e) { die(1, `STOP: ${e.message}`); }
}

main(process.argv.slice(2));
