// SPDX-License-Identifier: Apache-2.0
'use strict';

// A stand-in `docker` for the Harbor and container tests: each container is a folder under FAKE_DOCKER_STATE, `cp`
// copies into and out of it, an `exec` of tests/test.sh runs FAKE_VERIFY over it (ROOT = the container's root), any
// other `exec` succeeds, and every call is logged. FAKE_DOCKER_NO_IMAGE makes `image inspect` fail; FAKE_WORKDIR is
// the WORKDIR an image reports; FAKE_IMAGE_ROOT seeds each new container.

const fs = require('node:fs');
const path = require('node:path');
const { write } = require('./helpers.js');

const FAKE_DOCKER = `#!/bin/bash
echo "$*" >> "$FAKE_DOCKER_LOG"
S="$FAKE_DOCKER_STATE"
case "$1" in
  image)
    [ -n "$FAKE_DOCKER_NO_IMAGE" ] && exit 1
    case "$4" in *.Id*) echo "sha256:fake-\${5//[^a-z0-9]/-}" ;; *WorkingDir*) echo "\${FAKE_WORKDIR-/app}" ;; esac; exit 0 ;;
  build) exit 0 ;;
  create|run)
    name=; while [ $# -gt 0 ]; do [ "$1" = --name ] && name="$2"; shift; done
    mkdir -p "$S/$name/root\${FAKE_WORKDIR-/app}"; [ -n "$FAKE_IMAGE_ROOT" ] && cp -a "$FAKE_IMAGE_ROOT/." "$S/$name/root/"; echo "$name"; exit 0 ;;
  exec)
    shift; while :; do case "$1" in -i|-d) shift ;; -u|-w|-e) shift 2 ;; *) break ;; esac; done
    n="$1"; cmd="$4"
    case "$cmd" in *"/tests/test.sh >"*) ROOT="$S/$n/root" bash "$FAKE_VERIFY" ;; *) exit 0 ;; esac ;;
  cp)
    shift; [ "$1" = -a ] && shift
    case "$1" in *:*) n="\${1%%:*}"; src="$S/$n/root\${1#*:}"; dst="$2" ;; *) n="\${2%%:*}"; src="$1"; dst="$S/$n/root\${2#*:}" ;; esac
    if [ -f "$src" ]; then mkdir -p "$(dirname "$dst")" && cp -a "$src" "$dst"; else mkdir -p "$dst" && cp -a "$src" "$dst"; fi ;;
  rm) rm -rf "\${S:?}/$3" ;;
  network) exit 0 ;;
  *) exit 2 ;;
esac
`;

const FAKE_VARS = ['FAKE_DOCKER_NO_IMAGE', 'FAKE_WORKDIR', 'FAKE_IMAGE_ROOT', 'FAKE_VERIFY'];

/** A fake docker in `root`, wired through process.env (and `env`); returns its path, its log and its calls so far. */
function fakeDocker(root, env = {}) {
  const bin = path.join(root, 'docker');
  write(bin, FAKE_DOCKER);
  fs.chmodSync(bin, 0o755);
  const log = path.join(root, 'docker.log');
  fs.mkdirSync(path.join(root, 'state'), { recursive: true });
  Object.assign(process.env, { FAKE_DOCKER_LOG: log, FAKE_DOCKER_STATE: path.join(root, 'state') }, env);
  return { bin, log, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []) };
}

/** Unsets the per-test switches of the fake (call it in test.afterEach). */
const resetFakeDocker = () => { for (const k of FAKE_VARS) delete process.env[k]; };

module.exports = { fakeDocker, resetFakeDocker };
