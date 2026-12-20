// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench tasks import --format harbor` (12-20): a Harbor task directory (Harbor 0.28.0) becomes a bench task whose grader is
// the task's own verifier, run in the task's environment image under `--grader container`. A fake docker stands in for the
// real one: each container is a folder, `cp` copies into and out of it, and `start` runs FAKE_VERIFY over it. The golden
// test reads Harbor's hello-world and Terminal-Bench's fix-git from the Harbor cache of this host (skipped without it):
// the repository keeps only their hashes, never the benchmark text.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { tmp, write } = require('./helpers.js');
const { hashDir } = require('../lib/task-inputs.js');
const { loadTasks } = require('../lib/tasks.js');
const { validate, loadSchema } = require('../lib/schema.js');
const { exportHarborTask } = require('../lib/harbor-export.js');
const { importHarbor } = require('../lib/harbor-import.js');
const { harborVerify } = require('../lib/harbor-verify.js');
const { evalCheck } = require('../lib/check-matcher.js');

const BENCH_JS = path.join(__dirname, '..', 'bench.js');
const GOLDEN = path.join(__dirname, 'harbor-import-golden.json');
const CACHE = path.join(require('node:os').homedir(), '.cache', 'harbor', 'tasks');

const FAKE_DOCKER = `#!/bin/bash
echo "$*" >> "$FAKE_DOCKER_LOG"
S="$FAKE_DOCKER_STATE"
case "$1" in
  image) [ -n "$FAKE_DOCKER_NO_IMAGE" ] && exit 1; [ "$3" = --format ] && echo "\${FAKE_WORKDIR-/app}"; exit 0 ;;
  build) exit 0 ;;
  create|run)
    name=; while [ $# -gt 0 ]; do [ "$1" = --name ] && name="$2"; shift; done
    mkdir -p "$S/$name/root\${FAKE_WORKDIR-/app}"; [ -n "$FAKE_IMAGE_ROOT" ] && cp -a "$FAKE_IMAGE_ROOT/." "$S/$name/root/"; echo "$name"; exit 0 ;;
  exec)
    shift; while :; do case "$1" in -i) shift ;; -u|-w|-e) shift 2 ;; *) break ;; esac; done
    n="$1"; cmd="$4"
    case "$cmd" in *"/tests/test.sh >"*) ROOT="$S/$n/root" bash "$FAKE_VERIFY" ;; *) exit 0 ;; esac ;;
  cp)
    shift; [ "$1" = -a ] && shift
    case "$1" in *:*) n="\${1%%:*}"; src="$S/$n/root\${1#*:}"; dst="$2" ;; *) n="\${2%%:*}"; src="$1"; dst="$S/$n/root\${2#*:}" ;; esac
    if [ -f "$src" ]; then mkdir -p "$(dirname "$dst")" && cp -a "$src" "$dst"; else mkdir -p "$dst" && cp -a "$src" "$dst"; fi ;;
  rm) rm -rf "\${S:?}/$3" ;;
  *) exit 2 ;;
esac
`;

/** A fake docker in `root`; returns its path and its call log. */
function fakeDocker(root, env = {}) {
  const bin = path.join(root, 'docker');
  write(bin, FAKE_DOCKER);
  fs.chmodSync(bin, 0o755);
  const log = path.join(root, 'docker.log');
  fs.mkdirSync(path.join(root, 'state'), { recursive: true });
  Object.assign(process.env, { FAKE_DOCKER_LOG: log, FAKE_DOCKER_STATE: path.join(root, 'state') }, env);
  return { bin, log, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []) };
}

test.afterEach(() => { for (const k of ['FAKE_DOCKER_NO_IMAGE', 'FAKE_WORKDIR', 'FAKE_IMAGE_ROOT', 'FAKE_VERIFY']) delete process.env[k]; });

const TOML = `schema_version = "1.4"

[metadata]
difficulty = "easy"

[verifier]
timeout_sec = 120.0

[agent]
timeout_sec = 300.0

[environment]
build_timeout_sec = 600.0
cpus = 1
memory_mb = 2048
gpus = 0
mcp_servers = []
`;

/** A small Harbor task `name` in `root`, with `toml` as its task.toml. */
function harborTask(root, name = 'hello', toml = TOML) {
  const dir = path.join(root, name);
  write(path.join(dir, 'task.toml'), toml);
  write(path.join(dir, 'instruction.md'), 'Create hello.txt.\n');
  write(path.join(dir, 'environment', 'Dockerfile'), 'FROM ubuntu:24.04\nWORKDIR /app\n');
  write(path.join(dir, 'tests', 'test.sh'), '#!/bin/bash\necho 1 > /logs/verifier/reward.txt\n');
  write(path.join(dir, 'solution', 'solve.sh'), '#!/bin/bash\necho hi > hello.txt\n');
  return dir;
}

const tomlWith = (extra) => `${TOML}${extra}\n`;

test('a Harbor task maps to a prompt, a fixture from its image, its verifier as a harbor check, and loads as a bench task', () => {
  const root = tmp();
  const { bin, calls } = fakeDocker(root, { FAKE_IMAGE_ROOT: path.join(root, 'image') });
  write(path.join(root, 'image', 'app', 'notes.txt'), 'start\n');
  const src = harborTask(root);
  const out = path.join(root, 'out');
  assert.deepEqual(importHarbor(src, out, { docker: bin }), [path.join(out, 'hello.json')]);
  const task = JSON.parse(fs.readFileSync(path.join(out, 'hello.json'), 'utf8'));
  const tag = `konductor-harbor-hello:${hashDir(path.join(src, 'environment')).slice(0, 12)}`;
  assert.deepEqual(task, {
    id: 'hello', class: 'simple', target: null, prompt: 'Create hello.txt.', fixture: 'hello', hidden: 'hello', timeoutSec: 300,
    checks: [{ type: 'harbor', harbor: { workdir: '/app', network: 'public', timeoutSec: 120, buildTimeoutSec: 600, cpus: 1, memoryMb: 2048 } }],
    rubric: [], tiers: ['pilot'],
  });
  assert.equal(fs.readFileSync(path.join(out, 'fixtures', 'hello', 'notes.txt'), 'utf8'), 'start\n');
  assert.equal(hashDir(path.join(out, 'hidden', 'hello', 'tests')), hashDir(path.join(src, 'tests')));
  assert.equal(hashDir(path.join(out, 'hidden', 'hello', 'environment')), hashDir(path.join(src, 'environment')));
  const log = calls();
  assert.ok(log.some((l) => l.startsWith(`build -t ${tag} `)), log.join('\n'));
  const name = log.find((l) => l.startsWith('create ')).match(/--name (\S+)/)[1];
  assert.ok(log.includes(`rm -f ${name}`), 'the import container is removed');
  assert.ok(!fs.existsSync(path.join(root, 'state', name)));
  const loaded = loadTasks(undefined, { extraDirs: [out] }).get('hello');
  assert.equal(loaded.prompt, 'Create hello.txt.');
});

test('a task with a docker_image uses that local image and never builds; a missing image is refused (the bench never pulls)', () => {
  const root = tmp();
  const { bin, calls } = fakeDocker(root, { FAKE_WORKDIR: '/app/site' });
  const src = harborTask(root, 'gitty', tomlWith('docker_image = "acme/gitty:1"'));
  const out = path.join(root, 'out');
  importHarbor(src, out, { docker: bin });
  const task = JSON.parse(fs.readFileSync(path.join(out, 'gitty.json'), 'utf8'));
  assert.equal(task.checks[0].harbor.image, 'acme/gitty:1');
  assert.equal(task.checks[0].harbor.workdir, '/app/site');
  assert.ok(!calls().some((l) => l.startsWith('build')));
  process.env.FAKE_DOCKER_NO_IMAGE = '1';
  assert.throws(() => importHarbor(src, path.join(root, 'out2'), { docker: bin }), /environment\.docker_image: acme\/gitty:1 is not on this host; run docker pull acme\/gitty:1 first/);
});

test('a dataset directory imports every task under it; an existing output is refused', () => {
  const root = tmp();
  const { bin } = fakeDocker(root);
  harborTask(path.join(root, 'ds'), 'a');
  harborTask(path.join(root, 'ds'), 'b');
  const out = path.join(root, 'out');
  assert.deepEqual(importHarbor(path.join(root, 'ds'), out, { docker: bin }).map((f) => path.basename(f)), ['a.json', 'b.json']);
  assert.throws(() => importHarbor(path.join(root, 'ds', 'a'), out, { docker: bin }), /a\.json exists/);
  assert.throws(() => importHarbor(path.join(root, 'none'), out, { docker: bin }), /no task\.toml/);
});

test('what cannot map is refused before anything is written, naming the field', () => {
  const root = tmp();
  const { bin, calls } = fakeDocker(root);
  const cases = [
    [tomlWith('[[steps]]\nname = "one"'), /steps: multi-step tasks/],
    [tomlWith('os = "windows"'), /environment\.os: windows/],
    [TOML.replace('gpus = 0', 'gpus = 1'), /environment\.gpus: 1/],
    [TOML.replace('mcp_servers = []', 'mcp_servers = [{ name = "m", url = "http://x" }]'), /environment\.mcp_servers/],
    [TOML.replace('timeout_sec = 120.0', 'timeout_sec = 120.0\nnetwork_mode = "allowlist"'), /verifier\.network_mode: allowlist/],
    [TOML.replace('timeout_sec = 120.0', 'timeout_sec = 120.0\nenvironment_mode = "shared"\n[verifier.environment]\ndocker_image = "v:1"'), /verifier\.environment: set with environment_mode = "shared"/],
    [TOML.replace('timeout_sec = 120.0', 'timeout_sec = 120.0\n[verifier.environment]\nhealthcheck = { command = "true" }'), /verifier\.environment\.healthcheck: a separate verifier takes only/],
    [TOML.replace('schema_version = "1.4"', 'schema_version = "1.4"\nartifacts = [{ source = "/app/a", service = "db" }]'), /artifacts\[0\]: service and exclude/],
    [tomlWith('[surprise]\nx = 1'), /surprise: not a Harbor 0\.28\.0 field/],
  ];
  for (const [toml, want] of cases) {
    const src = harborTask(root, `t${cases.findIndex((c) => c[0] === toml)}`, toml);
    assert.throws(() => importHarbor(src, path.join(root, 'out'), { docker: bin }), want);
  }
  const compose = harborTask(root, 'compose');
  write(path.join(compose, 'environment', 'docker-compose.yaml'), 'services: {}\n');
  assert.throws(() => importHarbor(compose, path.join(root, 'out'), { docker: bin }), /environment\/docker-compose\.yaml: a compose environment/);
  const noTests = harborTask(root, 'notests');
  fs.rmSync(path.join(noTests, 'tests', 'test.sh'));
  assert.throws(() => importHarbor(noTests, path.join(root, 'out'), { docker: bin }), /tests\/test\.sh: missing/);
  assert.ok(!fs.existsSync(path.join(root, 'out')), 'nothing written');
  assert.deepEqual(calls(), [], 'no docker call for a refused task');
});

test('a task exported by the bench imports back as the same task: task file, fixture, hidden tests and solution', () => {
  const root = tmp();
  const orig = loadTasks().get('hard-quota-service');
  const exported = exportHarborTask(orig, path.join(root, 'harbor'));
  const out = path.join(root, 'back');
  assert.deepEqual(importHarbor(exported, out, { docker: '/no/docker' }), [path.join(out, 'hard-quota-service.json')]);
  const raw = fs.readFileSync(path.join(orig.hiddenDir, '..', '..', 'hard-quota-service.json'), 'utf8');
  assert.equal(fs.readFileSync(path.join(out, 'hard-quota-service.json'), 'utf8'), raw);
  assert.deepEqual(validate(loadSchema('task'), JSON.parse(raw)), []);
  assert.equal(hashDir(path.join(out, 'fixtures', orig.fixture)), hashDir(orig.fixtureDir));
  // The hidden tests come back as the check lays them (the shared helpers included), so the graded files are the same.
  assert.equal(hashDir(path.join(out, 'hidden', orig.hidden)), hashDir(path.join(exported, 'tests', 'overlay')));
  assert.equal(hashDir(path.join(out, 'solutions', orig.id)), hashDir(path.join(orig.hiddenDir, '..', '..', 'solutions', orig.id)));
  const check = orig.checks.find((c) => c.type === 'tests');
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const grade = (hiddenDir) => {
    const app = path.join(root, `app-${crypto.randomUUID()}`);
    fs.cpSync(orig.fixtureDir, app, { recursive: true });
    fs.cpSync(path.join(out, 'solutions', orig.id), app, { recursive: true });
    return evalCheck(app, check, { hiddenDir, pristineDir: orig.fixtureDir, scratchDir: path.join(root, 's'), env }).detail;
  };
  assert.equal(grade(path.join(out, 'hidden', orig.hidden)), grade(orig.hiddenDir));
});

/** A harbor check and its options for `harborVerify` with the fake docker. */
function verifySetup(root, verify, harbor = { workdir: '/app', network: 'no-network', timeoutSec: 60, buildTimeoutSec: 60 }) {
  const { bin, calls } = fakeDocker(root, { FAKE_VERIFY: path.join(root, 'verify.sh') });
  write(path.join(root, 'verify.sh'), verify);
  const hiddenDir = path.join(root, 'hidden', 'hello');
  write(path.join(hiddenDir, 'environment', 'Dockerfile'), 'FROM ubuntu:24.04\nWORKDIR /app\n');
  write(path.join(hiddenDir, 'tests', 'test.sh'), '#!/bin/bash\n');
  const ws = path.join(root, 'ws');
  fs.mkdirSync(ws, { recursive: true });
  return { ws, calls, check: { type: 'harbor', harbor }, opts: { hiddenDir, scratchDir: path.join(root, 'scratch'), grader: { mode: 'container', docker: bin, image: 'node:x' } } };
}

const REWARD_IF_HELLO = 'mkdir -p "$ROOT/logs/verifier"; if [ -f "$ROOT/bench-workspace/hello.txt" ]; then echo 1; else echo 0; fi > "$ROOT/logs/verifier/reward.txt"\n';

test('the harbor check runs the verifier on a copy of the workspace and reads the reward; the container is always removed', () => {
  const root = tmp();
  const s = verifySetup(root, REWARD_IF_HELLO);
  const fail = evalCheck(s.ws, s.check, s.opts);
  assert.equal(fail.passed, false);
  assert.equal(fail.reward, 0);
  assert.match(fail.detail, /^reward 0 \(Harbor verifier in konductor-harbor-hello:[0-9a-f]{12}\)$/);
  write(path.join(s.ws, 'hello.txt'), 'Hello, world!\n');
  const pass = evalCheck(s.ws, s.check, s.opts);
  assert.equal(pass.passed, true, pass.detail);
  assert.equal(pass.reward, 1);
  const log = s.calls();
  const creates = log.filter((l) => l.startsWith('run -d '));
  assert.equal(creates.length, 2);
  assert.ok(creates.every((l) => l.includes('--network none') && l.includes('-w /app')), creates.join('\n'));
  assert.ok(log.some((l) => /^exec -u 0 .* sh -c set -e; find \. -mindepth 1 -delete/.test(l)), 'WORKDIR is replaced as root');
  for (const c of creates) assert.ok(log.includes(`rm -f ${c.match(/--name (\S+)/)[1]}`));
  assert.deepEqual(fs.readdirSync(path.join(root, 'state')), []);
  assert.ok(!fs.existsSync(path.join(s.ws, 'logs')), 'grading never writes into the workspace');
});

test('a fractional reward is the score and not a pass; no reward file, or no container grader, fails with the reason', () => {
  const root = tmp();
  const half = verifySetup(root, 'mkdir -p "$ROOT/logs/verifier"; echo 0.5 > "$ROOT/logs/verifier/reward.txt"\n', { workdir: '/app', network: 'public', timeoutSec: 60, buildTimeoutSec: 60 });
  const r = harborVerify(half.ws, half.check, half.opts);
  assert.deepEqual([r.passed, r.reward], [false, 0.5]);
  assert.ok(half.calls().filter((l) => l.startsWith('run -d ')).every((l) => !l.includes('--network')), 'public keeps docker\'s default network');
  const none = verifySetup(tmp(), 'echo boom; exit 3\n');
  assert.match(harborVerify(none.ws, none.check, none.opts).detail, /^no reward file \(verifier exit 3\); output ends: boom/);
  assert.match(harborVerify(none.ws, none.check, { ...none.opts, grader: null }).detail, /needs --grader container/);
});

test('non-root users and a separate verifier map: users into the harbor block, artifacts inside WORKDIR only', () => {
  const root = tmp();
  const { bin } = fakeDocker(root);
  const toml = TOML.replace('schema_version = "1.4"', 'schema_version = "1.4"\nartifacts = ["/app/out", { source = "/app/log.txt", destination = "/check/log.txt" }]')
    .replace('timeout_sec = 120.0', 'timeout_sec = 120.0\nuser = "tester"\nenvironment_mode = "separate"\n[verifier.environment]\ndocker_image = "acme/verify:1"')
    .replace('timeout_sec = 300.0', 'timeout_sec = 300.0\nuser = "agent"');
  const src = harborTask(root, 'sep', toml);
  importHarbor(src, path.join(root, 'out'), { docker: bin });
  const h = JSON.parse(fs.readFileSync(path.join(root, 'out', 'sep.json'), 'utf8')).checks[0].harbor;
  assert.deepEqual([h.user, h.agentUser, h.verifier, h.verifierImage], ['tester', 'agent', 'separate', 'acme/verify:1']);
  assert.deepEqual(h.artifacts, [{ from: 'out', to: '/app/out' }, { from: 'log.txt', to: '/check/log.txt' }]);
  assert.deepEqual(validate(loadSchema('task'), JSON.parse(fs.readFileSync(path.join(root, 'out', 'sep.json'), 'utf8'))), []);
  const outside = harborTask(root, 'outside', TOML.replace('schema_version = "1.4"', 'schema_version = "1.4"\nartifacts = ["/etc/x"]').replace('timeout_sec = 120.0', 'timeout_sec = 120.0\nenvironment_mode = "separate"'));
  assert.throws(() => importHarbor(outside, path.join(root, 'out2'), { docker: bin }), /artifacts\[0\]: \/etc\/x is outside WORKDIR \/app/);
  assert.ok(!fs.existsSync(path.join(root, 'out2', 'outside.json')));
});

test('a separate verifier gets only the artifacts, keeps bundled tests, and runs test.sh as the verifier user', () => {
  const root = tmp();
  const s = verifySetup(root, 'mkdir -p "$ROOT/logs/verifier"; if [ -f "$ROOT/check/log.txt" ] && [ ! -e "$ROOT/bench-workspace" ]; then echo 1; else echo 0; fi > "$ROOT/logs/verifier/reward.txt"\n',
    { workdir: '/app', network: 'no-network', timeoutSec: 60, buildTimeoutSec: 60, user: 'tester', verifier: 'separate', verifierImage: 'acme/verify:1', artifacts: [{ from: 'log.txt', to: '/check/log.txt' }] });
  write(path.join(s.ws, 'log.txt'), 'ok\n');
  const r = harborVerify(s.ws, s.check, s.opts);
  assert.equal(r.passed, true, r.detail);
  assert.match(r.detail, /in acme\/verify:1/);
  const log = s.calls();
  assert.ok(log.some((l) => /^exec -u tester .*\/tests\/test\.sh >/.test(l)), log.join('\n'));
  assert.ok(!log.some((l) => /:\/tests$/.test(l)), 'a docker_image verifier bundles its tests');
  assert.ok(!log.some((l) => l.startsWith('run -d ') && l.includes(' -w ')), 'the verifier image keeps its own WORKDIR');
});

test('the image is built when it is not on the host yet, and reused when it is', () => {
  const root = tmp();
  const s = verifySetup(root, REWARD_IF_HELLO);
  process.env.FAKE_DOCKER_NO_IMAGE = '1';
  harborVerify(s.ws, s.check, s.opts);
  assert.equal(s.calls().filter((l) => l.startsWith('build -t konductor-harbor-hello:')).length, 1);
  delete process.env.FAKE_DOCKER_NO_IMAGE;
  harborVerify(s.ws, s.check, s.opts);
  assert.equal(s.calls().filter((l) => l.startsWith('build ')).length, 1);
});

/** The parts of an imported task the golden keeps: no benchmark text, only hashes of it. */
function goldenOf(out, id) {
  const task = JSON.parse(fs.readFileSync(path.join(out, `${id}.json`), 'utf8'));
  const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
  return { ...task, prompt: sha(task.prompt), hiddenTests: hashDir(path.join(out, 'hidden', id, 'tests')).slice(0, 16), hiddenEnvironment: hashDir(path.join(out, 'hidden', id, 'environment')).slice(0, 16) };
}

const CACHED = { 'hello-world': 'GnJ7H6gHMQoMdLKCfjuPVB', 'fix-git': 'kzqjKVWxvHZxV5xyLNLqJi' };
const cached = Object.entries(CACHED).map(([id, key]) => path.join(CACHE, key, id));

test('golden: Harbor hello-world and Terminal-Bench fix-git from the Harbor cache (skipped without it)', { skip: !cached.every((d) => fs.existsSync(d)) && `no ${cached.join(' or ')}` }, () => {
  const root = tmp();
  const { bin } = fakeDocker(root);
  const out = path.join(root, 'out');
  // The WORKDIR each real image reports (hello-world's Dockerfile; fix-git's image ends in /app/personal-site).
  for (const [dir, workdir] of [[cached[0], '/app'], [cached[1], '/app/personal-site']]) {
    process.env.FAKE_WORKDIR = workdir;
    importHarbor(dir, out, { docker: bin });
  }
  const got = Object.fromEntries(Object.keys(CACHED).map((id) => [id, goldenOf(out, id)]));
  if (process.env.UPDATE_GOLDEN) fs.writeFileSync(GOLDEN, `${JSON.stringify(got, null, 2)}\n`);
  assert.deepEqual(got, JSON.parse(fs.readFileSync(GOLDEN, 'utf8')));
});

test('bench tasks import --format harbor writes the tasks and prints them; a bad call or a refused task exits 2', () => {
  const root = tmp();
  const { bin } = fakeDocker(root);
  const src = harborTask(root);
  const out = path.join(root, 'out');
  const env = { ...process.env, BENCH_DOCKER: bin };
  const run = (...a) => spawnSync(process.execPath, [BENCH_JS, 'tasks', 'import', ...a], { encoding: 'utf8', env });
  const ok = run('--format', 'harbor', src, '--out', out);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /hello\.json/);
  assert.match(ok.stdout, /--extra-tasks/);
  assert.equal(run('--format', 'zip', src).status, 2);
  assert.match(run('--format', 'harbor').stderr, /a task or dataset directory/);
  const bad = run('--format', 'harbor', harborTask(root, 'win', tomlWith('os = "windows"')), '--out', path.join(root, 'o2'));
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /environment\.os: windows/);
});
