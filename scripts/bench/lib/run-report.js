// SPDX-License-Identifier: Apache-2.0
/**
 * The driver's `report` command: reads the stored answers and judgments of a run, applies the label rules and
 * writes `bench/out/<run-id>/report.json`, `report.md` and `report.html` (layout.reportJson, layout.reportMd,
 * layout.reportHtml). Offline: it makes no model, AWS or network call and spends nothing. It writes those three files
 * and nothing else. The page is made from the same report as the markdown (report-html.js), with a pair of answers per
 * skill and the run's settings read here (report-extras.js).
 *
 * For each selected skill:
 *   1. `plan` says whether the skill can be run. A skill it does not plan (no baseline, no agent, an
 *      invalid baseline) is NO DATA with that status. A batch whose reading B waits for a refreshed baseline (rules or
 *      tasks stale) is still read by A: the skill is labeled from A alone, and is NO DATA only when A contains 0
 *      (the reason names the batch).
 *   2. The judge jobs of both scales are the ones the judge job itself lists (judge-job.js planJudging), so a
 *      judgment counts here exactly when the judge job counts it as current.
 *   3. Readings (readings-report.js readSkill), the guard result (guard-report.js), the label (labels.js) and the
 *      report figures (report.js skillDetails).
 * `convention-control` is a control, not a measured skill: it is read the same way and goes to the controls check,
 * never to the label table. The dose ladder (--skills dose-ladder, controls.js) has no plan row: its items are read by
 * A from the judgments of the ladder's authored answers and go to the controls check too. A control the run holds data
 * of is read even when `--skills` leaves it out (convention-control and the ladder alike), with a warning.
 *
 * The run's spend comes from `ledgerFile` (the shared ledger, or a stub run's own one). The three files are redacted
 * and written through temporary files: each is written to a temporary file first, and the three renames follow. A write
 * that fails before the renames leaves the previous files. A failure or a kill between the renames can leave a new
 * `report.json` beside an old `report.md` or `report.html`; running `report` again replaces all three. A write that
 * fails is an I/O error the driver reports as "cannot write" (exit 74), naming the file the report was meant for.
 *
 * report.json and report.md are the report; report.html is a page made from them with two extra reads (a pair of
 * answers per skill, the settings). The page is built last and alone: if building it throws, the two primary files are
 * still written, a `report.html` of an earlier `report` is deleted, `report_html` is null and `report_html_error` says
 * why (the driver exits 0 and prints a warning).
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { loadBaseline } = require('./baseline');
const { collectBatches, buildGuardReport } = require('./guard-report');
const { selectedLadder, splitSelection } = require('./controls');
const {
  FIXTURE_KIND,
  LadderError,
  itemName,
  itemNames,
  loadLadder,
} = require('./dose-ladder');
const { createJudgeInput } = require('./judge-input');
const { RUNNABLE_STATUSES, planJudging } = require('./judge-job');
const { labelSkill } = require('./labels');
const { readLedger } = require('./ledger');
const { buildPlan } = require('./plan');
const { JsonFileError } = require('./read-file');
const {
  CONVENTION_CONTROL,
  buildReadingsReport,
  ladderDoses,
  readSkill,
} = require('./readings-report');
const { INPUT_CEILING, redact } = require('./redact');
const { answerExcerpt, runMetadata } = require('./report-extras');
const { renderReportHtml } = require('./report-html');
const {
  buildReport,
  renderReportMarkdown,
  skillDetails,
  spendOf,
  trimHistory,
} = require('./report');

/** What the stdout line gives for a label of a run that is not trusted: the cell text of report.md. */
const WITHHELD_LABEL = 'withheld (controls: FAIL)';
// The folder name of a ladder item, `fixture-d0`, `fixture-d1`, ... (dose-ladder.js itemName).
const LADDER_ITEM_SHAPE = new RegExp(`^${FIXTURE_KIND}-d\\d+$`);

/** Errors that are bugs in the benchmark, never a problem with one skill's files: they are thrown on. */
const isBug = (error) =>
  error instanceof TypeError ||
  error instanceof ReferenceError ||
  error instanceof SyntaxError ||
  error instanceof RangeError;
const messageOf = (error) =>
  String((error && error.message) || error).split('\n')[0];

/**
 * A report text the redactor cannot scan (a free text of more than INPUT_CEILING characters). It comes from the data
 * the report reads, not from a bug, so the driver answers it as a usage error (exit 64) and names the field.
 */
class ReportError extends Error {}

/** True for an error `fs` raised: Node sets a string `code` and `syscall` on these. */
const isSystemError = (error) =>
  error instanceof Error &&
  typeof error.code === 'string' &&
  typeof error.syscall === 'string';

/**
 * Writes the files `[{ file, text }]` as a pair (mode 0600, folders 0700). Every text goes to a temporary file in its
 * folder first; only when all are written is each renamed into place, so a full disk or a folder that cannot be
 * written leaves the files that were there before untouched, and no temporary file stays. A target that is a folder
 * is refused before any rename. A system error carries `writing` and the path of the file it was meant for, so the
 * driver says "cannot write" and not "cannot read", and names the report and not its temporary file.
 */
function writeFiles(files) {
  const temporaries = [];
  let target = null;
  try {
    for (const { file, text } of files) {
      target = file;
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
      temporaries.push(temporary);
      fs.writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' });
    }
    for (const { file } of files) {
      target = file;
      if (fs.existsSync(file) && fs.statSync(file).isDirectory())
        throw Object.assign(
          new Error(`EISDIR: illegal operation on a directory, rename ${file}`),
          { code: 'EISDIR', syscall: 'rename' },
        );
    }
    files.forEach(({ file }, index) => {
      target = file;
      fs.renameSync(temporaries[index], file);
    });
  } catch (error) {
    for (const temporary of temporaries) fs.rmSync(temporary, { force: true });
    if (isSystemError(error)) {
      error.writing = true;
      error.path = target;
    }
    throw error;
  }
}

/**
 * Deletes the page at `file` when the run folder holds one, so a page from an earlier `report` cannot sit beside the
 * new `report.json` and `report.md` with the old labels. A folder at that path is not a page and stays. A system error
 * is a write error of that file, as in writeFiles.
 */
function removeStalePage(file) {
  const stale = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stale || stale.isDirectory()) return;
  try {
    fs.rmSync(file);
  } catch (error) {
    if (isSystemError(error)) {
      error.writing = true;
      error.path = file;
    }
    throw error;
  }
}

/** The entries of `folder` (recursively, as Dirent objects), or [] when it is missing. */
function entriesUnder(folder, recursive) {
  try {
    return fs.readdirSync(folder, { recursive, withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [];
    throw error;
  }
}

/**
 * True when the run folder holds a stored answer, checklist or judgment of `skill`, whether or not `--skills` names
 * it. The folders are those of layout.answerFile, checklistFile and judgmentFile: one folder per skill under the
 * run folder, and under each judgment scale.
 */
function runHoldsData(layout, skill) {
  const scales = entriesUnder(path.join(layout.runDir, 'judgments'), false).map(
    (entry) => entry.name,
  );
  return [
    path.join(layout.runDir, 'answers', skill),
    path.join(layout.runDir, 'checklists', skill),
    ...scales.map((scale) =>
      path.join(layout.runDir, 'judgments', scale, skill),
    ),
  ].some((folder) =>
    entriesUnder(folder, true).some((entry) => entry.isFile()),
  );
}

/**
 * What the report reads of one skill: { summary, label, details, trims, outcomeJobs }. `row` is the skill's plan row.
 * `outcomeJobs` are the reading A judge jobs the summary was read from ([] when the skill was not read), for a command
 * that needs the stored judgments themselves (trim.js) and for the answer excerpts of the HTML page (collectReport).
 */
function readOneSkill({
  layout,
  config,
  row,
  judgeInput,
  armsTmpRoot,
  warnings,
}) {
  const skill = row.skill;
  const batches = layout.batches(skill);
  const fail = (error) => {
    const summary = { skill, error };
    return {
      summary,
      label: labelSkill({ summary, batches }),
      details: skillDetails({ summary }),
      outcomeJobs: [],
    };
  };
  if (!RUNNABLE_STATUSES.has(row.status))
    return fail(`plan does not run it: ${row.status}`);
  if (row.status !== 'ready') warnings.push(`${skill}: ${row.status}`);
  let planned;
  try {
    const listFor = (scale) =>
      planJudging({
        layout,
        config,
        skills: [skill],
        scale,
        judgeInput,
        ...(armsTmpRoot ? { armsTmpRoot } : {}),
      });
    planned = { items: listFor('items'), outcome: listFor('outcome') };
  } catch (error) {
    if (isBug(error)) throw error;
    return fail(`its judge jobs could not be listed: ${messageOf(error)}`);
  }
  for (const list of Object.values(planned)) warnings.push(...list.warnings);
  const jobs = {
    itemsJobs: planned.items.jobs,
    outcomeJobs: planned.outcome.jobs,
  };
  const summary = readSkill({
    skill,
    ...jobs,
    excluded: planned.outcome.excluded,
  });
  const guard = buildGuardReport(collectBatches(jobs.itemsJobs));
  const bWaiting = row.batches
    .filter((entry) => entry.read_b === false)
    .map((entry) => entry.batch);
  return {
    summary,
    label: labelSkill({
      summary,
      batches,
      bWaiting,
      guardEntries: guard.skills[skill] ? guard.skills[skill].batches : null,
    }),
    details: skillDetails({ summary, ...jobs }),
    // The plan has read this baseline already, but a plan row does not carry the task files' `trims`.
    trims: trimHistory(loadBaseline(layout, skill).batches),
    outcomeJobs: jobs.outcomeJobs,
  };
}

/**
 * The ladder input of the readings report (readings-report.js ladderDoses): each dose item read by A from the
 * judgments the judge job counts as current. Returns [{ dose, n, skill, summary }] in dose order.
 */
function readLadderControl({ layout, config, ladder, judgeInput, warnings }) {
  const items = itemNames(ladder);
  const planned = planJudging({
    layout,
    config,
    skills: items,
    scale: 'outcome',
    judgeInput,
    ladder,
  });
  warnings.push(...planned.warnings);
  const summaries = Object.fromEntries(
    items.map((item) => [
      item,
      readSkill({
        skill: item,
        outcomeJobs: planned.jobs,
        excluded: planned.excluded,
      }),
    ]),
  );
  return ladderDoses(ladder.doses, summaries);
}

/**
 * True when the run folder holds a stored checklist or outcome judgment under a folder named like a ladder item
 * (`fixture-d` and digits). It is the fallback of ladderHeldByRun for a ladder file that cannot give the item names:
 * the shape of the folder name stands in for the names. Only the folders the ladder's data lands in are looked at
 * (`checklists/` and `judgments/outcome/`), and a folder counts only when it holds a regular file, as in runHoldsData.
 */
function runHoldsLadderShapedData(layout) {
  return [
    path.join(layout.runDir, 'checklists'),
    path.join(layout.runDir, 'judgments', 'outcome'),
  ].some((parent) =>
    entriesUnder(parent, false).some(
      (entry) =>
        entry.isDirectory() &&
        LADDER_ITEM_SHAPE.test(entry.name) &&
        entriesUnder(path.join(parent, entry.name), true).some((inner) =>
          inner.isFile(),
        ),
    ),
  );
}

/**
 * The dose ladder of `layout` when the run folder holds a stored checklist, judgment or answer of one of its items
 * (`fixture-d0`, ...; the folders are the ones of a skill, runHoldsData), else null. The items are read from the
 * ladder file as it is, before its audit, so a run that never touched the ladder is never refused for a ladder file
 * it did not use. A ladder file that is missing, is not JSON or lists no doses cannot give the item names; the run
 * is then looked at by the shape of its folder names (runHoldsLadderShapedData), so that a run holding ladder data
 * cannot be reported as if it had no ladder just because the file is gone. A run that holds ladder data and a ladder
 * that cannot be read or fails its audit is a ReportError (exit 64, as when `--skills` names the ladder), because the
 * control cannot be read and the labels must not be published as if it passed.
 */
function ladderHeldByRun(layout) {
  let doses = null;
  try {
    const spec = loadLadder(layout.ladderFile);
    if (spec && typeof spec.doses === 'object' && spec.doses !== null)
      doses = Object.keys(spec.doses);
  } catch (error) {
    if (!(error instanceof JsonFileError || error.code === 'ENOENT'))
      throw error;
  }
  const held =
    doses && doses.length
      ? doses.some((dose) => runHoldsData(layout, itemName(dose)))
      : // No item names to look for. Returning null here would let a run that holds ladder data read NONE, with its
        // labels published, whenever the ladder file is missing or damaged; selectedLadder below then refuses it.
        runHoldsLadderShapedData(layout);
  if (!held) return null;
  try {
    return selectedLadder(layout).ladder;
  } catch (error) {
    if (error instanceof LadderError)
      throw new ReportError(
        `the run holds data of the dose ladder, which cannot be read: ${error.message}`,
      );
    throw error;
  }
}

/**
 * Builds the report of `skills` in the run of `layout`. Reads files and writes nothing. Options:
 *   layout, config, skills   the layout, the settings and the selected skill names
 *   ledgerFile               the ledger the run books into (default: layout.ledgerFile)
 *   now                      clock for `generated_at`
 *   provider                 `live` (default) or `stub`; a stub report says it is not a measurement
 *   armsTmpRoot              where the arms are built for their manifests (default: the system temp dir)
 *   renderPage               builds the page from (report, extras); default report-html.js renderReportHtml (tests
 *                            replace it)
 * Returns { report, markdown, renderHtml, outcomeJobs }: `outcomeJobs` maps each measured skill to its reading A judge
 * jobs, and `renderHtml()` builds the page (report-html.js). The page is built on that call and not here, because it
 * reads each skill's judgments once more for the answer excerpts, and a command that needs only the report (trim.js)
 * must not depend on it.
 */
function collectReport({
  layout,
  config,
  skills,
  ledgerFile = layout.ledgerFile,
  now = Date.now,
  provider = 'live',
  armsTmpRoot,
  renderPage = renderReportHtml,
}) {
  const { skills: planned, ladder: wantsLadder } = splitSelection(skills);
  const plan = buildPlan({ layout, config, skills: planned });
  const warnings = [...plan.warnings];
  // The subject runner stores an answer as it is. A text that holds one of the run's credential values stops that run
  // (claude-run.js, sweepTrace), so no stored answer holds one and the report, which has none of those values, needs
  // no literals here.
  const judgeInput = createJudgeInput({ literals: [] });
  const measured = [];
  let convention = null;
  // A run that holds data of convention-control is read with it even when --skills leaves it out. Otherwise a failing
  // control could be left out by the command line: the controls would read NONE and the labels would be published
  // as trusted. The control is never labeled; it only goes to the controls check, as when it is named.
  if (
    !skills.includes(CONVENTION_CONTROL) &&
    runHoldsData(layout, CONVENTION_CONTROL)
  ) {
    const controlPlan = buildPlan({
      layout,
      config,
      skills: [CONVENTION_CONTROL],
    });
    // The plan of the control carries its own warnings (such as a baseline note); report them as the plan of a named
    // control would, so leaving the control out of --skills does not hide them.
    warnings.push(...controlPlan.warnings);
    const [controlRow] = controlPlan.skills;
    convention = readOneSkill({
      layout,
      config,
      row: controlRow,
      judgeInput,
      armsTmpRoot,
      warnings,
    }).summary;
    warnings.push(
      `${CONVENTION_CONTROL}: read from the run and not named in --skills, because the run holds its data and a run is trusted only when every control it holds passes`,
    );
  }
  for (const row of plan.skills) {
    const read = readOneSkill({
      layout,
      config,
      row,
      judgeInput,
      armsTmpRoot,
      warnings,
    });
    if (row.skill === CONVENTION_CONTROL) convention = read.summary;
    else measured.push(read);
  }
  // As for convention-control above: a run that holds data of the dose ladder is read with it though --skills does not
  // name it, so a ladder that fails cannot be left out of the controls by the command line.
  const heldLadder = wantsLadder ? null : ladderHeldByRun(layout);
  if (heldLadder)
    warnings.push(
      'dose-ladder: read from the run and not named in --skills, because the run holds its data and a run is trusted only when every control it holds passes',
    );
  const ladder =
    wantsLadder || heldLadder
      ? readLadderControl({
          layout,
          config,
          ladder: heldLadder || selectedLadder(layout).ladder,
          judgeInput,
          warnings,
        })
      : null;
  const generatedAt = new Date(now()).toISOString();
  const readings = buildReadingsReport({
    skills: measured.map((entry) => entry.summary),
    convention,
    ladder,
    generatedAt,
  });
  let spend = null;
  try {
    spend = spendOf(readLedger(ledgerFile, { now }), layout.runId);
  } catch (error) {
    if (isBug(error)) throw error;
    warnings.push(`the spend ledger could not be read: ${messageOf(error)}`);
  }
  const report = buildReport({
    runId: layout.runId,
    generatedAt,
    provider,
    skills: measured,
    readings,
    spend,
    warnings: [...new Set(warnings)],
  });
  const renderHtml = () => {
    const excerpts = new Map();
    for (const { summary, outcomeJobs } of measured) {
      const excerpt = answerExcerpt({ summary, outcomeJobs });
      if (excerpt) excerpts.set(summary.skill, excerpt);
    }
    const metadata = runMetadata({
      config,
      outcomeJobs: measured.flatMap((entry) => entry.outcomeJobs),
    });
    return renderPage(report, { excerpts, metadata });
  };
  return {
    report,
    markdown: renderReportMarkdown(report),
    renderHtml,
    outcomeJobs: Object.fromEntries(
      measured.map((entry) => [entry.summary.skill, entry.outcomeJobs]),
    ),
  };
}

/**
 * Builds the report and writes report.json, report.md and report.html into the run folder. Returns the one-line result
 * the driver prints: { report: 'written', run_id, report_json, report_md, report_html, controls_status,
 * labels_published, labels }. When the page could not be built, `report_html` is null, `report_html_error` holds the
 * reason, the other two files are written all the same and a page left by an earlier `report` is deleted.
 */
function writeReport(options) {
  const { layout } = options;
  const { report, markdown, renderHtml } = collectReport(options);
  // Free text in the report comes from the baseline, a person, a judge record and the warnings that quote them. It is
  // redacted once more here, as every other output of the benchmark is, so a secret-shaped string never lands in a
  // report file. report.json is redacted string by string (keys too), not as serialized text: JSON writes an inner
  // quote as \", and the rules that allow a quote before a value do not match through the backslash. The texts are
  // made before any file is written, so a primary text that cannot be scanned stops the command with nothing written.
  const scrub = (text, what) => {
    const clean = redact(text, { maxChars: Infinity });
    if (
      text.length &&
      clean.startsWith('[REDACTED: ') &&
      !text.startsWith('[REDACTED: ')
    )
      throw new ReportError(
        `${what} is a text of ${text.length} characters, too long for the redactor to scan (the limit is ${INPUT_CEILING}); shorten it in the file it comes from`,
      );
    return clean;
  };
  // `where` is the path of the value in report.json, such as skills[0].exclusions[0].reason.
  const scrubValue = (value, where = '') => {
    const what = where ? `report.json field ${where}` : 'report.json';
    if (typeof value === 'string') return scrub(value, what);
    if (Array.isArray(value))
      return value.map((inner, index) =>
        scrubValue(inner, `${where}[${index}]`),
      );
    if (value !== null && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value).map(([key, inner]) => [
          scrub(key, `a key in ${what}`),
          scrubValue(inner, where ? `${where}.${key}` : key),
        ]),
      );
    return value;
  };
  const json = `${JSON.stringify(scrubValue(report), null, 2)}\n`;
  const markdownText = scrub(markdown, 'report.md');
  // The page comes last and on its own: a bug in it, or a text in it too long to scan, costs the page and not the two
  // files the workflow and the reviewers depend on. A write error is not caught here: it is still exit 74.
  let htmlText = null;
  let htmlError = null;
  try {
    htmlText = scrub(renderHtml(), 'report.html');
  } catch (error) {
    htmlError = isBug(error)
      ? `${error.name}: ${messageOf(error)}`
      : messageOf(error);
  }
  writeFiles([
    { file: layout.reportJson, text: json },
    { file: layout.reportMd, text: markdownText },
    ...(htmlText === null ? [] : [{ file: layout.reportHtml, text: htmlText }]),
  ]);
  if (htmlText === null) removeStalePage(layout.reportHtml);
  return {
    report: 'written',
    run_id: layout.runId,
    report_json: layout.reportJson,
    report_md: layout.reportMd,
    report_html: htmlText === null ? null : layout.reportHtml,
    ...(htmlError === null ? {} : { report_html_error: htmlError }),
    controls_status: report.controls_status,
    labels_published: report.labels_published,
    // The label of a run that is not trusted is withheld here as in report.md, not only in the markdown.
    labels: Object.fromEntries(
      report.skills.map((entry) => [
        entry.skill,
        report.labels_published ? entry.label : WITHHELD_LABEL,
      ]),
    ),
  };
}

module.exports = { ReportError, collectReport, writeReport };
