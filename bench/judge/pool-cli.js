// SPDX-License-Identifier: Apache-2.0
'use strict';

// `node pool-cli.js`: judges the bundles of a manifest with a routed panel, N at once (bundle-pool.js). Called by the ops
// scripts; the model calls are the `bench judge --judge-backend panel` passes it starts, each under its slice of the caps.
//   --manifest FILE   one line per bundle: RUN_DIR<TAB>EXTRA_TASKS (the run folder; its done marker is RUN_DIR.judged)
//   --parallel N      bundles at once (default 2)        --concurrency N   judges of one bundle at once (default: the panel size)
//   --plan 1          free and read-only: count complete, partly done and to-do bundles, print the slice line, judge nothing
//   --judges A,B,C --bench BENCH_JS --profile NAME --cap-usd X --cap-credits Y --since ISO --spent-dir DIR [--kiro-bin PATH]
//   --pack-revision REV  (a redo on a new pack revision, D-441) only a score made against REV counts, so a bundle scored on an older revision is judged again
// Exits 0 when every bundle is judged, 1 when a pass failed or the cap stopped it (rerun to resume: a bundle whose judges
// all have a valid score is skipped, the .judged marker is not read; a budget or cap error prints a STOP line).

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { routePanel } = require('./panel-route.js');
const { panelSpentSince } = require('./panel-cli.js');
const { runBundlePool, sliceOf, sliceCovers, bundleState } = require('./bundle-pool.js');

function parse(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--')) throw new Error(`${argv[i]} is not a flag (each flag is --name VALUE)`);
    if (i + 1 >= argv.length) throw new Error(`${argv[i]} has no value`);
    o[argv[i].slice(2)] = argv[i + 1];
  }
  for (const k of ['manifest', 'judges', 'bench', 'profile', 'cap-usd', 'cap-credits', 'spent-dir']) if (o[k] === undefined) throw new Error(`--${k} is needed`);
  const parallel = Number(o.parallel ?? 2);
  if (!Number.isInteger(parallel) || parallel < 1) throw new Error(`--parallel is a whole number of 1 or more, not ${o.parallel}`);
  return { ...o, parallel, since: o.since ?? '' };
}

/** The `bench judge` passes now running; a stop signal ends them so none outlives the pool. */
const passes = new Set();

/** The --status-file of this run: its one line says how the pass ended (`bench run-row` reads it: only STATUS complete means done). */
let statusFile = null;
const writeStatus = (line) => { if (statusFile) fs.writeFileSync(statusFile, `${line}\n`); };

/** --stop-file: every FAILED and STOP line of the run, emptied at the start, so a cheap watcher can test it with -s (rerun.stop beside rerun.log). */
let stopFile = null;
/** Prints `line`; with `stop` it is also appended to the stop file. */
function emit(line, stop = false) {
  console.log(line);
  if (stop && stopFile) fs.appendFileSync(stopFile, `${line}\n`);
}

/** On SIGTERM or SIGINT: ends every running pass, then exits 143. shortcut: a pass's own kiro-cli children are left to the pass; ops scripts kill the whole process group. */
function stopOnSignal() {
  const stop = (sig) => () => { for (const c of passes) c.kill('SIGTERM'); writeStatus(`STATUS stopped: STOP: ${sig} received`); emit(`[${stamp()}] STOP: ${sig} received; ${passes.size} judge pass(es) ended`, true); process.exit(143); };
  process.on('SIGTERM', stop('SIGTERM'));
  process.on('SIGINT', stop('SIGINT'));
}

const stamp = () => new Date().toISOString().slice(11, 16);

// One judge call's time limit. The 300 s default cut grok off on 4 bundles on 12-09: its calls took p50 126 s and at most 175 s one bundle at a time,
// but p50 225 s and up to 296 s (then 300 s timeouts) with 2 bundles, 6 calls, at once. A call is paid by use, not by time, so the limit only bounds a stuck call.
// shortcut: one flat limit, not scaled by prompt size; scale it if a larger bundle than 170 KB times out.
const CALL_TIMEOUT_SEC = 600;

/** The `nice ... bench judge` argv of one bundle's pass (with --plan: the free dry run of the same pass). */
const passArgs = (o, concurrency, unit, caps, more = []) => ['-n', '10', process.execPath, o.bench, 'judge', '--run', unit.dir, '--judges', o.judges, '--judge-backend', 'panel',
  '--aws-export-profile', o.profile, '--extra-tasks', unit.extra, '--criteria-pack', 'quality', '--cap-usd', String(caps.usd),
  '--cap-credits', String(caps.credits), '--concurrency', String(concurrency), '--judge-timeout-sec', String(o['judge-timeout-sec'] ?? CALL_TIMEOUT_SEC), '--no-cache', ...(o['kiro-bin'] ? ['--kiro-bin', o['kiro-bin']] : []), ...more];

/** One `bench judge` pass on `dir` under `caps`, its output appended to DIR.judge-quality.log. Resolves `{ok}`. */
function runPass(o, concurrency, unit, caps) {
  const log = fs.openSync(`${unit.dir}.judge-quality.log`, 'a');
  const args = passArgs(o, concurrency, unit, caps);
  return new Promise((resolve) => {
    const child = spawn('nice', args, { stdio: ['ignore', log, log] });
    passes.add(child);
    child.on('error', (e) => resolve({ ok: false, error: e.message }));
    child.on('close', (code) => { passes.delete(child); fs.closeSync(log); resolve({ ok: code === 0, error: code === 0 ? null : `judge exit ${code} (see ${unit.dir}.judge-quality.log)` }); });
  });
}

/** The free dry run (`bench judge --plan`) of one bundle: `{ largest, limit, refused }` read from its output; `refused` is the reason a pass on it would not start, else null. */
function planBundle(o, concurrency, unit, caps) {
  return new Promise((resolve) => {
    let out = '';
    const child = spawn('nice', passArgs(o, concurrency, unit, caps, ['--plan']), { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('error', (e) => resolve({ largest: 0, limit: 0, refused: e.message }));
    child.on('close', (code) => {
      const m = /largest prompt: (\d+) bytes \(limit (\d+)\)/.exec(out);
      const why = out.split('\n').find((l) => /^REFUSED/.test(l)) ?? `judge --plan exit ${code}: ${out.trim().split('\n').pop()}`;
      resolve({ largest: m ? Number(m[1]) : 0, limit: m ? Number(m[2]) : 0, refused: code === 0 ? null : why });
    });
  });
}

/** Runs `fn` over `items`, `n` at a time, keeping the order of the results. */
async function mapLimit(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } }));
  return out;
}

/**
 * --plan: free and read-only. Counts the manifest's bundles by their scores, says whether a child's slice covers a whole bundle, and builds
 * the judge prompts of every bundle still to judge (a dry `judge --plan` each), printing the largest. Returns 1 when a bundle cannot be sent.
 */
async function printPlan({ units, judges, full, rows, caps, parallel, o, concurrency }) {
  const states = units.map((u) => bundleState(u.dir, judges, o['pack-revision'] ?? null));
  const complete = states.filter((s) => s.complete).length;
  const partly = states.filter((s) => !s.complete && s.partly).length;
  console.log(`judge pool plan: ${units.length} bundles: ${complete} complete, ${partly} partly done, ${units.length - complete - partly} to do; a complete bundle is not redone, a partly done one is judged for its missing judges only`);
  const covers = sliceCovers(rows, full) && caps.credits >= full.credits;
  console.log(`per-child slice covers a ${rows.length}-judge bundle: ${covers ? 'yes' : 'no'} (slice ${full.credits} credits, USD ${full.usd}; ${parallel} at once need ${parallel * full.credits} credits of the ${caps.credits} cap)`);
  // Fresh sessions (owner rule 12-09): every call runs in its own scratch HOME as a new conversation (kiro-cli, opencode), and --no-cache serves no earlier verdict.
  const fresh = passArgs(o, concurrency, units[0] ?? { dir: '-', extra: '' }, full).includes('--no-cache');
  console.log(`fresh session per judge call: ${fresh ? 'yes' : 'NO'} (own scratch HOME per call, no resume flag, no stored verdict served; a rerun asks only the judges without a valid score, live)`);
  const todo = units.filter((_, i) => !states[i].complete);
  const plans = await mapLimit(todo, 3, (u) => planBundle(o, concurrency, u, full));
  const refused = plans.map((p, i) => ({ ...p, id: todo[i].id })).filter((p) => p.refused);
  const big = plans.reduce((m, p, i) => (p.largest > m.largest ? { largest: p.largest, limit: p.limit, id: todo[i].id } : m), { largest: 0, limit: 0, id: '-' });
  console.log(`judge prompts built for ${todo.length} bundle(s) still to judge: largest ${big.largest} bytes (limit ${big.limit}, bundle ${big.id}); ${refused.length ? `${refused.length} cannot be sent` : 'every one can be sent'}`);
  for (const p of refused.slice(0, 5)) console.log(`REFUSED: ${p.id}: ${p.refused}`);
  return refused.length ? 1 : 0;
}

async function main(argv) {
  const o = parse(argv);
  if (!o.plan) {
    statusFile = o['status-file'] ?? null;
    stopFile = o['stop-file'] ?? null;
    if (stopFile) fs.writeFileSync(stopFile, '');
  }
  const rows = routePanel(o.judges.split(','));
  const concurrency = Number(o.concurrency ?? rows.length);
  const units = fs.readFileSync(o.manifest, 'utf8').split('\n').filter(Boolean).map((l) => {
    const [dir, extra = ''] = l.split('\t');
    return { id: dir, dir, extra, done: `${dir}.judged` };
  });
  const caps = { usd: Number(o['cap-usd']), credits: Number(o['cap-credits']) };
  const full = sliceOf(rows);
  const judges = o.judges.split(',');
  if (o.plan) return printPlan({ units, judges, full, rows, caps, parallel: o.parallel, o, concurrency });
  const r = await runBundlePool({
    units, parallel: o.parallel, caps, full, judges, packRevision: o['pack-revision'] ?? null,
    spentOf: () => panelSpentSince(o['spent-dir'], o.since),
    ledgerOf: (dir) => panelSpentSince(dir, ''),
    launch: (u, c) => runPass(o, concurrency, u, c),
    log: (u, c) => console.log(`[${stamp()}] judge ${path.basename(path.dirname(u.dir))}/${path.basename(u.dir)} (panel, ${o.parallel} at once): child cap USD ${c.usd}, credits ${c.credits}`),
    note: (line) => console.log(`[${stamp()}] ${line}`),
  });
  const s = panelSpentSince(o['spent-dir'], o.since);
  console.log(`[${stamp()}] judged ${r.done} bundle(s), ${r.skipped} already judged, ${r.left} left; USD ${s.usd} of ${caps.usd}, credits ${s.credits} of ${caps.credits}${s.unsettled ? ` (of which ${s.unsettled} unsettled reserve: calls that reported no cost)` : ''}`);
  for (const f of r.failed) emit(`[${stamp()}] FAILED ${f.id}: ${f.error}`, true);
  if (r.failed.length) console.log(`[${stamp()}] ${r.failed.length} bundle(s) not judged (listed above); they are not marked, and a rerun judges only their missing judges`);
  if (r.stopped) emit(`[${stamp()}] ${r.stopped.startsWith('STOP') ? '' : 'stopped: '}${r.stopped}`, true);
  if (r.stopped) writeStatus(`STATUS stopped: ${r.stopped}`);
  else if (r.failed.length || r.left) writeStatus(`STATUS partial: ${r.failed.length} bundle(s) not judged, ${r.left} not tried; a rerun judges their missing judges`);
  else writeStatus(`STATUS complete: ${r.done + r.skipped} of ${units.length} bundle(s) judged`);
  return r.failed.length || r.stopped ? 1 : 0;
}

if (require.main === module) {
  stopOnSignal();
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(`REFUSED: ${e.message}`); process.exitCode = 64; });
}

module.exports = { main, parse };
