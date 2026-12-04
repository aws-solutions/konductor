#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The free half of workspace/run-judge-panel-test.sh (Fable's step 4, 2026-12-01): which runs the 24 sheet items are, how
// large each stored judge prompt is, and the table of candidate judges against the owner's and Fable's ratings. It calls
// no model and writes nothing. Item lines name run folders, which carry the arm: the script reads them, never prints them.
//   node panel-test.js items KEY                     "ITEM RUN" per sheet item, in item order
//   node panel-test.js seed STORED_RUN COPY_RUN J1,J2  copies J1,J2's stored replies into COPY_RUN's judge cache under the kiro key
//   node panel-test.js listed KIRO_BIN MODEL [AUTH_DB]  ok, NOT listed, or not checked: does the kiro-cli list MODEL (chat --list-models)
//   node panel-test.js size RUN_DIR                  the largest judge prompt stored in RUN_DIR/judge/cache, in KB (0 if none)
//   node panel-test.js table SHEET_DIR KEY RUNS J1,J2 [STORED]
//                                                    per judge: pass rate, agreement and kappa against the owner's sheet
//                                                    (SHEET_DIR/sheet.json) and Fable's (sheet-fable.json); J1,J2 read from
//                                                    RUNS (the panel test's copy), the stored panel from STORED (a re-scored
//                                                    copy of the runs) or, without it, where score.js reads it
//                                                    --pack-rev REV reads J1,J2 on pack REV (a rescore under new wording)
//                                                    and adds the bar line (kappa vs Fable 0.4, a Claude-family rater)

const fs = require('node:fs');
const path = require('node:path');
const { scoreSheet, recordsFile } = require('./score.js');
const { familyOf } = require('../../judge/family.js');

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** The sheet items of `key` as [{ itemId, run }], sorted by item id. */
const items = (key) => Object.entries(key.items).map(([itemId, k]) => ({ itemId, run: k.run })).sort((a, b) => a.itemId.localeCompare(b.itemId, 'en', { numeric: true }));

/** The largest prompt in RUN_DIR/judge/cache/*.json, in KB rounded up; 0 when there is none. */
function storedPromptKb(runDir) {
  const dir = path.join(runDir, 'judge', 'cache');
  if (!fs.existsSync(dir)) return 0;
  let max = 0;
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    try { max = Math.max(max, Buffer.byteLength(readJson(path.join(dir, f)).prompt || '')); } catch { /* not a cache entry */ }
  }
  return Math.ceil(max / 1024);
}

/**
 * Records per item for `judges` on the sheet's pack: from `runsRoot` when given, else where score.js reads the stored panel.
 * Records with a judge error are left out, as in score.js. `requireJudged` (default: when `runsRoot` is given) leaves out
 * items without a `.judged` mark; the stored root has none, so `tableRows` turns it off there.
 */
function recordsOf(sheet, key, judges, runsRoot, requireJudged = Boolean(runsRoot), pack = sheet.pack) {
  const out = {};
  for (const [itemId, k] of Object.entries(key.items)) {
    const f = recordsFile(key, k, sheet.pack, runsRoot);
    // In a panel test's own copy (requireJudged), only an item that finished (its .judged mark) counts: one cut by a budget stop is left out.
    const finished = !requireJudged || fs.existsSync(path.join(runsRoot, `${k.run}.judged`));
    const recs = finished && fs.existsSync(f) ? readJson(f).records : [];
    out[itemId] = recs.filter((r) => judges.includes(r.judge) && r.packRevision === pack && !r.judgeError);
  }
  return out;
}

/**
 * Table rows, candidates first, then the stored panel: { judge, family, role, owner: { n, agreement, kappa, passRate },
 * fable: {...} }. A judge with no paired rating has null figures. `candidatePack` reads the candidates on another pack
 * revision (a rescore under new wording); the stored panel stays on the sheet's pack, so the table shows both.
 */
function tableRows({ sheet, fable, key, runsRoot, candidates, stored, storedRoot = null, candidatePack = sheet.pack, exclude = [] }) {
  const rows = [];
  for (const [role, judges, root, requireJudged, pack] of [['candidate', candidates, runsRoot, true, candidatePack], ['stored panel', stored, storedRoot, false, sheet.pack]]) {
    const recs = recordsOf(sheet, key, judges, root, requireJudged, pack);
    for (const itemId of exclude) recs[itemId] = [];   // `exclude`: items left out of every number (an unblinded item)
    const vsOwner = scoreSheet({ sheet, records: recs }).judges;
    const vsFable = scoreSheet({ sheet: fable, records: recs }).judges;
    for (const j of judges) rows.push({ judge: j, family: familyOf(j), role, owner: vsOwner[j] ?? null, fable: vsFable[j] ?? null });
  }
  return rows;
}

/**
 * The items whose other judges in the candidates' run copy (the stored third judges the panel test seated beside them) are not
 * the usual set, the one most items have: [{ itemId, panel: [judges] }], in item order. Only items with a `.judged` mark count.
 */
function oddPanels({ key, runsRoot, candidates }) {
  const sets = [];
  for (const it of items(key)) {
    const f = path.join(runsRoot, it.run, 'judgments-quality.json');
    if (!fs.existsSync(path.join(runsRoot, `${it.run}.judged`)) || !fs.existsSync(f)) continue;
    const others = [...new Set(readJson(f).records.map((r) => r.judge).filter((j) => !candidates.includes(j)))].sort();
    sets.push({ itemId: it.itemId, panel: others });
  }
  const count = new Map();
  for (const s of sets) count.set(s.panel.join(','), (count.get(s.panel.join(',')) ?? 0) + 1);
  const usual = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  return sets.filter((s) => s.panel.join(',') !== usual);
}

const pct = (v) => (v === null || v === undefined ? 'n/a' : `${Math.round(v * 100)}%`);
const k2 = (v) => (v === null || v === undefined ? 'n/a' : v.toFixed(2));

/** The printed table (markdown). */
function formatTable(rows) {
  const out = ['| judge | family | role | ratings vs owner | pass rate | agreement vs owner | kappa vs owner | agreement vs Fable | kappa vs Fable |', '|---|---|---|---|---|---|---|---|---|'];
  for (const r of rows) {
    out.push(`| ${r.judge} | ${r.family} | ${r.role} | ${r.owner?.n ?? 0} | ${pct(r.owner?.passRate)} | ${pct(r.owner?.agreement)} | ${k2(r.owner?.kappa)} | ${pct(r.fable?.agreement)} | ${k2(r.fable?.kappa)} |`);
  }
  return out.join('\n');
}

const STORED_PANEL = ['gpt-5.6-luna', 'deepseek-3.2', 'qwen3-coder-next'];
const KAPPA_BAR = 0.4;

/** The calibration line under the table: each row's kappa against Fable beside the 0.4 bar, with the Claude-rater caveat. */
function barLine(rows) {
  const one = (r) => `${r.judge} ${r.role} ${k2(r.fable?.kappa)} ${typeof r.fable?.kappa === 'number' && r.fable.kappa >= KAPPA_BAR ? 'keep' : 'below'}`;
  return `bar (kappa vs Fable ${KAPPA_BAR} or more; Fable is a Claude-family rater, so this is agreement with a Claude reader): ${rows.map(one).join('; ')}`;
}

/**
 * Whether the kiro-cli at `kiroBin` lists `model` (`chat --list-models`, free: no model is called), for the plan. `authDb` is the
 * kiro-cli login the listing needs, `list(kiroBin, authDb)` returns the listing's JSON (the bench's listModels under a scratch HOME
 * by default). Returns 'ok', 'NOT listed (a start would stop)', or 'not checked (why)' when there is no login or the listing fails.
 */
function listedLine(kiroBin, model, authDb, list = defaultList) {
  if (!fs.existsSync(authDb)) return 'not checked (no kiro-cli auth database)';
  try {
    const ids = JSON.parse(list(kiroBin, authDb)).models.map((m) => m.model_id);
    return ids.includes(model) ? 'ok' : 'NOT listed (a start would stop)';
  } catch (e) { return `not checked (${String(e.message).split('\n')[0].slice(0, 80)})`; }
}

function defaultList(kiroBin, authDb) {
  const os = require('node:os');
  const scratch = fs.mkdtempSync(path.join(process.env.KIROCREW_SCRATCH || os.tmpdir(), 'panel-listed-'));
  try { return require('../../plugins/kiro-cli/harness.js').listModels(kiroBin, authDb, scratch, [], 'v2', { waitsMs: [] }); } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

/**
 * Copies the stored replies of `judges` from the run `srcRun` (read only) into the judge cache of the run copy `dstRun`, under the
 * key the kiro backend reads (judge/model.js cacheFileOf with no salt: the judge model id, the exact prompt and the view's cache
 * parts). The judge command on the kiro backend then serves those judges from the cache, at 0 credits, and never calls them; a
 * prompt that differs in one byte, another view, or another judge id is a miss, which the plan sees. Each copy records where it
 * came from (`reusedFrom`: the stored backend, Bedrock model and file). An entry already in the copy is never overwritten.
 * Returns { seeded, skipped }.
 */
function seedStored(srcRun, dstRun, judges) {
  const { cacheFileOf } = require('../../judge/model.js');
  const srcDir = path.join(srcRun, 'judge', 'cache');
  const dstDir = path.join(dstRun, 'judge', 'cache');
  let seeded = 0; let skipped = 0;
  const files = fs.existsSync(srcDir) ? fs.readdirSync(srcDir).filter((f) => f.endsWith('.json') && !f.endsWith('.rejected.json')) : [];
  for (const f of files) {
    let e;
    try { e = JSON.parse(fs.readFileSync(path.join(srcDir, f), 'utf8')); } catch { continue; }
    if (!judges.includes(e.model) || typeof e.prompt !== 'string' || typeof e.response !== 'string') continue;
    const parts = Array.isArray(e.cacheParts) && e.cacheParts.length ? e.cacheParts : null;
    const { sha, file } = cacheFileOf(dstDir, { model: e.model, prompt: e.prompt, parts });
    if (fs.existsSync(file)) { skipped++; continue; }
    fs.mkdirSync(dstDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      model: e.model, promptSha: sha, prompt: e.prompt, ...(parts ? { cacheParts: parts } : {}), response: e.response, credits: 0, latencyMs: e.latencyMs,
      ...(e.viewRecord ? { viewRecord: e.viewRecord } : {}), reusedFrom: { backend: e.backend ?? null, bedrockModelId: e.bedrockModelId ?? null, file: path.join(srcDir, f) },
    }));
    seeded++;
  }
  return { seeded, skipped };
}

function main(argv) {
  // flag NAME: the value after --NAME, taken out of argv, or null
  const flag = (name) => { const at = argv.indexOf(`--${name}`); if (at < 0) return null; const v = argv[at + 1]; argv = [...argv.slice(0, at), ...argv.slice(at + 2)]; return v; };
  const packRev = flag('pack-rev');
  const exclude = (flag('exclude') ?? '').split(',').filter(Boolean);
  const note = flag('note');
  const [cmd, a, b, c, d, e] = argv;
  if (cmd === 'items' && a) { for (const it of items(readJson(a))) console.log(`${it.itemId} ${it.run}`); return 0; }
  if (cmd === 'size' && a) { console.log(storedPromptKb(a)); return 0; }
  if (cmd === 'seed' && a && b && c) { const r = seedStored(a, b, c.split(',')); console.log(`${r.seeded} seeded, ${r.skipped} there already`); return 0; }
  if (cmd === 'listed' && a && b) { console.log(listedLine(a, b, c || require('../../runner/lib/sandbox.js').defaultAuthDb())); return 0; }
  if (cmd === 'table' && a && b && c && d) {
    const sheet = readJson(path.join(a, 'sheet.json'));
    const fable = readJson(path.join(a, 'sheet-fable.json'));
    const key = readJson(b);
    const args = { sheet, fable, key, runsRoot: c, candidates: d.split(','), stored: STORED_PANEL, storedRoot: e ?? null, candidatePack: packRev ?? sheet.pack };
    const rows = tableRows({ ...args, exclude });
    console.log(`pack ${sheet.pack}${packRev ? `; candidates judged on pack ${packRev}` : ''}; candidates read from ${c}; the stored panel from ${e ?? 'the pack rejudge'}${exclude.length ? `; left out of the numbers: ${exclude.join(', ')}` : ''}`);
    console.log(formatTable(rows));
    if (exclude.length) {
      const fig = (r) => `${r.judge}: ${r.owner?.n ?? 0} ratings vs owner, agreement ${pct(r.owner?.agreement)}, kappa vs owner ${k2(r.owner?.kappa)}; agreement vs Fable ${pct(r.fable?.agreement)}, kappa vs Fable ${k2(r.fable?.kappa)}`;
      console.log(`\nwith ${exclude.join(', ')} (flagged): ${tableRows(args).filter((r) => r.role === 'candidate').map(fig).join('; ')}`);
    }
    const odd = oddPanels({ key, runsRoot: c, candidates: args.candidates });
    if (odd.length) console.log(`\npanels other than the usual: ${odd.map((o) => `${o.itemId}: panel: ${o.panel.map((j) => familyOf(j) ?? j).join(', ')}`).join('; ')}`);
    if (packRev || exclude.length || note) console.log(`\n${barLine(rows)}`);
    if (note) console.log(`\nresult note: ${note}`);
    return 0;
  }
  console.error('usage: panel-test.js items KEY | size RUN_DIR | table SHEET_DIR KEY RUNS J1,J2 [STORED] [--pack-rev REV]');
  return 64;
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(`panel test: ${e.message}`); process.exitCode = 1; }
}

module.exports = { items, storedPromptKb, recordsOf, tableRows, oddPanels, formatTable, barLine, listedLine, seedStored, STORED_PANEL };
