// SPDX-License-Identifier: Apache-2.0
'use strict';

// Network policy per task (12-20, Harbor parity C), enforced for `run --isolate container` and the Harbor verifier.
// A task's `egress` is {mode: none|public|allowlist, hosts}; a Harbor task's comes from its task.toml (import).
//   public      docker's default network, as Harbor's default
//   allowlist   the container is on its own `docker network create --internal` network, so it has no route out;
//               an allow-list proxy (egress-proxy.js) in a second container, on that network and the bridge, is
//               its only way out (HTTP_PROXY and HTTPS_PROXY), and refuses any host not on the list
//   none        for the agent of a bench task, the default: the allow-list of the model service only (AGENT_HOSTS)
// The agent always keeps AGENT_HOSTS, so it can reach its model. The default scratch-HOME isolation is unchanged.
// shortcut: a tool that ignores HTTP(S)_PROXY gets no network at all (it fails closed), and kiro-cli's use of the
// proxy is not checked without a paid call; the first paid container trial must confirm it.

const path = require('node:path');
const { openBox, must, dk, dockerOf, uniqueName, envFlags } = require('./container-box.js');
const { DEFAULT_IMAGE } = require('./harbor-export.js');
const { hostAllowed } = require('./egress-proxy.js');

const PROXY_SCRIPT = path.join(__dirname, 'egress-proxy.js');
const PROXY_PORT = 3128;
// kiro-cli 3.7.0's hosts in us-east-1 (kiro.dev/docs/privacy-and-security/firewalls; the same names are in the binary).
const AGENT_HOSTS = Object.freeze(['app.kiro.dev', 'assets.app.kiro.dev', 'prod.us-east-1.auth.desktop.kiro.dev', 'q.us-east-1.amazonaws.com',
  'runtime.us-east-1.kiro.dev', 'management.us-east-1.kiro.dev']);
const HOST = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;
const IPV4 = /^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/;

/** Whether `entry` is an allow-list entry as Harbor takes it (a host, *.host, an IPv4 address or CIDR range). */
const validHost = (entry) => HOST.test(String(entry).toLowerCase()) || IPV4.test(String(entry));

/** The agent's policy for `task`: public as declared, else an allow-list of the model service plus the task's hosts. */
function agentEgress(task) {
  const e = task.egress;
  if (e?.mode === 'public') return { mode: 'public' };
  return { mode: 'allowlist', hosts: [...AGENT_HOSTS, ...(e?.mode === 'allowlist' ? e.hosts || [] : [])] };
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Starts an internal network and the proxy that is its only way out, allowing `hosts`. Returns {network, proxy, flags,
 * stop}: `flags` puts a container on that network with the proxy variables; `stop` removes both. Throws after cleaning up.
 */
function startEgress({ docker, hosts, image = DEFAULT_IMAGE, waitMs = 10000 }) {
  const d = dockerOf(docker);
  const network = uniqueName('egress');
  must(dk(d, ['network', 'create', '--internal', network]), 'docker network create');
  let proxy = null;
  const stop = () => { proxy?.remove(); dk(d, ['network', 'rm', network]); };
  try {
    proxy = openBox({ docker: d, image, what: 'egress-proxy', flags: ['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges'] });
    must(dk(d, ['network', 'connect', network, proxy.name]), 'docker network connect of the proxy');
    proxy.cpIn(PROXY_SCRIPT, '/egress-proxy.js');
    must(dk(d, ['exec', '-d', proxy.name, 'node', '/egress-proxy.js', String(PROXY_PORT), '0.0.0.0', ...hosts]), 'starting the egress proxy');
    const probe = `node -e "require('net').connect(${PROXY_PORT},'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))"`;
    const deadline = Date.now() + waitMs;
    let up = proxy.sh(probe).status === 0;
    while (!up && Date.now() < deadline) { sleep(200); up = proxy.sh(probe).status === 0; }
    if (!up) throw new Error(`the egress proxy did not start within ${waitMs} ms`);
  } catch (e) {
    stop();
    throw e;
  }
  const url = `http://${proxy.name}:${PROXY_PORT}`;
  const vars = { HTTPS_PROXY: url, HTTP_PROXY: url, https_proxy: url, http_proxy: url, NO_PROXY: '', no_proxy: '' };
  return { network, proxy: proxy.name, flags: ['--network', network, ...envFlags(vars)], stop };
}

module.exports = { startEgress, agentEgress, hostAllowed, validHost, AGENT_HOSTS, PROXY_SCRIPT, PROXY_PORT };
