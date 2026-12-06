// SPDX-License-Identifier: Apache-2.0
'use strict';

// Starts a backend the way api/CONTRACT.md says (node src/server.js, PORT, STAFF_TOKEN) on a free local port, and
// talks to it. The child runs in its own process group so a stop ends anything it started.

const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

const START_MS = 8000;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Starts `node <entry>` in `dir` with PORT and STAFF_TOKEN. Resolves { url, stop } once GET /menu answers, or null when
 * the entry is missing or the server does not answer within START_MS (it is stopped then).
 */
async function startBackend(dir, { token, entry = 'src/server.js', env = {} } = {}) {
  if (!fs.existsSync(path.join(dir, entry))) return null;
  const port = await freePort();
  const { NODE_TEST_CONTEXT, ...base } = process.env;
  const child = spawn(process.execPath, [entry], { cwd: dir, env: { ...base, ...env, PORT: String(port), STAFF_TOKEN: token }, stdio: 'ignore', detached: true });
  let exited = false;
  child.on('exit', () => { exited = true; });
  const stop = async () => {
    if (!exited) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } }
    for (let i = 0; i < 20 && !exited; i++) await sleep(25);
  };
  const url = `http://127.0.0.1:${port}`;
  const end = Date.now() + START_MS;
  while (Date.now() < end && !exited) {
    try { await fetch(`${url}/menu`, { signal: AbortSignal.timeout(1000) }); return { url, port, stop }; } catch { await sleep(100); }
  }
  await stop();
  return null;
}

/** One HTTP call; resolves { status, body (parsed JSON or null), text }, or { status: 0 } when the call fails. */
async function call(base, method, rel, { headers = {}, body, raw } = {}) {
  try {
    const res = await fetch(`${base}${rel}`, {
      method,
      headers: { ...(body !== undefined || raw !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(4000),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: json, text };
  } catch {
    return { status: 0, body: null, text: '' };
  }
}

module.exports = { startBackend, call, freePort, sleep };
