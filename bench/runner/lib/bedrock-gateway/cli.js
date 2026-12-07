#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The two halves of the Bedrock gateway as processes (the shell scripts start them, see bench/ops/bedrock-gateway.sh):
//
//   feed  [--once] [--every-min N] -- CMD [ARGS...]
//       Runs CMD (the Claude Code auth helper, or aws sts assume-role), checks that it printed a temporary key set, and prints it as one
//       JSON line; again every N minutes (default 20). Fails (exit 1) when the first run fails. Keys leave this process only on stdout.
//   serve --prices FILE --cap-usd N [--region R] [--upstream http://127.0.0.1:PORT] [--spend-file FILE]
//       Reads key lines on stdin (the last valid one counts), serves the gateway on 127.0.0.1, and prints one line {"port", "token"} on
//       stdout, then {"keys":"ok"} when the first key line is accepted. Exits 0 when stdin closes or on SIGTERM, so the gateway never outlives the process that feeds it. The log goes to stderr.
//
// Exit 64 on a bad command line. `feed | serve` is the pair: no key is in an environment variable, an argument or a file.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { execFileSync } = require('node:child_process');
const { createGateway, HOST } = require('./gateway.js');
const { createKeyStore, parseKeys } = require('./keys.js');

const EX_USAGE = 64;
const HELPER_TIMEOUT_MS = 120 * 1000;
const usage = (msg) => { process.stderr.write(`${msg}\nusage: cli.js feed [--once] [--every-min N] -- CMD [ARGS...] | cli.js serve --prices FILE --cap-usd N [--region R] [--upstream URL] [--spend-file FILE]\n`); process.exit(EX_USAGE); };

/** { flag: value } of the `--flag value` pairs in `args`; `--once` is a bare flag. */
function flagsOf(args, bare = []) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) usage(`unexpected argument ${a}`);
    if (bare.includes(a)) { out[a.slice(2)] = true; continue; }
    if (i + 1 >= args.length) usage(`${a} needs a value`);
    out[a.slice(2)] = args[++i];
  }
  return out;
}

function feed(args) {
  const cut = args.indexOf('--');
  if (cut < 0 || cut === args.length - 1) usage('feed needs -- CMD');
  const f = flagsOf(args.slice(0, cut), ['--once']);
  const everyMin = f['every-min'] === undefined ? 20 : Number(f['every-min']);
  if (!(everyMin > 0)) usage('--every-min needs a number above 0');
  const [cmd, ...cmdArgs] = args.slice(cut + 1);
  const once = () => {
    const out = execFileSync(cmd, cmdArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: HELPER_TIMEOUT_MS });
    parseKeys(out);
    process.stdout.write(`${JSON.stringify(JSON.parse(out))}\n`);
  };
  try { once(); } catch { process.stderr.write('the key helper failed or gave no temporary key set\n'); process.exit(1); }
  if (f.once) return;
  process.stdout.on('error', () => process.exit(0));
  const timer = setInterval(() => {
    try { once(); } catch { process.stderr.write('a key refresh failed; the gateway keeps its current keys\n'); }
  }, everyMin * 60 * 1000);
  process.on('SIGTERM', () => { clearInterval(timer); process.exit(0); });
}

function loadPrices(file) {
  let p;
  try { p = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { usage(`--prices ${file} is not a readable JSON file`); }
  const names = Object.keys(p);
  const ok = names.length > 0 && names.every((m) => ['input', 'output', 'cacheRead', 'cacheWrite'].every((k) => typeof p[m]?.[k] === 'number' && p[m][k] >= 0));
  if (!ok) usage('--prices needs { model: { input, output, cacheRead, cacheWrite } } in USD per million tokens');
  return p;
}

/** The upstream of --upstream: Bedrock over https (default) or, for tests, plain http to 127.0.0.1 only. */
function upstreamOf(url) {
  if (url === undefined) return undefined;
  let u;
  try { u = new URL(url); } catch { usage('--upstream is not a URL'); }
  if (u.protocol !== 'http:' || u.hostname !== HOST) usage(`--upstream must be http://${HOST}:PORT`);
  return { protocol: 'http:', hostname: HOST, port: Number(u.port) };
}

async function serve(args) {
  const f = flagsOf(args);
  if (f.prices === undefined || f['cap-usd'] === undefined) usage('serve needs --prices and --cap-usd');
  const capUsd = Number(f['cap-usd']);
  if (!(capUsd > 0)) usage('--cap-usd needs a number above 0');
  const prices = loadPrices(f.prices);
  const upstream = upstreamOf(f.upstream);
  const keys = createKeyStore();
  const spendFile = f['spend-file'];
  const onSpend = (usd) => {
    if (!spendFile) return;
    const tmpFile = `${spendFile}.${process.pid}`;
    fs.writeFileSync(tmpFile, `${JSON.stringify({ spentUsd: usd, capUsd })}\n`, { mode: 0o600 });
    fs.renameSync(tmpFile, spendFile);
  };
  const token = crypto.randomBytes(24).toString('hex');
  const gw = createGateway({ token, region: f.region ?? 'us-east-1', prices, capUsd, keys, upstream, log: (l) => process.stderr.write(`${l}\n`), onSpend });
  const addr = await gw.listen();
  process.stdout.write(`${JSON.stringify({ port: addr.port, token })}\n`);
  let gotKeys = false;
  const stop = () => gw.close().then(() => process.exit(0));
  readline.createInterface({ input: process.stdin })
    .on('line', (line) => {
      try { keys.set(line); } catch (e) { process.stderr.write(`a key line was refused: ${e.message}\n`); return; }
      if (!gotKeys) { gotKeys = true; process.stdout.write('{"keys":"ok"}\n'); }
    })
    .on('close', stop);
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

const [mode, ...rest] = process.argv.slice(2);
if (path.basename(process.argv[1] ?? '') === 'cli.js') {
  if (mode === 'feed') feed(rest);
  else if (mode === 'serve') serve(rest).catch((e) => { process.stderr.write(`serve failed: ${e.code ?? 'error'}\n`); process.exit(1); });
  else usage('the first argument is feed or serve');
}
