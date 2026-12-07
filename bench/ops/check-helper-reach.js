#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// check-helper-reach.js -- can an agent in the bench sandbox get keys from this host's Claude Code auth helper? (D-413)
//
//   node bench/ops/check-helper-reach.js [--cmd "claude default-credential-export"]
//
// Runs the helper inside the same namespace a host run gives the agent (makeIsolation, real HOME hidden as in a run) and
// prints only the exit status and the number of output bytes, never the output. Run it from your own terminal, not from an
// agent: it does run the real helper. "reachable: NO" means the sandbox stops the helper; "reachable: YES" means a host
// run (`run-ctx-test.sh --harness claude`) must go through the quiet-host container instead.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeIsolation, probeUnshare } = require('../runner/lib/isolate.js');

const DEFAULT_CMD = `${path.join(os.homedir(), '.toolbox/bin/claude')} default-credential-export`;

/** Runs `cmd` (a shell word list) in the sandbox; returns { reachable, status, bytes }. Output is counted, never kept. */
function helperReach(cmd, { home = os.homedir() } = {}) {
  const probe = probeUnshare(home);
  if (!probe.ok) return { reachable: null, reason: `no namespace here: ${probe.reason}` };
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-reach-'));
  try {
    const bin = cmd.trim().split(/\s+/)[0];
    const iso = makeIsolation({ mode: 'unshare', scratchRoot: scratch, home, keep: [bin] });
    const w = iso.wrap('sh', ['-c', `${cmd} 2>/dev/null`]);
    const r = spawnSync(w.file, w.args, { encoding: 'buffer', timeout: 60000, maxBuffer: 1 << 20 });
    const bytes = r.stdout ? r.stdout.length : 0;
    return { reachable: r.status === 0 && bytes > 0, status: r.status, bytes };
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

if (require.main === module) {
  const i = process.argv.indexOf('--cmd');
  const res = helperReach(i > 0 ? process.argv[i + 1] : DEFAULT_CMD);
  if (res.reachable === null) { process.stderr.write(`${res.reason}\n`); process.exit(2); }
  process.stdout.write(`reachable: ${res.reachable ? 'YES' : 'NO'} (exit ${res.status}, ${res.bytes} bytes of output, not shown)\n`);
  process.exit(res.reachable ? 1 : 0);
}

module.exports = { helperReach };
