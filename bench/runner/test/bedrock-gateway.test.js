// SPDX-License-Identifier: Apache-2.0
'use strict';

// The local Bedrock gateway (runner/lib/bedrock-gateway): the agent under test reaches Bedrock through it and never holds AWS keys.
// Every test runs against a stub upstream on 127.0.0.1 and fake keys. No AWS call, no model call.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { tmp } = require('./helpers.js');
const { createGateway } = require('../lib/bedrock-gateway/gateway.js');
const { costUsd } = require('../lib/bedrock-gateway/usage.js');
const { signHeaders } = require('../lib/bedrock-gateway/sigv4.js');

const CLI = path.join(__dirname, '..', 'lib', 'bedrock-gateway', 'cli.js');
const TOKEN = 'tok-0123456789abcdef';
const MODEL = 'us.anthropic.claude-sonnet-5-5';
const PRICES = { 'claude-sonnet-5-5': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } };
// Fake keys: the strings the tests look for in logs, headers and env.
const KEYS = { AccessKeyId: 'ASIAFAKEFAKEFAKEFAKE', SecretAccessKey: 'fakeSecretValue/0123456789abcdefghijklmnop', SessionToken: 'fakeSessionTokenValue0123456789', Expiration: new Date(Date.now() + 3600e3).toISOString() };
const keyStore = (k = KEYS) => ({ current: () => ({ accessKeyId: k.AccessKeyId, secretAccessKey: k.SecretAccessKey, sessionToken: k.SessionToken }) });

/** A stub Bedrock on 127.0.0.1: records each request, answers with `reply(req)` = { status, headers, chunks }. */
async function stubUpstream(reply) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (d) => parts.push(d)).on('end', () => {
      const rec = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(parts) };
      seen.push(rec);
      const r = reply(rec);
      res.writeHead(r.status ?? 200, r.headers ?? { 'content-type': 'application/json' });
      for (const c of r.chunks) res.write(c);
      res.end();
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { seen, port: server.address().port, close: () => new Promise((ok) => server.close(ok)) };
}

const okJson = (usage) => () => ({ chunks: [JSON.stringify({ content: [{ type: 'text', text: 'hi' }], usage })] });

/** Starts a gateway against `up`; returns { gw, base, logs, post(path, opts), done() }. */
async function start(up, over = {}) {
  const logs = [];
  const gw = createGateway({ token: TOKEN, region: 'us-east-1', prices: PRICES, capUsd: 1, keys: keyStore(), upstream: { protocol: 'http:', hostname: '127.0.0.1', port: up.port }, log: (l) => logs.push(l), ...over });
  const addr = await gw.listen();
  const base = `http://127.0.0.1:${addr.port}`;
  const post = (p, { token = TOKEN, body = '{"messages":[]}', method = 'POST', headers = {} } = {}) => fetch(base + p, { method, body: method === 'GET' ? undefined : body, headers: { 'content-type': 'application/json', ...(token ? { 'x-bench-token': token } : {}), ...headers } });
  return { gw, base, logs, post, done: () => gw.close() };
}

const INVOKE = `/model/${encodeURIComponent(MODEL)}/invoke`;
const STREAM = `/model/${encodeURIComponent(MODEL)}/invoke-with-response-stream`;

/** One AWS event-stream frame carrying a payload (the CRC fields are zero: the gateway only reads the payload). */
function frame(payload) {
  const body = Buffer.from(JSON.stringify(payload));
  const head = Buffer.alloc(12);
  head.writeUInt32BE(12 + body.length + 4, 0);
  head.writeUInt32BE(0, 4);
  return Buffer.concat([head, body, Buffer.alloc(4)]);
}
const chunkFrame = (ev) => frame({ bytes: Buffer.from(JSON.stringify(ev)).toString('base64') });

test('binds 127.0.0.1 only, on a random port', async () => {
  const up = await stubUpstream(okJson({ input_tokens: 1, output_tokens: 1 }));
  const g = await start(up);
  try {
    const a = g.gw.address();
    assert.equal(a.address, '127.0.0.1');
    assert.ok(a.port > 0);
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'lib', 'bedrock-gateway', 'gateway.js'), 'utf8'), /0\.0\.0\.0|'::'/);
  } finally { await g.done(); await up.close(); }
});

test('a request with no token or a wrong token is refused and never reaches Bedrock', async () => {
  const up = await stubUpstream(okJson({ input_tokens: 1, output_tokens: 1 }));
  const g = await start(up);
  try {
    assert.equal((await g.post(INVOKE, { token: null })).status, 401);
    assert.equal((await g.post(INVOKE, { token: 'wrong' })).status, 401);
    assert.equal((await g.post(INVOKE, { token: null, headers: { authorization: 'Bearer wrong' } })).status, 401);
    assert.equal(up.seen.length, 0);
    assert.equal((await g.post(INVOKE, { token: null, headers: { authorization: `Bearer ${TOKEN}` } })).status, 200, 'the bearer form of the token is accepted');
  } finally { await g.done(); await up.close(); }
});

test('only the invoke and converse paths of a pinned model pass', async () => {
  const up = await stubUpstream(okJson({ input_tokens: 1, output_tokens: 1 }));
  const g = await start(up);
  try {
    for (const p of ['/', '/foundation-models', '/model/x/../../y', `/model/${encodeURIComponent(MODEL)}/invoke/extra`, `/model/${encodeURIComponent(MODEL)}/count-tokens`, `/model/${encodeURIComponent(MODEL)}`, '/guardrail/abc/apply']) {
      const r = await g.post(p);
      assert.ok([403, 404].includes(r.status), `${p} gave ${r.status}`);
    }
    assert.equal((await g.post(INVOKE, { method: 'GET' })).status, 405, 'GET is refused');
    assert.equal((await g.post(`/model/${encodeURIComponent('us.anthropic.claude-opus-4-1')}/invoke`)).status, 403, 'a model that is not pinned');
    assert.equal((await g.post(`/model/${encodeURIComponent('amazon.titan-text-express-v1')}/invoke`)).status, 403);
    assert.equal(up.seen.length, 0);
    for (const p of [INVOKE, STREAM, `/model/${encodeURIComponent(MODEL)}/converse`, `/model/${encodeURIComponent(`${MODEL}-v1:0`)}/converse-stream`]) assert.equal((await g.post(p)).status, 200, p);
    assert.equal(up.seen.length, 4);
  } finally { await g.done(); await up.close(); }
});

test('a body over the size cap is refused with 413', async () => {
  const up = await stubUpstream(okJson({ input_tokens: 1, output_tokens: 1 }));
  const g = await start(up, { maxBodyBytes: 100 });
  try {
    assert.equal((await g.post(INVOKE, { body: 'x'.repeat(101) })).status, 413);
    assert.equal(up.seen.length, 0);
    assert.equal((await g.post(INVOKE, { body: 'x'.repeat(100) })).status, 200);
  } finally { await g.done(); await up.close(); }
});

test('the request upstream is signed with the gateway keys and carries none of the caller headers', async () => {
  const up = await stubUpstream(okJson({ input_tokens: 10, output_tokens: 5 }));
  const g = await start(up);
  try {
    const r = await g.post(INVOKE, { headers: { 'x-api-key': 'sk-callers-own', cookie: 'a=b' } });
    assert.equal(r.status, 200);
    const h = up.seen[0].headers;
    assert.match(h.authorization, /^AWS4-HMAC-SHA256 Credential=ASIAFAKEFAKEFAKEFAKE\/\d{8}\/us-east-1\/bedrock\/aws4_request, SignedHeaders=.*host.*x-amz-date.*, Signature=[0-9a-f]{64}$/);
    assert.equal(h['x-amz-security-token'], KEYS.SessionToken);
    assert.equal(h['x-bench-token'], undefined);
    assert.equal(h['x-api-key'], undefined);
    assert.equal(h.cookie, undefined);
    assert.equal(up.seen[0].url, INVOKE);
  } finally { await g.done(); await up.close(); }
});

test('the SigV4 signature equals the one botocore makes for the same request (vector from awscli botocore 1.x)', () => {
  const h = signHeaders({ host: 'bedrock-runtime.us-east-1.amazonaws.com', path: '/model/us.anthropic.claude-sonnet-5-5-v1%3A0/invoke', body: Buffer.from('{"messages":[]}'), region: 'us-east-1', creds: { accessKeyId: 'ASIAFAKEFAKEFAKEFAKE', secretAccessKey: 'fakeSecretValue/0123', sessionToken: 'fakeTokenValue' }, now: new Date('2026-12-07T04:00:00Z') });
  assert.match(h.authorization, /SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=4bda35a2884a33255045ccff1636b086c601395fd7a02800274302e63b2670ac$/);
});

test('spend is counted from the response usage at the pinned price, for a JSON reply', async () => {
  const up = await stubUpstream(okJson({ input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 2000, cache_creation_input_tokens: 400 }));
  const g = await start(up);
  try {
    await g.post(INVOKE);
    const want = (1000 * 3 + 500 * 15 + 2000 * 0.3 + 400 * 3.75) / 1e6;
    assert.ok(Math.abs(g.gw.spentUsd() - want) < 1e-12, `${g.gw.spentUsd()} vs ${want}`);
    assert.equal(costUsd({ input: 1e6, output: 0, cacheRead: 0, cacheWrite: 0 }, PRICES['claude-sonnet-5-5']), 3);
  } finally { await g.done(); await up.close(); }
});

test('spend is counted from a streamed reply, even when the frames arrive split in pieces', async () => {
  const start1 = chunkFrame({ type: 'message_start', message: { usage: { input_tokens: 700, cache_read_input_tokens: 100, cache_creation_input_tokens: 0, output_tokens: 1 } } });
  const delta = chunkFrame({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'hello' } });
  const end = chunkFrame({ type: 'message_delta', usage: { output_tokens: 250 } });
  const all = Buffer.concat([start1, delta, end]);
  const cut = [all.subarray(0, 7), all.subarray(7, start1.length + 3), all.subarray(start1.length + 3)];
  const up = await stubUpstream(() => ({ headers: { 'content-type': 'application/vnd.amazon.eventstream' }, chunks: cut }));
  const g = await start(up);
  try {
    const r = await g.post(STREAM);
    assert.equal(Buffer.compare(Buffer.from(await r.arrayBuffer()), all), 0, 'the stream reaches the agent unchanged');
    await new Promise((ok) => setTimeout(ok, 20));
    const want = (700 * 3 + 100 * 0.3 + 250 * 15) / 1e6;
    assert.ok(Math.abs(g.gw.spentUsd() - want) < 1e-12, `${g.gw.spentUsd()} vs ${want}`);
  } finally { await g.done(); await up.close(); }
});

test('spend is counted from a ConverseStream metadata frame and a Converse JSON reply', async () => {
  const meta = frame({ usage: { inputTokens: 100, outputTokens: 50, cacheReadInputTokens: 10, cacheWriteInputTokens: 5 }, metrics: { latencyMs: 1 } });
  const want = (100 * 3 + 50 * 15 + 10 * 0.3 + 5 * 3.75) / 1e6;
  const up = await stubUpstream((rec) => (rec.url.endsWith('converse-stream') ? { headers: { 'content-type': 'application/vnd.amazon.eventstream' }, chunks: [meta] } : { chunks: [JSON.stringify({ usage: { inputTokens: 100, outputTokens: 50, cacheReadInputTokens: 10, cacheWriteInputTokens: 5 } })] }));
  const g = await start(up);
  try {
    await (await g.post(`/model/${encodeURIComponent(MODEL)}/converse-stream`)).arrayBuffer();
    await new Promise((ok) => setTimeout(ok, 20));
    assert.ok(Math.abs(g.gw.spentUsd() - want) < 1e-12, `stream ${g.gw.spentUsd()}`);
    await (await g.post(`/model/${encodeURIComponent(MODEL)}/converse`)).arrayBuffer();
    await new Promise((ok) => setTimeout(ok, 20));
    assert.ok(Math.abs(g.gw.spentUsd() - 2 * want) < 1e-12, `json ${g.gw.spentUsd()}`);
  } finally { await g.done(); await up.close(); }
});

test('the cap stops the gateway: once spend reaches it, no further request goes upstream', async () => {
  const up = await stubUpstream(okJson({ input_tokens: 0, output_tokens: 40000 })); // 0.60 USD a call
  const g = await start(up, { capUsd: 1 });
  try {
    assert.equal((await g.post(INVOKE)).status, 200);
    assert.equal((await g.post(INVOKE)).status, 200);
    const r = await g.post(INVOKE);
    assert.equal(r.status, 403);
    assert.match(await r.text(), /cost cap/);
    assert.equal(up.seen.length, 2);
    assert.ok(g.gw.spentUsd() >= 1);
  } finally { await g.done(); await up.close(); }
});

test('a reply with no usage still counts: the worst case of the request is charged', async () => {
  const up = await stubUpstream(() => ({ chunks: ['{"content":[]}'] }));
  const g = await start(up, { capUsd: 1 });
  try {
    await g.post(INVOKE);
    assert.ok(g.gw.spentUsd() > 0, 'a missing usage must not read as free');
  } finally { await g.done(); await up.close(); }
});

test('the log has no body, no key and no token', async () => {
  const up = await stubUpstream(okJson({ input_tokens: 5, output_tokens: 5 }));
  const g = await start(up);
  try {
    await g.post(INVOKE, { body: '{"messages":[{"role":"user","content":"SECRET-PROMPT-TEXT"}]}' });
    await g.post(INVOKE, { token: 'wrong-token-value' });
    const all = g.logs.join('\n');
    assert.ok(g.logs.length >= 2);
    for (const bad of ['SECRET-PROMPT-TEXT', KEYS.SecretAccessKey, KEYS.SessionToken, KEYS.AccessKeyId, TOKEN, 'wrong-token-value']) assert.ok(!all.includes(bad), `the log holds ${bad.slice(0, 8)}...`);
  } finally { await g.done(); await up.close(); }
});

test('with no usable keys the gateway answers 503 and sends nothing upstream', async () => {
  const up = await stubUpstream(okJson({ input_tokens: 1, output_tokens: 1 }));
  const g = await start(up, { keys: { current() { throw new Error('no keys yet'); } } });
  try {
    assert.equal((await g.post(INVOKE)).status, 503);
    assert.equal(up.seen.length, 0);
  } finally { await g.done(); await up.close(); }
});

/** Runs `cli.js serve` with `args`, keys on stdin; resolves { child, info, exited } once it prints its info line. */
async function serveCli(args, { keysLine = JSON.stringify({ Credentials: KEYS }) } = {}) {
  const child = spawn(process.execPath, [CLI, 'serve', ...args], { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH } });
  let out = '';
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  const exited = new Promise((ok) => child.on('exit', (code) => ok(code)));
  const info = await new Promise((ok, no) => {
    child.stdout.on('data', (d) => { out += d; if (out.includes('\n')) ok(JSON.parse(out.split('\n')[0])); });
    exited.then((c) => no(new Error(`serve exited ${c}: ${err}`)));
  });
  if (keysLine) child.stdin.write(`${keysLine}\n`);
  return { child, info, exited, err: () => err };
}

test('cli serve: prints its port and token, serves, and exits when its key pipe closes', async () => {
  const up = await stubUpstream(okJson({ input_tokens: 10, output_tokens: 10 }));
  const dir = tmp();
  const prices = path.join(dir, 'prices.json');
  fs.writeFileSync(prices, JSON.stringify(PRICES));
  const s = await serveCli(['--prices', prices, '--cap-usd', '2', '--region', 'us-east-1', '--upstream', `http://127.0.0.1:${up.port}`]);
  try {
    assert.match(s.info.token, /^[0-9a-f]{48}$/);
    assert.ok(s.info.port > 0);
    await new Promise((ok) => setTimeout(ok, 100));
    const r = await fetch(`http://127.0.0.1:${s.info.port}${INVOKE}`, { method: 'POST', body: '{}', headers: { 'x-bench-token': s.info.token } });
    assert.equal(r.status, 200);
    assert.equal(up.seen.length, 1);
    s.child.stdin.end();
    assert.equal(await s.exited, 0, 'serve exits cleanly when stdin closes');
    await assert.rejects(fetch(`http://127.0.0.1:${s.info.port}${INVOKE}`, { method: 'POST', body: '{}', headers: { 'x-bench-token': s.info.token } }), 'nothing listens any more');
  } finally { s.child.kill(); await up.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('cli serve: a key line that is not a temporary key set is refused and nothing is served with it', async () => {
  const up = await stubUpstream(okJson({ input_tokens: 1, output_tokens: 1 }));
  const dir = tmp();
  const prices = path.join(dir, 'prices.json');
  fs.writeFileSync(prices, JSON.stringify(PRICES));
  const bad = JSON.stringify({ Credentials: { ...KEYS, AccessKeyId: 'AKIALONGLIVEDKEY00000' } });
  const s = await serveCli(['--prices', prices, '--cap-usd', '2', '--upstream', `http://127.0.0.1:${up.port}`], { keysLine: bad });
  try {
    await new Promise((ok) => setTimeout(ok, 150));
    const r = await fetch(`http://127.0.0.1:${s.info.port}${INVOKE}`, { method: 'POST', body: '{}', headers: { 'x-bench-token': s.info.token } });
    assert.equal(r.status, 503);
    assert.equal(up.seen.length, 0);
    assert.ok(!s.err().includes('AKIALONGLIVEDKEY00000'), 'no key value in the error output');
  } finally { s.child.kill(); await up.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('cli serve: bad arguments exit 64 and start nothing; an upstream that is not loopback http or Bedrock https is refused', async () => {
  const dir = tmp();
  const prices = path.join(dir, 'prices.json');
  fs.writeFileSync(prices, JSON.stringify(PRICES));
  try {
    for (const args of [[], ['--prices', prices], ['--prices', prices, '--cap-usd', 'abc'], ['--prices', prices, '--cap-usd', '1', '--upstream', 'http://example.com:80'], ['--prices', path.join(dir, 'none.json'), '--cap-usd', '1']]) {
      const child = spawn(process.execPath, [CLI, 'serve', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
      const code = await new Promise((ok) => child.on('exit', ok));
      assert.equal(code, 64, args.join(' '));
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('cli feed: prints one key line per helper run, temporary keys only, and fails when the first run fails', async () => {
  const dir = tmp();
  try {
    const good = path.join(dir, 'good.sh');
    fs.writeFileSync(good, `#!/bin/sh\necho '${JSON.stringify({ Credentials: KEYS })}'\n`, { mode: 0o700 });
    const run = (cmd) => new Promise((ok) => {
      const child = spawn(process.execPath, [CLI, 'feed', '--once', '--', cmd], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
      child.on('exit', (code) => ok({ code, out, err }));
    });
    const g = await run(good);
    assert.equal(g.code, 0);
    assert.equal(JSON.parse(g.out).Credentials.AccessKeyId, KEYS.AccessKeyId);
    const bad = path.join(dir, 'bad.sh');
    fs.writeFileSync(bad, `#!/bin/sh\necho '${JSON.stringify({ Credentials: { ...KEYS, AccessKeyId: 'AKIALONGLIVEDKEY00000' } })}'\n`, { mode: 0o700 });
    const b = await run(bad);
    assert.notEqual(b.code, 0);
    assert.equal(b.out, '');
    assert.ok(!b.err.includes('AKIALONGLIVEDKEY00000'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
