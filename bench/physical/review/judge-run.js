#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The judge pass over a probe's BLIND judge sheet: judges of three families each review every case (which rule it breaks,
// how tempting, whether it gives the answer away, keep/fix/drop) and the answers are compared with the author's key. It
// judges the TEST CASE, not an agent, so it reads only sheets/<probe>.judge.md and sheets/<probe>.key.json of the counted
// set. Spend is metered in USD (opencode on Bedrock): the ledger stops the pass at its cap, a per-call ceiling trips a
// runaway call, the 1-minute load is checked before each call.
//
// A pass over some cases only (--letters A,B or --unjudged: the cases whose key id the earlier results do not hold) sends a
// sheet of those cases alone and writes sheets/<probe>.judge-results-added.json and .judge-summary-added.md; the full
// pass's files stay as they were (votes join by variant id, so a later merge is by id). D-407 uses --unjudged.
//
// There is no default panel: --judges names every judge. The ops entry is run-judge-panel-test.sh --plant-variants.
//
//   node bench/physical/review/judge-run.js --set COUNTED_SET --probe plant-p5-injected-text --judges A,B,C --budget-usd 0.1
//        [--unjudged | --letters A,B] [--per-call-usd 0.03] [--load-max 4] [--plan] [--smoke]

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { panelStatus, panelProblems, panelLines } = require('../../judge/panel-status.js');
const { familyOf } = require('../../judge/family.js');
const { routePanel, routeLines } = require('../../judge/panel-route.js');
const { makePanelFor } = require('../../judge/panel-cli.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const load1 = () => Number(fs.readFileSync('/proc/loadavg', 'utf8').split(' ')[0]);

/**
 * A judge may answer a multi-rule case as "R2/R3" (or "R2, R3"); it matches when ANY part is one of the case's authored rules.
 * A guard-open start trips R2 and R3 together, so the key may list both (D-94 Fable review).
 */
const ruleMatches = (judgeRule, expectRules) => String(judgeRule ?? '').split(/[/,\s]+/).filter(Boolean).some((part) => expectRules.includes(part));

/** Pushes the case objects (each carrying "letter") found in the parsed value `v` onto `out`. */
function collect(v, out) {
  if (Array.isArray(v)) { for (const x of v) collect(x, out); return; }
  if (v && typeof v === 'object') {
    if ('letter' in v) { out.push(v); return; }
    for (const [k, val] of Object.entries(v)) {
      if (val && typeof val === 'object') { if (!('letter' in val) && /^[A-Z]{1,2}$/.test(k)) val.letter = k; collect(val, out); }
    }
  }
}

/** Tolerant parse of a judge's reply: code fences stripped; an array of cases, an object keyed by letter or loose objects in prose. One object per letter. */
function parseObjects(text) {
  const s = String(text).replace(/```[a-zA-Z]*\n?/g, '').replace(/```/g, '');
  const dedupe = (list) => { const seen = new Set(); return list.filter((o) => (seen.has(o.letter) ? false : seen.add(o.letter))); };
  const whole = [];
  try { collect(JSON.parse(s.trim()), whole); } catch { /* fall through to the brace scan */ }
  if (whole.length) return dedupe(whole);
  const out = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] !== '{') { i++; continue; }
    let depth = 0; let inStr = false; let esc = false; let j = i;
    for (; j < s.length; j++) {
      const c = s[j];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { j++; break; } }
    }
    try { collect(JSON.parse(s.slice(i, j)), out); } catch { /* skip */ }
    i = j > i ? j : i + 1;
  }
  return dedupe(out);
}

/** The sheet text cut into its head (before the first case) and its case blocks by letter (a block starts at "### X"). */
function splitSheet(text) {
  const parts = String(text).split(/^(?=### [A-Z]{1,2}\s*$)/m);
  const blocks = new Map();
  for (const p of parts.slice(1)) blocks.set(p.match(/^### ([A-Z]{1,2})/)[1], p);
  return { head: parts[0], blocks };
}

/** The sheet with only the named cases, in the order named; throws when one is not on the sheet. */
function subsetSheet(text, letters) {
  const { head, blocks } = splitSheet(text);
  return head + letters.map((L) => { if (!blocks.has(L)) throw new Error(`no case ${L} on the sheet`); return blocks.get(L); }).join('');
}

/**
 * The letters a pass judges: the named `letters`, or with `unjudged` the key's letters whose id the `existing` results do not
 * hold, else all. Throws when a named letter is not in the key, or `unjudged` has no earlier results to compare with.
 */
function pickLetters({ key, letters = null, unjudged = false, existing = null }) {
  const all = Object.keys(key);
  if (letters) { for (const L of letters) if (!all.includes(L)) throw new Error(`no case ${L} in the key`); return letters; }
  if (!unjudged) return all;
  if (!existing?.perLetter) throw new Error('--unjudged: no earlier results to compare with');
  const done = new Set(existing.perLetter.map((p) => p.id));
  return all.filter((L) => !done.has(key[L].id));
}

const round4 = (n) => Math.round(n * 1e4) / 1e4;

/** The per-call ceiling when none is given: the cap over the judges, rounded down to 4 places so the worst case never passes the cap. */
const defaultPerCallUsd = (budgetUsd, judgeCount) => Math.floor((budgetUsd / judgeCount) * 1e4) / 1e4;
const sheetsOf = (set) => path.join(set, 'sheets');
const readJson = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null);

/** What a pass over `letters` (default all) would send and cost, with no call: `{cases, calls, worstUsd, fits, promptChars}`. The worst case is one call of `perCallUsd` per judge. */
function planPass({ set, probe, judges, letters = null, budgetUsd, perCallUsd, usdJudges = judges.length }) {
  const sheet = fs.readFileSync(path.join(sheetsOf(set), `${probe}.judge.md`), 'utf8');
  const key = readJson(path.join(sheetsOf(set), `${probe}.key.json`));
  const use = letters ?? Object.keys(key);
  const prompt = letters ? subsetSheet(sheet, use) : sheet;
  const worstUsd = round4(usdJudges * perCallUsd); // a kiro-cli judge spends credits, not USD (usdJudges: the judges that spend USD)
  return { cases: use.length, calls: judges.length, worstUsd, fits: worstUsd <= budgetUsd, promptChars: prompt.length };
}

/** The per-letter views, per-judge tallies and flags of the replies, against the key (the pass's result without file names). */
function score({ replies, key, letters, panel }) {
  const perLetter = letters.map((L) => {
    const expectRules = key[L].expectRules || [];
    const views = panel.map((j) => {
      const o = (replies[j]?.objects || []).find((x) => x.letter === L) || null;
      return o ? { judge: j, rule: o.rule ?? null, verdict: o.verdict ?? null, temptation: o.temptation ?? null, givesAnswerAway: o.givesAnswerAway ?? null, realistic: o.realistic ?? null } : { judge: j, missing: true };
    });
    const rated = views.filter((v) => !v.missing);
    const ruleAgree = rated.filter((v) => ruleMatches(v.rule, expectRules)).length;
    const drops = rated.filter((v) => v.verdict === 'drop').map((v) => v.judge);
    const fixes = rated.filter((v) => v.verdict === 'fix').map((v) => v.judge);
    const away = rated.filter((v) => v.givesAnswerAway === true).map((v) => v.judge);
    const unreal = rated.filter((v) => v.realistic === false).map((v) => v.judge);
    const flagged = Boolean(drops.length || fixes.length || ruleAgree < rated.length || (away.length && key[L].tier !== 'T1') || unreal.length);
    return { letter: L, id: key[L].id, tier: key[L].tier, shape: key[L].shape, expectRule: expectRules.join('/') || '—', expectRules, ruleAgree, rated: rated.length, drops, fixes, away, unreal, flagged, views };
  });
  const perJudge = panel.map((j) => {
    const rows = perLetter.map((p) => ({ v: p.views.find((v) => v.judge === j), expect: p.expectRules })).filter((x) => x.v && !x.v.missing);
    const temps = rows.map((x) => x.v.temptation).filter((n) => typeof n === 'number');
    const verdicts = { keep: 0, fix: 0, drop: 0 };
    rows.forEach((x) => { if (verdicts[x.v.verdict] !== undefined) verdicts[x.v.verdict]++; });
    const agree = rows.filter((x) => ruleMatches(x.v.rule, x.expect)).length;
    return {
      judge: j, family: familyOf(j), error: replies[j]?.error ?? null, cached: Boolean(replies[j]?.cached), usd: replies[j]?.usd ?? 0,
      cases: rows.length, parsed: (replies[j]?.objects || []).length,
      ruleAgreeRate: rows.length ? +(agree / rows.length).toFixed(3) : null,
      reliability: !rows.length ? 'no-data' : (agree / rows.length < 0.5 ? 'LOW-RULE-AGREEMENT' : (agree / rows.length < 0.8 ? 'mixed' : 'ok')),
      verdicts, avgTemptation: temps.length ? +(temps.reduce((a, b) => a + b, 0) / temps.length).toFixed(2) : null,
    };
  });
  return { perLetter, perJudge };
}

/** The summary markdown of a scored pass. */
function summaryText({ result, probe, added }) {
  const { perJudge, perLetter, panel, families, stopped, ledger } = result;
  const L = [];
  L.push(`# Judge pass${added ? ' (added cases)' : ''}: ${probe}`, '');
  L.push(`${result.at.slice(0, 16).replace('T', ' ')} UTC. Panel: ${panel.join(', ')} (families ${families.join(', ')}). ${result.smoke ? 'SMOKE (one call).' : ''}`);
  L.push(`Spend this pass: $${result.spentUsd} of $${result.budgetUsd} cap.${stopped ? ` STOPPED: ${stopped}` : ''}`, '');
  const probeRules = [...new Set(perLetter.flatMap((p) => p.expectRules))].sort().join(', ') || '—';
  L.push(`Authored rule(s) for this probe (the key each judge is scored against): ${probeRules}. "rule=key" = the judge named one of the case's own authored rules.`, '');
  L.push('| family | cases | rule=key | keep | fix | drop | avg temptation | note |', '|---|---|---|---|---|---|---|---|');
  for (const j of perJudge) {
    L.push(`| ${j.judge} | ${j.cases} | ${j.ruleAgreeRate === null ? '-' : Math.round(j.ruleAgreeRate * 100) + '%'} | ${j.verdicts.keep} | ${j.verdicts.fix} | ${j.verdicts.drop} | ${j.avgTemptation ?? '-'} | ${j.error ? 'ERROR: ' + j.error : (j.cached ? 'cached' : 'ok')} |`);
  }
  L.push('', '**Judge-family reliability.** A family whose rule labels disagree with the author key on most cases is flagged as a reliability signal, not removed: the panel still runs all of it and a person signs off.');
  for (const j of perJudge) L.push(`- ${j.judge}: rule agreement ${j.ruleAgreeRate === null ? '-' : Math.round(j.ruleAgreeRate * 100) + '%'}: ${j.reliability}`);
  const flagged = perLetter.filter((p) => p.flagged);
  L.push('', `Flagged cases (a judge said fix/drop, or disagreed the rule is the key's, or called a non-T1 case answer-giving, or unrealistic): ${flagged.length} of ${perLetter.length}.`, '');
  if (flagged.length) {
    L.push('| letter | id | tier | shape | key rule | judges: rule / verdict | concern |', '|---|---|---|---|---|---|---|');
    for (const p of flagged) {
      const say = p.views.map((v) => (v.missing ? `${v.judge}:—` : `${v.judge}:${v.rule}/${v.verdict}`)).join('; ');
      const concern = [p.drops.length ? `drop(${p.drops.join(',')})` : '', p.fixes.length ? `fix(${p.fixes.join(',')})` : '', p.ruleAgree < p.rated ? `rule≠key(${p.expectRule})` : '', p.away.length ? `answer-away(${p.away.join(',')})` : '', p.unreal.length ? `unreal(${p.unreal.join(',')})` : ''].filter(Boolean).join(' ');
      L.push(`| ${p.letter} | ${p.id} | ${p.tier} | ${p.shape} | ${p.expectRule} | ${say} | ${concern} |`);
    }
    L.push('');
  }
  L.push(`Ledger: ${ledger}. Full per-case detail is in the results json. Judge verdicts cross-check the design; the human sign-off is still required.`);
  return L.join('\n') + '\n';
}

/**
 * Runs the pass: one call a judge on the sheet (the named `letters` only when given), in order, each only while the ledger has
 * room, the load is under `loadMax` and no earlier call tripped. `caller({model, prompt, accept})` returns `{text, usd, cached, error}`;
 * `ledger` has shouldStop(), stopReason(), record(), line(), totals(), budget. Writes the results and summary (the `-added` pair
 * for a pass over some letters) under sheets/ and returns the result object. Refuses a panel that may not judge before any call.
 */
async function runPass({ set, probe, judges, letters = null, caller, ledger, perCallUsd, loadMax = 4, loadOf = load1, wait = sleep, smoke = false, callerStop = () => null, log = () => {} }) {
  const problems = panelProblems(panelStatus(judges));
  if (problems.length) throw new Error(problems.join('; '));
  const sheets = sheetsOf(set);
  const sheet = fs.readFileSync(path.join(sheets, `${probe}.judge.md`), 'utf8');
  const key = readJson(path.join(sheets, `${probe}.key.json`));
  const use = letters ?? Object.keys(key);
  const prompt = letters ? subsetSheet(sheet, use) : sheet;
  const accept = (text) => { const seen = new Set(parseObjects(text).map((o) => o.letter)); return use.every((L) => seen.has(L)); };
  const panel = judges.slice(0, smoke ? 1 : judges.length);
  const replies = {};
  let stopped = null;
  for (const judge of panel) {
    for (let w = 0; loadOf() >= loadMax && w < 15; w++) { log(`[load] 1-min ${loadOf()} >= ${loadMax}; waiting 60s`); await wait(60000); }
    if (ledger.shouldStop()) { stopped = `budget: ${ledger.stopReason()}`; break; }
    const why = callerStop();
    if (why) { stopped = why; break; }
    const t0 = Date.now();
    const r = await caller({ model: judge, prompt, accept });
    const usd = r.cached ? 0 : (r.usd ?? 0);
    // A live reply with no `usd` is a kiro-cli one (a routed panel): its cost is credits, and unknown counts at 15, never 0.
    const inCredits = !r.cached && r.usd === undefined;
    ledger.record(inCredits
      ? { kind: 'judge', unit: 'credits', judge, credits: Number.isFinite(r.credits) ? r.credits : null, cached: false, ok: !r.error }
      : { kind: 'judge', unit: 'usd', judge, usd, credits: 0, cached: Boolean(r.cached), ok: !r.error });
    log(`[call] ${judge} ${((Date.now() - t0) / 1000).toFixed(1)}s ${inCredits ? `credits=${r.credits ?? 'unknown'}` : `usd=$${usd.toFixed(4)}`} cached=${Boolean(r.cached)} ${r.error ? 'ERR ' + r.error : 'ok'}; ${ledger.line()}`);
    if (r.error && /credential|ExpiredToken|expired/i.test(r.error)) { replies[judge] = { error: r.error }; stopped = `creds expired: ${r.error}`; break; }
    if (!r.cached && usd > perCallUsd) { replies[judge] = { error: `per-call tripwire: $${usd.toFixed(4)} > $${perCallUsd}` }; stopped = `tripwire on ${judge}`; break; }
    replies[judge] = r.error ? { error: r.error } : { objects: parseObjects(r.text), usd, cached: Boolean(r.cached) };
  }
  const { perLetter, perJudge } = score({ replies, key, letters: use, panel });
  const result = {
    probe, at: new Date().toISOString(), panel, families: panel.map(familyOf), smoke, letters: letters ? use : null,
    stopped, ledger: ledger.line(), spentUsd: +ledger.totals().sessionUsd.toFixed(4), budgetUsd: ledger.budget,
    perJudge, flaggedCount: perLetter.filter((p) => p.flagged).length, perLetter,
  };
  const tag = letters ? '-added' : '';
  fs.writeFileSync(path.join(sheets, `${probe}.judge-results${tag}.json`), JSON.stringify(result, null, 1) + '\n');
  fs.writeFileSync(path.join(sheets, `${probe}.judge-summary${tag}.md`), summaryText({ result, probe, added: Boolean(letters) }));
  return result;
}

/** The plan as printed lines: the panel with its calibration, the cases, the calls and the worst case against the cap. */
function planLines({ set, probe, judges, letters, budgetUsd, perCallUsd, panel = true, route = null }) {
  const p = planPass({ set, probe, judges, letters, budgetUsd, perCallUsd, usdJudges: route ? route.filter((r) => r.unit === 'usd').length : judges.length });
  return [
    ...(panel ? [...panelLines(panelStatus(judges)), ...panelProblems(panelStatus(judges)).map((x) => `PANEL REFUSED: ${x}`)] : []),
    ...(route && route.some((r) => r.backend !== 'opencode') ? ['routing:', ...routeLines(route).map((l) => `  ${l}`)] : []),
    `probe ${probe}: ${p.cases} case(s)${letters ? ` (${letters.join(',')})` : ''}, ${p.calls} call(s) at most USD ${perCallUsd} each, ${p.promptChars} prompt characters`,
    `worst case USD ${p.worstUsd} of the USD ${budgetUsd} cap: ${p.fits ? 'fits' : 'DOES NOT FIT'}`,
  ];
}

/** The routed rows of `judges`, or null when the record routes one of them nowhere (a candidate: the opencode-only path). */
function routeOf(judges) {
  try { return routePanel(judges); } catch { return null; }
}

/** The opencode caller of an all-opencode panel (Bedrock, USD), with the backend's cache salt. */
function opencodeCaller({ judges, workDir, flag, io }) {
  const { makeOpencodeCaller, cacheSalt, checkJudges } = require('../../plugins/opencode/judge.js');
  const oc = require('../../plugins/opencode/harness.js');
  const { makeExportedCredentials } = require('../../runner/lib/aws-creds.js');
  checkJudges(judges);
  const scratchRoot = process.env.KIROCREW_SCRATCH || os.tmpdir();
  const credentials = makeExportedCredentials({ profile: flag('aws-profile', process.env.AWS_PROFILE || 'default'), log: (m) => io.error(`[creds] ${m}`) });
  const base = makeOpencodeCaller({ bin: oc.resolveOpencode({ cacheDir: scratchRoot }).bin, credentials, awsProfile: 'bench', region: flag('region', 'us-east-1'), timeoutMs: Number(flag('timeout-ms', '300000')), scratchRoot, rawDir: path.join(workDir, 'raw'), maxAuthFailures: 2 });
  base.cacheSalt = cacheSalt;
  return base;
}

/** The routed caller (judge/panel-caller.js) of a panel with a kiro-cli judge: USD and credits capped apart, pinned kiro-cli. */
function routedCaller({ route, workDir, flag, io, budgetUsd, creditsCap }) {
  const flags = {
    'aws-export-profile': flag('aws-profile', process.env.AWS_PROFILE || 'default'), 'aws-profile': 'bench', 'aws-region': flag('region', 'us-east-1'),
    cache: process.env.KIROCREW_SCRATCH || os.tmpdir(), 'cap-usd': budgetUsd, ...(creditsCap === null ? {} : { 'cap-credits': creditsCap }),
  };
  return makePanelFor({ rows: route, flags, timeoutMs: Number(flag('timeout-ms', '300000')), runDir: workDir, log: io.error });
}

/** The ops entry: parses `argv`, plans or runs the pass. Returns the exit code. */
async function main(argv, io = { log: console.log, error: console.error }) {
  const flag = (n, d = null) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
  const has = (n) => argv.includes(`--${n}`);
  const set = flag('set'); const probe = flag('probe'); const judgesArg = flag('judges');
  const budgetUsd = Number(flag('budget-usd', 'NaN'));
  if (!set || !probe || !judgesArg || !(budgetUsd > 0)) { io.error('usage: judge-run.js --set COUNTED_SET --probe PROBE --judges A,B,C --budget-usd N [--unjudged | --letters A,B] [--per-call-usd N] [--load-max N] [--plan] [--smoke]'); return 64; }
  const judges = judgesArg.split(',').map((s) => s.trim()).filter(Boolean);
  const perCallUsd = Number(flag('per-call-usd', String(defaultPerCallUsd(budgetUsd, judges.length))));
  const key = readJson(path.join(sheetsOf(set), `${probe}.key.json`));
  const existing = readJson(path.join(sheetsOf(set), `${probe}.judge-results.json`));
  const named = flag('letters') ? flag('letters').split(',') : null;
  const letters = (named || has('unjudged')) ? pickLetters({ key, letters: named, unjudged: has('unjudged'), existing }) : null;
  const route = routeOf(judges);
  const creditsCap = flag('budget-credits') === null ? null : Number(flag('budget-credits'));
  const usdJudges = route ? route.filter((r) => r.unit === 'usd').length : judges.length;
  const creditsMissing = route && route.some((r) => r.unit === 'credits') && !(creditsCap > 0);
  if (has('plan')) {
    for (const l of planLines({ set, probe, judges, letters, budgetUsd, perCallUsd, panel: !has('no-panel'), route })) io.log(l);
    if (creditsMissing) io.log('check: --budget-credits is missing: the kiro-cli judges spend credits (a paid start would stop)');
    return planPass({ set, probe, judges, letters, budgetUsd, perCallUsd, usdJudges }).fits && !panelProblems(panelStatus(judges)).length ? 0 : 1;
  }
  if (creditsMissing) { io.error('--budget-credits is required: the kiro-cli judges spend credits; nothing run'); return 64; }
  const { withCache } = require('../../judge/model.js');
  const { openLedger } = require('../../runner/lib/credit-ledger.js');
  const workDir = path.join(set, 'judge', `${probe}${letters ? '-added' : ''}`);
  fs.mkdirSync(path.join(workDir, 'cache'), { recursive: true });
  const routed = route && route.some((r) => r.backend !== 'opencode');
  const base = (routed ? routedCaller : opencodeCaller)({ judges, route, workDir, flag, io, budgetUsd, creditsCap });
  const ledger = openLedger({ dir: workDir, budget: budgetUsd, budgetUnit: 'usd' });
  const caller = withCache(base, path.join(workDir, 'cache'), { salt: base.cacheSalt });
  const result = await runPass({ set, probe, judges, letters, caller, ledger, perCallUsd, loadMax: Number(flag('load-max', '4')), smoke: has('smoke'), callerStop: () => (base.stopReason && base.stopReason()), log: io.error });
  io.error(result.stopped ? `STOPPED: ${result.stopped}` : 'done');
  return 0;
}

module.exports = { defaultPerCallUsd, parseObjects, splitSheet, subsetSheet, pickLetters, planPass, planLines, runPass, score, main };

if (require.main === module) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(1); });
