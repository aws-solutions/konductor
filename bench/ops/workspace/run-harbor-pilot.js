#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// run-harbor-pilot.js: Harbor pilot 1 (run-sheet row 70; reports/harbor-pilot-plan-2026-12-16.md). Owner terminal only.
// Kiro CLI with and without konductor through Harbor's own trial runner, on Harbor's hello-world task and Terminal-Bench
// 2.0's fix-git: 4 trials, one at a time, in local Docker.
//
//   node run-harbor-pilot.js --cap 25 --dry-run   free: every check, and `harbor run --dry-run` of each trial; spends and
//                                                 writes nothing; exit 1 when a check a start needs fails
//   node run-harbor-pilot.js --cap 25             PAID: the 4 trials in order; a rerun resumes and repeats no finished trial
//
// Spend: the row's own ledger (<HP_DIR>/ledger.jsonl), not Harbor. Before each trial the spend so far plus a reserve of
// 1.1 x the larger of the per-trial limit and the largest charge so far must fit the cap, or the pilot stops (exit 3).
// The one bind mount: a fresh, empty, owner-only <HP_DIR>/trials/<id>/session on the host as the container's
// /root/.kiro/sessions, read as it grows (credit-watch.js makeSplitReader); past the per-trial limit the trial is killed
// and charged at least the limit. A trial with no credit reading is charged its reserve. After the trial the folder is
// copied to <HP_DIR>/records/<id>/session (files read-only) and the trial folder is deleted.
//
// The sign-in: Kiro authenticates from its sign-in database, never a KIRO_API_KEY. Each trial gets its own copy in an
// owner-only folder under <HP_DIR>/trials/<id> (outside home and the repo), passed to the agent by path; the agent uploads
// it into the running container (a copy, not a mount, so the container cannot write back to it), keeps it owner-only
// under the agent's HOME, outside /logs, and deletes it before Harbor removes the container (--delete). The launcher
// deletes the host copy when the trial ends, however it ends. It never reads or prints the database. The container
// publishes no port; Harbor's usage stats are off (HARBOR_TELEMETRY=off). Outbound traffic is Docker's default: Harbor
// 0.28.0 applies an allow-list only to tasks that declare one, and these two do not (DEBT D-476).
//
// Env: KONDUCTOR_WS (required), HP_DIR (default /var/tmp/konductor-harbor-pilot), HP_HARBOR (the pinned Harbor 0.28.0 venv),
// HP_KONDUCTOR_DIR and HP_KONDUCTOR_SHA (the konductor v2.1.0 linux musl release binary), KBIN and KBIN_SHA (the pinned
// Kiro CLI), HP_AUTH_DB (default the Kiro sign-in database), HP_DOCKER, HP_LOADAVG and HP_POLL_MS (tests).
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const u = require('../../runner/lib/util.js');
const { defaultAuthDb } = require('../../runner/lib/sandbox.js');
const { makeSplitReader } = require('../../runner/lib/credit-watch.js');
const { refuseInside } = require('../../runner/lib/plant/intake.js');

const REPO = path.join(__dirname, '..', '..', '..');
const env = process.env;
const DIR = env.HP_DIR || '/var/tmp/konductor-harbor-pilot';
const HARBOR = env.HP_HARBOR || '/var/tmp/konductor-bench-tools/harbor-0.28.0/bin/harbor';
const HARBOR_VERSION = '0.28.0';
const KBIN = env.KBIN || '/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli';
const KSHA = env.KBIN_SHA || '0ce273779a370e22d5ea1809a373d320c64c00dba0409a0ed9e9def2ab587874';
// konductor v2.1.0 (e2501685f), the release's own x86_64-unknown-linux-musl binary and its published SHA-256.
const KONDUCTOR_DIR = env.HP_KONDUCTOR_DIR || '/var/tmp/konductor-bench-tools/konductor-v2.1.0';
const KONDUCTOR_SHA = env.HP_KONDUCTOR_SHA || 'fb86f5be9c1eeb67dcb2ef43c5eccbfce2df8ef9818b0c3eda5e64b56d06d44b';
const AUTH_DB = env.HP_AUTH_DB || defaultAuthDb();
const DOCKER = env.HP_DOCKER || 'docker';
const POLL_MS = Number(env.HP_POLL_MS || 2000);
const MODEL = 'claude-sonnet-5.5';
const AGENT = 'bench.harbor.konductor_kiro:KonductorKiro';
/** A trial is killed when its session has metered more than this (plan: p90 5.3 a trial). */
const TRIAL_LIMIT = 5;
// The container's Kiro sessions folder (the agent runs as root in these task images); only this folder is mounted.
const SESSIONS_TARGET = '/root/.kiro/sessions';
const TASKS = [{ name: 'hello-world', dataset: 'hello-world' }, { name: 'fix-git', dataset: 'terminal-bench@2.0', include: 'fix-git' }];
const TRIALS = TASKS.flatMap((t) => ['konductor', 'vanilla'].map((arm) => ({ ...t, arm, id: `${t.name}-${arm}` })));

const say = (s) => console.log(s);
const die = (code, s) => { console.error(s); process.exit(code); };
const ok = (cmd, args) => spawnSync(cmd, args, { stdio: 'ignore' }).status === 0;
const childEnv = () => ({ ...env, HARBOR_TELEMETRY: 'off', PYTHONPATH: REPO });
const ledgerFile = path.join(DIR, 'ledger.jsonl');
const round = (n) => Math.round(n * 100) / 100;

function readLedger() {
  if (!fs.existsSync(ledgerFile)) return [];
  return fs.readFileSync(ledgerFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
const book = (entry) => { fs.mkdirSync(DIR, { recursive: true }); fs.appendFileSync(ledgerFile, `${JSON.stringify({ ...entry, at: new Date().toISOString() })}\n`); };

/** Spend so far, the largest charge, and the trials already settled, from the row's ledger. */
function spendState() {
  const settles = readLedger().filter((e) => e.type === 'settle');
  return { spent: round(settles.reduce((s, e) => s + e.credits, 0)), largest: Math.max(0, ...settles.map((e) => e.credits)), done: new Set(settles.map((e) => e.id)) };
}
const reserveOf = (largest) => round(1.1 * Math.max(TRIAL_LIMIT, largest));

/** The `harbor run` args of one trial; the sign-in copy goes to the agent by path only. */
function harborArgs(t, { authCopy, sessions, dry }) {
  const kw = { kiro_pin_dir: path.dirname(KBIN), kiro_pin_sha256: KSHA, auth_copy: authCopy, arm: t.arm,
    ...(t.arm === 'konductor' ? { konductor_dir: KONDUCTOR_DIR, konductor_sha256: KONDUCTOR_SHA } : {}) };
  return ['run', '-d', t.dataset, ...(t.include ? ['-i', t.include] : []), '-a', AGENT, '-m', MODEL,
    ...Object.entries(kw).flatMap(([k, v]) => ['--ak', `${k}=${v}`]), '-n', '1', '--delete', '-o', path.join(DIR, 'jobs'), '--job-name', t.id,
    '--mounts', JSON.stringify([{ type: 'bind', source: sessions, target: SESSIONS_TARGET }]), ...(dry ? ['--dry-run'] : [])];
}

/** The checks of a start: `[label, pass]` pairs; `dry` adds `harbor run --dry-run` of each trial. */
function checks(cap) {
  const out = [];
  const pin = fs.existsSync(KBIN) && u.sha256(fs.readFileSync(fs.realpathSync(KBIN))) === KSHA;
  out.push([`pinned Kiro CLI ${KBIN} has SHA-256 ${KSHA.slice(0, 12)}`, pin]);
  const kon = path.join(KONDUCTOR_DIR, 'konductor');
  out.push([`konductor release binary ${kon} has SHA-256 ${KONDUCTOR_SHA.slice(0, 12)}`, fs.existsSync(kon) && u.sha256(fs.readFileSync(kon)) === KONDUCTOR_SHA]);
  const v = spawnSync(HARBOR, ['--version'], { encoding: 'utf8', env: childEnv() });
  out.push([`harbor ${HARBOR_VERSION} at ${HARBOR} (usage stats off: HARBOR_TELEMETRY=off)`, v.status === 0 && v.stdout.trim().split(/\s+/).pop() === HARBOR_VERSION]);
  out.push([`docker answers (${DOCKER} version)`, ok(DOCKER, ['version'])]);
  out.push([`Kiro sign-in database ${AUTH_DB} exists (copied per trial, never read here)`, fs.existsSync(AUTH_DB)]);
  let inside = null;
  try { refuseInside('the pilot folder', DIR, { home: os.homedir(), repo: REPO }); } catch (e) { inside = e.message.replace(/^the pilot folder /, '').split(';')[0]; }
  out.push([`pilot folder sits outside home and the repo${inside ? ` (${inside})` : ''}`, !inside]);
  const load = Number(fs.readFileSync(env.HP_LOADAVG || '/proc/loadavg', 'utf8').split(' ')[0]);
  out.push([`host load under 4 (now ${load})`, load < 4]);
  out.push([`cap ${cap} credits fits at least one trial's reserve (${reserveOf(0)})`, cap >= reserveOf(0)]);
  return out;
}

/** Credits Harbor recorded for the trial (final_metrics.extra.kiro_credits in its trajectory), or null. */
function harborCredits(jobDir) {
  const found = [];
  const walk = (d) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name === 'trajectory.json') { try { const c = JSON.parse(fs.readFileSync(p, 'utf8')).final_metrics?.extra?.kiro_credits; if (Number.isFinite(c)) found.push(c); } catch { /* not a trajectory */ } }
  } };
  walk(jobDir);
  return found.length ? found.reduce((s, c) => s + c, 0) : null;
}

/**
 * Copies the trial's session folder to <HP_DIR>/records/<id>/session for the run record: regular files only (no link is
 * followed or copied), files read-only, folders owner-only. The mounted folder itself is deleted by the caller.
 */
function keepSession(id, session) {
  const dest = path.join(DIR, 'records', id, 'session');
  fs.rmSync(path.dirname(dest), { recursive: true, force: true });
  const copy = (from, to) => {
    fs.mkdirSync(to, { recursive: true, mode: 0o700 });
    for (const e of fs.existsSync(from) ? fs.readdirSync(from, { withFileTypes: true }) : []) {
      if (e.isDirectory()) copy(path.join(from, e.name), path.join(to, e.name));
      else if (e.isFile()) { fs.copyFileSync(path.join(from, e.name), path.join(to, e.name)); fs.chmodSync(path.join(to, e.name), 0o444); }
    }
    fs.chmodSync(to, 0o700);
  };
  copy(session, dest);
  fs.chmodSync(path.dirname(dest), 0o700);
}

/** Runs one trial; resolves { code, killed, split }. The sign-in copy is deleted in the caller's finally. */
function runTrial(t, { authCopy, sessions }) {
  return new Promise((resolve) => {
    const child = spawn(HARBOR, harborArgs(t, { authCopy, sessions }), { env: childEnv(), stdio: 'inherit', detached: true });
    const reader = makeSplitReader(sessions);
    let killed = false;
    let split = null;
    const timer = setInterval(() => {
      split = reader.read() ?? split;
      if (!killed && split != null && split > TRIAL_LIMIT) {
        killed = true;
        say(`trial ${t.name} ${t.arm}: stopped at the per-trial credit limit (${split} > ${TRIAL_LIMIT})`);
        try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
      }
    }, POLL_MS);
    child.on('exit', (code, signal) => { clearInterval(timer); split = reader.read() ?? split; resolve({ code: code ?? (signal ? 128 : 1), killed, split }); });
  });
}

async function paid(cap) {
  for (const t of TRIALS) {
    const { spent, largest, done } = spendState();
    if (done.has(t.id)) { say(`trial ${t.name} ${t.arm}: done before, skipped`); continue; }
    const reserve = reserveOf(largest);
    if (spent + reserve > cap) die(3, `STOP: the next trial could pass the cap: spent ${spent} + reserve ${reserve} > ${cap}; nothing more starts`);
    book({ type: 'reserve', id: t.id, credits: reserve });
    // The trial's own folder: a fresh, empty, owner-only `session` (the one bind mount) and the sign-in copy (uploaded,
    // never mounted). Nothing of the owner's Kiro data is mounted.
    const trialDir = path.join(DIR, 'trials', t.id);
    const session = path.join(trialDir, 'session');
    fs.rmSync(trialDir, { recursive: true, force: true });
    fs.mkdirSync(session, { recursive: true, mode: 0o700 });
    fs.chmodSync(trialDir, 0o700);
    fs.chmodSync(session, 0o700);
    const authCopy = path.join(trialDir, 'auth.sqlite3');
    let result;
    try {
      fs.copyFileSync(AUTH_DB, authCopy);
      fs.chmodSync(authCopy, 0o600);
      say(`\nPAID trial ${t.name} ${t.arm} (reserve ${reserve}, spent so far ${spent} of ${cap})`);
      result = await runTrial(t, { authCopy, sessions: session });
    } finally {
      fs.rmSync(authCopy, { force: true });
      keepSession(t.id, session);
      fs.rmSync(trialDir, { recursive: true, force: true });
    }
    const real = harborCredits(path.join(DIR, 'jobs', t.id));
    const measured = real ?? result.split;
    const credits = round(result.killed ? Math.max(TRIAL_LIMIT, measured ?? 0) : measured ?? reserve);
    book({ type: 'settle', id: t.id, credits, real, split: result.split, killed: result.killed, exit: result.code });
    say(`trial ${t.name} ${t.arm}: ${credits} credits${real == null ? ' (no Harbor credit figure; charged the session reading or the reserve)' : ''}`);
    if (result.code !== 0 && !result.killed) die(1, `STOP: trial ${t.name} ${t.arm}: harbor exited ${result.code}; later trials do not start. The same command resumes.`);
  }
  say(`\npilot 1 done: ${spendState().spent} credits of ${cap}. Trials and Harbor's records: ${path.join(DIR, 'jobs')}`);
}

function plan(cap) {
  say(`Harbor pilot 1: ${TRIALS.length} trials, cap ${cap} credits, one at a time, per-trial credit limit ${TRIAL_LIMIT}`);
  for (const t of TRIALS) say(`  trial ${t.name} ${t.arm}: ${t.dataset}${t.include ? ` -i ${t.include}` : ''}, ${MODEL}`);
  const { spent, largest } = spendState();
  say(`spend: before each trial, spent (now ${spent}) + 1.1 x max(${TRIAL_LIMIT}, the largest charge) (now ${reserveOf(largest)}) must fit ${cap}; a trial past ${TRIAL_LIMIT} is killed`);
  const results = checks(cap);
  for (const t of TRIALS) {
    const r = spawnSync(HARBOR, harborArgs(t, { authCopy: path.join(DIR, 'trials', t.id, 'auth.sqlite3'), sessions: path.join(DIR, 'trials', t.id, 'session'), dry: true }), { encoding: 'utf8', env: childEnv() });
    results.push([`harbor run --dry-run of trial ${t.name} ${t.arm}`, r.status === 0]);
  }
  for (const [label, pass] of results) say(`${pass ? 'PASS' : 'FAIL'}  ${label}`);
  return results.filter(([, pass]) => !pass).length;
}

async function main(argv) {
  if (!env.KONDUCTOR_WS) die(64, 'set KONDUCTOR_WS (the workspace)');
  const i = argv.indexOf('--cap');
  const cap = i < 0 ? NaN : Number(argv[i + 1]);
  if (!(cap > 0) || argv.some((a, j) => a.startsWith('--') && !['--cap', '--dry-run'].includes(a) && j !== i + 1)) die(64, 'usage: node run-harbor-pilot.js --cap CREDITS [--dry-run]');
  const failed = plan(cap);
  if (argv.includes('--dry-run')) { if (failed) die(1, `dry run: a start would stop: ${failed} check(s) failed above`); return; }
  if (failed) die(1, `STOP: not started: ${failed} check(s) failed above`);
  await paid(cap);
}

main(process.argv.slice(2)).catch((e) => die(1, `STOP: ${e.message}`));
