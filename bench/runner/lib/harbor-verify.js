// SPDX-License-Identifier: Apache-2.0
'use strict';

// The `harbor` check (12-20): a Harbor task's own verifier, run under `--grader container` the way Harbor 0.28.0 runs it.
// The task's image comes from its docker_image (local only) or its environment/Dockerfile, built as
// konductor-harbor-<id>:<hash of environment/>. One fresh container per check (container-box.js), always removed:
//   shared mode (the default)   WORKDIR is replaced by a copy of the agent's workspace, tests/ goes to /tests
//   separate mode               the verifier's own image (verifier docker_image, else tests/Dockerfile built, else the
//                               task image); only the task's artifacts are copied in, each to its own path, and tests/
//                               goes to /tests unless the image bundles it
// The network is the task's: no-network is --network none, public docker's default, allowlist the proxy of egress.js.
// The preparation runs as root; tests/test.sh runs as the verifier user (the image's default when unset) and writes
// /logs/verifier/reward.json or reward.txt. The reward is the score; the check passes at 1 or more.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { hashDir } = require('./task-inputs.js');
const { openBox, must, dk, tail } = require('./container-box.js');
const { startEgress } = require('./egress.js');

const DEFAULT_VERIFIER_TIMEOUT_SEC = 600;
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** The image tag the bench builds for the build directory `dir` of task `id`. */
const imageTag = (id, dir) => `konductor-harbor-${id.toLowerCase().replace(/[^a-z0-9-]/g, '-')}:${hashDir(dir).slice(0, 12)}`;

function buildImage(docker, dir, id, buildTimeoutSec) {
  const tag = imageTag(id, dir);
  must(dk(docker, ['build', '-t', tag, dir], (buildTimeoutSec ?? 600) * 1000), `docker build of ${dir}`);
  return tag;
}

/** The bench's image of build directory `dir`: reused when it is on the host, else built. */
function ensureImage(docker, dir, id, buildTimeoutSec) {
  const tag = imageTag(id, dir);
  return dk(docker, ['image', 'inspect', tag]).status === 0 ? tag : buildImage(docker, dir, id, buildTimeoutSec);
}

/** The image the agent works in for the harbor check `h` of the task whose hidden dir is `hiddenDir`. */
const taskImage = (docker, h, hiddenDir) => h.image ?? ensureImage(docker, path.join(hiddenDir, 'environment'), path.basename(hiddenDir), h.buildTimeoutSec);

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
  const text = fs.readFileSync(txt, 'utf8').trim();
  const n = Number(text);
  return Number.isFinite(n) && text !== '' ? n : 'reward.txt is not a number';
}

/** Docker flags for the verifier's network, limits and variables; `netFlags` replaces the network part when given. */
const verifierFlags = (h, netFlags) => [
  ...(netFlags ?? (h.network === 'no-network' ? ['--network', 'none'] : [])),
  ...(h.cpus ? ['--cpus', String(h.cpus)] : []),
  ...(h.memoryMb ? ['--memory', `${h.memoryMb}m`] : []),
  ...Object.entries(h.env || {}).flatMap(([k, val]) => ['-e', `${k}=${val}`]),
  '--security-opt', 'no-new-privileges',
];

/** Lays the inputs into `box`: the workspace over WORKDIR (shared) or the artifacts at their paths (separate), then tests/. */
function fillVerifier(box, root, h, { testsDir, bundled }) {
  const asRoot = (cmd, what) => must(box.sh(cmd, { user: '0' }), what);
  if (h.verifier === 'separate') {
    for (const a of h.artifacts || []) {
      const src = path.join(root, a.from);
      if (!fs.existsSync(src)) continue;
      const dir = fs.statSync(src).isDirectory();
      asRoot(`mkdir -p ${shq(dir ? a.to : path.posix.dirname(a.to))}`, `mkdir of ${a.to}`);
      box.cpIn(dir ? `${src}/.` : src, a.to);
    }
  } else {
    box.cpIn(`${root}/.`, '/bench-workspace');
    asRoot('set -e; find . -mindepth 1 -delete; cp -a /bench-workspace/. .; rm -rf /bench-workspace', 'laying the workspace over WORKDIR');
  }
  if (!bundled) box.cpIn(`${testsDir}/.`, '/tests');
  const own = h.user ? `; chown -R ${shq(h.user)} /logs${h.verifier === 'separate' ? '' : ' .'}` : '';
  asRoot(`set -e; mkdir -p /logs/verifier /logs/agent; chmod +x /tests/test.sh${own}`, 'preparing /logs and /tests');
}

/**
 * The `harbor` check: the task's verifier in a fresh container (opts.grader is grader.js's container grader), over a copy
 * of the workspace `root`. Returns {passed, detail, reward}.
 */
function harborVerify(root, check, opts = {}) {
  const h = check.harbor || {};
  if (!opts.grader) return { passed: false, detail: 'a harbor check needs --grader container (it runs the task\'s own verifier in its image)' };
  const docker = opts.grader.docker;
  const testsDir = path.join(opts.hiddenDir, 'tests');
  const parent = opts.scratchDir || os.tmpdir();
  fs.mkdirSync(parent, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(parent, 'harbor-'));
  let box = null;
  let egress = null;
  try {
    const separate = h.verifier === 'separate';
    const testsImage = separate && !h.verifierImage && fs.existsSync(path.join(testsDir, 'Dockerfile'));
    const image = separate ? h.verifierImage ?? (testsImage ? ensureImage(docker, testsDir, `${path.basename(opts.hiddenDir)}-verifier`, h.buildTimeoutSec) : taskImage(docker, h, opts.hiddenDir)) : taskImage(docker, h, opts.hiddenDir);
    // An allow-list (egress.js): the verifier's only way out is a proxy that admits the task's hosts.
    if (h.network === 'allowlist') egress = startEgress({ docker, hosts: h.allowedHosts || [], waitMs: opts.egressWaitMs });
    box = openBox({ docker, image, what: 'harbor-verify', flags: verifierFlags(h, egress?.flags), workdir: separate ? undefined : h.workdir });
    fillVerifier(box, root, h, { testsDir, bundled: separate && (Boolean(h.verifierImage) || testsImage) });
    const secs = h.timeoutSec ?? DEFAULT_VERIFIER_TIMEOUT_SEC;
    const run = box.sh('/tests/test.sh > /logs/verifier/test-stdout.txt 2>&1', { user: h.user, timeoutMs: secs * 1000 + 30000 });
    const logs = path.join(scratch, 'logs');
    box.cpOut('/logs/verifier/.', logs);
    const reward = readReward(logs);
    if (typeof reward === 'number') return { passed: reward >= 1, reward, detail: `reward ${reward} (Harbor verifier in ${image})` };
    const stdout = path.join(logs, 'test-stdout.txt');
    const output = fs.existsSync(stdout) ? fs.readFileSync(stdout, 'utf8') : `${run.stdout || ''}${run.stderr || ''}`;
    const how = run.error?.code === 'ETIMEDOUT' ? `verifier timed out after ${secs}s` : `verifier exit ${run.status}`;
    return { passed: false, detail: `${reward ?? 'no reward file'} (${how}); output ends: ${tail(output)}` };
  } catch (e) {
    return { passed: false, detail: e.message };
  } finally {
    box?.remove();
    egress?.stop();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

module.exports = { harborVerify, readReward, imageTag, buildImage, ensureImage, taskImage, DEFAULT_VERIFIER_TIMEOUT_SEC };
