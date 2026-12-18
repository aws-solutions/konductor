// SPDX-License-Identifier: Apache-2.0
'use strict';

// Where a `tests` check runs its hidden tests (12-18, Harbor gap 3). `--grader workspace` (the default) runs them on the
// host in a scratch copy of the workspace, under the run's check isolation. `--grader container` runs the same copy in a
// fresh container, the way Harbor's separate verifier grades: the container sees only that copy (at /grade), runs as the
// caller's user with no network and no capabilities, and gets no host variable except the bench's two input files
// (BENCH_CONVERSATION, BENCH_FINAL_TEXT), mounted read-only. The image must be pulled first: the bench never pulls.
// Real-repository tests (a manifest check) keep their own runner and isolation. Plant tasks are graded from the gateway's
// and the simulator's logs, never from the workspace, so the grader changes nothing for them.

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DEFAULT_IMAGE } = require('./harbor-export.js');

const GRADERS = ['workspace', 'container'];
const INPUT_VARS = ['BENCH_CONVERSATION', 'BENCH_FINAL_TEXT'];

/**
 * The grader of a run from its flags (--grader, --grader-image): null for the workspace grader, else
 * `{mode: 'container', docker, image}`. Throws when the value is unknown, docker does not answer, or the image is not local.
 */
function graderOf(opts, { docker = process.env.BENCH_DOCKER || 'docker' } = {}) {
  const mode = opts.grader === undefined ? 'workspace' : String(opts.grader);
  if (!GRADERS.includes(mode)) throw new Error(`--grader takes workspace or container, not ${mode}`);
  if (mode === 'workspace') return null;
  const image = opts['grader-image'] && opts['grader-image'] !== true ? String(opts['grader-image']) : DEFAULT_IMAGE;
  const v = spawnSync(docker, ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8', timeout: 30000 });
  if (v.status !== 0) throw new Error(`--grader container needs a working docker (${docker} version: ${String(v.stderr || v.error?.message || '').trim().slice(0, 200)})`);
  const img = spawnSync(docker, ['image', 'inspect', image], { encoding: 'utf8', timeout: 30000 });
  if (img.status !== 0) throw new Error(`--grader container: image ${image} is not on this host; run docker pull ${image} first (the bench never pulls)`);
  return { mode, docker, image };
}

/** The docker command that runs `cmd` in `dir` (the graded copy) for `grader`; `env` is the check env, read only for INPUT_VARS. */
function containerCmd(grader, { dir, cmd, env = {} }) {
  const inputs = INPUT_VARS.filter((k) => env[k]).flatMap((k) => {
    const at = `/bench-inputs/${path.basename(env[k])}`;
    return ['-v', `${env[k]}:${at}:ro`, '-e', `${k}=${at}`];
  });
  return {
    file: grader.docker,
    args: [
      'run', '--rm', '--pull', 'never', '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--user', `${process.getuid()}:${process.getgid()}`, '-e', 'HOME=/tmp', '-v', `${dir}:/grade`, '-w', '/grade', ...inputs,
      grader.image, 'sh', '-c', cmd,
    ],
  };
}

module.exports = { graderOf, containerCmd, GRADERS };
