// SPDX-License-Identifier: Apache-2.0
'use strict';

// A local Bedrock gateway for the agent under test (Claude Code, OpenCode). The agent gets this gateway's URL and a per-run token and
// holds no AWS key: the gateway signs each request with its own keys (SigV4) and sends it to Bedrock runtime. It listens on
// 127.0.0.1 only, on a random port; passes only POST to the InvokeModel, InvokeModelWithResponseStream, Converse and ConverseStream
// paths of the pinned models; caps the request size; counts spend from each reply's usage at the pinned price and refuses every
// request once the USD cap is reached; and logs one line a request with no body, key or token in it.

const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const { signHeaders } = require('./sigv4.js');
const { usageOfJson, StreamUsage, costUsd } = require('./usage.js');
const { canonicalModelOf } = require('../../../plugins/claude-code/parse.js');

const HOST = '127.0.0.1';
const PATH_RE = /^\/model\/([^/?#]+)\/(invoke|invoke-with-response-stream|converse|converse-stream)$/;
const STREAMING = new Set(['invoke-with-response-stream', 'converse-stream']);
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade']);
// A reply with no usage is charged as if it read the whole body at 3 bytes a token and wrote this many tokens: never free.
const WORST_CASE_OUTPUT_TOKENS = 8192;
const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();

/**
 * @param {object} o
 * @param {string} o.token        the per-run secret the agent sends (header x-bench-token, or Authorization: Bearer)
 * @param {string} o.region       Bedrock region of the signature and of the default upstream host
 * @param {object} o.prices       { <canonical model>: { input, output, cacheRead, cacheWrite } } USD per million tokens; the models allowed
 * @param {number} o.capUsd       spend at which every further request is refused
 * @param {{current(): object}} o.keys  `current()` returns { accessKeyId, secretAccessKey, sessionToken } or throws
 * @param {object} [o.upstream]   { protocol, hostname, port } of Bedrock runtime (tests point it at a loopback stub)
 * @param {number} [o.maxBodyBytes] request size cap
 * @param {(line: string) => void} [o.log]
 * @param {(usd: number) => void} [o.onSpend] called with the total after each charge
 */
function createGateway({ token, region, prices, capUsd, keys, upstream, maxBodyBytes = 8 * 1024 * 1024, log = () => {}, onSpend = () => {} }) {
  const target = upstream ?? { protocol: 'https:', hostname: `bedrock-runtime.${region}.amazonaws.com`, port: 443 };
  const want = digest(token);
  let spent = 0;
  const say = (status, what) => log(`${new Date().toISOString()} ${status} ${what}`);

  const reply = (res, status, message, what) => {
    say(status, what ?? message);
    res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
    res.end(JSON.stringify({ message }));
  };
  const authorized = (req) => {
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    return [req.headers['x-bench-token'], bearer].some((t) => typeof t === 'string' && crypto.timingSafeEqual(digest(t), want));
  };
  const charge = (usd) => { spent += usd; onSpend(spent); };

  function forward({ req, res, kind, model, body }) {
    const price = prices[model];
    let creds;
    try { creds = keys.current(); } catch { return reply(res, 503, 'the gateway has no usable keys', 'no usable keys'); }
    const wire = req.url;
    const headers = signHeaders({ host: target.hostname, path: wire, body, region, creds });
    for (const [k, v] of Object.entries(req.headers)) if (k === 'accept' || k.startsWith('x-amzn-bedrock-')) headers[k] = v;
    headers['content-length'] = body.length;
    const client = target.protocol === 'http:' ? http : https;
    const up = client.request({ protocol: target.protocol, hostname: target.hostname, port: target.port, method: 'POST', path: wire, headers }, (ur) => {
      const out = Object.fromEntries(Object.entries(ur.headers).filter(([k]) => !HOP_BY_HOP.has(k)));
      res.writeHead(ur.statusCode, out);
      const stream = STREAMING.has(kind) ? new StreamUsage() : null;
      const parts = [];
      ur.on('data', (c) => { res.write(c); if (stream) stream.push(c); else parts.push(c); });
      ur.on('end', () => {
        res.end();
        let usd = 0;
        if (ur.statusCode < 400) {
          const t = stream ? stream.totals() : usageOfJson(Buffer.concat(parts));
          usd = t.seen ? costUsd(t, price) : costUsd({ input: Math.ceil(body.length / 3), output: WORST_CASE_OUTPUT_TOKENS, cacheRead: 0, cacheWrite: 0 }, price);
        }
        charge(usd);
        say(ur.statusCode, `${kind} ${model} in=${body.length}B usd=${usd.toFixed(6)} total=${spent.toFixed(6)}`);
      });
      ur.on('error', () => res.destroy());
    });
    up.on('error', () => { if (!res.headersSent) reply(res, 502, 'Bedrock could not be reached', 'upstream error'); else res.destroy(); });
    res.on('close', () => { if (!res.writableFinished) up.destroy(); });
    up.end(body);
  }

  const server = http.createServer((req, res) => {
    if (!authorized(req)) return reply(res, 401, 'a valid gateway token is required', 'no valid token');
    if (req.method !== 'POST') return reply(res, 405, 'POST only', 'method not allowed');
    const m = PATH_RE.exec(req.url);
    if (!m) return reply(res, 404, 'this path is not served', 'path not allowed');
    let model = null;
    try { model = canonicalModelOf(decodeURIComponent(m[1])); } catch { /* an undecodable id is not pinned */ }
    if (!model || !Object.hasOwn(prices, model)) return reply(res, 403, 'this model is not pinned for the run', 'model not pinned');
    if (spent >= capUsd) return reply(res, 403, `the run's cost cap (USD ${capUsd}) is reached`, `cost cap reached (total=${spent.toFixed(6)})`);
    if (Number(req.headers['content-length']) > maxBodyBytes) return reply(res, 413, 'request too large', 'request too large');
    const parts = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBodyBytes) { if (!res.writableEnded) reply(res, 413, 'request too large', 'request too large'); req.destroy(); } else parts.push(c);
    });
    req.on('end', () => { if (size <= maxBodyBytes) forward({ req, res, kind: m[2], model, body: Buffer.concat(parts) }); });
  });

  return {
    /** Starts listening on 127.0.0.1, port chosen by the OS; resolves the address. */
    listen: () => new Promise((ok, no) => { server.once('error', no); server.listen(0, HOST, () => ok(server.address())); }),
    address: () => server.address(),
    spentUsd: () => spent,
    close: () => new Promise((ok) => { server.closeAllConnections?.(); server.close(() => ok()); }),
  };
}

module.exports = { createGateway, HOST };
