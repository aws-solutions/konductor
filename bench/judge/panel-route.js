// SPDX-License-Identifier: Apache-2.0
'use strict';

// Which backend answers each judge of a panel, from the `backend` of its entry in judge/calibrated-panel.json (a
// calibrated judge) or of the `pending` seat that names it (`judge`, `backend`). Free: no model, no credentials. The
// spend unit follows the backend (opencode: USD, kiro: credits), so a panel that holds both needs both caps.

const { loadPanel, panelStatus } = require('./panel-status.js');
const { backendRegistry } = require('./backends.js');
const { DEFAULT_RUNTIME } = require('../runner/lib/harness/runtime.js');

const UNIT_FLAG = { usd: '--cap-usd', credits: '--cap-credits' };
const BACKEND_UNIT = { opencode: 'usd', kiro: 'credits' };

/**
 * One row per judge: panelStatus's `{judge, family, state, kappa}` plus `backend` and `unit` ('usd' | 'credits'). A judge
 * the file names as a pending seat has state 'pending'. A judge with no backend on record (failed, unknown) throws:
 * a routed panel never guesses where a call goes.
 */
function routePanel(judges, file = null) {
  const rec = loadPanel(file);
  const pending = (rec.pending ?? []).filter((p) => p.judge);
  return panelStatus(judges, rec).map((row) => {
    const seat = pending.find((p) => p.judge === row.judge);
    const entry = (rec.calibrated ?? []).find((c) => c.judge === row.judge);
    const backend = entry?.backend ?? seat?.backend;
    if (!backend) throw new Error(`${row.judge} has no backend in judge/calibrated-panel.json (a calibrated judge or a pending seat names one); a routed panel does not guess`);
    if (!BACKEND_UNIT[backend]) throw new Error(`${row.judge}: backend "${backend}" has no spend unit here (known: ${Object.keys(BACKEND_UNIT).join(', ')})`);
    return { ...row, state: seat && !entry ? 'pending' : row.state, backend, unit: BACKEND_UNIT[backend], ...(seat && !entry ? { seat: seat.seat } : {}) };
  });
}

/** The distinct backends of `rows`, in first-use order. */
const backendsOf = (rows) => [...new Set(rows.map((r) => r.backend))];

/** The distinct spend units of `rows`. */
const unitsOf = (rows) => [...new Set(rows.map((r) => r.unit))];

/**
 * Why the caps do not cover the panel: one line for each unit the panel spends in whose cap (`capUsd`, `capCredits`) is
 * missing or not above 0. Empty when they do. Checked before any call.
 */
function capsProblems(rows, { capUsd = null, capCredits = null } = {}) {
  const given = { usd: capUsd, credits: capCredits };
  return unitsOf(rows)
    .filter((u) => !(Number.isFinite(Number(given[u])) && given[u] !== null && Number(given[u]) > 0))
    .map((u) => `${UNIT_FLAG[u]} is required: ${rows.filter((r) => r.unit === u).map((r) => r.judge).join(', ')} spend in ${u === 'usd' ? 'USD' : 'credits'}`);
}

const LABEL = { opencode: 'opencode (Bedrock)', kiro: DEFAULT_RUNTIME };

/** The plan lines, one per judge: where it goes, in what unit, and its calibration state (pending seats are marked). */
function routeLines(rows) {
  return rows.map((r) => (r.state === 'pending'
    ? `${r.judge} (${r.family}): PENDING seat ${r.seat}, ${LABEL[r.backend] ?? r.backend}, ${r.unit}: not calibrated yet`
    : `${r.judge} (${r.family}): ${r.state}, ${LABEL[r.backend] ?? r.backend}, ${r.unit}`));
}

/** Throws unless every backend of `rows` is a judge backend this bench has (a plugin that failed to load is not). */
function checkBackendsKnown(rows, registry = backendRegistry()) {
  const have = new Set(registry.ids());
  const missing = backendsOf(rows).filter((b) => !have.has(b));
  if (missing.length) throw new Error(`judge backend ${missing.join(', ')} is not installed (known: ${[...have].join(', ')})`);
}

module.exports = { routePanel, backendsOf, unitsOf, capsProblems, routeLines, checkBackendsKnown, UNIT_FLAG };
