// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench.js cap keep-prune`: runs the keep-or-prune check of one skill at the quick depth, the deep depth or both,
// with the convention control and the dose ladder in the same run, and writes one record with both blocks side by side.
// Every block is the conditional effect after load; the whole-skill call stays NO DATA until a separate selection
// result is given (--selection FILE). Only skills are checked: an agent, SOP, context or steering name is refused.
// Two providers: the stub (a stub- run id, spends nothing) and the paid kiro provider (kppaid.js: quick depth only, a
// credit cap checked before every call, a signed-off frozen baseline, and a free --dry-run). A baseline read from any
// folder other than bench/baselines (--baselines DIR) is a draft: its record can never open the whole-skill call.

const fs = require('node:fs');
const path = require('node:path');
const { BENCH_DIR } = require('../runner/lib/tasks.js');
const { textFlag: val, repoRootOf } = require('../runner/lib/flag-values.js');
const { loadBaseline, loadConvention, loadDoseLadder, BASELINES_DIR } = require('./frozen.js');
const { checkDepth, judgmentStore, DEFAULT_REPLICATES, CLAIM } = require('./keepprune.js');
const { blockFromCheck, buildRecord, writeRecord, renderRecord, selectionProblems } = require('./kprecord.js');
const { createStubProvider, assertStubRun, STUB_SUBJECT_MODEL, STUB_JUDGES } = require('./stubprovider.js');
const { subjectSource, assertSkillSubject } = require('./subjectunit.js');
const { readJsonFile } = require('./checkedjson.js');
const { createKiroProvider } = require('./kiroprovider.js');
const { ledgerSpent } = require('./paidcall.js');
const { assertPaidRun, lostJudgmentsWhy, commitOf, PILOT_SUBJECT, PILOT_JUDGES, PILOT_WRITER } = require('./unitstage.js');
const { SKILL_FRAME, draftWhy, isDraftDir, paidSkillStops, printSkillPlan } = require('./kppaid.js');
const { SIGNOFFS_FILE } = require('./baselinefreeze.js');
const { bankLabel } = require('./keptbank.js');
const { stageSkill } = require('./outsideskill.js');

const DEPTH_CHOICES = Object.freeze({ quick: ['quick'], deep: ['deep'], both: ['quick', 'deep'] });
const PROVIDERS = Object.freeze(['stub', 'kiro']);

/**
 * The record's unit, baseline and identity blocks from a loaded baseline.
 * @param {object} baseline loadBaseline's result
 * @param {string} repo the repository root, for the Git source
 */
function provenanceOf(baseline, repo) {
  const unit = { manifestSha256: baseline.unit.sha256, paths: baseline.unit.paths, unresolved: baseline.unit.unresolved, source: subjectSource({ repo, name: baseline.skill.name, paths: baseline.unit.paths }) };
  // D-370: cap reads the full signed bank (frozen.js loadBaseline, every task of every tasks-<batch>.json), so the record says `full N`.
  const total = baseline.batches.reduce((n, b) => n + b.tasks.length, 0);
  const base = { manifestSha256: baseline.manifestSha256, legacy: baseline.recorded.legacy, unitSha256: baseline.recorded.unitSha256, source: baseline.recorded.source, staleWhy: baseline.staleWhy, bank: bankLabel(total, total) };
  const id = baseline.identity;
  const identity = id ? { name: baseline.name, replacedBy: id.replaced_by, how: id.how, approvedBy: id.migration.approved_by, why: baseline.identityWhy } : null;
  return { unit, baseline: base, identity };
}

/**
 * Runs the check and writes `<outDir>/<runId>/records/<name>.json` (and .md).
 * @param {object} o
 * @param {string} o.name the skill (or the old name of a renamed or folded one); it needs a baseline in baselinesDir
 * @param {string} o.repo the repository whose skills/ folder holds the skill under test
 * @param {object|null} [o.outsideSkill] the pin of a skill staged from outside the repo (outsideskill.js); the record carries it
 * @param {string} o.runId stub or stub-<name> on the stub; any other id on the paid provider. Judgments (and paid
 *   replies) are stored under the run folder and reused, so a rerun of the same id resumes
 * @param {string} o.outDir where run folders go
 * @param {string} [o.depth] quick, deep or both (the paid provider: quick only)
 * @param {string} [o.provider] 'stub' (default) or 'kiro' (paid)
 * @param {object} [o.paid] the paid provider's spend options { cap, ledger, workDir, bin, authDb } (paidcall.js)
 * @param {string} [o.subjectModel] the agent's model id; its family decides the judge seats (SR-24)
 * @param {string[]} [o.judges] judge model ids; three distinct families other than the agent's are needed
 * @param {number} [o.replicates] runs per arm and task in the deep check
 * @param {boolean} [o.rejudge] make stale judgments again instead of refusing them
 * @param {object|null} [o.selection] a separate selection result, or null (the whole-skill call is then NO DATA)
 * @param {string} [o.baselinesDir] the baselines folder
 * @param {boolean} [o.draft] the baselines folder is a draft: the whole-skill call stays NO DATA, and a paid run refuses
 * @param {string} [o.signoffsFile] the owner's sign-offs (baselinefreeze.js), which a paid run checks
 * @param {boolean} [o.controlsOnly] run the convention control and the dose ladder only; the skill's own calls are left for a
 *   later run of the same run id, which reuses the saved control replies and pays only the skill
 * @returns {{ record, file, markdown }}
 */
function runKeepPrune({ name, repo, runId, outDir, outsideSkill = null, depth = 'both', provider = 'stub', paid = null, subjectModel = STUB_SUBJECT_MODEL, judges = STUB_JUDGES, replicates = DEFAULT_REPLICATES, rejudge = false, selection = null, baselinesDir = BASELINES_DIR, draft = false, signoffsFile = SIGNOFFS_FILE, controlsOnly = false, createdAt }) {
  if (!PROVIDERS.includes(provider)) throw new Error(`provider ${JSON.stringify(provider)} is not available: skills have the stub provider and the paid kiro provider`);
  if (!DEPTH_CHOICES[depth]) throw new Error(`--depth takes quick, deep or both (got ${JSON.stringify(depth)})`);
  const isPaid = provider === 'kiro';
  if (isPaid) assertPaidRun({ runId, paid, depths: DEPTH_CHOICES[depth], subjectModel, judges }); else assertStubRun(runId);
  if (selection) { const p = selectionProblems(selection); if (p.length) throw new Error(`--selection: ${p.join('; ')}`); }
  const skillsDir = path.join(repo, 'skills');
  // A renamed or folded name has no folder of its own; its identity entry is checked by the baseline loader.
  if (!fs.existsSync(path.join(baselinesDir, name)) || fs.existsSync(path.join(skillsDir, name))) assertSkillSubject({ repo, name });
  const baseline = loadBaseline({ name, skillsDir, dir: baselinesDir });
  if (isPaid) {
    // A paid run that could only read NO DATA, or that reads tasks nobody signed off, stops before its first call.
    const stops = paidSkillStops({ name, baseline, baselinesDir, draft, signoffsFile });
    if (stops.length) throw new Error(`no paid call made: ${name} cannot be read (${stops.join('; ')})`);
  }
  const ladder = loadDoseLadder();
  const runDir = path.join(outDir, runId);
  const model = isPaid ? createKiroProvider({ paid, callsDir: path.join(runDir, 'calls'), writerModel: PILOT_WRITER, frame: SKILL_FRAME }) : createStubProvider({ ladder });
  const store = judgmentStore(path.join(runDir, 'judgments'));
  const prov = provenanceOf(baseline, repo);
  const subjectNoData = [baseline.staleWhy, baseline.identityWhy];
  // A paid block names the bench commit that spent the credits; a stub block names the tree's commit.
  const commit = isPaid ? commitOf(BENCH_DIR) : prov.unit.source.commit;
  const blocks = { quick: null, deep: null };
  for (const d of DEPTH_CHOICES[depth]) {
    const before = isPaid ? ledgerSpent(paid.ledger) : 0;
    const check = checkDepth({ depth: d, subject: baseline, convention: loadConvention(), ladder, provider: model, subjectModel, judges, bWaiting: baseline.bWaiting, subjectNoData, store, replicates, rejudge, stopOnControlFail: isPaid, controlsOnly });
    blocks[d] = blockFromCheck(check, { commit, runId, provider: model.name, replicates: d === 'deep' ? replicates : null, bWaiting: baseline.bWaiting });
    if (isPaid) {
      // Credits as the ledger counts them (each call settled at its real credits, held at its reserve until then); kiro-cli bills no USD.
      blocks[d].cost = { usd: null, credits: ledgerSpent(paid.ledger) - before };
      const lost = lostJudgmentsWhy(blocks[d], model.stats);
      if (lost) blocks[d].noData = [lost, ...blocks[d].noData];
    }
  }
  const record = { ...buildRecord({ skill: { name, sha256: baseline.skill.sha256 }, ...prov, selection, draftWhy: draft ? draftWhy(baselinesDir) : null, quick: blocks.quick, deep: blocks.deep, createdAt }), ...(outsideSkill ? { outsideSkill } : {}) };
  const file = writeRecord(path.join(runDir, 'records', `${name}.json`), record);
  const markdown = renderRecord(record);
  fs.writeFileSync(file.replace(/\.json$/, '.md'), markdown);
  return { record, file, markdown };
}

/** The paid provider's spend options from the flags, or null on the stub. */
function paidOf(opts, provider) {
  if (provider !== 'kiro') return null;
  return {
    cap: Number(val(opts.cap)), ledger: val(opts.ledger) && path.resolve(val(opts.ledger)), workDir: val(opts.work) && path.resolve(val(opts.work)),
    ...(val(opts['kiro-bin']) ? { bin: val(opts['kiro-bin']) } : {}), ...(val(opts['kiro-sha']) ? { sha: val(opts['kiro-sha']) } : {}), ...(val(opts['auth-db']) ? { authDb: path.resolve(val(opts['auth-db'])) } : {}),
  };
}

/** `--skill-from` (a path, or `<git url>@<commit>`): the staged outside skill { repo, name, pin }, or null without the flag. */
function stageOutside(opts) {
  const from = val(opts['skill-from']);
  if (!from) return null;
  const stageDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bench-skill-'));
  process.on('exit', () => fs.rmSync(stageDir, { recursive: true, force: true }));
  return stageSkill({ from, stageDir });
}

/** The command: parses flags, runs runKeepPrune (or the free --dry-run plan) and prints the record table (or --json). */
function cmdKeepPrune(opts) {
  const name = val(opts.skill);
  if (!name && !val(opts['skill-from'])) throw new Error('--skill NAME is required (a skill with a baseline under bench/baselines, or --baselines DIR), or --skill-from PATH|URL@COMMIT');
  const runId = val(opts.run);
  if (!runId) throw new Error('--run ID is required (stub-<name> on the stub)');
  const reps = val(opts.replicates);
  const replicates = reps === undefined ? DEFAULT_REPLICATES : Number(reps);
  if (!Number.isInteger(replicates) || replicates < 1) throw new Error('--replicates takes a whole number of 1 or more');
  const provider = val(opts.provider) ?? 'stub';
  const isPaid = provider === 'kiro';
  const baselinesDir = val(opts.baselines) ? path.resolve(val(opts.baselines)) : BASELINES_DIR;
  const judges = val(opts.judges) ? val(opts.judges).split(',').map((s) => s.trim()).filter(Boolean) : (isPaid ? [...PILOT_JUDGES] : STUB_JUDGES);
  const selectionFile = val(opts.selection);
  const outside = stageOutside(opts);
  const args = {
    name: outside?.name ?? name, runId, repo: outside?.repo ?? repoRootOf(opts), outsideSkill: outside?.pin ?? null, provider, paid: paidOf(opts, provider), baselinesDir, draft: isDraftDir(baselinesDir),
    signoffsFile: val(opts.signoffs) ? path.resolve(val(opts.signoffs)) : SIGNOFFS_FILE,
    outDir: path.resolve(val(opts.out) ?? path.join(BENCH_DIR, 'out', 'keep-prune')), depth: val(opts.depth) ?? (isPaid ? 'quick' : 'both'),
    subjectModel: val(opts['subject-model']) ?? (isPaid ? PILOT_SUBJECT : STUB_SUBJECT_MODEL), judges,
    controlsOnly: Boolean(opts['controls-only']),
    replicates, rejudge: Boolean(opts.rejudge), selection: selectionFile ? readJsonFile(path.resolve(selectionFile)) : null,
  };
  if (opts['dry-run']) {
    if (!isPaid) throw new Error('--dry-run plans a paid run: pass --provider kiro');
    if (args.outsideSkill) console.log(`outside skill ${args.name}: pinned to ${args.outsideSkill.commit ?? 'its files'}, unit ${args.outsideSkill.unitSha256}`);
    printSkillPlan(args);
    return;
  }
  const r = runKeepPrune(args);
  if (opts.json) { console.log(JSON.stringify(r.record, null, 2)); return; }
  console.log(`${r.markdown}\nwrote ${r.file} and its .md (${CLAIM}${isPaid ? `; paid run ${runId}` : '; stub data: never a measurement'}${args.draft ? '; draft baseline' : ''})`);
}

module.exports = { STUB_SUBJECT_MODEL, STUB_JUDGES, provenanceOf, runKeepPrune, cmdKeepPrune };
