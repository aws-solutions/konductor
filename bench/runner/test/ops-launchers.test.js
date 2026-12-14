// SPDX-License-Identifier: Apache-2.0
// The owner's workspace scripts are versioned under bench/ops (DEBT D-236); the workspace keeps thin launchers written
// by bench/ops/make-launchers.sh. Each launcher's stub path is run here: against a stub ops tree where every script
// prints its own name, its arguments and KONDUCTOR_WS, so a launcher that points at the wrong file, drops an argument
// or forgets the workspace fails. No model call, no real script runs.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const OPS = path.join(__dirname, '..', '..', 'ops');
const MAKE = path.join(OPS, 'make-launchers.sh');
const SOURCED = new Set(['kp-pilot-lib.sh']);

/** Every file under bench/ops that gets a launcher, relative to bench/ops. */
function versioned() {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(OPS, rel), { withFileTypes: true })) {
      const r = path.posix.join(rel, e.name);
      if (e.isDirectory()) walk(r);
      else out.push(r);
    }
  };
  walk('workspace');
  walk('next-experiment-2026-11-22');
  return out.sort();
}

const destOf = (ws, rel) => (rel.startsWith('workspace/') ? path.join(ws, 'scripts', rel.slice('workspace/'.length)) : path.join(ws, 'reports', rel));

/** A temp workspace and a stub ops tree with one stub per versioned file. */
function setUp(t) {
  // realpath: make-launchers.sh writes the workspace's real path (pwd -P), so a symlinked TMPDIR must match it.
  const root = fs.realpathSync(mkScratch('ops-launchers-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ws = path.join(root, 'ws');
  const stub = path.join(root, 'ops');
  fs.mkdirSync(ws);
  for (const rel of versioned()) {
    const file = path.join(stub, 'bench', 'ops', rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (rel.endsWith('.sh')) fs.writeFileSync(file, SOURCED.has(path.basename(rel)) ? `STUB_SOURCED='${rel}'\n` : `echo "ran ${rel} ws=$KONDUCTOR_WS args=$*"\n`);
    else if (rel.endsWith('.js')) fs.writeFileSync(file, `console.log('ran ${rel} ws=' + process.env.KONDUCTOR_WS + ' args=' + process.argv.slice(2).join(' '));\n`);
    else fs.writeFileSync(file, `data ${rel}\n`);
  }
  return { ws, stub };
}

function make(ws, stub, ...args) {
  return spawnSync('bash', [MAKE, ws, ...args], { env: { ...process.env, KONDUCTOR_OPS: stub }, encoding: 'utf8' });
}

test('the versioned scripts parse, and none is the local-only credential script', () => {
  const files = versioned();
  assert.ok(files.length > 50, `found ${files.length}`);
  assert.ok(!files.some((f) => path.basename(f) === 'keep-creds-fresh.sh'), 'keep-creds-fresh.sh names an account and role: it stays local');
  for (const f of files.filter((x) => x.endsWith('.sh'))) {
    const r = spawnSync('bash', ['-n', path.join(OPS, f)], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${f}: ${r.stderr}`);
  }
});

test('every launcher runs its own versioned script with the arguments and the workspace', (t) => {
  const { ws, stub } = setUp(t);
  const r = make(ws, stub);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const rel of versioned()) {
    const dest = destOf(ws, rel);
    const env = { ...process.env, KONDUCTOR_OPS: stub };
    delete env.KONDUCTOR_WS;
    if (rel.endsWith('.sh') && SOURCED.has(path.basename(rel))) {
      const s = spawnSync('bash', ['-c', `. "${dest}"; echo "$STUB_SOURCED $KONDUCTOR_WS"`], { env, encoding: 'utf8' });
      assert.equal(s.stdout.trim(), `${rel} ${ws}`, rel);
    } else if (rel.endsWith('.sh')) {
      const s = spawnSync('bash', [dest, 'a b', 'c'], { env, encoding: 'utf8' });
      assert.equal(s.stdout.trim(), `ran ${rel} ws=${ws} args=a b c`, rel);
    } else if (rel.endsWith('.js')) {
      const s = spawnSync(process.execPath, [dest, 'x', 'y'], { env, encoding: 'utf8' });
      assert.equal(s.stdout.trim(), `ran ${rel} ws=${ws} args=x y`, `${rel}: ${s.stderr}`);
    } else {
      assert.ok(fs.lstatSync(dest).isSymbolicLink(), rel);
      assert.equal(fs.readFileSync(dest, 'utf8'), `data ${rel}\n`, rel);
    }
  }
});

// D-352: a script folded into another keeps its launcher; it runs the host script with the mode as the first argument.
test('a folded script keeps its launcher: the host script runs with the mode first and the same arguments', (t) => {
  const { ws, stub } = setUp(t);
  const r = make(ws, stub);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const folded = [
    ['sign-agent-baselines.sh', 'workspace/sign-spec-probes.sh', 'baselines'],
    ['run-plant-generator-pilot.sh', 'workspace/strands-counted-trial.sh', 'generator'],
    ['run-arm-test-on-head.sh', 'workspace/arm-signed-release-test-v2.sh', 'on-head'],
    ['arm-pose-two-host.sh', 'workspace/arm-signed-release-test-v2.sh', 'pose'],
    ['run-debt-p5.sh', 'workspace/run-debt-p3.sh', 'p5'],
    ['run-debt-p7.sh', 'workspace/run-debt-p3.sh', 'p7'],
    ['run-oc-plant.sh', 'workspace/run-cc-plant.sh', 'oc'],
    ['run-pilot-v2-rewrite.sh', 'workspace/run-pilot-v2-rerun.sh', 'rewrite'],
  ];
  const env = { ...process.env, KONDUCTOR_OPS: stub };
  delete env.KONDUCTOR_WS;
  for (const [name, host, mode] of folded) {
    assert.ok(!fs.existsSync(path.join(OPS, 'workspace', name)), `${name} is folded: its file is gone from bench/ops`);
    const s = spawnSync('bash', [path.join(ws, 'scripts', name), '--by', 'Ana', 'k-a'], { env, encoding: 'utf8' });
    assert.equal(s.stdout.trim(), `ran ${host} ws=${ws} args=${mode} --by Ana k-a`, name);
  }
  const named = make(ws, stub, '--check');
  assert.equal(named.status, 0, named.stdout);
});

// An old checkout still has the folded script: the launcher runs it, with no mode argument.
test('a folded launcher runs the old script when the checkout still has it', (t) => {
  const { ws, stub } = setUp(t);
  assert.equal(make(ws, stub).status, 0);
  const old = path.join(stub, 'bench', 'ops', 'workspace', 'sign-agent-baselines.sh');
  fs.writeFileSync(old, 'echo "ran old ws=$KONDUCTOR_WS args=$*"\n');
  const env = { ...process.env, KONDUCTOR_OPS: stub };
  delete env.KONDUCTOR_WS;
  const s = spawnSync('bash', [path.join(ws, 'scripts', 'sign-agent-baselines.sh'), '--by', 'Ana', 'k-a'], { env, encoding: 'utf8' });
  assert.equal(s.stdout.trim(), `ran old ws=${ws} args=--by Ana k-a`);
});

/**
 * The file names the README's table rows start with: the first word of a first cell in backticks, so
 * "| `run-x.sh` |" and "| `run-x.sh lite\|full [--plan]` |" both name run-x.sh.
 */
function readmeRows() {
  const readme = fs.readFileSync(path.join(OPS, 'README.md'), 'utf8');
  return new Set([...readme.matchAll(/^\| `([^` ]+)[^`]*` \|/gm)].map((m) => m[1]));
}

test('bench/ops/README.md lists every versioned file', () => {
  const rows = readmeRows();
  const missing = versioned().filter((rel) => !rows.has(rel.replace(/^(workspace|next-experiment-2026-11-22)\//, '')));
  assert.deepEqual(missing, []);
});

// The other half of the README rule (bench/ops/README.md, "Keep this README with the scripts"): a commit that
// deletes or renames a script drops or renames its rows too, so no file row names a script that is gone.
test('bench/ops/README.md has no file row for a script that is gone', () => {
  // Sections of the other folders (quiet-host/, refactor-regression/) name a file by its base name.
  const names = new Set();
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(OPS, rel), { withFileTypes: true })) {
      const r = path.posix.join(rel, e.name);
      if (e.isDirectory()) walk(r);
      else names.add(r.replace(/^(workspace|next-experiment-2026-11-22)\//, '')).add(e.name);
    }
  };
  walk('.');
  const gone = [...readmeRows()].filter((name) => /\.sh$/.test(name) && !names.has(name.replace(/^\.\//, '')));
  assert.deepEqual(gone, [], 'drop or rename these README rows in the commit that removed or renamed the script');
});

test('--check: a workspace of launchers passes; a plain copy, an unversioned script and a dangling launcher fail', (t) => {
  const { ws, stub } = setUp(t);
  assert.equal(make(ws, stub).status, 0);
  fs.writeFileSync(path.join(ws, 'scripts', 'README.md'), 'local index\n');
  fs.writeFileSync(path.join(ws, 'scripts', 'keep-creds-fresh.sh'), 'echo local only\n');
  const clean = make(ws, stub, '--check');
  assert.equal(clean.status, 0, clean.stdout);
  assert.match(clean.stdout, /^ok: every workspace owner script is a launcher/m);

  fs.rmSync(path.join(ws, 'scripts', 'run-skill-keep-prune.sh'));
  fs.writeFileSync(path.join(ws, 'scripts', 'run-skill-keep-prune.sh'), 'echo an edited copy\n');
  fs.writeFileSync(path.join(ws, 'scripts', 'run-new-thing.sh'), 'echo never versioned\n');
  fs.writeFileSync(path.join(ws, 'reports', 'next-experiment-2026-11-22', 'run-extra.sh'), 'echo never versioned\n');
  const launcher = fs.readFileSync(path.join(ws, 'scripts', 'run-skill-review.sh'), 'utf8').replaceAll('run-skill-review.sh', 'run-gone.sh');
  fs.writeFileSync(path.join(ws, 'scripts', 'run-gone.sh'), launcher);
  const r = make(ws, stub, '--check');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /plain copy of bench\/ops\/workspace\/run-skill-keep-prune\.sh .*scripts\/run-skill-keep-prune\.sh$/m);
  assert.match(r.stdout, /not in bench\/ops \(version it under bench\/ops\/workspace\/run-new-thing\.sh.*$/m);
  assert.match(r.stdout, /not in bench\/ops \(version it under bench\/ops\/next-experiment-2026-11-22\/run-extra\.sh/m);
  assert.match(r.stdout, /launcher with no versioned script bench\/ops\/workspace\/run-gone\.sh/m);
  assert.doesNotMatch(r.stdout, /README\.md|keep-creds-fresh/);
});

test('a file that is not a launcher is refused without --replace, and a rerun over launchers is clean', (t) => {
  const { ws, stub } = setUp(t);
  const own = path.join(ws, 'scripts', 'run-skill-keep-prune.sh');
  fs.mkdirSync(path.dirname(own), { recursive: true });
  fs.writeFileSync(own, 'echo the owner edit\n');
  const r = make(ws, stub);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /refused \(not a launcher; back it up and pass --replace\): .*run-skill-keep-prune\.sh/);
  assert.equal(fs.readFileSync(own, 'utf8'), 'echo the owner edit\n');
  assert.equal(make(ws, stub, '--replace').status, 0);
  const again = make(ws, stub);
  assert.equal(again.status, 0, again.stdout);
});

// The owner scripts that take the workspace from KONDUCTOR_WS and stop (exit 2) without it (DEBT D-343).
const OWNER = ['workspace/run-owner-queue.sh'];

test('named files: only their launchers are written, and a name that is not versioned is refused', (t) => {
  const { ws, stub } = setUp(t);
  const r = make(ws, stub, ...OWNER);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(fs.readdirSync(path.join(ws, 'scripts')).sort(), OWNER.map((rel) => path.basename(rel)).sort());
  const bad = make(ws, stub, 'workspace/run-not-there.sh');
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /not a versioned file under bench\/ops: workspace\/run-not-there\.sh/);
});

test('the owner launchers set KONDUCTOR_WS, so the real owner scripts pass their D-343 stop', (t) => {
  const { ws } = setUp(t);
  // KONDUCTOR_OPS names the checkout each script runs from (its own, as the owner command lines say); here this repo.
  const repo = path.resolve(OPS, '..', '..');
  const r = spawnSync('bash', [MAKE, ws, ...OWNER], { env: { ...process.env, KONDUCTOR_OPS: repo }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const env = { ...process.env, KONDUCTOR_OPS: repo };
  delete env.KONDUCTOR_WS;
  for (const rel of OWNER) {
    // Without the launcher the script stops at once for want of KONDUCTOR_WS.
    const bare = spawnSync('bash', [path.join(OPS, rel), '--no-such-flag'], { env, encoding: 'utf8' });
    assert.equal(bare.status, 2, rel);
    assert.match(bare.stderr, /STOP: set KONDUCTOR_WS/, rel);
    // Through the launcher it gets past that stop to its own argument check (exit 64), which runs nothing.
    const s = spawnSync('bash', [destOf(ws, rel), '--no-such-flag'], { env, encoding: 'utf8' });
    assert.equal(s.status, 64, `${rel}: ${s.stdout}${s.stderr}`);
    assert.doesNotMatch(s.stderr, /KONDUCTOR_WS/, rel);
    assert.match(s.stdout, /usage: bash \S+\/bench\/ops\/workspace\/\S+ \[--plan/, rel);
  }
});
