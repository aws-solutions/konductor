// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench.js pack check|hash|write|path: the task pack manifest (bench-pack.json, pack.js). Free: no model call.
//   pack check [--pack DIR]                                    exit 1 when the manifest is unsound or its hash is stale
//   pack hash  [--pack DIR]                                    the { packName, packVersion, packSha256 } a run would record
//   pack write [--pack DIR] --version X.Y.Z [--name N --include a,b [--content-lock FILE]]   write the manifest; the bump rule applies
//   pack path  [--pack DIR]                                    the pack root in use
// Usage errors exit 64.

const path = require('node:path');
const pack = require('./pack.js');
const { layout } = require('./paths.js');

const usage = (msg) => ({ code: 64, lines: [`pack: ${msg}`] });
const list = (v) => (typeof v === 'string' ? v.split(',').filter(Boolean) : undefined);

function write(root, opts) {
  if (typeof opts.version !== 'string') return usage('write needs --version X.Y.Z');
  const first = !pack.readManifest(root);
  const include = list(opts.include);
  if (first && (typeof opts.name !== 'string' || !include)) return usage('the first write needs --name and --include a,b (the folders the hash covers)');
  try {
    const m = pack.writePack(root, { name: opts.name, version: opts.version, include, contentLock: typeof opts['content-lock'] === 'string' ? opts['content-lock'] : undefined });
    return { code: 0, lines: [`wrote ${path.join(root, pack.MANIFEST_NAME)}: ${m.name} ${m.version} ${m.packSha256.slice(0, 12)}`] };
  } catch (e) {
    return { code: 1, lines: [`pack write refused: ${e.message}`] };
  }
}

/** Runs one pack sub-command: { code, lines }. `args` is the positional list (sub-command first), `opts` the parsed flags. */
function runPack(args, opts = {}) {
  const sub = args[0];
  const root = typeof opts.pack === 'string' ? path.resolve(opts.pack) : layout().packRoot;
  if (sub === 'path') return { code: 0, lines: [root] };
  if (sub === 'hash') return { code: 0, lines: [JSON.stringify(pack.packRecord(root))] };
  if (sub === 'check') {
    const problems = pack.checkPack(root);
    const m = pack.readManifest(root);
    return problems.length ? { code: 1, lines: problems } : { code: 0, lines: [`ok: ${root} matches its ${pack.MANIFEST_NAME} (${m.name} ${m.version})`] };
  }
  if (sub === 'write') return write(root, opts);
  return usage('use one of: check, hash, write, path');
}

function cmdPack(opts) {
  const { code, lines } = runPack(opts._, opts);
  for (const l of lines) (code === 0 ? console.log : console.error)(l);
  process.exitCode = code;
}

module.exports = { runPack, cmdPack };
