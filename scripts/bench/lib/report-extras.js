// SPDX-License-Identifier: Apache-2.0
/**
 * What report.html shows beyond the report summary (report.js buildReport): one pair of answers per skill, and the
 * settings the run was made with. Neither belongs in report.json, which stays the figures and labels, so they are read
 * here from the judge jobs and the settings the `report` command already holds. Pure given its inputs: no file is
 * written, and a judgment is read only through `readRecord`.
 */
'use strict';

const { maskIdentifiers } = require('./identifiers');
const { cutAtCodePoint, redact } = require('./redact');
const { countedSeats, taskKey } = require('./report');
const { readJudgment } = require('./judge-job');
const { rubricWriterModel, seatsOf } = require('./config');

/** Characters of each answer the report shows; a longer answer is cut and says so. */
const EXCERPT_CHARS = 600;

const defaultReadRecord = (job) => readJudgment(job.file);
const mean = (values) =>
  Math.round(
    (values.reduce((sum, value) => sum + value, 0) / values.length) * 100,
  ) / 100;

/**
 * The text a judge saw of one answer (judge-input.js `shown`: sanitized, redacted and cut), with its secrets, account
 * ids and email addresses masked (report-html.js says what the page masks), then the first EXCERPT_CHARS characters of
 * that. Masking comes first so a cut cannot leave the front half of an id or an address. The stored answer is never
 * read here, so a name or a narration the sanitizer removes cannot come back through the report. Returns null for a
 * job whose answer a judge was not shown.
 */
function shownText(job) {
  if (!job || !job.shown || !job.shown.eligible) return null;
  const text = maskIdentifiers(
    redact(String(job.shown.text), { maxChars: Number.POSITIVE_INFINITY }),
  );
  return {
    text: cutAtCodePoint(text, EXCERPT_CHARS),
    cut: text.length > EXCERPT_CHARS,
  };
}

/**
 * One pair of answers of a skill: the with answer and the without answer of its first counted reading A task, as the
 * judges saw them, with the mean score the counted seats gave each and the task's gap. `summary` is readSkill's result
 * and `outcomeJobs` its reading A judge jobs. Returns
 *   { batch, task_id, gap, with: { text, cut, score }, without: { text, cut, score } }
 * or null when the skill could not be read or no counted task has both answers to show. The first counted task is a
 * fixed choice, not a pick of the best or the worst, so the pair says nothing the figures above it do not.
 */
function answerExcerpt({
  summary,
  outcomeJobs,
  readRecord = defaultReadRecord,
}) {
  if (!summary || summary.error) return null;
  for (const row of summary.A.per_task) {
    if (!row.counted) continue;
    const key = taskKey(row.batch, row.task_id);
    const jobs = outcomeJobs.filter(
      (job) =>
        job.skill === summary.skill && taskKey(job.batch, job.task.id) === key,
    );
    const shown = Object.fromEntries(
      ['with', 'without'].map((arm) => [
        arm,
        shownText(
          jobs.find(
            (job) => job.arm === arm && job.shown && job.shown.eligible,
          ),
        ),
      ]),
    );
    const seats = countedSeats(jobs, { readRecord, counted: new Set([key]) });
    if (!shown.with || !shown.without || !seats.length) continue;
    return {
      batch: row.batch,
      task_id: row.task_id,
      gap: row.gap,
      with: {
        ...shown.with,
        score: mean(seats.map((seat) => seat.with.score)),
      },
      without: {
        ...shown.without,
        score: mean(seats.map((seat) => seat.without.score)),
      },
    };
  }
  return null;
}

/**
 * The run's settings for the metadata part of the page: the subject model, the judge seats and their models, the
 * checklist writer's model, the runner profile and the versions of the skills tree the stored answers were made from
 * (`skills_version`, a commit, recorded on each answer). The AWS profile and region are left out on purpose: they name
 * an account.
 */
function runMetadata({ config, outcomeJobs = [] }) {
  const versions = new Set();
  for (const job of outcomeJobs)
    if (job.answer && typeof job.answer.skills_version === 'string')
      versions.add(job.answer.skills_version);
  return {
    subject_model: config.models.subject,
    judge_seats: seatsOf(config).map((seat) => [
      seat,
      config.models.judges[seat],
    ]),
    writer_model: rubricWriterModel(config),
    runner_profile: config.runner_profile,
    skills_versions: [...versions].sort(),
  };
}

module.exports = { EXCERPT_CHARS, answerExcerpt, runMetadata };
