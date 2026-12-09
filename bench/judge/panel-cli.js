// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench judge --judge-backend panel`: the flags and the caller of a routed panel (panel-route.js, panel-caller.js).
// Each judge goes to the backend calibrated-panel.json names; USD spend is capped by --cap-usd and credit spend by
// --cap-credits, and a missing cap refuses before any call. kiro-cli judges run on the pinned build (sha256 checked),
// never the one on PATH.

const fs = require('node:fs');
const path = require('node:path');
const { routePanel, capsProblems, routeLines, backendsOf, checkBackendsKnown } = require('./panel-route.js');
const { makePanelCaller } = require('./panel-caller.js');
const { backendRegistry, makeBackendCaller, backendHook } = require('./backends.js');
const { kiroPin, assertPinned } = require('../cap/paidcall.js');
const { readJsonl, totalsOf, reservedOf } = require('../core/spend.js');
const { kiroCallerFor } = require('./kiro-caller.js');

const PANEL_BACKEND = 'panel';
const PANEL_FLAGS = ['cap-usd', 'cap-credits', 'kiro-sha'];

const isPanel = (opts) => opts['judge-backend'] === PANEL_BACKEND;
const capOf = (opts, name) => (opts[name] === undefined ? null : Number(opts[name]));

/**
 * The judge options, ready for the one budget flag the pass reads: with --judge-backend panel, --cap-credits becomes
 * --budget-credits (the pass's own credit guard) and --budget-* given directly is refused; for any other backend the
 * panel flags are refused. Returns the options to use.
 */
function panelOpts(opts) {
  if (!isPanel(opts)) {
    const used = PANEL_FLAGS.filter((f) => opts[f] !== undefined);
    if (used.length) throw new Error(`--${used.join(', --')} apply with --judge-backend panel only`);
    return opts;
  }
  for (const f of ['budget-usd', 'budget-credits']) if (opts[f] !== undefined) throw new Error(`--${f} does not apply with --judge-backend panel: use --cap-usd and --cap-credits`);
  if (opts['judge-cmd']) throw new Error('--judge-cmd and --judge-backend panel cannot be used together');
  return { ...opts, ...(opts['cap-credits'] === undefined ? {} : { 'budget-credits': opts['cap-credits'] }) };
}

/** The routed rows of `judges`, after the caps and backends are checked. Throws on a missing cap before anything is built. */
function checkRoutedPanel(opts, judges, file = null) {
  const rows = routePanel(judges, file);
  checkBackendsKnown(rows);
  const problems = capsProblems(rows, { capUsd: capOf(opts, 'cap-usd'), capCredits: capOf(opts, 'cap-credits') });
  if (problems.length) throw new Error(`a paid panel needs its caps before any call: ${problems.join('; ')}`);
  return rows;
}

/**
 * Free dry resolve of a routed panel: every judge has a backend in the record, every backend is installed, and each
 * plugin backend accepts its own judges (opencode: a Bedrock mapping). Throws the first failure; builds no caller.
 * `file` is a parsed calibration record (tests), else the bench's own.
 */
function checkPanelMappings(judges, file = null, registry = backendRegistry()) {
  const rows = routePanel(judges, file);
  checkBackendsKnown(rows, registry);
  for (const b of backendsOf(rows)) {
    if (b === 'kiro') continue;
    backendHook(registry.part(b), 'checkJudges')?.(rows.filter((r) => r.backend === b).map((r) => r.judge));
  }
  return rows;
}

/** One line per judge for a plan or a start: backend, unit, calibration (a pending seat is marked). */
const panelPlanLines = (rows) => routeLines(rows).map((l) => `  ${l}`);

/**
 * The routed caller of `rows`. `kiroCaller()` builds the kiro-cli judge caller (the one `--judge-backend kiro` uses);
 * it is built only when a judge needs it, after the pinned build's sha256 checks. `flags` are the judge options.
 */
function makePanelFor({ rows, flags, timeoutMs, runDir, log, kiroCaller = (kiroBin) => kiroCallerFor(flags, { runDir, timeoutMs, log, kiroBin }) }) {
  const callers = {};
  const registry = backendRegistry();
  for (const b of backendsOf(rows)) {
    if (b === 'kiro') {
      const pin = kiroPin();
      const bin = flags['kiro-bin'] ? path.resolve(flags['kiro-bin']) : pin.bin;
      assertPinned(bin, flags['kiro-sha'] ? String(flags['kiro-sha']) : pin.sha);
      callers.kiro = kiroCaller(bin);
    } else {
      const part = registry.part(b);
      backendHook(part, 'checkJudges')?.(rows.filter((r) => r.backend === b).map((r) => r.judge));
      callers[b] = makeBackendCaller(part, { timeoutMs, rawDir: path.join(runDir, 'judge', 'raw'), log, flags });
    }
  }
  const caps = { usd: capOf(flags, 'cap-usd'), credits: capOf(flags, 'cap-credits') };
  return makePanelCaller({ rows, callers, caps, ledger: path.join(runDir, 'judge', 'panel-ledger.jsonl') });
}

/** The spend of a routed pass, both units, from its panel ledger (what the routed caller counted, held reserves included). */
function panelSpendLine(runDir) {
  const { entries } = readJsonl(path.join(runDir, 'judge', 'panel-ledger.jsonl'));
  const t = totalsOf(entries);
  const h = reservedOf(entries);
  return `panel spend (all passes): $${t.usd.toFixed(4)} USD and ${t.credits.toFixed(3)} credits settled; held now: $${h.usd.toFixed(4)} USD, ${h.credits.toFixed(3)} credits`;
}

/** The panel ledgers under `dir` (a results folder or a runs root), found by walking it. */
function panelLedgersUnder(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === 'panel-ledger.jsonl') out.push(p);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

/** `{ usd, credits }` the routed passes under `dir` counted (settled plus held) at or after `since` (an ISO time or ''). */
function panelSpentSince(dir, since = '') {
  const entries = panelLedgersUnder(dir).flatMap((f) => readJsonl(f).entries).filter((e) => !since || String(e.at) >= since);
  const t = totalsOf(entries);
  const h = reservedOf(entries);
  const unsettled = entries.filter((e) => e.type === 'settle' && e.unsettled && e.unit === 'credits').reduce((s, e) => s + (e.credits ?? 0), 0);
  return { usd: +(t.usd + h.usd).toFixed(6), credits: +(t.credits + h.credits).toFixed(4), unsettled: +unsettled.toFixed(4) };
}

module.exports = { checkPanelMappings, panelSpentSince, panelSpendLine, PANEL_BACKEND, PANEL_FLAGS, isPanel, panelOpts, checkRoutedPanel, panelPlanLines, makePanelFor };

// For the ops scripts (free, no model call):
//   node panel-cli.js route A,B,C     one line per judge (backend, unit, calibration; pending seats marked); exit 1 and the reason when a judge has no backend
//   node panel-cli.js check A,B,C     free dry resolve: "ok: ..." or "REFUSED: <reason>" (exit 1) when a judge has no backend or no mapping on it
//   node panel-cli.js backends A,B,C  the distinct backends, comma separated (opencode, kiro)
//   node panel-cli.js judges BACKEND A,B,C   the judges of the list that route to BACKEND, comma separated
//   node panel-cli.js spent DIR [SINCE]   "USD CREDITS" the routed passes under DIR counted at or after SINCE
if (require.main === module) {
  const [cmd, a, b] = process.argv.slice(2);
  try {
    if (cmd === 'route') console.log(panelPlanLines(routePanel(a.split(','))).join('\n'));
    else if (cmd === 'check') { checkPanelMappings(a.split(',')); console.log('ok: every judge resolves on its backend'); }
    else if (cmd === 'backends') console.log(backendsOf(routePanel(a.split(','))).join(','));
    else if (cmd === 'judges') console.log(routePanel(b.split(',')).filter((r) => r.backend === a).map((r) => r.judge).join(','));
    else if (cmd === 'spent') { const s = panelSpentSince(a, b ?? ''); console.log(`${s.usd} ${s.credits}`); } else { console.error('usage: panel-cli.js route|check|backends A,B,C | judges BACKEND A,B,C | spent DIR [SINCE]'); process.exitCode = 64; }
  } catch (e) { (cmd === 'route' || cmd === 'check' ? console.log : console.error)(`REFUSED: ${e.message}`); process.exitCode = 1; }
}
