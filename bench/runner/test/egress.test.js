// SPDX-License-Identifier: Apache-2.0
'use strict';

// Network policy per task (12-20, Harbor parity C): a task names the hosts it may reach, and the per-trial container
// (and the Harbor verifier's) reaches only those, through an allow-list proxy on an internal docker network. Offline:
// the proxy runs here on loopback in front of a local stub server; an allowed host passes and any other is refused.
// The docker wiring uses the fake docker.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { tmp, write } = require('./helpers.js');
const { fakeDocker, resetFakeDocker } = require('./fake-docker.js');
const { hostAllowed, startEgress, agentEgress, AGENT_HOSTS, PROXY_SCRIPT } = require('../lib/egress.js');
const { agentContainer } = require('../lib/agent-container.js');
const { harborVerify } = require('../lib/harbor-verify.js');
const { importHarbor } = require('../lib/harbor-import.js');

test.afterEach(resetFakeDocker);

test('hosts match as Harbor names them: exact, a leading *. for subdomains only, IPv4 and CIDR', () => {
  assert.equal(hostAllowed('example.com', ['example.com']), true);
  assert.equal(hostAllowed('EXAMPLE.com.', ['example.com']), true);
  assert.equal(hostAllowed('a.example.com', ['*.example.com']), true);
  assert.equal(hostAllowed('example.com', ['*.example.com']), false);
  assert.equal(hostAllowed('evil-example.com', ['*.example.com']), false);
  assert.equal(hostAllowed('10.1.2.3', ['10.0.0.0/8']), true);
  assert.equal(hostAllowed('11.1.2.3', ['10.0.0.0/8']), false);
  assert.equal(hostAllowed('192.0.2.1', ['192.0.2.1']), true);
  assert.equal(hostAllowed('other.org', []), false);
});

/** Starts the proxy script on loopback allowing `hosts`; resolves {port, stop}. */
function startProxy(hosts) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [PROXY_SCRIPT, '0', '127.0.0.1', ...hosts], { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => { const m = /listening (\d+)/.exec(String(d)); if (m) resolve({ port: Number(m[1]), stop: () => child.kill() }); });
    child.on('error', reject);
  });
}

/** CONNECT through the proxy at `port` to host:target, then GET /; resolves the status line of the CONNECT and the body. */
function viaConnect(port, host, target) {
  return new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(`CONNECT ${host}:${target} HTTP/1.1\r\nHost: ${host}:${target}\r\n\r\n`));
    let buf = '';
    let tunnelled = false;
    s.on('data', (d) => {
      buf += d;
      if (!tunnelled && buf.includes('\r\n\r\n')) {
        const status = buf.split('\r\n')[0];
        if (!/ 200 /.test(status)) { s.destroy(); return resolve({ status, body: null }); }
        tunnelled = true;
        buf = '';
        s.write(`GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
      }
    });
    s.on('end', () => resolve({ status: 'HTTP/1.1 200', body: buf.split('\r\n\r\n').slice(1).join('') }));
    s.on('error', () => resolve({ status: 'error', body: null }));
  });
}

test('offline: through the proxy an allowed host passes and a host outside the list fails, by CONNECT and by plain HTTP', async () => {
  const stub = http.createServer((_q, r) => r.end('stub ok'));
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  const target = stub.address().port;
  const proxy = await startProxy(['127.0.0.1']);
  try {
    const ok = await viaConnect(proxy.port, '127.0.0.1', target);
    assert.equal(ok.body, 'stub ok');
    const blocked = await viaConnect(proxy.port, 'localhost', target);
    assert.match(blocked.status, / 403 /);
    const plain = (host) => new Promise((resolve) => {
      http.get({ host: '127.0.0.1', port: proxy.port, path: `http://${host}:${target}/`, headers: { host: `${host}:${target}` } }, (res) => {
        let b = '';
        res.on('data', (d) => { b += d; });
        res.on('end', () => resolve([res.statusCode, b]));
      });
    });
    assert.deepEqual(await plain('127.0.0.1'), [200, 'stub ok']);
    assert.equal((await plain('localhost'))[0], 403);
  } finally {
    proxy.stop();
    stub.close();
  }
});

test('startEgress puts the proxy on the bridge and an internal network, and gives the trial only that network and the proxy', () => {
  const root = tmp();
  const { bin, calls } = fakeDocker(root);
  const eg = startEgress({ docker: bin, hosts: ['example.com'], waitMs: 0 });
  const log = calls();
  const netName = log.find((l) => l.startsWith('network create')).split(' ').pop();
  assert.ok(log.some((l) => l === `network create --internal ${netName}`), log.join('\n'));
  const proxy = log.find((l) => l.startsWith('run -d ')).match(/--name (\S+)/)[1];
  assert.ok(log.includes(`network connect ${netName} ${proxy}`));
  assert.ok(log.some((l) => l.startsWith(`exec -d ${proxy} node /egress-proxy.js 3128 0.0.0.0 example.com`)), log.join('\n'));
  assert.deepEqual(eg.flags.slice(0, 2), ['--network', netName]);
  assert.ok(eg.flags.includes(`HTTPS_PROXY=http://${proxy}:3128`) && eg.flags.includes(`https_proxy=http://${proxy}:3128`));
  eg.stop();
  assert.ok(calls().includes(`rm -f ${proxy}`) && calls().includes(`network rm ${netName}`));
});

test('the agent\'s policy: a bench task gets the model service only unless it names more; public and Harbor tasks as declared', () => {
  assert.deepEqual(agentEgress({ checks: [] }), { mode: 'allowlist', hosts: AGENT_HOSTS });
  assert.deepEqual(agentEgress({ checks: [], egress: { mode: 'allowlist', hosts: ['pypi.org'] } }).hosts, [...AGENT_HOSTS, 'pypi.org']);
  assert.deepEqual(agentEgress({ checks: [], egress: { mode: 'public' } }), { mode: 'public' });
  assert.ok(AGENT_HOSTS.includes('q.us-east-1.amazonaws.com') && AGENT_HOSTS.includes('prod.us-east-1.auth.desktop.kiro.dev'));
});

test('the trial container joins the egress network for a bench task, and keeps docker\'s network for a public task', () => {
  const root = tmp();
  const { bin, calls } = fakeDocker(root);
  write(path.join(root, 'pin', 'kiro-cli'), '#!/bin/sh\n');
  const home = path.join(root, 'r', 'home');
  const cwd = path.join(root, 'r', 'work');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  const ctx = { docker: bin, kiroBin: path.join(root, 'pin', 'kiro-cli'), kiroSha: 'b'.repeat(64), egressWaitMs: 0 };
  const iso = agentContainer({ ctx, task: { id: 't', checks: [] } });
  iso.open({ cwd, home });
  const agentRun = calls().filter((l) => l.startsWith('run -d ')).find((l) => l.includes('konductor-agent-'));
  assert.match(agentRun, /--network konductor-egress-\S+ .*-e HTTPS_PROXY=http:\/\/konductor-egress-proxy-/);
  iso.close();
  assert.ok(calls().some((l) => l.startsWith('network rm konductor-egress-')), 'the egress network goes with the trial');
  const pub = agentContainer({ ctx, task: { id: 't', checks: [], egress: { mode: 'public' } } });
  pub.open({ cwd, home });
  assert.ok(!calls().filter((l) => l.startsWith('run -d ')).pop().includes('--network'));
  pub.close();
});

test('a Harbor verifier with an allow-list runs behind the proxy; with no-network it has none', () => {
  const root = tmp();
  const { bin, calls } = fakeDocker(root, { FAKE_VERIFY: path.join(root, 'v.sh') });
  write(path.join(root, 'v.sh'), 'mkdir -p "$ROOT/logs/verifier"; echo 1 > "$ROOT/logs/verifier/reward.txt"\n');
  const hiddenDir = path.join(root, 'hidden', 'hello');
  write(path.join(hiddenDir, 'tests', 'test.sh'), '#!/bin/bash\n');
  const ws = path.join(root, 'ws');
  fs.mkdirSync(ws);
  const opts = { hiddenDir, scratchDir: path.join(root, 's'), grader: { mode: 'container', docker: bin, image: 'node:x' }, egressWaitMs: 0 };
  const r = harborVerify(ws, { type: 'harbor', harbor: { image: 'acme/env:1', workdir: '/app', network: 'allowlist', allowedHosts: ['pypi.org'], timeoutSec: 60 } }, opts);
  assert.equal(r.passed, true, r.detail);
  const runs = calls().filter((l) => l.startsWith('run -d '));
  assert.ok(runs.some((l) => l.includes('acme/env:1') && /--network konductor-egress-/.test(l)), runs.join('\n'));
  assert.ok(calls().some((l) => /exec -d \S+ node \/egress-proxy\.js 3128 0\.0\.0\.0 pypi\.org$/.test(l)));
});

test('import maps Harbor allow-lists to the agent and the verifier, and refuses a host entry that is a URL, naming the field', () => {
  const root = tmp();
  const { bin } = fakeDocker(root);
  const task = (name, envBlock) => {
    const dir = path.join(root, name);
    write(path.join(dir, 'task.toml'), `schema_version = "1.4"\n[verifier]\ntimeout_sec = 60.0\nnetwork_mode = "allowlist"\nallowed_hosts = ["files.pythonhosted.org", "*.pypi.org"]\n[agent]\ntimeout_sec = 60.0\n[environment]\n${envBlock}\n`);
    write(path.join(dir, 'instruction.md'), 'x\n');
    write(path.join(dir, 'environment', 'Dockerfile'), 'FROM ubuntu:24.04\nWORKDIR /app\n');
    write(path.join(dir, 'tests', 'test.sh'), '#!/bin/bash\n');
    return dir;
  };
  importHarbor(task('ok', 'network_mode = "allowlist"\nallowed_hosts = ["github.com"]'), path.join(root, 'out'), { docker: bin });
  const t = JSON.parse(fs.readFileSync(path.join(root, 'out', 'ok.json'), 'utf8'));
  assert.deepEqual(t.egress, { mode: 'allowlist', hosts: ['github.com'] });
  assert.deepEqual([t.checks[0].harbor.network, t.checks[0].harbor.allowedHosts], ['allowlist', ['files.pythonhosted.org', '*.pypi.org']]);
  importHarbor(task('pub', 'cpus = 1'), path.join(root, 'out'), { docker: bin });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'out', 'pub.json'), 'utf8')).egress, { mode: 'public' });
  assert.throws(() => importHarbor(task('bad', 'network_mode = "allowlist"\nallowed_hosts = ["https://x.org/a"]'), path.join(root, 'out'), { docker: bin }), /environment\.allowed_hosts: https:\/\/x\.org\/a is not a host/);
});
