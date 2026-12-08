// SPDX-License-Identifier: Apache-2.0
// `--against REF`: the skills/ folder a baseline's freshness is judged against. Default is the checkout's own
// skills/; with a ref it is that ref's skills/, extracted to a scratch folder that dispose() removes.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { textFlag: val, repoRootOf } = require('../runner/lib/flag-values.js');

/**
 * The skills/ folder of `ref` in `repo`, as a scratch copy.
 * @param {string} repo the git checkout
 * @param {string} ref any ref git knows (tag, branch, sha, origin/main)
 * @returns {{ skillsDir: string, dispose: () => void }}
 */
function treeAt(repo, ref) {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'bench-against-'));
  const dispose = () => fs.rmSync(dir, { recursive: true, force: true });
  const pack = spawnSync('git', ['-C', repo, 'archive', '--format=tar', ref, 'skills'], { maxBuffer: 1 << 30 });
  if (pack.status !== 0) { dispose(); throw new Error(`--against ${ref}: git cannot read skills/ at that ref in ${repo}: ${String(pack.stderr).trim()}`); }
  const unpack = spawnSync('tar', ['-x', '-C', dir], { input: pack.stdout });
  if (unpack.status !== 0) { dispose(); throw new Error(`--against ${ref}: tar failed: ${String(unpack.stderr).trim()}`); }
  return { skillsDir: path.join(dir, 'skills'), dispose };
}

/**
 * The skills folder a command judges against: `--against REF`, else the checkout's own (`--repo-root`).
 * @param {object} opts the parsed flags
 * @returns {{ skillsDir: string, dispose: () => void, label: string }}
 */
function skillsDirOf(opts) {
  const repo = repoRootOf(opts);
  const ref = val(opts.against);
  if (!ref) return { skillsDir: path.join(repo, 'skills'), dispose: () => {}, label: 'the checkout' };
  return { ...treeAt(repo, ref), label: ref };
}

module.exports = { treeAt, skillsDirOf };
