#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// run-harbor-pilot.js: the Harbor pilots (run-sheet rows 70, 72a and 72; reports/harbor-pilot-plan-2026-12-16.md). Owner
// terminal only. Kiro CLI with and without konductor through Harbor's own trial runner, one trial at a time, in local Docker.
// Row 70 (no --tasks): Harbor's hello-world task and Terminal-Bench 2.0's fix-git, 4 trials. Rows 72a and 72: the tasks of
// a --tasks file (bench/harbor/tb2-pilot-2.json: each task's folder in Harbor's task cache and its digest, checked by the
// plan), --reps N times each (rep by rep, each task's konductor arm first), with --trial-limit as the per-trial limit.
//
//   node run-harbor-pilot.js --cap 25 --dry-run   free: every check, `harbor run --dry-run` of each trial, and a real
//                                                 build, start and stop of each task's container with Harbor's no-model
//                                                 `nop` agent (envCheck); spends nothing and writes only its docker config
//                                                 and <HP_DIR>/env-check; exit 1 when a check fails. A paid start runs it too.
//   node run-harbor-pilot.js --cap 25             PAID: the 4 trials in order; a rerun resumes and repeats no finished trial
//   node run-harbor-pilot.js --cap 25 --again     PAID: a fresh round (startRound): the old jobs and records are set aside,
//                                                 all 4 trials run again, and the old spend still counts against the cap
//
// Spend: the row's own ledger (<HP_DIR>/ledger.jsonl), not Harbor. Before each trial the spend so far plus a reserve of
// 1.1 x the larger of the per-trial limit and the largest charge so far must fit the cap, or the pilot stops (exit 3).
// The one bind mount: a fresh, empty, owner-only <HP_DIR>/trials/<id>/session on the host as the container's
// /root/.kiro/sessions, read as it grows (credit-watch.js makeSplitReader); past the per-trial limit the trial is killed
// and charged at least the limit. A trial with no credit reading is charged its reserve, unless Harbor's record shows the
// agent never started (0). A failed trial stops the pilot and is asked again by a rerun. After the trial the folder is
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
// Kiro CLI), HP_COMPOSE, HP_COMPOSE_SHA, HP_BUILDX and HP_BUILDX_SHA (the pinned docker compose and buildx plugins, found
// through <HP_DIR>/docker-config),
// HP_AUTH_DB (default the Kiro sign-in database), HP_DOCKER, HP_LOADAVG and HP_POLL_MS (tests).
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
// The bench host's pinned kiro-cli and konductor release binary (agent-container.js PINS, shared with run --isolate container).
const { PINS } = require('../../runner/lib/agent-container.js');
const KBIN = env.KBIN || PINS.kiroBin;
const KSHA = env.KBIN_SHA || PINS.kiroSha256;
const KONDUCTOR_DIR = env.HP_KONDUCTOR_DIR || PINS.konductorDir;
const KONDUCTOR_SHA = env.HP_KONDUCTOR_SHA || PINS.konductorSha256;
// v2.1.0's content for the konductor arm, built on the host from the local tag (stageKonductor), so a trial never fetches it.
const KONDUCTOR_COMMIT = 'e2501685f439edef7321a1b2890fbe63aea0224d';
const KONDUCTOR_SRC = env.HP_KONDUCTOR_SRC || path.join(DIR, `konductor-src-${KONDUCTOR_COMMIT.slice(0, 12)}`);
const AUTH_DB = env.HP_AUTH_DB || defaultAuthDb();
const DOCKER = env.HP_DOCKER || 'docker';
// Docker Compose v5.8.1, the release's own docker-compose-linux-x86_64 and its published SHA-256: Harbor builds each task
// with `docker compose`, which this host's docker lacks (12-18). It is found through a DOCKER_CONFIG of the pilot's own,
// never ~/.docker.
const COMPOSE = env.HP_COMPOSE || '/var/tmp/konductor-bench-tools/docker-cli/cli-plugins/docker-compose';
const COMPOSE_SHA = env.HP_COMPOSE_SHA || 'cf2713394ca63900da5d00e0be12045634cea93a504e1ab2f2ae24eed7f2d359';
// Docker buildx v0.39.1 (buildx-v0.39.1.linux-amd64 and its checksums.txt SHA-256), beside compose: `compose build` needs
// buildx 0.17 or later, and the host's is 0.12.2-m.2 (12-18). A plugin in cliPluginsExtraDirs wins over the system one.
const BUILDX = env.HP_BUILDX || path.join(path.dirname(COMPOSE), 'docker-buildx');
const BUILDX_SHA = env.HP_BUILDX_SHA || '903090816da68f8bc1a2ff5346dd163a5adacfce4548d003c75df42cd47a9bf4';
const BUILDX_MIN = [0, 17];
const POLL_MS = Number(env.HP_POLL_MS || 2000);
const MODEL = 'claude-sonnet-5.5';
const AGENT = 'bench.harbor.konductor_kiro:KonductorKiro';
// The container's Kiro sessions folder (the agent runs as root in these task images); only this folder is mounted.
const SESSIONS_TARGET = '/root/.kiro/sessions';
// A --tasks file names each task by its folder under Harbor's own task cache (`harbor download ... --cache`), so a trial
// runs it from disk (-p) and never fetches it.
const HARBOR_CACHE = env.HP_HARBOR_CACHE || path.join(os.homedir(), '.cache', 'harbor', 'tasks');
const ROW70_TASKS = [{ name: 'hello-world', dataset: 'hello-world' }, { name: 'fix-git', dataset: 'terminal-bench@2.0', include: 'fix-git' }];
// Set by main from the arguments: row 70's two tasks by default, or a --tasks file with --reps and --trial-limit.
let LABEL = 'pilot 1';
let TASKS = ROW70_TASKS;
let TRIALS = [];
/** A trial is killed when its session has metered more than this (row 70's plan: p90 5.3 a trial); --trial-limit sets it. */
let TRIAL_LIMIT = 5;

/**
 * Reps x tasks x arms, rep by rep and each task's konductor arm first. Rep 1 keeps the plain id `<task>-<arm>`, so a
 * 1-rep round is the first rep of a later --reps 3 run of the same folder, and row 70's ledger ids stay as they were.
 */
const trialsOf = (tasks, reps) => Array.from({ length: reps }, (_, i) => i + 1).flatMap((rep) => tasks.flatMap((t) => ['konductor', 'vanilla']
  .map((arm) => ({ ...t, arm, rep, id: rep === 1 ? `${t.name}-${arm}` : `${t.name}-${arm}-r${rep}` }))));
const nameOf = (t) => `${t.name} ${t.arm}${t.rep > 1 ? ` rep ${t.rep}` : ''}`;
/** A task's Harbor source: its cached folder (-p) for a --tasks file, else the registry dataset (-d, -i). */
const sourceArgs = (t) => (t.path ? ['-p', t.path] : ['-d', t.dataset, ...(t.include ? ['-i', t.include] : [])]);

/** The tasks of a --tasks file ({ label?, tasks: [{ name, dir, digest }] }), each at its folder in HARBOR_CACHE. */
function readTasks(file) {
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(list.tasks) || !list.tasks.length) throw new Error(`${file}: no tasks`);
  return { label: list.label || path.basename(file, '.json'), tasks: list.tasks.map((t) => {
    if (!/^[\w.-]+$/.test(t.name || '') || typeof t.dir !== 'string' || t.dir.split('/').includes('..') || !/^[0-9a-f]{64}$/.test(t.digest || '')) throw new Error(`${file}: task ${JSON.stringify(t.name)} needs a name, a dir inside the cache and a digest`);
    return { name: t.name, path: path.join(HARBOR_CACHE, t.dir), digest: t.digest };
  }) };
}

const say = (s) => console.log(s);
const die = (code, s) => { console.error(s); process.exit(code); };
const ok = (cmd, args) => spawnSync(cmd, args, { stdio: 'ignore' }).status === 0;
const DOCKER_CONFIG = path.join(DIR, 'docker-config');
const childEnv = () => ({ ...env, HARBOR_TELEMETRY: 'off', PYTHONPATH: REPO, DOCKER_CONFIG });
const ledgerFile = path.join(DIR, 'ledger.jsonl');

/** Writes the pilot's own docker config (owner-only): only cliPluginsExtraDirs, the folder of the pinned compose plugin. */
function writeDockerConfig() {
  fs.mkdirSync(DOCKER_CONFIG, { recursive: true, mode: 0o700 });
  fs.chmodSync(DOCKER_CONFIG, 0o700);
  fs.writeFileSync(path.join(DOCKER_CONFIG, 'config.json'), `${JSON.stringify({ cliPluginsExtraDirs: [path.dirname(COMPOSE)] })}\n`, { mode: 0o600 });
}
const round = (n) => Math.round(n * 100) / 100;

function readLedger() {
  if (!fs.existsSync(ledgerFile)) return [];
  return fs.readFileSync(ledgerFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
const book = (entry) => { fs.mkdirSync(DIR, { recursive: true }); fs.appendFileSync(ledgerFile, `${JSON.stringify({ ...entry, at: new Date().toISOString() })}\n`); };

/**
 * Spend so far, the largest charge, and the trials done, from the row's ledger. A `void` line takes back the settles of
 * its trial written before it (an annotated reversal: the ledger is never edited); a `failed` settle counts its credits
 * but does not make its trial done, so a rerun asks it again.
 */
function spendState() {
  const settles = [];
  // A `round` line (--again) starts a fresh round: earlier trials are no longer done, but their credits still count.
  let since = 0;
  for (const e of readLedger()) {
    if (e.type === 'settle') settles.push(e);
    else if (e.type === 'round') since = settles.length;
    // A void takes back its trial's settles in the current round only: an earlier round's charges stand.
    else if (e.type === 'void') for (let i = settles.length - 1; i >= since; i -= 1) if (settles[i].id === e.id) settles.splice(i, 1);
  }
  return { spent: round(settles.reduce((s, e) => s + e.credits, 0)), largest: Math.max(0, ...settles.map((e) => e.credits)), done: new Set(settles.slice(since).filter((e) => !e.failed).map((e) => e.id)) };
}

/**
 * --again (run-row 70 --again): moves the earlier round's Harbor jobs and session records to <HP_DIR>/set-aside/<stamp>/
 * with a NOTE.md (never deleted), and books a `round` line, so all 4 trials run fresh while the old spend still counts.
 */
function startRound() {
  const { spent } = spendState();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const aside = path.join(DIR, 'set-aside', stamp);
  fs.mkdirSync(aside, { recursive: true, mode: 0o700 });
  const moved = ['jobs', 'records'].filter((d) => fs.existsSync(path.join(DIR, d)));
  for (const d of moved) fs.renameSync(path.join(DIR, d), path.join(aside, d));
  const note = `--again: the ${TRIALS.length} earlier trials (${spent} credits) are set aside in ${aside}; their credits still count against the cap, and all ${TRIALS.length} trials run fresh`;
  fs.writeFileSync(path.join(aside, 'NOTE.md'), `# Harbor ${LABEL} round set aside ${stamp}\n\n${note}.\nMoved here: ${moved.join(', ') || 'nothing'}. The ledger keeps every earlier line. These files are kept, never deleted.\n`);
  book({ type: 'round', note, setAside: aside, spentBefore: spent });
  say(note);
}

/**
 * The agent a trial's Kiro session ran: the last `agentType` (or `agentName`) value in its messages.jsonl files under
 * `dir`, or null. Row 70 (12-18) read `default-v2` in both arms, so the konductor arm had not run konductor.
 * shortcut: a text match on Kiro's session lines, not a schema; upgrade when Kiro documents the session format.
 */
function sessionAgent(dir) {
  let agent = null;
  const walk = (d) => { for (const e of fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }) : []) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name === 'messages.jsonl') for (const m of fs.readFileSync(p, 'utf8').matchAll(/"agent(?:Type|Name)":"([^"]+)"/g)) agent = m[1];
  } };
  walk(dir);
  return agent;
}

/** Harbor's result.json of each trial under a job folder (one level down), as read. */
function trialResults(jobDir) {
  const out = [];
  for (const e of fs.existsSync(jobDir) ? fs.readdirSync(jobDir, { withFileTypes: true }) : []) {
    const f = path.join(jobDir, e.name, 'result.json');
    if (e.isDirectory() && fs.existsSync(f)) { try { out.push(JSON.parse(fs.readFileSync(f, 'utf8'))); } catch { /* not a result */ } }
  }
  return out;
}
const reserveOf = (largest) => round(1.1 * Math.max(TRIAL_LIMIT, largest));

/** The `harbor run` args of one trial; the sign-in copy goes to the agent by path only. */
function harborArgs(t, { authCopy, sessions, dry }) {
  const kw = { kiro_pin_dir: path.dirname(KBIN), kiro_pin_sha256: KSHA, auth_copy: authCopy, arm: t.arm,
    ...(t.arm === 'konductor' ? { konductor_dir: KONDUCTOR_DIR, konductor_sha256: KONDUCTOR_SHA, konductor_src: KONDUCTOR_SRC } : {}) };
  return ['run', ...sourceArgs(t), '-a', AGENT, '-m', MODEL,
    ...Object.entries(kw).flatMap(([k, v]) => ['--ak', `${k}=${v}`]), '-n', '1', '--delete', '-o', path.join(DIR, 'jobs'), '--job-name', t.id,
    '--mounts', JSON.stringify([{ type: 'bind', source: sessions, target: SESSIONS_TARGET }]), ...(dry ? ['--dry-run'] : [])];
}

/** The MCP server SHA-256 of the staged konductor content when its ready mark matches the binary, else null. */
function stagedMcp() {
  try {
    const ready = JSON.parse(fs.readFileSync(path.join(KONDUCTOR_SRC, '.ready'), 'utf8'));
    const mcp = path.join(KONDUCTOR_SRC, 'mcp', 'target', 'release', 'skill-lookup-mcp');
    return ready.commitSha === KONDUCTOR_COMMIT && fs.existsSync(mcp) && u.sha256(fs.readFileSync(mcp)) === ready.mcpSha256 ? ready.mcpSha256 : null;
  } catch { return null; }
}

/**
 * Stages konductor v2.1.0's content in KONDUCTOR_SRC once, free and with no network: `git archive` of the tag, its
 * skill-lookup MCP server built offline (cargo), and `synth` by the pinned release binary; the konductor arm's trial
 * uploads it and installs `--from` it. Returns the MCP server's SHA-256, or null when it cannot be built (the plan fails).
 * HP_KONDUCTOR_STAGE_BUILD=0 never builds (tests).
 */
function stageKonductor() {
  const ready = stagedMcp();
  if (ready || env.HP_KONDUCTOR_STAGE_BUILD === '0') return ready;
  const sb = require('../../runner/lib/sandbox.js');
  const work = `${KONDUCTOR_SRC}.building`;
  try {
    fs.rmSync(work, { recursive: true, force: true });
    sb.exportRef(REPO, KONDUCTOR_COMMIT, work);
    sb.buildMcp(work, { cargoTarget: path.join(DIR, 'cargo-target'), cargoOnline: false });
    sb.synthArm(path.join(KONDUCTOR_DIR, 'konductor'), work);
    const mcpSha256 = u.sha256(fs.readFileSync(path.join(work, 'mcp', 'target', 'release', 'skill-lookup-mcp')));
    fs.writeFileSync(path.join(work, '.ready'), `${JSON.stringify({ commitSha: KONDUCTOR_COMMIT, mcpSha256 })}\n`);
    fs.rmSync(KONDUCTOR_SRC, { recursive: true, force: true });
    fs.renameSync(work, KONDUCTOR_SRC);
    return mcpSha256;
  } catch (e) {
    say(`konductor content: ${e.message.split('\n')[0].slice(0, 300)}`);
    return null;
  }
}

/** The checks of a start: `[label, pass]` pairs; `dry` adds `harbor run --dry-run` of each trial. */
function checks(cap) {
  const out = [];
  const mcp = stageKonductor();
  out.push([`konductor v2.1.0 content staged from the local tag (${KONDUCTOR_COMMIT.slice(0, 12)}), mcp server SHA-256 ${mcp ? mcp.slice(0, 12) : 'missing'}, in ${KONDUCTOR_SRC}`, Boolean(mcp)]);
  const pin = fs.existsSync(KBIN) && u.sha256(fs.readFileSync(fs.realpathSync(KBIN))) === KSHA;
  out.push([`pinned Kiro CLI ${KBIN} has SHA-256 ${KSHA.slice(0, 12)}`, pin]);
  const kon = path.join(KONDUCTOR_DIR, 'konductor');
  out.push([`konductor release binary ${kon} has SHA-256 ${KONDUCTOR_SHA.slice(0, 12)}`, fs.existsSync(kon) && u.sha256(fs.readFileSync(kon)) === KONDUCTOR_SHA]);
  const v = spawnSync(HARBOR, ['--version'], { encoding: 'utf8', env: childEnv() });
  out.push([`harbor ${HARBOR_VERSION} at ${HARBOR} (usage stats off: HARBOR_TELEMETRY=off)`, v.status === 0 && v.stdout.trim().split(/\s+/).pop() === HARBOR_VERSION]);
  out.push([`docker answers (${DOCKER} version)`, ok(DOCKER, ['version'])]);
  out.push([`docker compose plugin ${COMPOSE} has SHA-256 ${COMPOSE_SHA.slice(0, 12)}`, fs.existsSync(COMPOSE) && u.sha256(fs.readFileSync(COMPOSE)) === COMPOSE_SHA]);
  writeDockerConfig();
  out.push([`docker compose answers (${DOCKER} compose version, DOCKER_CONFIG ${DOCKER_CONFIG})`, spawnSync(DOCKER, ['compose', 'version'], { stdio: 'ignore', env: childEnv() }).status === 0]);
  out.push([`docker buildx plugin ${BUILDX} has SHA-256 ${BUILDX_SHA.slice(0, 12)}`, fs.existsSync(BUILDX) && u.sha256(fs.readFileSync(BUILDX)) === BUILDX_SHA]);
  const bx = spawnSync(DOCKER, ['buildx', 'version'], { encoding: 'utf8', env: childEnv() });
  const bxv = bx.status === 0 ? (/\bv?(\d+)\.(\d+)\.\d+\S*/.exec(bx.stdout.split(/\s+/)[1] || '') || null) : null;
  const bxOk = Boolean(bxv) && (Number(bxv[1]) > BUILDX_MIN[0] || (Number(bxv[1]) === BUILDX_MIN[0] && Number(bxv[2]) >= BUILDX_MIN[1]));
  out.push([`docker buildx ${BUILDX_MIN.join('.')} or later answers (${bxv ? bxv[0] : 'no version'}, same DOCKER_CONFIG)`, bxOk]);
  out.push([`Kiro sign-in database ${AUTH_DB} exists (copied per trial, never read here)`, fs.existsSync(AUTH_DB)]);
  let inside = null;
  try { refuseInside('the pilot folder', DIR, { home: os.homedir(), repo: REPO }); } catch (e) { inside = e.message.replace(/^the pilot folder /, '').split(';')[0]; }
  out.push([`pilot folder sits outside home and the repo${inside ? ` (${inside})` : ''}`, !inside]);
  const load = Number(fs.readFileSync(env.HP_LOADAVG || '/proc/loadavg', 'utf8').split(' ')[0]);
  out.push([`host load under 4 (now ${load})`, load < 4]);
  out.push([`cap ${cap} credits fits at least one trial's reserve (${reserveOf(0)})`, cap >= reserveOf(0)]);
  const { hashDir } = require('../../runner/lib/task-inputs.js');
  for (const t of TASKS.filter((x) => x.digest)) out.push([`task ${t.name}: ${t.path} has its pinned digest ${t.digest.slice(0, 12)}`, hashDir(t.path) === t.digest]);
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
        say(`trial ${nameOf(t)}: stopped at the per-trial credit limit (${split} > ${TRIAL_LIMIT})`);
        try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
      }
    }, POLL_MS);
    child.on('exit', (code, signal) => { clearInterval(timer); split = reader.read() ?? split; resolve({ code: code ?? (signal ? 128 : 1), killed, split }); });
  });
}

async function paid(cap) {
  for (const t of TRIALS) {
    const { spent, largest, done } = spendState();
    if (done.has(t.id)) { say(`trial ${nameOf(t)}: done before, skipped`); continue; }
    const reserve = reserveOf(largest);
    if (spent + reserve > cap) die(3, `STOP: the next trial could pass the cap: spent ${spent} + reserve ${reserve} > ${cap}; nothing more starts`);
    book({ type: 'reserve', id: t.id, credits: reserve });
    writeDockerConfig();
    // A trial asked again keeps its earlier Harbor job folder aside, so Harbor starts a fresh job of the same name.
    const jobDir = path.join(DIR, 'jobs', t.id);
    if (fs.existsSync(jobDir)) {
      fs.mkdirSync(path.join(DIR, 'jobs-failed'), { recursive: true, mode: 0o700 });
      fs.renameSync(jobDir, path.join(DIR, 'jobs-failed', `${t.id}-${Date.now()}`));
    }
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
      say(`\nPAID trial ${nameOf(t)} (reserve ${reserve}, spent so far ${spent} of ${cap})`);
      result = await runTrial(t, { authCopy, sessions: session });
    } finally {
      fs.rmSync(authCopy, { force: true });
      keepSession(t.id, session);
      fs.rmSync(trialDir, { recursive: true, force: true });
    }
    const real = harborCredits(jobDir);
    const measured = real ?? result.split;
    // Harbor's trial record says whether the agent ever started; one that never did (12-18: the environment build
    // failed) spent nothing, so with no reading it settles at 0. Any other trial with no reading is charged its reserve.
    const trials = trialResults(jobDir);
    // The model is only called in the agent's run, so a trial whose run never began (setup failed, as 12-21 15:28) spent 0.
    const neverRan = trials.length > 0 && trials.every((r) => r.agent_execution == null);
    const exc = trials.map((r) => r.exception_info).find(Boolean);
    const agent = sessionAgent(path.join(DIR, 'records', t.id, 'session'));
    // An arm is only what it claims when its session ran the right agent: konductor in the konductor arm, not in vanilla.
    const wrongAgent = agent !== null && (t.arm === 'konductor' ? agent !== 'konductor' : /konductor/.test(agent));
    const failed = (result.code !== 0 && !result.killed) || Boolean(exc) || wrongAgent;
    const credits = round(result.killed ? Math.max(TRIAL_LIMIT, measured ?? 0) : measured ?? (neverRan ? 0 : reserve));
    book({ type: 'settle', id: t.id, credits, real, split: result.split, killed: result.killed, exit: result.code, agent, ...(failed ? { failed: true } : {}), ...(exc ? { exception: `${exc.exception_type}: ${String(exc.exception_message).slice(0, 200)}` } : {}) });
    const why = measured == null && neverRan ? ` (the agent never started${exc ? `: ${exc.exception_type}: ${String(exc.exception_message).split('.')[0]}` : ''})`
      : real == null ? ' (no Harbor credit figure; charged the session reading or the reserve)' : '';
    say(`trial ${nameOf(t)}: ${credits} credits${why}`);
    if (wrongAgent) die(1, `STOP: trial ${nameOf(t)} ran agent ${agent}, not ${t.arm === 'konductor' ? 'konductor' : 'a non-konductor agent'}; later trials do not start`);
    if (failed) die(1, `STOP: trial ${nameOf(t)}: ${exc ? `Harbor recorded ${exc.exception_type}` : `harbor exited ${result.code}`}; later trials do not start. The same command asks it again.`);
  }
  say(`\n${LABEL} done: ${spendState().spent} credits of ${cap}. Trials and Harbor's records: ${path.join(DIR, 'jobs')}`);
}

/**
 * The free end-to-end Docker check of one task: Harbor's own trial runner with its no-model `nop` agent builds the task's
 * image, starts its container, runs nothing and stops it (--delete), under the pilot's DOCKER_CONFIG. No model, no sign-in,
 * no mount. Returns a `[label, pass]` check; it fails when Harbor exits non-zero, records an exception, or never finishes
 * the environment setup.
 */
function envCheck(t) {
  const out = path.join(DIR, 'env-check', t.name);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  const r = spawnSync(HARBOR, ['run', ...sourceArgs(t), '-a', 'nop', '-n', '1', '--delete', '-o', out, '--job-name', 'env-check'],
    { encoding: 'utf8', env: childEnv(), timeout: 15 * 60 * 1000 });
  const trials = trialResults(path.join(out, 'env-check'));
  const exc = trials.map((x) => x.exception_info).find(Boolean);
  const pass = r.status === 0 && trials.length > 0 && !exc && trials.every((x) => x.environment_setup && x.environment_setup.finished_at);
  const why = exc ? `: ${exc.exception_type}: ${String(exc.exception_message).split('\n').filter(Boolean).pop()}` : r.status !== 0 ? `: harbor exited ${r.status}` : !trials.length ? ': no trial record' : '';
  return [`Harbor builds, starts and stops the ${t.name} environment (nop agent, no model)${pass ? '' : why.slice(0, 300)}`, pass, pass ? null : errorTail(r)];
}

/**
 * The last lines a failed harbor call wrote (stderr, else stdout), so a FAIL line explains itself: table borders and
 * blank lines are dropped, the last 8 kept, each cut to 300 characters.
 */
function errorTail(r) {
  const text = `${r.stderr || ''}`.trim() || `${r.stdout || ''}`;
  if (r.error) return [String(r.error.message)];
  return text.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim() && !/^[\s│├└┌┏┃┡┗━─┳╇┩┓┛╋┼┬┴┤┐┘]+$/.test(l)).slice(-8).map((l) => l.slice(0, 300));
}

function plan(cap) {
  say(`Harbor ${LABEL}: ${TRIALS.length} trials, cap ${cap} credits, one at a time, per-trial credit limit ${TRIAL_LIMIT}`);
  for (const t of TRIALS) say(`  trial ${nameOf(t)}: ${sourceArgs(t).join(' ')}, ${MODEL}`);
  const { spent, largest } = spendState();
  say(`spend: before each trial, spent (now ${spent}) + 1.1 x max(${TRIAL_LIMIT}, the largest charge) (now ${reserveOf(largest)}) must fit ${cap}; a trial past ${TRIAL_LIMIT} is killed`);
  const results = checks(cap);
  for (const t of TRIALS) {
    const r = spawnSync(HARBOR, harborArgs(t, { authCopy: path.join(DIR, 'trials', t.id, 'auth.sqlite3'), sessions: path.join(DIR, 'trials', t.id, 'session'), dry: true }), { encoding: 'utf8', env: childEnv() });
    results.push([`harbor run --dry-run of trial ${nameOf(t)}`, r.status === 0, r.status === 0 ? null : errorTail(r)]);
  }
  for (const t of TASKS) results.push(envCheck(t));
  for (const [label, pass, tail] of results) {
    say(`${pass ? 'PASS' : 'FAIL'}  ${label}`);
    for (const l of pass ? [] : tail || []) say(`      | ${l}`);
  }
  return results.filter(([, pass]) => !pass).length;
}

async function main(argv) {
  if (!env.KONDUCTOR_WS) die(64, 'set KONDUCTOR_WS (the workspace)');
  const VALUED = ['--cap', '--tasks', '--reps', '--trial-limit'];
  const val = (k) => { const j = argv.lastIndexOf(k); return j < 0 ? undefined : argv[j + 1]; };
  const cap = Number(val('--cap'));
  const reps = val('--reps') === undefined ? 1 : Number(val('--reps'));
  const limit = val('--trial-limit') === undefined ? TRIAL_LIMIT : Number(val('--trial-limit'));
  const usage = 'usage: node run-harbor-pilot.js --cap CREDITS [--tasks FILE [--reps N]] [--trial-limit CREDITS] [--again] [--dry-run]';
  if (!(cap > 0) || !(limit > 0) || !(Number.isInteger(reps) && reps >= 1) || (reps > 1 && !val('--tasks'))
    || argv.some((a, j) => a.startsWith('--') && ![...VALUED, '--dry-run', '--again'].includes(a) && !VALUED.includes(argv[j - 1]))) die(64, usage);
  TRIAL_LIMIT = limit;
  if (val('--tasks')) ({ label: LABEL, tasks: TASKS } = readTasks(val('--tasks')));
  TRIALS = trialsOf(TASKS, reps);
  const again = argv.includes('--again');
  if (again && argv.includes('--dry-run')) say(`--again: a new round: the ${TRIALS.length} trials run fresh; spend so far ${spendState().spent} still counts`);
  const failed = plan(cap);
  if (argv.includes('--dry-run')) { if (failed) die(1, `dry run: a start would stop: ${failed} check(s) failed above`); return; }
  if (failed) die(1, `STOP: not started: ${failed} check(s) failed above`);
  if (again) startRound();
  await paid(cap);
}

main(process.argv.slice(2)).catch((e) => die(1, `STOP: ${e.message}`));
