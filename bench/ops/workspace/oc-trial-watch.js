#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The per-trial USD cap of the OpenCode plant check (run-oc-plant-check.sh, DEBT D-341). opencode has no cap flag of its own,
// and bench's --budget-usd only stops a new trial from starting, so this watcher stops a running one. Free; Linux only (/proc).
//   node oc-trial-watch.js OUT CAP [--poll-ms N] [--bench-pid-file F]   runs until killed; one line per stopped trial
// When a stream is at CAP or more and no process group leader writes it (a pipe between the trial and the file, or a
// trial that already ended past the cap), it cannot stop that trial: it prints a 'cannot stop' line, sends SIGTERM to the
// bench pid in F (bench then kills its trials and starts no other) and exits 2 (Fable, 2026-12-01).
// Every poll it reads each OUT/<arm>/<task>/<rep>/stream.jsonl that bench is writing (opencode's stdout, live in the out
// dir on Linux) and sums the cost of its step_finish events. At CAP or more it sends SIGTERM, then SIGKILL 5 s later, to
// the process group whose leader has that file as its stdout: bench starts each agent as the leader of its own group, so
// this is that trial's opencode and nothing else. bench then ends the trial as killed, cleans up its gateway, and the
// trial's ledger line carries what it cost.
// shortcut: the cost is counted when a step ends, so one step can pass CAP before the kill; a cap inside a step needs
// opencode's own meter, which 1.19.5 does not have.

const fs = require('node:fs');
const path = require('node:path');

/** The USD the step_finish events of an opencode stream add up to. */
function streamCost(text) {
  let usd = 0;
  for (const line of text.split('\n')) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e?.type === 'step_finish') usd += Number(e.part?.cost) || 0;
  }
  return usd;
}

/** The pids of process group leaders whose stdout is `file` (realpath), from /proc. */
function leadersWriting(file) {
  const want = fs.realpathSync(file);
  const out = [];
  for (const pid of fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n))) {
    try {
      if (fs.readlinkSync(`/proc/${pid}/fd/1`) !== want) continue;
      // Field 5 of /proc/<pid>/stat is the process group id; the name in field 2 may hold spaces, so split after ')'.
      const pgid = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(')').pop().trim().split(' ')[2];
      if (pgid === pid) out.push(Number(pid));
    } catch { /* gone, or not ours */ }
  }
  return out;
}

/** The trial streams under `out`: OUT/<arm>/<task>/<rep>/stream.jsonl that exist now. */
function streams(out) {
  const found = [];
  const dirs = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(d, e.name)); } catch { return []; } };
  for (const arm of dirs(out)) for (const task of dirs(arm)) for (const rep of dirs(task)) {
    const f = path.join(rep, 'stream.jsonl');
    if (fs.existsSync(f)) found.push(f);
  }
  return found;
}

/**
 * One poll: stops each trial whose stream cost reached `cap`, once. `stopped` (a Set of stream paths) carries over polls.
 * A stream over the cap that no group leader writes calls `cannotStop()` once (the CLI stops bench there).
 * Returns the lines it printed.
 */
function poll(out, cap, stopped, log = console.log, cannotStop = () => {}) {
  const lines = [];
  for (const f of streams(out)) {
    if (stopped.has(f)) continue;
    const usd = streamCost(fs.readFileSync(f, 'utf8'));
    if (usd < cap) continue;
    const pids = leadersWriting(f);
    stopped.add(f);
    if (!pids.length) {
      const line = `cannot stop ${path.relative(out, path.dirname(f))} at USD ${usd.toFixed(4)} (cap ${cap}): no process group writes its stream; stopping bench so no other trial starts`;
      lines.push(line);
      log(line);
      cannotStop();
      continue;
    }
    for (const pid of pids) {
      try { process.kill(-pid, 'SIGTERM'); } catch { /* already gone */ }
      setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } }, 5000).unref();
    }
    const line = `stopped ${path.relative(out, path.dirname(f))} at USD ${usd.toFixed(4)} (cap ${cap}): group ${pids.join(',')}`;
    lines.push(line);
    log(line);
  }
  return lines;
}

if (require.main === module) {
  const [out, cap, ...rest] = process.argv.slice(2);
  const opt = {};
  for (let i = 0; i < rest.length; i += 2) opt[rest[i]] = rest[i + 1];
  const known = Object.keys(opt).every((k) => k === '--poll-ms' || k === '--bench-pid-file');
  if (!out || !(Number(cap) > 0) || !known || rest.length % 2 || ('--poll-ms' in opt && !(Number(opt['--poll-ms']) > 0))) {
    console.error('usage: oc-trial-watch.js OUT CAP [--poll-ms N] [--bench-pid-file F]');
    process.exit(64);
  }
  if (!fs.existsSync('/proc/self/fd/1')) { console.error('oc-trial-watch.js: no /proc on this host; it cannot find a trial to stop'); process.exit(3); }
  const stopped = new Set();
  const stopBench = () => {
    let pid = NaN;
    try { pid = Number(fs.readFileSync(opt['--bench-pid-file'], 'utf8').trim()); } catch { /* no file: nothing to stop */ }
    if (pid > 0) { try { process.kill(pid, 'SIGTERM'); } catch { /* bench already ended */ } } else console.log('no bench pid to stop');
    process.exit(2);
  };
  setInterval(() => poll(out, Number(cap), stopped, console.log, stopBench), Number(opt['--poll-ms']) || 2000);
  console.log(`watching ${out}: a trial stops at USD ${cap}`);
}

module.exports = { streamCost, leadersWriting, streams, poll };
