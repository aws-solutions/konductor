// SPDX-License-Identifier: Apache-2.0
'use strict';

// `run --isolate container` (12-20): each trial's agent runs in its own container. A fake docker records every call, so
// the test sees what is mounted, copied in, run and removed with no daemon. The real thing is the free live check in
// bench/docs/harbor.md (a stub agent on one bench task and one imported Harbor task).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, write } = require('./helpers.js');
const { agentContainer, containerProblems, containerEnv, rowSteps, PINS } = require('../lib/agent-container.js');
const { DEFAULT_IMAGE } = require('../lib/harbor-export.js');
const { ISOLATE_MODES, isComparableMode, makeIsolation } = require('../lib/isolate.js');

const FAKE_DOCKER = `#!/bin/bash
echo "$*" >> "$FAKE_DOCKER_LOG"
case "$1" in
  image) [ -n "$FAKE_DOCKER_NO_IMAGE" ] && exit 1; exit 0 ;;
  run) echo started; exit 0 ;;
  exec|cp|rm|network) exit 0 ;;
  *) exit 2 ;;
esac
`;

function setup() {
  const root = tmp();
  const bin = path.join(root, 'docker');
  write(bin, FAKE_DOCKER);
  fs.chmodSync(bin, 0o755);
  const log = path.join(root, 'docker.log');
  process.env.FAKE_DOCKER_LOG = log;
  const kiroDir = path.join(root, 'pin');
  write(path.join(kiroDir, 'kiro-cli'), '#!/bin/sh\n');
  const cwd = path.join(root, 'r', 'work');
  const home = path.join(root, 'r', 'home');
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const ctx = { docker: bin, kiroBin: path.join(kiroDir, 'kiro-cli'), kiroSha: 'a'.repeat(64) };
  return { root, ctx, cwd, home, kiroDir, calls: () => fs.readFileSync(log, 'utf8').trim().split('\n') };
}

test.afterEach(() => { delete process.env.FAKE_DOCKER_NO_IMAGE; });

const own = `${process.getuid()}:${process.getgid()}`;
// The trial's own box; with an allow-list (the bench default) the egress proxy box starts first (egress.test.js).
const agentRun = (l) => l.startsWith('run -d ') && l.includes('--name konductor-agent-');

test('container is an opt-in isolate mode: never auto, comparable, and refused by the namespace builder', () => {
  assert.ok(ISOLATE_MODES.includes('container'));
  assert.equal(isComparableMode('container'), true);
  assert.throws(() => makeIsolation({ mode: 'container', scratchRoot: tmp() }), /for bench run only/);
});

test('a bench task: only the work folder is mounted; HOME and the pinned kiro-cli are copied in and checked by row 70\'s pin_check', () => {
  const s = setup();
  const iso = agentContainer({ ctx: s.ctx, task: { id: 't', checks: [] } });
  assert.throws(() => iso.wrap('kiro-cli', []), /not open/);
  iso.open({ cwd: s.cwd, home: s.home });
  const log = s.calls();
  const run = log.find(agentRun);
  assert.ok(!run.includes('--user') && run.includes('--cap-drop ALL') && run.includes('--security-opt no-new-privileges'), run);
  assert.equal(run.match(/ -v /g).length, 1, 'one mount');
  assert.ok(run.includes(`-v ${s.cwd}:${s.cwd}`) && run.includes(`-w ${s.cwd}`) && run.includes(DEFAULT_IMAGE), run);
  const name = run.match(/--name (\S+)/)[1];
  const steps = rowSteps(s.ctx.kiroSha);
  assert.ok(log.includes(`cp -a ${s.home} ${name}:${path.dirname(s.home)}`), 'HOME (with the sign-in copy) goes in by copy, kept the caller\'s own');
  assert.ok(log.includes(`cp -a ${s.kiroDir}/. ${name}:${steps.pinDir}`), 'the pinned binary goes in by copy');
  assert.ok(log.some((l) => l.startsWith(`exec -u ${own} -e HOME=${s.home} ${name} sh -c `) && l.includes(s.ctx.kiroSha)), 'the SHA-256 is checked inside');
});

test('the agent gets only the variables the bench set, never a host one, and runs the pinned binary', () => {
  const s = setup();
  process.env.MATE_HOST_ONLY = 'secret';
  const iso = agentContainer({ ctx: s.ctx, task: { id: 't', checks: [] } });
  iso.open({ cwd: s.cwd, home: s.home });
  const w = iso.wrap(s.ctx.kiroBin, ['chat', '--no-interactive'], { env: { ...process.env, HOME: s.home, KIRO_BENCH_SET: '1', TMPDIR: '/host/tmp' } });
  delete process.env.MATE_HOST_ONLY;
  const a = w.args.join(' ');
  assert.equal(w.file, s.ctx.docker);
  assert.match(a, new RegExp(`^exec -i -u ${own} -w ${s.cwd} -e KIRO_BENCH_SET=1 -e HOME=${s.home} -e TMPDIR=/tmp \\S+ ${rowSteps('a'.repeat(64)).pinDir}/kiro-cli chat --no-interactive$`));
  assert.ok(!a.includes('secret') && !a.includes('/host/tmp'));
  process.env.MATE_HOST_COPY = 'same';
  assert.deepEqual(containerEnv({ PATH: '/x', HOME: '/h', MATE_HOST_COPY: 'same' }, '/home'), { HOME: '/home', TMPDIR: '/tmp' });
  delete process.env.MATE_HOST_COPY;
});

test('close deletes the sign-in copy inside, copies HOME back, removes the container; later checks get a fresh network-less one', () => {
  const s = setup();
  const iso = agentContainer({ ctx: s.ctx, task: { id: 't', checks: [] } });
  iso.open({ cwd: s.cwd, home: s.home });
  const name = s.calls().find(agentRun).match(/--name (\S+)/)[1];
  iso.close();
  const log = s.calls();
  const at = (pre) => log.findIndex((l) => l.startsWith(pre));
  assert.ok(log[at(`exec -u 0 -e HOME=${s.home} ${name} sh -c rm -f`)].includes('data.sqlite3'));
  assert.ok(at(`exec -u 0 -e HOME=${s.home} ${name}`) < at(`cp ${name}:${s.home}/. ${s.home}`));
  assert.ok(at(`cp ${name}:${s.home}/.`) < at(`rm -f ${name}`));
  const check = iso.wrap('sh', ['-c', 'node --test']).args.join(' ');
  assert.ok(check.startsWith('run --rm --pull never --network none --cap-drop ALL') && check.includes(`-v ${s.cwd}:/grade`) && check.endsWith('sh -c node --test'), check);
});

test('an imported Harbor task runs in its own image at its WORKDIR, as its agent user, and the work folder is given back', () => {
  const s = setup();
  const task = { id: 'hello', hiddenDir: path.join(s.root, 'hidden', 'hello'), checks: [{ type: 'harbor', harbor: { image: 'acme/env:1', workdir: '/app', network: 'public', agentUser: 'agent' } }] };
  const iso = agentContainer({ ctx: s.ctx, task });
  iso.open({ cwd: s.cwd, home: s.home });
  const run = s.calls().find(agentRun);
  assert.ok(s.calls().some((l) => l.includes("chown -R 'agent'")) && run.includes(`-v ${s.cwd}:/app`) && run.includes('-w /app') && run.includes('acme/env:1') && !run.includes('--cap-drop'), run);
  assert.match(iso.wrap(s.ctx.kiroBin, []).args.join(' '), /^exec -i -u agent -w \/app /);
  iso.close();
  assert.ok(s.calls().some((l) => l.includes(`chown -R ${own} '/app'`)));
});

test('an image that is not on the host is refused before anything starts (the bench never pulls)', () => {
  const s = setup();
  process.env.FAKE_DOCKER_NO_IMAGE = '1';
  assert.throws(() => agentContainer({ ctx: { ...s.ctx, agentImage: 'acme/x:1' }, task: { id: 't', checks: [] } }).open({ cwd: s.cwd, home: s.home }), /acme\/x:1 is not on this host; run docker pull acme\/x:1 first/);
  assert.ok(!s.calls().some((l) => l.startsWith('run ')));
});

test('only kiro-cli arms and plain tasks run in the container; the pins are row 70\'s', () => {
  const { descriptorOf } = require('../lib/harness/runtime.js');
  const problems = containerProblems({ arms: [{ id: 'cc', runtime: 'claude-code' }, { id: 'k' }, { id: 'p', plant: true }], tasks: [{ id: 'r', real: 'x' }], descriptor: (a) => descriptorOf(a.runtime ?? 'kiro-cli') });
  assert.equal(problems.length, 3);
  assert.match(problems.join('\n'), /arm cc: .*supports containerIsolation \(this one is Claude Code\).*\n.*plant arm.*\n.*real-repository task/s);
  assert.equal(PINS.kiroSha256.length, 64);
  assert.match(fs.readFileSync(path.join(__dirname, '..', '..', 'ops', 'workspace', 'run-harbor-pilot.js'), 'utf8'), /PINS\.kiroSha256/);
});
