// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/ops/lib.sh holds the say, stop and fail helpers the ops scripts had copied (BACKLOG B-005). These tests pin what
// each helper prints and how it exits, that no ops script keeps its own copy of a helper's exact line, and that each
// script that sources the library names a path that exists.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const OPS = path.join(__dirname, '..', '..', 'ops');
const LIB = path.join(OPS, 'lib.sh');
// The source line: from the script's folder ($(dirname "$0"), $(dirname "${BASH_SOURCE[0]}") or a variable holding it, such as
// $HERE), up to lib.sh, or to debt-batch/lib.sh, which sources lib.sh for the debt batch scripts.
const SOURCE_RE = /^\s*\. "\$(?:\(dirname "\$(?:0|\{BASH_SOURCE\[0\]\})"\)|[A-Za-z_]+)\/((?:\.\.\/)*)(debt-batch\/)?lib\.sh"/m;
const BATCH_LIB = path.join(OPS, 'workspace', 'debt-batch', 'lib.sh');

/** Every .sh file under bench/ops except the library itself, relative to bench/ops. */
function opsScripts() {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(OPS, rel), { withFileTypes: true })) {
      const r = path.posix.join(rel, e.name);
      if (e.isDirectory()) walk(r);
      else if (r.endsWith('.sh') && r !== 'lib.sh') out.push(r);
    }
  };
  walk('');
  return out.sort();
}

/** Runs `body` in sh after sourcing lib.sh. */
const sh = (body) => spawnSync('sh', ['-c', `. "${LIB}"; ${body}`], { encoding: 'utf8' });

test('lib.sh say prints a UTC time stamp; stop says STOP and exits 1; fail prints FAIL and exits 1 (B-005)', () => {
  const said = sh('say hello world');
  assert.equal(said.status, 0, said.stderr);
  assert.match(said.stdout, /^\[\d\d:\d\d\] hello world\n$/);
  const stopped = sh('stop no room; echo after');
  assert.equal(stopped.status, 1);
  assert.match(stopped.stdout, /^\[\d\d:\d\d\] STOP: no room\n$/);
  const failed = sh('fail case 2; echo after');
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, 'FAIL: case 2\n');
});

test('with STOP_STDERR=1, stop writes a bare "STOP: MSG" line to stderr, nothing to stdout, and exits 1 (B-005)', () => {
  const stopped = spawnSync('sh', ['-c', `STOP_STDERR=1; . "${LIB}"; stop no room; echo after`], { encoding: 'utf8' });
  assert.equal(stopped.status, 1);
  assert.equal(stopped.stdout, '');
  assert.equal(stopped.stderr, 'STOP: no room\n');
});

test('no ops script keeps its own stop that only writes "STOP: MSG" to stderr: it sets STOP_STDERR=1 and sources lib.sh (B-005)', () => {
  const own = /^stop\(\) \{ (echo "STOP: \$\*"|printf 'STOP: %s\\n' "\$\*") >&2; exit 1; \}$/m;
  assert.deepEqual(opsScripts().filter((rel) => own.test(fs.readFileSync(path.join(OPS, rel), 'utf8'))), []);
});

test('kiro_pinned stops every paid call while study R has recorded a refused reference read, and passes without the file', () => {
  const dir = mkScratch('ops-lib-refused-');
  try {
    const bin = path.join(dir, 'kiro');
    fs.writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const sha = require('node:crypto').createHash('sha256').update(fs.readFileSync(bin)).digest('hex');
    const marker = path.join(dir, 'REFUSED');
    const call = () => spawnSync('sh', ['-c', `. "${LIB}"; kiro_pinned "${bin}" "${sha}"; echo went`], { encoding: 'utf8', env: { ...process.env, REFS_REFUSED_FILE: marker } });
    const clear = call();
    assert.equal(clear.status, 0, clear.stdout);
    assert.match(clear.stdout, /went/);
    fs.writeFileSync(marker, 'refused\n');
    const blocked = call();
    assert.equal(blocked.status, 1);
    assert.match(blocked.stdout, /STOP: study R recorded a refused reference read/);
    assert.doesNotMatch(blocked.stdout, /went/);
    assert.ok(blocked.stdout.includes(marker), 'names the file to remove');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('pack_extra_tasks reads the pack list of a checkout in the new layout (bench/packs/konductor) and in the one before the corpus move (bench/suites), D-461', () => {
  const root = fs.realpathSync(mkScratch('pack-extra-'));
  const neu = path.join(root, 'new'); const old = path.join(root, 'old');
  fs.mkdirSync(path.join(neu, 'bench', 'packs', 'konductor', 'suites'), { recursive: true });
  fs.writeFileSync(path.join(neu, 'bench', 'packs', 'konductor', 'suites', 'pack.json'), JSON.stringify({ extraTasks: ['scenarios/t1', 'scenarios/t2'] }));
  fs.mkdirSync(path.join(old, 'bench', 'suites'), { recursive: true });
  fs.writeFileSync(path.join(old, 'bench', 'suites', 'pack.json'), JSON.stringify({ extraTasks: ['scenarios/t1', 'scenarios/t2'] }));
  assert.equal(sh(`pack_extra_tasks "${neu}" /study/tasks`).stdout.trim(), `${neu}/bench/packs/konductor/scenarios/t1,${neu}/bench/packs/konductor/scenarios/t2,/study/tasks`);
  assert.equal(sh(`pack_extra_tasks "${old}" /study/tasks`).stdout.trim(), `${old}/bench/scenarios/t1,${old}/bench/scenarios/t2,/study/tasks`);
  assert.notEqual(sh(`pack_extra_tasks "${root}/none" /study/tasks`).status, 0, 'a checkout with neither layout still fails');
});

test('Q1: queue_done_line names the step count; is_queue_done takes any count and nothing else; no waiter checks a literal count', () => {
  assert.equal(sh('queue_done_line 8').stdout, 'queue: all 8 steps done\n');
  for (const n of [8, 9]) assert.equal(sh(`is_queue_done "$(queue_done_line ${n})"`).status, 0, `${n} steps`);
  for (const bad of ['queue: stopped at x', 'queue: all steps done', 'queue: all x steps done', 'queue: all 9 steps done!', ' queue: all 9 steps done', '']) {
    assert.equal(sh(`is_queue_done '${bad}'`).status, 1, bad);
  }
  for (const rel of opsScripts()) assert.doesNotMatch(fs.readFileSync(path.join(OPS, rel), 'utf8'), /= "queue: all [0-9]+ steps done"/, rel);
});

test('no ops script keeps a copy of a lib.sh helper line, and each one that sources lib.sh names a path that exists (B-005)', () => {
  const helpers = fs.readFileSync(LIB, 'utf8').split('\n').filter((l) => /^(say|stop|fail)\(\) \{/.test(l));
  assert.equal(helpers.length, 3, 'lib.sh defines say, stop and fail on one line each');
  const copies = [];
  const missing = [];
  let sourcing = 0;
  for (const rel of opsScripts()) {
    const text = fs.readFileSync(path.join(OPS, rel), 'utf8');
    const lines = new Set(text.split('\n'));
    for (const h of helpers) if (lines.has(h)) copies.push(`${rel}: ${h}`);
    const m = text.match(SOURCE_RE);
    if (!m || (!m[1] && !m[2])) continue; // no source line, or a lib.sh of the script's own folder (another library)
    sourcing++;
    if (path.resolve(OPS, path.dirname(rel), m[1], m[2] || '', 'lib.sh') !== (m[2] ? BATCH_LIB : LIB)) missing.push(rel);
  }
  assert.deepEqual(copies, []);
  assert.deepEqual(missing, []);
  assert.ok(sourcing >= 25, `only ${sourcing} ops scripts source lib.sh`);
});

test('wait_free waits while its check names a reason, stops after WAIT_MAX, and never waits when free', () => {
  const { spawnSync } = require('node:child_process');
  const lib = path.join(__dirname, '..', '..', 'ops', 'lib.sh');
  const run = (script, env = {}) => spawnSync('bash', ['-c', `. ${lib}; ${script}`], { encoding: 'utf8', env: { ...process.env, ...env } });
  // busy twice, then free: two waiting lines, exit 0
  let r = run('f=$(mktemp); why() { echo x >> "$f"; [ "$(wc -l < "$f")" -le 2 ] && echo "load 4.79 is 4 or more"; return 0; }; wait_free why; echo done; rm -f "$f"', { WAIT_MAX: '10', WAIT_STEP: '0' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal((r.stdout.match(/waiting: load 4.79 is 4 or more/g) || []).length, 2);
  assert.match(r.stdout, /done$/m);
  // busy for good: stops after the bound with the reason, exit 1
  r = run('why() { echo "load 4.79 is 4 or more"; }; wait_free why', { WAIT_MAX: '2', WAIT_STEP: '1' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /STOP: load 4.79 is 4 or more for 2s; nothing more started; rerun this command later \(it resumes\)/);
  // free at once: no wait line; arguments reach the check
  r = run('why() { [ "$1" = judge ] && echo "busy for $1"; return 0; }; wait_free why other; echo ok', { WAIT_MAX: '0' });
  assert.equal(r.status, 0);
  assert.doesNotMatch(r.stdout, /waiting/);
});

test('docker_mount_users: a path mounted by any container (running or stopped) is in use; a failed docker keeps it; no docker, nothing', () => {
  const { spawnSync } = require('node:child_process');
  const lib = path.join(__dirname, '..', '..', 'ops', 'lib.sh');
  const d = mkScratch('ops-lib-dmu-');
  const dk = path.join(d, 'docker');
  // a stub docker: two containers (one stopped); konductor-quiet mounts /ws/worktrees/quiet-host, the other /var/tmp/x
  fs.writeFileSync(dk, '#!/bin/sh\n[ -n "$DK_FAIL" ] && exit 1\ncase "$1" in\n  ps) echo a1; echo b2 ;;\n  inspect) echo "/konductor-quiet /ws/worktrees/quiet-host /var/tmp/plant-counted-r2"; echo "/old-stopped /var/tmp/x" ;;\nesac\n', { mode: 0o755 });
  const run = (arg, env = {}) => spawnSync('bash', ['-c', `. ${lib}; docker_mount_users "$1"`, '_', arg], { encoding: 'utf8', env: { ...process.env, DOCKER_CMD: dk, ...env } });
  try {
    assert.equal(run('/ws/worktrees/quiet-host').stdout, 'konductor-quiet /ws/worktrees/quiet-host\n', 'the mounted checkout itself');
    assert.equal(run('/ws/worktrees').stdout, 'konductor-quiet /ws/worktrees/quiet-host\n', 'a folder that holds a mounted one');
    assert.equal(run('/ws/worktrees/quiet-host/bench').stdout, 'konductor-quiet /ws/worktrees/quiet-host\n', 'a folder inside a mounted one');
    assert.equal(run('/var/tmp/x').stdout, 'old-stopped /var/tmp/x\n', 'a stopped container counts too');
    assert.equal(run('/ws/worktrees/quiet-host-2').stdout, '', 'a name that only starts the same is not in use');
    assert.equal(run('/ws/worktrees/ops').stdout, '');
    assert.equal(run('/ws/worktrees/ops', { DK_FAIL: '1' }).stdout, '? docker failed\n', 'a failed docker keeps the path');
    assert.equal(run('/ws/worktrees/quiet-host', { DOCKER_CMD: path.join(d, 'no-such-docker') }).stdout, '', 'no docker, no containers');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('script_path_users: a workspace path a batch script names (or a folder holding or inside one) is in use; other paths are not', () => {
  // 2026-12-03: P4's Strands step stopped because worktrees/konductor-plant/.worktrees/arm-test, the default checkout
  // strands-counted-trial.sh names, had been removed; no process and no container used it at the time.
  const { spawnSync } = require('node:child_process');
  const lib = path.join(__dirname, '..', '..', 'ops', 'lib.sh');
  const d = mkScratch('ops-lib-spu-');
  const scripts = path.join(d, 'scripts');
  fs.mkdirSync(scripts);
  fs.writeFileSync(path.join(scripts, 'strands-counted-trial.sh'), 'checkout=${PLANT_CHECKOUT:-$w/worktrees/konductor-plant/.worktrees/arm-test}\n');
  fs.writeFileSync(path.join(scripts, 'notes.txt'), 'worktrees/old-thing is mentioned in a note, not a script\n');
  const ws = '/ws';
  const run = (arg, dirs = [scripts]) => spawnSync('bash', ['-c', `. ${lib}; script_path_users "$@"`, '_', arg, ws, ...dirs], { encoding: 'utf8' });
  try {
    const hit = `${path.join(scripts, 'strands-counted-trial.sh')} worktrees/konductor-plant/.worktrees/arm-test\n`;
    assert.equal(run('/ws/worktrees/konductor-plant/.worktrees/arm-test').stdout, hit, 'the named checkout itself');
    assert.equal(run('/ws/worktrees/konductor-plant').stdout, hit, 'a folder that holds the named one');
    assert.equal(run('/ws/worktrees/konductor-plant/.worktrees/arm-test/bench').stdout, hit, 'a folder inside the named one');
    assert.equal(run('/ws/worktrees/konductor-plant/.worktrees/arm-test-2').stdout, '', 'a name that only starts the same is not in use');
    assert.equal(run('/ws/worktrees/old-thing').stdout, '', 'only *.sh scripts count');
    assert.equal(run('/elsewhere/x').stdout, '', 'a path outside the workspace is not matched');
    assert.equal(run('/ws/worktrees/konductor-plant', [path.join(d, 'missing')]).stdout, '', 'a missing scripts folder names nothing');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
