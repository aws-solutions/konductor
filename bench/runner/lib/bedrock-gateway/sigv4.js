// SPDX-License-Identifier: Apache-2.0
'use strict';

// AWS Signature Version 4 for one POST to Bedrock runtime: the headers the gateway adds upstream. No dependency.

const crypto = require('node:crypto');

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const hex = (data) => crypto.createHash('sha256').update(data).digest('hex');
// RFC 3986 encoding of one path segment, as the SigV4 canonical request wants (a segment that was already encoded is encoded again).
const encodeSegment = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * The headers that sign a POST of `body` to `https://host<path>`: host, content-type, x-amz-date, x-amz-content-sha256,
 * x-amz-security-token (when the keys have a session token) and Authorization. `path` is the path as sent on the wire.
 * `creds` is { accessKeyId, secretAccessKey, sessionToken }; `now` a Date (tests).
 */
function signHeaders({ host, path, body, region, service = 'bedrock', creds, contentType = 'application/json', now = new Date() }) {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const headers = { host, 'content-type': contentType, 'x-amz-content-sha256': hex(body), 'x-amz-date': amzDate };
  if (creds.sessionToken) headers['x-amz-security-token'] = creds.sessionToken;
  const names = Object.keys(headers).sort();
  const canonical = [
    'POST',
    path.split('/').map(encodeSegment).join('/'),
    '',
    names.map((n) => `${n}:${String(headers[n]).trim()}\n`).join(''),
    names.join(';'),
    headers['x-amz-content-sha256'],
  ].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, hex(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${creds.secretAccessKey}`, day), region), service), 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${creds.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` };
}

module.exports = { signHeaders };
