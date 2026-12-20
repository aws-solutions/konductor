// SPDX-License-Identifier: Apache-2.0
'use strict';

// The allow-list proxy of a trial (egress.js): `node egress-proxy.js PORT BIND HOST...`. It runs inside its own
// container, on the bridge and on the trial's internal network, with node's core modules only. It tunnels CONNECT
// and forwards plain-HTTP requests to an allowed host, and answers 403 for any other. Hosts are written as Harbor
// writes allowed_hosts: an exact name, a leading `*.` for subdomains only, an IP address, or an IPv4 CIDR range.
// shortcut: a name is checked as written, not as resolved, so an allowed name that resolves to a private address is
// reached; pin IPs in the list when that matters.

const http = require('node:http');
const net = require('node:net');

const norm = (h) => String(h).trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');

/** Whether `host` is on the allow-list `list`. */
function hostAllowed(host, list) {
  const h = norm(host);
  return list.some((raw) => {
    const e = norm(raw);
    if (e.includes('/')) {
      if (!net.isIPv4(h)) return false;
      const [base, bits] = e.split('/');
      const block = new net.BlockList();
      block.addSubnet(base, Number(bits), 'ipv4');
      return block.check(h, 'ipv4');
    }
    if (e.startsWith('*.')) return h.endsWith(e.slice(1)) && h.length > e.length - 1;
    return h === e;
  });
}

/** Serves the proxy on `bind`:`port` for `list`; returns the server. `log` gets one line per refused host. */
function serve(port, bind, list, log = (s) => process.stderr.write(`${s}\n`)) {
  const server = http.createServer((req, res) => {
    let url;
    try { url = new URL(req.url); } catch { res.writeHead(400).end('absolute URL expected\n'); return; }
    if (!hostAllowed(url.hostname, list)) {
      log(`blocked ${url.hostname}`);
      res.writeHead(403).end(`egress to ${url.hostname} is not allowed\n`);
      return;
    }
    const up = http.request({ host: url.hostname, port: url.port || 80, path: `${url.pathname}${url.search}`, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.writeHead(502).end());
    req.pipe(up);
  });
  server.on('connect', (req, socket, head) => {
    const at = req.url.lastIndexOf(':');
    const host = at > 0 ? req.url.slice(0, at) : req.url;
    const target = Number(at > 0 ? req.url.slice(at + 1) : 443);
    if (!hostAllowed(host, list)) {
      log(`blocked ${host}`);
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const up = net.connect(target, norm(host), () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on('error', () => socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
    socket.on('error', () => up.destroy());
  });
  server.listen(port, bind);
  return server;
}

if (require.main === module) {
  const [port, bind, ...hosts] = process.argv.slice(2);
  const s = serve(Number(port), bind, hosts);
  s.on('listening', () => console.log(`listening ${s.address().port}`));
}

module.exports = { hostAllowed, serve };
