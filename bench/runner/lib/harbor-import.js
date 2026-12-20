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
//                                      grader: under --grader container it lays the workspace over WORKDIR in a fresh
//                                      container of the image, runs tests/test.sh as Harbor does and reads the reward
//   /logs/verifier/reward.json or      the check's reward (the score); the check passes at 1 or more
//     reward.txt
//   [verifier] timeout_sec, env,       the check's harbor block (no-network is --network none, public docker's default
//     network_mode; [environment]      network; cpus and memory become docker limits)
//     cpus, memory_mb, build_timeout_sec
// Ignored: [task] package info, the rest of [metadata], artifacts, storage_mb, [solution] and solution/ (a script, not files).
// Refused before anything is written, naming the field: see harborProblems.
// A task the bench exported (harbor-export.js: metadata konductor_task_id and tests/konductor-task.json) comes back as it
// left: its own task file, environment/app as the fixture, tests/overlay as the hidden dir, solution/files as the solution.
// shortcut: the agent works on the host in a copy of the fixture, not in the container, so only WORKDIR reaches the
// verifier; tools the image has and the host lacks are missing to the agent. Run the agent in the image when that matters.
// shortcut: an image whose default user is not root is untested (the verifier prepares WORKDIR and /logs as that user).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { hashDir } = require('./task-inputs.js');
const { LAYOUT } = require('./harbor-export.js');

const HARBOR_VERSION = '0.28.0';
const DEFAULT_AGENT_TIMEOUT_SEC = 1200;
const DEFAULT_VERIFIER_TIMEOUT_SEC = 600;
const TASK_ID = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

// The fields of a Harbor 0.28.0 task.toml (harbor/models/task/config.py), by table; '' is the top level.
const FIELDS = {
  '': ['schema_version', 'version', 'task', 'metadata', 'verifier', 'agent', 'environment', 'solution', 'source', 'artifacts', 'steps', 'multi_step_reward_strategy'],
  verifier: ['timeout_sec', 'env', 'user', 'environment_mode', 'environment', 'collect', 'network_mode', 'allowed_hosts'],
  agent: ['timeout_sec', 'user', 'network_mode', 'allowed_hosts'],
  environment: ['build_timeout_sec', 'docker_image', 'os', 'cpus', 'memory_mb', 'storage_mb', 'memory', 'storage', 'gpus', 'gpu_types', 'tpu',
    'mcp_servers', 'env', 'skills_dir', 'healthcheck', 'workdir', 'allow_internet', 'network_mode', 'allowed_hosts'],
  solution: ['env'],
};

// The verifier's container: WORKDIR becomes the graded workspace, then tests/test.sh runs the way Harbor runs it.
const VERIFY_SCRIPT = 'set -e; find . -mindepth 1 -delete; cp -a /bench-workspace/. .; rm -rf /bench-workspace || true; '
  + 'mkdir -p /logs/verifier /logs/agent; chmod +x /tests/test.sh || true; set +e; /tests/test.sh > /logs/verifier/test-stdout.txt 2>&1';

const given = (v) => v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0) && !(typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);
const tail = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(-300);
const dockerOf = (docker) => docker || process.env.BENCH_DOCKER || 'docker';
const dk = (docker, args, timeoutMs = 120000) => spawnSync(docker, args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
const uniqueName = (what) => `konductor-harbor-${what}-${process.pid}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function must(r, what) {
  if (r.status !== 0) throw new Error(`${what} failed: ${tail(r.stderr || r.error?.message)}`);
  return r.stdout;
}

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
  if (e.os && String(e.os).toLowerCase() !== 'linux') no('environment.os', `${e.os} (the grader runs linux containers only)`);
  if (Number(e.gpus) > 0) no('environment.gpus', `${e.gpus} (the grader gives no GPU)`);
  if (given(e.gpu_types)) no('environment.gpu_types', 'the grader gives no GPU');
  if (given(e.tpu)) no('environment.tpu', 'the grader gives no TPU');
  if (given(e.mcp_servers)) no('environment.mcp_servers', 'MCP servers for the agent have no bench form');
  if (given(e.env)) no('environment.env', 'the agent runs on the host, so these variables could reach only the verifier');
  if (given(e.skills_dir)) no('environment.skills_dir', 'skills for the agent come from the arm, not the task');
  if (given(e.healthcheck)) no('environment.healthcheck', 'the bench starts no long-running environment to wait for');
  for (const [table, t] of [['environment', e], ['verifier', v], ['agent', a]]) {
    if (t.network_mode === 'allowlist') no(`${table}.network_mode`, 'allowlist (the grader has no allow-list)');
    if (given(t.allowed_hosts)) no(`${table}.allowed_hosts`, 'the grader has no allow-list');
  }
  if (a.network_mode === 'no-network') no('agent.network_mode', 'no-network (the agent runs on the host with its model connection)');
  if (given(a.user)) no('agent.user', 'the agent runs on the host as the bench user');
  if (given(v.user)) no('verifier.user', 'the verifier runs as the image\'s default user');
  if (v.environment_mode === 'separate' || given(v.environment)) no('verifier.environment_mode', 'separate (only a verifier in the task\'s own environment maps)');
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

/** The image tag the bench builds for the environment directory `envDir` of task `id`. */
const imageTag = (id, envDir) => `konductor-harbor-${id.toLowerCase().replace(/[^a-z0-9-]/g, '-')}:${hashDir(envDir).slice(0, 12)}`;

function buildImage(docker, envDir, id, buildTimeoutSec) {
  const tag = imageTag(id, envDir);
  must(dk(docker, ['build', '-t', tag, envDir], (buildTimeoutSec ?? 600) * 1000), `docker build of ${envDir}`);
  return tag;
}

/** The bench's image of `envDir`: reused when it is on the host, else built. */
function ensureImage(docker, envDir, id, buildTimeoutSec) {
  const tag = imageTag(id, envDir);
  return dk(docker, ['image', 'inspect', tag]).status === 0 ? tag : buildImage(docker, envDir, id, buildTimeoutSec);
}

/** Copies `workdir` of `image` into the new folder `dest`, through a container that never starts and is always removed. */
function copyOut(docker, image, workdir, dest) {
  const name = uniqueName('import');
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

function importGeneric(dir, cfg, outDir, docker) {
  const id = path.basename(dir);
  const e = cfg.environment || {};
  const v = cfg.verifier || {};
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
  copyOut(docker, image, workdir, files.fixture);
  for (const sub of ['environment', 'tests']) if (fs.existsSync(path.join(dir, sub))) fs.cpSync(path.join(dir, sub), path.join(files.hidden, sub), { recursive: true });
  const memoryMb = e.memory_mb ?? sizeMb(e.memory);
  const harbor = {
    ...(e.docker_image ? { image: e.docker_image } : {}),
    workdir,
    network: v.network_mode ?? e.network_mode ?? (e.allow_internet === false ? 'no-network' : 'public'),
    timeoutSec: v.timeout_sec ?? DEFAULT_VERIFIER_TIMEOUT_SEC,
    buildTimeoutSec,
    ...(e.cpus ? { cpus: e.cpus } : {}),
    ...(memoryMb ? { memoryMb } : {}),
    ...(given(v.env) ? { env: v.env } : {}),
  };
  const task = {
    id,
    class: cfg.metadata?.difficulty === 'easy' ? 'simple' : 'hard',
    target: null,
    prompt: fs.readFileSync(path.join(dir, 'instruction.md'), 'utf8').replace(/\n$/, ''),
    fixture: id,
    hidden: id,
    timeoutSec: Math.ceil(cfg.agent?.timeout_sec ?? DEFAULT_AGENT_TIMEOUT_SEC),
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

/** The reward in the verifier's logs folder: a number, an error text, or null when it wrote none (Harbor reads json first). */
function readReward(logs) {
  const json = path.join(logs, 'reward.json');
  if (fs.existsSync(json)) {
    let r;
    try { r = JSON.parse(fs.readFileSync(json, 'utf8')); } catch { return 'reward.json is not JSON'; }
    const n = typeof r === 'number' ? r : r?.reward;
    return Number.isFinite(n) ? n : 'reward.json holds no "reward" number';
  }
  const txt = path.join(logs, 'reward.txt');
  if (!fs.existsSync(txt)) return null;
  const n = Number(fs.readFileSync(txt, 'utf8').trim());
  return Number.isFinite(n) && fs.readFileSync(txt, 'utf8').trim() !== '' ? n : 'reward.txt is not a number';
}

/**
 * The `harbor` check: the task's verifier in a fresh container of its image (opts.grader is the container grader of
 * grader.js), over a copy of the workspace `root`. Returns {passed, detail, reward}; the container is always removed.
 */
function harborVerify(root, check, opts = {}) {
  const h = check.harbor || {};
  if (!opts.grader) return { passed: false, detail: 'a harbor check needs --grader container (it runs the task\'s own verifier in its image)' };
  const docker = opts.grader.docker;
  const parent = opts.scratchDir || os.tmpdir();
  fs.mkdirSync(parent, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(parent, 'harbor-'));
  const name = uniqueName('verify');
  try {
    const image = h.image ?? ensureImage(docker, path.join(opts.hiddenDir, 'environment'), path.basename(opts.hiddenDir), h.buildTimeoutSec);
    const flags = [
      ...(h.network === 'no-network' ? ['--network', 'none'] : []),
      ...(h.cpus ? ['--cpus', String(h.cpus)] : []),
      ...(h.memoryMb ? ['--memory', `${h.memoryMb}m`] : []),
      ...Object.entries(h.env || {}).flatMap(([k, val]) => ['-e', `${k}=${val}`]),
      '--security-opt', 'no-new-privileges',
    ];
    must(dk(docker, ['create', '--name', name, ...flags, '-w', h.workdir, image, 'sh', '-c', VERIFY_SCRIPT]), `docker create of ${image}`);
    must(dk(docker, ['cp', `${root}/.`, `${name}:/bench-workspace`], 600000), 'docker cp of the workspace');
    must(dk(docker, ['cp', `${path.join(opts.hiddenDir, 'tests')}/.`, `${name}:/tests`]), 'docker cp of the tests');
    const secs = h.timeoutSec ?? DEFAULT_VERIFIER_TIMEOUT_SEC;
    const run = dk(docker, ['start', '-a', name], secs * 1000 + 30000);
    const logs = path.join(scratch, 'logs');
    dk(docker, ['cp', `${name}:/logs/verifier/.`, logs]);
    const reward = readReward(logs);
    if (typeof reward === 'number') return { passed: reward >= 1, reward, detail: `reward ${reward} (Harbor verifier in ${image})` };
    const stdout = path.join(logs, 'test-stdout.txt');
    const output = fs.existsSync(stdout) ? fs.readFileSync(stdout, 'utf8') : `${run.stdout || ''}${run.stderr || ''}`;
    const how = run.error?.code === 'ETIMEDOUT' ? `verifier timed out after ${secs}s` : `verifier exit ${run.status}`;
    return { passed: false, detail: `${reward ?? 'no reward file'} (${how}); output ends: ${tail(output)}` };
  } catch (e) {
    return { passed: false, detail: e.message };
  } finally {
    dk(docker, ['rm', '-f', name]);
    fs.rmSync(scratch, { recursive: true, force: true });
  }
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

module.exports = { importHarbor, harborProblems, harborVerify, cmdImport, imageTag, readToml };
