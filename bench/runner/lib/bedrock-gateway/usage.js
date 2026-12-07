// SPDX-License-Identifier: Apache-2.0
'use strict';

// Token usage of a Bedrock reply and its cost at a pinned price. Three reply shapes carry usage:
// - InvokeModel (JSON): the Anthropic message, `usage.{input_tokens, output_tokens, cache_*}`.
// - InvokeModelWithResponseStream (AWS event stream): frames whose payload is {"bytes": base64 of an Anthropic event};
//   `message_start` has the input side, `message_delta` the running output count.
// - Converse (JSON) and ConverseStream (a `metadata` frame): `usage.{inputTokens, outputTokens, cacheReadInputTokens, cacheWriteInputTokens}`.

const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const zero = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, seen: false });

/** Folds one usage object (either naming) into `t`, keeping the largest value of each field (output grows while a message streams). */
function fold(t, u) {
  if (!u || typeof u !== 'object') return;
  const pick = (a, b) => Math.max(num(u[a]), num(u[b]));
  t.input = Math.max(t.input, pick('input_tokens', 'inputTokens'));
  t.output = Math.max(t.output, pick('output_tokens', 'outputTokens'));
  t.cacheRead = Math.max(t.cacheRead, pick('cache_read_input_tokens', 'cacheReadInputTokens'));
  t.cacheWrite = Math.max(t.cacheWrite, pick('cache_creation_input_tokens', 'cacheWriteInputTokens'));
  t.seen = true;
}

/** Usage of a whole JSON reply body (Buffer or string); `seen` is false when the body has none. */
function usageOfJson(body) {
  const t = zero();
  try { fold(t, JSON.parse(String(body)).usage); } catch { /* not JSON: no usage */ }
  return t;
}

/** Reads usage out of an event stream as chunks arrive. `push(buf)` any split; `totals()` at the end. */
class StreamUsage {
  constructor() { this.buf = Buffer.alloc(0); this.t = zero(); }

  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    // Frame: total length (4), headers length (4), prelude CRC (4), headers, payload, message CRC (4).
    while (this.buf.length >= 12) {
      const total = this.buf.readUInt32BE(0);
      if (total < 16 || total > 16 * 1024 * 1024) { this.buf = Buffer.alloc(0); return; }
      if (this.buf.length < total) return;
      const payload = this.buf.subarray(12 + this.buf.readUInt32BE(4), total - 4);
      this.buf = this.buf.subarray(total);
      this.readPayload(payload);
    }
  }

  readPayload(payload) {
    try {
      const v = JSON.parse(payload.toString('utf8'));
      if (typeof v.bytes === 'string') {
        const ev = JSON.parse(Buffer.from(v.bytes, 'base64').toString('utf8'));
        fold(this.t, ev.message?.usage);
        fold(this.t, ev.usage);
      } else fold(this.t, v.usage);
    } catch { /* a frame that is not JSON (an exception frame): no usage */ }
  }

  totals() { return this.t; }
}

/** USD of `t` at `price` ({ input, output, cacheRead, cacheWrite } in USD per million tokens). */
const costUsd = (t, price) => (t.input * price.input + t.output * price.output + t.cacheRead * price.cacheRead + t.cacheWrite * price.cacheWrite) / 1e6;

/**
 * `us.anthropic.claude-sonnet-5-5`, `us-gov.anthropic.claude-sonnet-5-5-v1:0` and `claude-sonnet-5-5` all name the model
 * `claude-sonnet-5-5`: the inference profile prefix and the Bedrock `-vN:M` version suffix are dropped. The Claude Code
 * parser re-exports it (the gateway must not import a harness module: harness-coupling.test.js).
 */
function canonicalModelOf(id) {
  if (typeof id !== 'string' || !id.trim()) return null;
  return id.trim().replace(/^(?:[a-z]{2,6}(?:-[a-z]{2,6})?\.)?anthropic\./, '').replace(/-v\d+(?::\d+)?$/, '');
}

module.exports = { usageOfJson, StreamUsage, costUsd, canonicalModelOf };
