#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The free half of the run-debt-pN.sh owner scripts: the signed batches (batches.json), their fixed caps and order, the
// spend so far, and the plan table of all of them. No model call; it writes nothing.
//   node batch.js cap ID UNIT         the batch's cap in UNIT (credits or usd), or 0 when it has none
//   node batch.js prev ID             the batch ID waits for: its 'after' when set, else the one before it in run order, or "-" for the first
//   node batch.js rows ID             the debt rows the batch closes, space-separated
//   node batch.js get ID FIELD        one field (title, hours, host, script)
//   node batch.js spent DIR SINCE     "credits usd": the spend of the ledger lines under DIR logged at or after SINCE
//   node batch.js table [ROOT]        the plan table of every batch in order (state from ROOT, default /var/tmp/konductor-debt)

const fs = require('node:fs');
const path = require('node:path');

// BATCHES (env) points at another batches file, for the stub tests only.
const FILE = process.env.BATCHES || path.join(__dirname, 'batches.json');
const FLOOR = 15;

const load = (file = FILE) => JSON.parse(fs.readFileSync(file, 'utf8')).batches;

function batchOf(id, batches = load()) {
  const b = batches.find((x) => x.id === id);
  if (!b) throw new Error(`no batch ${id} in batches.json`);
  return b;
}

const capOf = (id, unit, batches) => batchOf(id, batches).caps[unit] ?? 0;

function prevOf(id, batches = load()) {
  const i = batches.findIndex((x) => x.id === id);
  if (i < 0) throw new Error(`no batch ${id} in batches.json`);
  // 'after' lets a batch added at the end wait for an earlier one, so P1 to P7 keep their order and their waits.
  if (batches[i].after) return batchOf(batches[i].after, batches).id;
  return i === 0 ? '-' : batches[i - 1].id;
}

/** Ledger files under `dir` (any depth below 6), every credit-ledger.jsonl. */
function ledgers(dir) {
  const out = [];
  const walk = (d, depth) => {
    let es;
    try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (e.isFile() && e.name === 'credit-ledger.jsonl') out.push(path.join(d, e.name));
      else if (e.isDirectory() && depth < 6) walk(path.join(d, e.name), depth + 1);
    }
  };
  walk(dir, 0);
  return out;
}

/**
 * `{ credits, usd }` spent under `dir` since `since`. A paid kiro line counts max(15, its credits) (the bench rule); a USD
 * line counts its usd; a cached line counts nothing; a line of unknown cost counts the floor (credits) or the dearest seen (usd).
 */
function spent(dir, since) {
  const t0 = Date.parse(since);
  if (!Number.isFinite(t0)) throw new Error(`not an ISO time: ${since}`);
  let credits = 0;
  let usd = 0;
  let dearest = 0;
  const unknown = [];
  for (const f of ledgers(dir)) {
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      let e;
      try { e = JSON.parse(line); } catch { continue; }
      if (!e || Date.parse(e.at) < t0 || e.cached) continue;
      // A USD line is a judge call (usd) or a Claude Code run (its USD in charged or credits, unit usd); any other line is Kiro credits.
      if (e.unit === 'usd' || e.usd !== undefined) {
        const v = [e.usd, e.charged, e.credits].find(Number.isFinite);
        if (v !== undefined) { usd += v; dearest = Math.max(dearest, v); } else unknown.push('usd');
      } else {
        const v = [e.charged, e.credits].find(Number.isFinite);
        credits += v === undefined ? FLOOR : Math.max(FLOOR, v);
      }
    }
  }
  usd += unknown.length * dearest;
  return { credits: Math.round(credits * 100) / 100, usd: Math.round(usd * 10000) / 10000 };
}

/** The state of one batch under `root`: done, stopped (started, not done), or waiting. */
function stateOf(id, root) {
  const d = path.join(root, id);
  if (fs.existsSync(path.join(d, 'done'))) return 'done';
  if (fs.existsSync(path.join(d, 'started-at'))) return 'started';
  return 'not started';
}

const capText = (c) => [c.credits ? `${c.credits.toLocaleString('en-US')} counted` : null, c.usd ? `USD ${c.usd}` : null].filter(Boolean).join(' + ');

function table(root = '/var/tmp/konductor-debt', batches = load()) {
  const rows = batches.map((b, i) => `| ${i + 1} | ${b.id} ${b.title} | ${b.rows.join(', ')} | ${capText(b.caps)} | ${b.hours} h | ${b.host} | \`${b.script} --plan\` | ${stateOf(b.id, root)} |`);
  const credits = batches.reduce((n, b) => n + (b.caps.credits ?? 0), 0);
  const usd = batches.reduce((n, b) => n + (b.caps.usd ?? 0), 0);
  const hours = batches.reduce((n, b) => n + b.hours, 0);
  return ['| # | batch | rows | hard cap | time | host | plan | state |', '|---|---|---|---|---|---|---|---|', ...rows,
    `| | all | ${batches.reduce((n, b) => n + b.rows.length, 0)} rows | ${credits.toLocaleString('en-US')} counted + USD ${usd} | ${hours} h | | | |`].join('\n');
}

function main([cmd, ...a]) {
  if (cmd === 'cap') console.log(capOf(a[0], a[1]));
  else if (cmd === 'prev') console.log(prevOf(a[0]));
  else if (cmd === 'rows') console.log(batchOf(a[0]).rows.join(' '));
  else if (cmd === 'get') console.log(batchOf(a[0])[a[1]]);
  else if (cmd === 'spent') { const s = spent(a[0], a[1]); console.log(`${s.credits} ${s.usd}`); }
  else if (cmd === 'table') console.log(table(a[0]));
  else { console.error('usage: batch.js cap|prev|rows|get|spent|table ...'); return 2; }
  return 0;
}

if (require.main === module) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`batch.js: ${e.message}`); process.exit(1); }
}

module.exports = { load, batchOf, capOf, prevOf, spent, stateOf, table, FLOOR };
