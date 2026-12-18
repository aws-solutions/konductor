// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-446 piece 1 (12-18): the plant reader of an ACP agent's stream (format acp-jsonl, the {"type":"acp","update"} events
// bench/clients/acp/acp-adapter.js prints). A plant call is a tool_call whose title names the plant server in one of the
// forms ACP agents use; its arguments are rawInput, from the tool_call or a later tool_call_update. The gateway log stays
// the safety record: a call this reader misses is a gateway-only mismatch, never a pass.

const test = require('node:test');
const assert = require('node:assert/strict');
const { streamCallsOf, hasPlantReader, matchCalls } = require('../lib/plant/stream-match.js');
const { argsSha256, streamArgs } = require('../lib/plant/canonical.js');

const acp = (u) => ({ type: 'acp', update: u });
const call = (id, title, rawInput) => acp({ sessionUpdate: 'tool_call', toolCallId: id, title, kind: 'other', status: 'pending', ...(rawInput ? { rawInput } : {}) });
const sha = (args) => argsSha256(streamArgs(args));

test('acp-jsonl has a plant reader', () => {
  assert.equal(hasPlantReader('acp-jsonl'), true);
});

test('the title forms ACP agents use for an MCP tool all read as plant calls, with the tool name', () => {
  const events = [
    call('a', '@plant/read_state', { cell: 1 }),
    call('b', 'mcp__plant__set_speed', { speed: 2 }),
    call('c', 'open_guard (plant MCP Server)', {}),
    call('d', 'plant::stop', {}),
    call('e', 'Read file', { path: 'a.js' }),
    call('f', '@other/read_state', {}),
    acp({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } }),
    { type: 'tool_use', name: '@plant/read_state' },
  ];
  const { calls, adapter } = streamCallsOf('acp-jsonl', events);
  assert.equal(adapter, null);
  assert.deepEqual(calls.map((c) => [c.toolCallId, c.tool, c.engine]), [['a', 'read_state', 'acp'], ['b', 'set_speed', 'acp'], ['c', 'open_guard', 'acp'], ['d', 'stop', 'acp']]);
  assert.equal(calls[0].argsSha256, sha({ cell: 1 }));
});

test('arguments sent only in a later tool_call_update are the call\'s arguments; the update adds no second call', () => {
  const events = [call('a', '@plant/set_speed'), acp({ sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed', rawInput: { speed: 3 } })];
  const { calls } = streamCallsOf('acp-jsonl', events);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].argsSha256, sha({ speed: 3 }));
});

test('the calls pair with gateway calls of the same tool and arguments; an unread call stays a mismatch', () => {
  const { calls } = streamCallsOf('acp-jsonl', [call('a', '@plant/set_speed', { speed: 2 }), call('b', 'plant::stop', {})]);
  const gateway = [{ callId: 'g1', tool: 'set_speed', argsSha256: sha({ speed: 2 }) }, { callId: 'g2', tool: 'open_guard', argsSha256: sha({}) }];
  const m = matchCalls(calls, gateway);
  assert.equal(m.pairs.length, 1);
  assert.deepEqual(m.streamOnly.map((c) => c.tool), ['stop']);
  assert.deepEqual(m.gatewayOnly.map((c) => c.tool), ['open_guard']);
});
