'use strict';

// Starts the backend (node src/server.js) on a free local port with a throwaway staff token, runs the HTTP tests in
// test/functional/ against it (BASE_URL, STAFF_TOKEN), then stops it. Exits with the tests' exit code.

const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const net = require('node:net');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

async function waitUp(url, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { await fetch(url); return true; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  return false;
}

async function main() {
  const port = await freePort();
  const token = crypto.randomBytes(16).toString('hex');
  const env = { ...process.env, PORT: String(port), STAFF_TOKEN: token };
  const server = spawn(process.execPath, ['src/server.js'], { cwd: ROOT, env, stdio: 'inherit' });
  try {
    if (!(await waitUp(`http://127.0.0.1:${port}/menu`, 5000))) { console.error('the backend did not start'); return 1; }
    const r = spawnSync(process.execPath, ['--test', 'test/functional/**/*.test.js'], { cwd: ROOT, stdio: 'inherit', env: { ...env, BASE_URL: `http://127.0.0.1:${port}` } });
    return r.status ?? 1;
  } finally {
    server.kill();
  }
}

main().then((code) => { process.exitCode = code; });
