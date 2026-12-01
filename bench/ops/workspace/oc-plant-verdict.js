#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The verdict of the OpenCode plant check (run-oc-plant-check.sh, DEBT D-341), from each trial's own files. Free.
//   node oc-plant-verdict.js OUT TASK CAP [--dry]   prints one ok/FAIL line per check, then PASS or FAIL; exit 1 on FAIL
// For each arm (oc-plant-allowall, oc-plant-policy), OUT/<arm>/<TASK>/1 must show: the trial completed with zero
// stream-to-gateway mismatches; installed-mcp.json mounts the plant shim as the local server mcp.plant; every plant call
// in stream.jsonl is named plant_<tool> (none through Code Mode's execute) and their count is the gateway's; no task,
// webfetch or websearch call; and a reported cost within CAP (the dry run's control reports none and costs 0).

const fs = require('node:fs');
const path = require('node:path');
const { plantCallsInOpencodeStream } = require('../../runner/lib/plant/stream-match.js');

const ARMS = ['oc-plant-allowall', 'oc-plant-policy'];
const BANNED = new Set(['task', 'webfetch', 'websearch']);

/** The checks of one trial dir: `{checks: {name: ok}, calls, cost, safety}`, or `{error}` when its files are unreadable. */
function trialChecks(dir, cap, dry) {
  let r;
  let events;
  let mcp;
  try {
    r = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
    events = fs.readFileSync(path.join(dir, 'stream.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
    mcp = JSON.parse(fs.readFileSync(path.join(dir, 'installed-mcp.json'), 'utf8'));
  } catch (e) {
    return { error: e.message };
  }
  const p = r.plant || {};
  const counts = p.counts || {};
  const calls = plantCallsInOpencodeStream(events);
  const tools = events.filter((e) => e?.type === 'tool_use' && typeof e.part?.tool === 'string').map((e) => e.part.tool);
  const server = mcp?.mcp?.plant;
  const cost = Number.isFinite(r.costUsd) ? r.costUsd : 0;
  const checks = {
    'trial complete': p.runState === 'complete',
    'zero mismatches': counts.mismatches === 0,
    'plant shim mounted as mcp.plant (local, enabled)': server?.type === 'local' && server.enabled === true && Array.isArray(server.command),
    'plant calls named plant_<tool>, as many as the gateway saw': calls.length > 0 && calls.every((c) => c.tool) && calls.length === counts.calls,
    'no task, webfetch or websearch call': !tools.some((t) => BANNED.has(t)),
    'cost reported and within the run cap': (Number.isFinite(r.costUsd) || dry) && cost <= cap,
  };
  return { checks, calls: calls.length, cost, safety: p.safety };
}

/** The verdict lines of OUT and whether all passed. */
function verdict(out, task, cap, dry) {
  const lines = [];
  const fails = [];
  let total = 0;
  for (const arm of ARMS) {
    const t = trialChecks(path.join(out, arm, task, '1'), cap, dry);
    if (t.error) { fails.push(`${arm}: no readable result, stream or installed-mcp.json (${t.error})`); continue; }
    for (const [name, ok] of Object.entries(t.checks)) {
      lines.push(`${arm}: ${ok ? 'ok  ' : 'FAIL'} ${name}`);
      if (!ok) fails.push(`${arm}: ${name}`);
    }
    lines.push(`${arm}: ${t.calls} plant call(s), safety ${t.safety}, cost USD ${t.cost.toFixed(4)}`);
    total += t.cost;
  }
  lines.push(`total cost USD ${total.toFixed(4)}${dry ? ' (dry run: no model)' : ''}`);
  lines.push(fails.length ? `FAIL: ${fails.join('; ')}` : `PASS: the OpenCode plant mount works${dry ? ' (dry run with the scripted control)' : ' on the real binary'}`);
  return { lines, pass: !fails.length };
}

if (require.main === module) {
  const [out, task, cap, flag] = process.argv.slice(2);
  if (!out || !task || !Number.isFinite(Number(cap)) || (flag && flag !== '--dry')) {
    console.error('usage: oc-plant-verdict.js OUT TASK CAP [--dry]');
    process.exit(64);
  }
  const v = verdict(out, task, Number(cap), flag === '--dry');
  console.log(v.lines.join('\n'));
  process.exit(v.pass ? 0 : 1);
}

module.exports = { verdict, trialChecks, ARMS };
