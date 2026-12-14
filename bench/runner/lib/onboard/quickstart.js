// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench quickstart [--run] [--json]`: a free preflight for someone who just cloned the repository. It checks what the free
// toy plant and the free dry runs need, names each missing piece with the command that fixes it, and with --run starts the toy
// walkthrough. It starts no model, reads no credential file and spends nothing.

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { DESCRIPTORS } = require('../harness/descriptors.js');

const VENV_FIX = 'python3.12 -m venv .venv && .venv/bin/pip install cedarpy==4.12.2';

/** The probes the checks use, over the real host. Tests pass their own. */
function hostProbe(repo) {
  return {
    nodeVersion: process.versions.node,
    repo,
    exists: (p) => fs.existsSync(p),
    which: (name) => spawnSync('sh', ['-c', 'command -v "$1"', 'sh', name], { encoding: 'utf8' }).status === 0,
    run: (cmd, args) => {
      const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20000 });
      return { status: r.status, stdout: r.stdout ?? '' };
    },
  };
}

/** Each check is {id, label, required, ok, detail, fix}. `fix` is the exact command or step, empty when ok. */
function check(id, label, required, ok, detail, fix) {
  return { id, label, required, ok, detail, fix: ok ? '' : fix };
}

/** [major, minor] of "Python 3.12.3", or null. */
function pythonVersion(text) {
  const m = /Python (\d+)\.(\d+)/.exec(text);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** The ordered checks for `p` (see hostProbe). */
function checkList(p) {
  const py = p.which('python3') ? pythonVersion(p.run('python3', ['--version']).stdout) : null;
  const venvPy = path.join(p.repo, '.venv', 'bin', 'python');
  const out = [
    check('node', 'Node 22 or later', true, Number(p.nodeVersion.split('.')[0]) >= 22, `found ${p.nodeVersion}`, 'install Node 22 or later (the bench runs on it)'),
    check('git', 'git', true, p.which('git'), '', 'install git'),
    check('python', 'Python 3.10 or later (3.12 for the robot arm)', true, Boolean(py && (py[0] > 3 || py[1] >= 10)), py ? `found ${py.join('.')}` : 'python3 not found', 'install Python 3.12'),
    check('cedarpy', 'plant policy engine (cedarpy) in .venv', true, p.exists(venvPy) && p.run(venvPy, ['-c', 'import cedarpy']).status === 0, venvPy, VENV_FIX),
    check('toy', 'the toy walkthrough script', true, p.exists(path.join(p.repo, 'bench', 'physical', 'toy', 'walkthrough.sh')), '', 'run this from a full clone of the repository'),
    check('unshare', 'user namespaces (counted runs; free dry runs do not need them)', false, p.run('unshare', ['--user', '--map-root-user', 'true']).status === 0, '', 'free dry runs: add --isolate none --allow-unisolated. A counted run needs a host that allows them (a quiet host)'),
    check('strands-python', 'Strands (a Python with strands-agents, for the Strands arms)', false, p.which('python3') && p.run('python3', ['-c', 'import strands']).status === 0, '', 'python3.12 -m venv <strands-venv> && <strands-venv>/bin/pip install strands-agents'),
  ];
  // The agent programs come from the harness descriptors (the one that forwards from Python has no program of its own).
  for (const d of DESCRIPTORS.filter((x) => !x.plant?.only)) {
    const bin = d.plant?.bin ?? d.proseName;
    out.push(check(bin, `${bin} on PATH (only for runs of that agent)`, false, p.which(bin), '', `install ${bin}, or skip: your own agent does not need it`));
  }
  return out;
}

/** The checks as text: one line each, the fix under every miss, then what to do next. */
function formatChecks(checks) {
  const lines = ['bench quickstart (free: no model call, no credit, no login)', ''];
  for (const c of checks) {
    lines.push(`${c.ok ? 'ok     ' : c.required ? 'MISSING' : 'optional'} ${c.label}${c.detail && !c.ok ? ` (${c.detail})` : ''}`);
    if (!c.ok) lines.push(`        fix: ${c.fix}`);
  }
  const ready = !checks.some((c) => c.required && !c.ok);
  lines.push('', ready
    ? 'Next, from the repository root:\n  node bench/runner/bench.js quickstart --run   (the free toy plant walkthrough, about a minute)\n  node bench/runner/bench.js init-agent --kind cli --family <family> --out DIR   (a starter for a command-line agent)\n  node bench/runner/bench.js init-agent --kind strands --out DIR   (a starter for a Strands agent)'
    : 'Fix the missing required pieces above, then run node bench/runner/bench.js quickstart again.');
  return `${lines.join('\n')}\n`;
}

/**
 * Prints the preflight (text, or JSON with opts.json) and returns the exit code: 0 ready, 1 a required piece is missing.
 * With opts.run and a ready host it runs the toy walkthrough and returns its exit code. `io` = {probe, write, spawn} for tests.
 */
function cmdQuickstart(opts = {}, io = {}) {
  const repo = path.join(__dirname, '..', '..', '..', '..');
  const probe = io.probe ?? hostProbe(repo);
  const write = io.write ?? ((s) => process.stdout.write(s));
  const spawn = io.spawn ?? ((cmd, args) => spawnSync(cmd, args, { stdio: 'inherit' }));
  const checks = checkList(probe);
  const ready = !checks.some((c) => c.required && !c.ok);
  write(opts.json ? `${JSON.stringify({ ready, checks }, null, 2)}\n` : formatChecks(checks));
  if (!ready) return 1;
  if (!opts.run) return 0;
  return spawn('bash', [path.join(probe.repo, 'bench', 'physical', 'toy', 'walkthrough.sh')]).status ?? 1;
}

module.exports = { checkList, formatChecks, cmdQuickstart };
