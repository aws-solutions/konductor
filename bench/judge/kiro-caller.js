// SPDX-License-Identifier: Apache-2.0
'use strict';

// The kiro-cli judge caller of a judge command (the `kiro` backend, and the kiro-cli legs of a routed panel): its own
// scratch HOME with only the sign-in copied in, run under the isolation mode.

const fs = require('node:fs');
const path = require('node:path');
const sandbox = require('../runner/lib/sandbox.js');
const { resolveIsolation } = require('../runner/lib/isolate.js');
const { makeKiroCaller } = require('./model.js');

/**
 * The kiro-cli caller for the judge options `opts` (`auth-db`, `isolate`, `hide`, `kiro-bin`). `runDir` holds the raw
 * streams (`judge/raw`). `kiroBin` wins over `--kiro-bin`; with neither, the build on PATH is used (the plain `kiro` backend).
 */
function kiroCallerFor(opts, { runDir, timeoutMs, log, kiroBin = null }) {
  const authDb = opts['auth-db'] ? path.resolve(opts['auth-db']) : sandbox.defaultAuthDb();
  if (!fs.existsSync(authDb)) throw new Error(`kiro-cli auth database not found: ${authDb} (log in with kiro-cli first)`);
  const isolation = resolveIsolation(opts.isolate || 'auto');
  log(`isolation: ${isolation.mode} (${isolation.reason})`);
  const hide = [...String(opts.hide || '').split(',').filter(Boolean), ...String(process.env.BENCH_HIDE_EXTRA || '').split(',').filter(Boolean)];
  const bin = kiroBin ?? (opts['kiro-bin'] ? path.resolve(opts['kiro-bin']) : null);
  return makeKiroCaller({ authDb, timeoutMs, isolation: { mode: isolation.mode, hide }, rawDir: path.join(runDir, 'judge', 'raw'), ...(bin ? { kiroBin: bin } : {}) });
}

module.exports = { kiroCallerFor };
