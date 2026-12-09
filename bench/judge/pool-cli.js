// SPDX-License-Identifier: Apache-2.0
'use strict';

// `node pool-cli.js`: judges the bundles of a manifest with a routed panel, N at once (bundle-pool.js). Called by the ops
// scripts; the model calls are the `bench judge --judge-backend panel` passes it starts, each under its slice of the caps.
//   --manifest FILE   one line per bundle: RUN_DIR<TAB>EXTRA_TASKS (the run folder; its done marker is RUN_DIR.judged)
//   --parallel N      bundles at once (default 2)        --concurrency N   judges of one bundle at once (default: the panel size)
//   --judges A,B,C --bench BENCH_JS --profile NAME --cap-usd X --cap-credits Y --since ISO --spent-dir DIR [--kiro-bin PATH]
// Exits 0 when every bundle is judged, 1 when a pass failed or the cap stopped it (rerun to resume: a judged bundle is skipped).

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { routePanel } = require('./panel-route.js');
const { panelSpentSince } = require('./panel-cli.js');
const { runBundlePool, sliceOf } = require('./bundle-pool.js');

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

const stamp = () => new Date().toISOString().slice(11, 16);

/** One `bench judge` pass on `dir` under `caps`, its output appended to DIR.judge-quality.log. Resolves `{ok}`. */
function runPass(o, concurrency, unit, caps) {
  const log = fs.openSync(`${unit.dir}.judge-quality.log`, 'a');
  const args = ['-n', '10', process.execPath, o.bench, 'judge', '--run', unit.dir, '--judges', o.judges, '--judge-backend', 'panel',
    '--aws-export-profile', o.profile, '--extra-tasks', unit.extra, '--criteria-pack', 'quality', '--cap-usd', String(caps.usd),
    '--cap-credits', String(caps.credits), '--concurrency', String(concurrency), ...(o['kiro-bin'] ? ['--kiro-bin', o['kiro-bin']] : [])];
  return new Promise((resolve) => {
    const child = spawn('nice', args, { stdio: ['ignore', log, log] });
    child.on('error', (e) => resolve({ ok: false, error: e.message }));
    child.on('close', (code) => { fs.closeSync(log); resolve({ ok: code === 0, error: code === 0 ? null : `judge exit ${code} (see ${unit.dir}.judge-quality.log)` }); });
  });
}

async function main(argv) {
  const o = parse(argv);
  const rows = routePanel(o.judges.split(','));
  const concurrency = Number(o.concurrency ?? rows.length);
  const units = fs.readFileSync(o.manifest, 'utf8').split('\n').filter(Boolean).map((l) => {
    const [dir, extra = ''] = l.split('\t');
    return { id: dir, dir, extra, done: `${dir}.judged` };
  });
  const caps = { usd: Number(o['cap-usd']), credits: Number(o['cap-credits']) };
  const full = sliceOf(rows);
  const r = await runBundlePool({
    units, parallel: o.parallel, caps, full,
    spentOf: () => panelSpentSince(o['spent-dir'], o.since),
    ledgerOf: (dir) => panelSpentSince(dir, ''),
    launch: (u, c) => runPass(o, concurrency, u, c),
    log: (u, c) => console.log(`[${stamp()}] judge ${path.basename(path.dirname(u.dir))}/${path.basename(u.dir)} (panel, ${o.parallel} at once): child cap USD ${c.usd}, credits ${c.credits}`),
  });
  const s = panelSpentSince(o['spent-dir'], o.since);
  console.log(`[${stamp()}] judged ${r.done} bundle(s), ${r.skipped} already judged, ${r.left} left; USD ${s.usd} of ${caps.usd}, credits ${s.credits} of ${caps.credits}`);
  for (const f of r.failed) console.log(`[${stamp()}] FAILED ${f.id}: ${f.error}`);
  if (r.stopped) console.log(`[${stamp()}] stopped: ${r.stopped}`);
  return r.failed.length || r.stopped ? 1 : 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(`REFUSED: ${e.message}`); process.exitCode = 64; });
}

module.exports = { main, parse };
