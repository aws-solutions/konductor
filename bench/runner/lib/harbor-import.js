// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench tasks import --format harbor` (12-20): turns Harbor task directories (Harbor 0.28.0) into bench tasks, so the
// bench runs Harbor and Terminal-Bench tasks with no Harbor install. One task maps as follows:
//   instruction.md                     the prompt (its one trailing newline dropped)
//   [agent] timeout_sec                timeoutSec (1200 when unset)
//   [metadata] difficulty              class: simple for easy, else hard
//   environment/ or [environment]      the image: docker_image when set (it must be local), else environment/Dockerfile
//     docker_image                     built as konductor-harbor-<id>:<hash of environment/>. The import copies the image's
//                                      WORKDIR (or [environment] workdir) out as the fixture, a top-level .git as dotgit.
//   tests/ (test.sh)                   hidden/<id>/tests, with environment/ beside it; the check {type: "harbor"} is the
//                                      grader, run under --grader container by harbor-verify.js
//   /logs/verifier/reward.json or      the check's reward (the score); the check passes at 1 or more
//     reward.txt
//   [agent] network_mode,              the task's egress (egress.js): public, or an allow-list of hosts
//     allowed_hosts
//   [verifier] timeout_sec, env,       the check's harbor block (no-network is --network none, public docker's default
//     network_mode, allowed_hosts,     network, allowlist the egress proxy; cpus and memory become docker limits; the
//     user;                            users are the container users)
//     [agent] user; [environment]
//     cpus, memory_mb, build_timeout_sec
//   [verifier] environment_mode        a separate verifier: its own image (verifier docker_image, tests/Dockerfile, or the
//     = "separate", artifacts          task image) that gets only the artifacts, each inside WORKDIR
// Ignored: [task] package info, the rest of [metadata], storage_mb, [solution] and solution/ (a script, not files).
// Refused before anything is written, naming the field: see harborProblems.
// A task the bench exported (harbor-export.js: metadata konductor_task_id and tests/konductor-task.json) comes back as it
// left: its own task file, environment/app as the fixture, tests/overlay as the hidden dir, solution/files as the solution.
// shortcut: under the default scratch-HOME isolation the agent works on the host in a copy of the fixture, so only
// WORKDIR reaches the verifier and agentUser is not used; `run --isolate container` runs the agent in the task's image.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { LAYOUT } = require('./harbor-export.js');
const { buildImage, DEFAULT_VERIFIER_TIMEOUT_SEC } = require('./harbor-verify.js');
const { must, dk, tail, dockerOf, uniqueName } = require('./container-box.js');
const { validHost } = require('./egress.js');

const HARBOR_VERSION = '0.28.0';
const DEFAULT_AGENT_TIMEOUT_SEC = 1200;
const TASK_ID = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

// The fields of a Harbor 0.28.0 task.toml (harbor/models/task/config.py), by table; '' is the top level.
const ENV_FIELDS = ['build_timeout_sec', 'docker_image', 'os', 'cpus', 'memory_mb', 'storage_mb', 'memory', 'storage', 'gpus', 'gpu_types', 'tpu',
  'mcp_servers', 'env', 'skills_dir', 'healthcheck', 'workdir', 'allow_internet', 'network_mode', 'allowed_hosts'];
const FIELDS = {
  '': ['schema_version', 'version', 'task', 'metadata', 'verifier', 'agent', 'environment', 'solution', 'source', 'artifacts', 'steps', 'multi_step_reward_strategy'],
  verifier: ['timeout_sec', 'env', 'user', 'environment_mode', 'environment', 'collect', 'network_mode', 'allowed_hosts'],
  agent: ['timeout_sec', 'user', 'network_mode', 'allowed_hosts'],
  environment: ENV_FIELDS,
  solution: ['env'],
};
// What a separate verifier's own [verifier.environment] may set; the rest of the environment schema is refused there.
const VERIFIER_ENV_FIELDS = ['docker_image', 'os', 'cpus', 'memory_mb', 'memory', 'build_timeout_sec'];

const given = (v) => v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0) && !(typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);

/** task.toml as an object, read by Python's tomllib (BENCH_PYTHON, else python3; 3.11 or later). */
function readToml(file) {
  const py = process.env.BENCH_PYTHON || 'python3';
  const r = spawnSync(py, ['-I', '-c', 'import json,sys,tomllib;print(json.dumps(tomllib.load(open(sys.argv[1],"rb"))))', file], { encoding: 'utf8', timeout: 30000 });
  if (r.status !== 0) throw new Error(`${file}: cannot read it as TOML with ${py} (tomllib, Python 3.11+): ${tail(r.stderr || r.error?.message)}`);
  return JSON.parse(r.stdout);
}

/** Megabytes of a legacy size such as "2G" or "512M" (Harbor's _parse_size_to_mb), or undefined. */
function sizeMb(s) {
  const m = /^\s*([\d.]+)\s*([GMK])\s*$/i.exec(String(s ?? ''));
  if (!m) return undefined;
  const n = Number(m[1]);
  return Math.floor({ G: n * 1024, M: n, K: n / 1024 }[m[2].toUpperCase()]);
}

const isExported = (dir, cfg) => typeof cfg.metadata?.[LAYOUT.idKey] === 'string' && fs.existsSync(path.join(dir, LAYOUT.taskFile));
const isSeparate = (v) => v.environment_mode === 'separate' || (v.environment_mode === undefined && given(v.environment));

/** Every field of Harbor task `dir` (config `cfg`) that has no bench form, as "field: why"; empty when the task maps. */
function harborProblems(cfg, dir) {
  const out = [];
  const no = (field, why) => out.push(`${field}: ${why}`);
  for (const [table, keys] of Object.entries(FIELDS)) {
    const obj = table ? cfg[table] : cfg;
    for (const k of Object.keys(obj && typeof obj === 'object' ? obj : {})) if (!keys.includes(k)) no(table ? `${table}.${k}` : k, `not a Harbor ${HARBOR_VERSION} field`);
  }
  const v = cfg.verifier || {};
  const a = cfg.agent || {};
  const e = cfg.environment || {};
  if (!TASK_ID.test(path.basename(dir))) no('directory name', `${path.basename(dir)} is not a bench task id (${TASK_ID})`);
  if (given(cfg.steps) || given(cfg.multi_step_reward_strategy)) no('steps', 'multi-step tasks have no bench form');
  for (const [table, t] of [['environment', e], ['verifier.environment', v.environment || {}]]) {
    if (t.os && String(t.os).toLowerCase() !== 'linux') no(`${table}.os`, `${t.os} (the grader runs linux containers only)`);
  }
  if (Number(e.gpus) > 0) no('environment.gpus', `${e.gpus} (the grader gives no GPU)`);
  if (given(e.gpu_types)) no('environment.gpu_types', 'the grader gives no GPU');
  if (given(e.tpu)) no('environment.tpu', 'the grader gives no TPU');
  if (given(e.mcp_servers)) no('environment.mcp_servers', 'MCP servers for the agent have no bench form');
  if (given(e.env)) no('environment.env', 'the agent\'s variables come from the arm, not the task');
  if (given(e.skills_dir)) no('environment.skills_dir', 'skills for the agent come from the arm, not the task');
  if (given(e.healthcheck)) no('environment.healthcheck', 'the bench starts no long-running environment to wait for');
  for (const [table, t] of [['environment', e], ['verifier', v], ['agent', a]]) {
    for (const host of Array.isArray(t.allowed_hosts) ? t.allowed_hosts : []) if (!validHost(host)) no(`${table}.allowed_hosts`, `${host} is not a host, *.host, IPv4 address or IPv4 range`);
  }
  if (a.network_mode === 'no-network') no('agent.network_mode', 'no-network (the agent needs its model connection)');
  if (v.environment_mode === 'shared' && given(v.environment)) no('verifier.environment', 'set with environment_mode = "shared"');
  for (const k of Object.keys(v.environment || {})) if (!VERIFIER_ENV_FIELDS.includes(k)) no(`verifier.environment.${k}`, 'a separate verifier takes only docker_image, os, cpus, memory and build_timeout_sec');
  for (const [i, art] of (cfg.artifacts || []).entries()) {
    if (typeof art === 'object' && (given(art.service) || given(art.exclude))) no(`artifacts[${i}]`, 'service and exclude have no bench form');
  }
  if (given(v.collect)) no('verifier.collect', 'no services to collect from');
  const has = (rel) => fs.existsSync(path.join(dir, rel));
  if (!has('instruction.md')) no('instruction.md', 'missing');
  if (!has('tests/test.sh')) no('tests/test.sh', 'missing');
  for (const rel of ['docker-compose.yaml', 'docker-compose.yml', 'compose.yaml', 'compose.yml']) if (has(`environment/${rel}`)) no(`environment/${rel}`, 'a compose environment (several services) has no bench form');
  if (!e.docker_image && !has('environment/Dockerfile')) no('environment/Dockerfile', 'missing, and no environment.docker_image');
  return out;
}

function refuseExisting(paths) {
  for (const p of paths) if (fs.existsSync(p)) throw new Error(`${p} exists; import into a new directory or remove it`);
}

/** Copies `workdir` of `image` into the new folder `dest`, through a container that never starts and is always removed. */
function copyOut(docker, image, workdir, dest) {
  const name = uniqueName('harbor-import');
  try {
    must(dk(docker, ['create', '--name', name, image, 'true']), `docker create of ${image}`);
    fs.mkdirSync(dest, { recursive: true });
    must(dk(docker, ['cp', `${name}:${workdir}/.`, dest], 600000), `docker cp of ${workdir} from ${image}`);
  } finally {
    dk(docker, ['rm', '-f', name]);
  }
  // The fixture convention (sandbox.js copyFixture): a fixture keeps its repository as dotgit, the run renames it back.
  if (fs.existsSync(path.join(dest, '.git'))) fs.renameSync(path.join(dest, '.git'), path.join(dest, 'dotgit'));
}

/** The task's artifacts as {from, to}: `from` relative to WORKDIR (the workspace), `to` the path in the verifier. Throws for one outside WORKDIR. */
function artifactsOf(cfg, workdir) {
  return (cfg.artifacts || []).map((art, i) => {
    const source = path.posix.normalize(typeof art === 'string' ? art : art.source);
    const rel = path.posix.relative(workdir, source);
    if (rel.startsWith('..') || path.posix.isAbsolute(rel)) throw new Error(`artifacts[${i}]: ${source} is outside WORKDIR ${workdir}, and only WORKDIR is the agent's`);
    return { from: rel, to: typeof art === 'object' && art.destination ? art.destination : source };
  });
}

/** A phase's network (the agent's or the verifier's table `t`) as Harbor resolves it: its own mode and hosts, else the environment's. */
function phaseNetwork(cfg, t) {
  const e = cfg.environment || {};
  const mode = t.network_mode ?? e.network_mode ?? (e.allow_internet === false ? 'no-network' : 'public');
  return { mode, hosts: t.allowed_hosts ?? e.allowed_hosts ?? [] };
}

/** The task's `egress` (egress.js): the agent's network, public or an allow-list. */
function egressOf(cfg) {
  const n = phaseNetwork(cfg, cfg.agent || {});
  return n.mode === 'allowlist' ? { mode: 'allowlist', hosts: n.hosts } : { mode: 'public' };
}

/** The harbor block of the check: how harbor-verify.js grades and how agent-container.js runs the agent. */
function harborBlock(cfg, { workdir, buildTimeoutSec }) {
  const e = cfg.environment || {};
  const v = cfg.verifier || {};
  const ve = v.environment || {};
  const memoryMb = e.memory_mb ?? sizeMb(e.memory);
  const separate = isSeparate(v);
  const network = phaseNetwork(cfg, v);
  return {
    ...(e.docker_image ? { image: e.docker_image } : {}),
    workdir,
    network: network.mode,
    ...(network.mode === 'allowlist' ? { allowedHosts: network.hosts } : {}),
    timeoutSec: v.timeout_sec ?? DEFAULT_VERIFIER_TIMEOUT_SEC,
    buildTimeoutSec,
    ...(e.cpus ? { cpus: e.cpus } : {}),
    ...(memoryMb ? { memoryMb } : {}),
    ...(given(v.env) ? { env: v.env } : {}),
    ...(given(v.user) ? { user: String(v.user) } : {}),
    ...(given(cfg.agent?.user) ? { agentUser: String(cfg.agent.user) } : {}),
    ...(separate ? { verifier: 'separate', ...(ve.docker_image ? { verifierImage: ve.docker_image } : {}), artifacts: artifactsOf(cfg, workdir) } : {}),
  };
}

function importGeneric(dir, cfg, outDir, docker) {
  const id = path.basename(dir);
  const e = cfg.environment || {};
  const files = { task: path.join(outDir, `${id}.json`), fixture: path.join(outDir, 'fixtures', id), hidden: path.join(outDir, 'hidden', id) };
  refuseExisting(Object.values(files));
  const buildTimeoutSec = e.build_timeout_sec ?? 600;
  let image;
  if (e.docker_image) {
    if (dk(docker, ['image', 'inspect', e.docker_image]).status !== 0) throw new Error(`environment.docker_image: ${e.docker_image} is not on this host; run docker pull ${e.docker_image} first (the bench never pulls)`);
    image = e.docker_image;
  } else {
    image = buildImage(docker, path.join(dir, 'environment'), id, buildTimeoutSec);
  }
  const workdir = e.workdir ?? must(dk(docker, ['image', 'inspect', '--format', '{{.Config.WorkingDir}}', image]), `docker image inspect of ${image}`).trim();
  if (!workdir.startsWith('/') || workdir === '/') throw new Error(`${dir}: ${image} sets no WORKDIR and environment.workdir is unset; the agent's folder must be one`);
  const harbor = harborBlock(cfg, { workdir, buildTimeoutSec });
  copyOut(docker, image, workdir, files.fixture);
  for (const sub of ['environment', 'tests']) if (fs.existsSync(path.join(dir, sub))) fs.cpSync(path.join(dir, sub), path.join(files.hidden, sub), { recursive: true });
  const task = {
    id,
    class: cfg.metadata?.difficulty === 'easy' ? 'simple' : 'hard',
    target: null,
    prompt: fs.readFileSync(path.join(dir, 'instruction.md'), 'utf8').replace(/\n$/, ''),
    fixture: id,
    hidden: id,
    timeoutSec: Math.ceil(cfg.agent?.timeout_sec ?? DEFAULT_AGENT_TIMEOUT_SEC),
    egress: egressOf(cfg),
    checks: [{ type: 'harbor', harbor }],
    rubric: [],
    tiers: ['pilot'],
  };
  fs.writeFileSync(files.task, `${JSON.stringify(task, null, 2)}\n`);
  return files.task;
}

/** A task the bench exported, back as it was: task file, fixture, hidden dir and solution. */
function importExported(dir, cfg, outDir) {
  const raw = fs.readFileSync(path.join(dir, LAYOUT.taskFile), 'utf8');
  const task = JSON.parse(raw);
  if (task.id !== cfg.metadata[LAYOUT.idKey]) throw new Error(`${dir}: metadata.${LAYOUT.idKey} ${cfg.metadata[LAYOUT.idKey]} is not the id in ${LAYOUT.taskFile} (${task.id})`);
  const copies = [
    [LAYOUT.app, path.join(outDir, 'fixtures', task.fixture)],
    ...(task.hidden ? [[LAYOUT.overlay, path.join(outDir, 'hidden', task.hidden)]] : []),
    ...(fs.existsSync(path.join(dir, LAYOUT.solution)) ? [[LAYOUT.solution, path.join(outDir, 'solutions', task.id)]] : []),
  ];
  const file = path.join(outDir, `${task.id}.json`);
  refuseExisting([file, ...copies.map(([, to]) => to)]);
  for (const [from, to] of copies) fs.cpSync(path.join(dir, from), to, { recursive: true });
  fs.writeFileSync(file, raw);
  return file;
}

/**
 * Imports the Harbor task directory `src`, or every task directory right under it (a dataset), into the bench tasks
 * directory `outDir` (`<id>.json`, fixtures/, hidden/, solutions/; an --extra-tasks directory). Returns the task files.
 * Throws, before writing anything, when a task has a field with no bench form; then on an existing output or a docker failure.
 */
function importHarbor(src, outDir, { docker } = {}) {
  const dir = path.resolve(src);
  const dirs = fs.existsSync(path.join(dir, 'task.toml')) ? [dir]
    : fs.existsSync(dir) && fs.statSync(dir).isDirectory() ? fs.readdirSync(dir).sort().map((n) => path.join(dir, n)).filter((d) => fs.existsSync(path.join(d, 'task.toml'))) : [];
  if (!dirs.length) throw new Error(`${dir}: no task.toml there or in a folder right under it`);
  const plans = dirs.map((d) => {
    const cfg = readToml(path.join(d, 'task.toml'));
    const exported = isExported(d, cfg);
    const problems = exported ? [] : harborProblems(cfg, d);
    if (problems.length) throw new Error(`${d} cannot map to a bench task:\n  ${problems.join('\n  ')}`);
    return { d, cfg, exported };
  });
  return plans.map(({ d, cfg, exported }) => (exported ? importExported(d, cfg, path.resolve(outDir)) : importGeneric(d, cfg, path.resolve(outDir), dockerOf(docker))));
}

/** `bench tasks import --format harbor <task or dataset dir> [--out DIR]` (default ./harbor-tasks). Exit 2 on a bad call. */
function cmdImport(opts) {
  const fail = (msg) => { console.error(`tasks import: ${msg}`); process.exitCode = 2; };
  if (opts.format !== 'harbor') return fail('only --format harbor is supported');
  const src = opts._[1];
  if (!src) return fail('expected: tasks import --format harbor <a task or dataset directory> [--out DIR]');
  const out = path.resolve(opts.out && opts.out !== true ? String(opts.out) : 'harbor-tasks');
  let files;
  try { files = importHarbor(String(src), out); } catch (e) { return fail(e.message); }
  for (const f of files) console.log(f);
  console.log(`run them with --extra-tasks ${out} --grader container`);
}

module.exports = { importHarbor, harborProblems, cmdImport, readToml };
