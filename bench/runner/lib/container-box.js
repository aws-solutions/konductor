// SPDX-License-Identifier: Apache-2.0
'use strict';

// One long-lived container for a trial (12-20): started with a keep-alive loop, filled with `docker cp -a`, driven with
// `docker exec`, and always removed by its exact name. Shared by the per-trial agent container (agent-container.js), the
// Harbor verifier (harbor-import.js) and the egress proxy (egress.js), so each one creates, copies and cleans up the same way.

const { spawnSync } = require('node:child_process');

const KEEP_ALIVE = 'trap "exit 0" TERM; while :; do sleep 3600; done';
const tail = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(-300);
const dockerOf = (docker) => docker || process.env.BENCH_DOCKER || 'docker';
const dk = (docker, args, timeoutMs = 120000) => spawnSync(docker, args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
const uniqueName = (what) => `konductor-${what}-${process.pid}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function must(r, what) {
  if (r.status !== 0) throw new Error(`${what} failed: ${tail(r.stderr || r.error?.message)}`);
  return r.stdout;
}

/** `-e K=V` pairs of `env`. */
const envFlags = (env = {}) => Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]);

/** The `docker exec` arguments for `argv` in box `name`: as `user`, in `workdir`, with `env`; `-i` keeps stdin open. */
function execArgs(name, argv, { user, env, workdir, interactive = false } = {}) {
  return ['exec', ...(interactive ? ['-i'] : []), ...(user ? ['-u', String(user)] : []), ...(workdir ? ['-w', workdir] : []), ...envFlags(env), name, ...argv];
}

/**
 * Starts a container of `image` named konductor-<what>-<pid>-<random> with `flags` (network, user, mounts, limits) and
 * returns its handle. A failed start removes what it made and throws.
 */
function openBox({ docker, image, what, flags = [], workdir }) {
  const d = dockerOf(docker);
  const name = uniqueName(what);
  const r = dk(d, ['run', '-d', '--name', name, ...flags, ...(workdir ? ['-w', workdir] : []), '--entrypoint', 'sh', image, '-c', KEEP_ALIVE]);
  if (r.status !== 0) {
    dk(d, ['rm', '-f', name]);
    must(r, `docker run of ${image}`);
  }
  return {
    name,
    docker: d,
    /** Copies host `src` to `dest` in the box, keeping owners (cp -a). */
    cpIn(src, dest, timeoutMs = 600000) { must(dk(d, ['cp', '-a', src, `${name}:${dest}`], timeoutMs), `docker cp of ${src} into ${name}`); },
    /** Copies `src` in the box to host `dest`; returns whether it worked (a missing path is not an error). */
    cpOut(src, dest, timeoutMs = 600000) { return dk(d, ['cp', `${name}:${src}`, dest], timeoutMs).status === 0; },
    /** Runs `sh -c cmd` in the box; returns the spawnSync result. */
    sh(cmd, opts = {}) { return dk(d, execArgs(name, ['sh', '-c', cmd], opts), opts.timeoutMs ?? 120000); },
    /** The command line (file, args) that runs `argv` in the box, for a caller that spawns it itself. */
    command(argv, opts = {}) { return { file: d, args: execArgs(name, argv, opts) }; },
    /** Removes the box and everything in it. Never throws. */
    remove() { dk(d, ['rm', '-f', name]); },
  };
}

module.exports = { openBox, must, dk, tail, dockerOf, uniqueName, envFlags };
