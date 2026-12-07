#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// One command line for the bash scripts: node bench/scripts/lib/sh.js <command> [args...]. Each command prints the
// exact line or text its script reads, so the scripts hold no inline JavaScript. Unknown command: exit 64.

const fs = require('node:fs');
const path = require('node:path');
const study = require('./study.js');
const judgments = require('./judgments.js');
const ledger = require('./ledger.js');
const report = require('./chain-report.js');
const judging = require('./judging.js');
const { writeFields } = require('./plant-seeds.js');
const realPilot = require('./real-pilot.js');
// A read that found nothing exits 1 and prints nothing, as the inline helpers it replaces did (callers test the status).
const orFail = (v) => (v === null ? { text: '', code: 1 } : String(v));

const COMMANDS = {
  // <dir> <nArms> <reps>: 'complete' or why not
  complete: ([dir, nArms, reps]) => study.completeState(dir, nArms, reps),
  // (no args): the corpus folders of bench/, space separated (harness-test.sh removes them from its copy)
  corpusdirs: () => require('../../runner/lib/paths.js').CORPUS_DIRS.join(' '),
  // <dirs...>: 'runs=N askedUser=A secondTurn=S'
  astats: (dirs) => study.autonomyStats(dirs),
  // <wave dir>: comma list of budget-skipped task ids
  skipped: ([root]) => study.budgetSkippedTasks(root).join(','),
  // <dirs...>: 'runCredits runs judgeUsd judgeCalls'
  credits: (dirs) => {
    const t = ledger.studyCredits(dirs);
    return `${t.credits.toFixed(2)} ${t.runs} ${t.judgeUsd.toFixed(4)} ${t.judgeCalls}`;
  },
  // <ledger file>: one status line of its judge entries
  judgeledger: ([file]) => {
    const t = ledger.judgeLedger(file);
    return `${t.entries} ledger entries, ${t.ok} ok, live spend $${t.liveUsd.toFixed(4)}`;
  },
  // <judgments.json>: the backend, or 'unreadable'
  backend: ([file]) => judgments.backend(file) ?? 'unreadable',
  // <judgments.json>: 'errors credErrors budgetSkipped spentUsd'
  judgeinfo: ([file]) => {
    const i = judgments.errorInfo(file);
    return i ? `${i.errors} ${i.credErrors} ${i.budgetSkipped} ${i.spentUsd === null ? 0 : i.spentUsd.toFixed(4)}` : 'unreadable 0 0 0';
  },
  // <judgments.json>: 'errors budgetSkipped notJudged'
  cellerrors: ([file]) => {
    const i = judgments.errorInfo(file);
    return i ? `${i.errors} ${i.budgetSkipped} ${i.notJudged}` : 'unreadable 0 0';
  },
  // <decisions.json>: counts, one line per skill, controls
  decisions: ([file]) => report.decisionsText(file),
  // <study> <judged reports dir>: the capability judging summary
  psummary: ([V, RJ]) => report.pilotSummary(V, RJ),
  // <wave dir> <ceiling>: 'left tasks-csv' for the one throttled retry
  retry: ([dir, ceiling]) => {
    const { throttledRetry } = require('../../authoring/wave-retry.js');
    const r = throttledRetry(dir, Number(ceiling));
    return `${r.left} ${r.tasks.join(',')}`;
  },
  // <tasks dir> <fields out> <kiro version> <kiro sha256>: writes the seeds fields file
  seeds: ([tasksDir, out, version, sha256]) => { writeFields({ tasksDir, out, version, sha256 }); return null; },
  // plant-wave.sh --resume (D-389). <out> <arms csv> <tasks dir> <isolation> <run limit> <prefixes csv> <cap> <sha or ->:
  // 'tasks-csv replicates spent guard left planned', or the reason it refuses and exit 1
  plantresume: ([out, arms, tasksDir, isolation, runLimit, prefixes, cap, sha]) => {
    const { resumeWave } = require('./plant-resume.js');
    const r = resumeWave({ out, arms: arms.split(','), tasksDir, isolation, runLimit: Number(runLimit), prefixes: prefixes.split(','), cap: Number(cap), sha: sha === '-' ? null : sha });
    if (!r.ok) return { text: r.reason, code: 1 };
    return `${r.tasks.join(',')} ${r.replicates} ${r.spent.toFixed(2)} ${r.guard.toFixed(2)} ${r.left} ${r.planned}`;
  },
  // plant-wave.sh --harness (D-386). <out> <arms csv> <tasks csv> <control|paid>: 'kind: C of N trials complete, M
  // mismatches'; exit 1 on a mismatch, or on a control trial that did not complete
  plantcheck: ([out, arms, tasks, kind]) => {
    const r = require('./plant-trials.js').harnessTrials({ out, arms: arms.split(','), tasks: tasks.split(','), kind });
    return { text: r.line, code: r.ok ? 0 : 1 };
  },
  // <smoke output> <its exit status> <models>: 'OK <model>' lines and one 'FAIL ...' line; exit 1 on a failure
  smoke: ([file, rc, models]) => {
    const v = judging.smokeVerdict(file, rc, models);
    return { text: v.lines.join('\n'), code: v.ok ? 0 : 1 };
  },
  // <study> <reports dir> <cell=exit;...> <budget> <cells, space separated>: the judging summary
  jsummary: ([study, rj, statusLines, budget, cells]) => judging.judgingSummary({ study, rj, statusLines, budget, cells: String(cells || '').split(/\s+/).filter(Boolean) }),
  // <repo> <files...>: the first public-hygiene marker in the files; exit 3 when the repo has no scanner
  marker: ([repo, ...files]) => {
    let m;
    try { m = require(path.join(path.resolve(repo), 'bench/cap/public.js')); } catch { process.exit(3); }
    for (const f of files) {
      const h = m.findMarker(fs.readFileSync(f, 'utf8'));
      if (h) return h.marker;
    }
    return null;
  },
  // run-real-pilot.sh (D-213). <dir>: sorted arm labels; exit 1 with no summary
  labels: ([dir]) => orFail(realPilot.labels(dir)),
  // <dir>: status counts and null-credit, censored and infra counts, or '-'
  stats: ([dir]) => realPilot.stats(dir),
  // <dir>: seconds from startedAt to finishedAt; exit 1 with no summary
  dur: ([dir]) => orFail(realPilot.duration(dir)),
  // <dir>: epoch seconds of run-config startedAt; exit 1 with no run config
  started: ([dir]) => orFail(realPilot.started(dir)),
  // <dirs...>: 'total runs nullCredits' of each dir's own ledger
  rpcredits: (dirs) => realPilot.credits(dirs),
  // <dir> <kind>: the smoke checks (ENGINE and MODEL from the env); exit 1 on a failed check
  rpsmoke: ([dir, kind]) => {
    const v = realPilot.smoke(dir, kind, process.env.ENGINE, process.env.MODEL);
    return { text: v.lines.join('\n'), code: v.ok ? 0 : 1 };
  },
};

/**
 * Run one command and return its output text (null or '' prints nothing).
 * @param {string} cmd a key of COMMANDS
 * @param {string[]} args the command's arguments
 * @returns {string|null|{text:string, code:number}} the object form also sets the exit status
 */
function run(cmd, args) {
  const f = COMMANDS[cmd];
  if (!f) throw new Error(`unknown command: ${cmd}`);
  return f(args);
}

if (require.main === module) {
  const [cmd, ...args] = process.argv.slice(2);
  if (!COMMANDS[cmd]) {
    process.stderr.write(`usage: node sh.js <${Object.keys(COMMANDS).join('|')}> [args...]\n`);
    process.exit(64);
  }
  const r = run(cmd, args);
  const text = r !== null && typeof r === 'object' ? r.text : r;
  if (text) process.stdout.write(`${text}\n`);
  if (r !== null && typeof r === 'object') process.exitCode = r.code;
}

module.exports = { run, COMMANDS };
