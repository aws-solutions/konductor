// SPDX-License-Identifier: Apache-2.0
/**
 * The two-rep combine of `report --runs a,b` (rows 54, 55, 56 and 61 ran each skill twice, as two runs). Each run is read
 * exactly as `report` reads it (run-report.js collectReport); this module only puts the runs together:
 *
 *   per task      the gap of each rep is the report's own task gap (seats averaged, a task counts with at least 2
 *                 seats), and the reps are averaged; a task counts only when every rep counts it
 *   reading       the mean of those per-task gaps with a 95% t interval over tasks (gap-stats.js), for A and for B
 *   label, verdict labels.js labelFor and verdictFor on the combined readings; NO DATA when a reading counts fewer than
 *                 12 of every 16 tasks or when reading B waits for a refreshed baseline in any rep and A contains 0
 *   agreement     per seat, its gap (with score minus without score) on each counted task, averaged over the reps;
 *                 per pair of seats the Pearson r of those gaps and how many tasks have the same sign
 *
 * The labels are published only when every rep passed its controls. Pure: no file access, no clock.
 */
'use strict';

const { gapStats, round4 } = require('./gap-stats');
const { labelFor, verdictFor, minCounted, LABELS } = require('./labels');
const { countedSeats } = require('./report');
const { readJudgment } = require('./judge-job');

const taskKey = (batch, taskId) => `${batch}\u0000${taskId}`;
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const sign = (value) => (value > 0 ? 1 : value < 0 ? -1 : 0);

/**
 * One reading (A or B) over the reps: `readings` holds each rep's reading (readSkill's `A` or `B`, with `per_task`).
 * Returns { reps, tasks, tasks_counted, mean_gap, t_interval, t_interval_exact, per_task, not_counted }, or null when a
 * rep has no such reading. `per_task` lists the counted tasks with their averaged gap; `not_counted` the others, with
 * how many reps counted them.
 */
function combineReading(readings) {
  if (!readings.length || readings.some((reading) => !reading || !Array.isArray(reading.per_task))) return null;
  const tasks = new Map();
  for (const reading of readings)
    for (const row of reading.per_task) {
      const key = taskKey(row.batch, row.task_id);
      if (!tasks.has(key)) tasks.set(key, { batch: row.batch, task_id: row.task_id, gaps: [] });
      if (row.counted) tasks.get(key).gaps.push(row.gap);
    }
  const all = [...tasks.values()];
  const counted = all.filter((task) => task.gaps.length === readings.length);
  const gaps = counted.map((task) => mean(task.gaps));
  const stats = gapStats(gaps);
  return {
    reps: readings.length,
    tasks: all.length,
    tasks_counted: stats.tasks,
    mean_gap: round4(stats.mean_gap),
    t_interval: stats.t_interval && stats.t_interval.map(round4),
    t_interval_exact: stats.t_interval,
    per_task: counted.map((task, index) => ({ batch: task.batch, task_id: task.task_id, gap: round4(gaps[index]) })),
    not_counted: all
      .filter((task) => task.gaps.length !== readings.length)
      .map((task) => ({ batch: task.batch, task_id: task.task_id, counted_in: task.gaps.length })),
  };
}

/** The Pearson r of two equal-length lists, rounded to 4 places; null with fewer than 2 points or no spread. */
function pearson(xs, ys) {
  if (xs.length < 2 || xs.length !== ys.length) return null;
  const mx = mean(xs);
  const my = mean(ys);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  xs.forEach((x, i) => {
    sxy += (x - mx) * (ys[i] - my);
    sxx += (x - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  });
  return sxx && syy ? round4(sxy / Math.sqrt(sxx * syy)) : null;
}

/**
 * Per counted task of `reading`, each counted seat's gap (with score minus without score) from the judge `jobs` of one
 * rep: Map taskKey -> Map seat -> gap. The seats are the ones report.js counts (a valid record for both arms).
 */
function seatGaps(jobs, reading, { readRecord = (job) => readJudgment(job.file) } = {}) {
  const counted = new Set(((reading && reading.per_task) || []).filter((row) => row.counted).map((row) => taskKey(row.batch, row.task_id)));
  const out = new Map();
  for (const seat of countedSeats(jobs, { readRecord, counted })) {
    const key = taskKey(seat.batch, seat.task_id);
    if (!out.has(key)) out.set(key, new Map());
    out.get(key).set(seat.seat, seat.with.score - seat.without.score);
  }
  return out;
}

/**
 * The agreement of the seats over the reps. `perRep` holds seatGaps of each rep; `taskKeys` the tasks the combined
 * reading counts. A seat's gap on a task is averaged over the reps and used only when every rep has it. Returns
 * { seats, seat_means, pairs: [{ a, b, tasks, r, same_sign }] }.
 */
function seatAgreement(perRep, taskKeys) {
  const bySeat = new Map();
  for (const key of taskKeys) {
    const seats = new Set(perRep.flatMap((rep) => [...((rep.get(key) || new Map()).keys())]));
    for (const seat of seats) {
      const values = perRep.map((rep) => (rep.get(key) || new Map()).get(seat));
      if (values.some((value) => typeof value !== 'number')) continue;
      if (!bySeat.has(seat)) bySeat.set(seat, new Map());
      bySeat.get(seat).set(key, mean(values));
    }
  }
  const seats = [...bySeat.keys()].sort();
  const pairs = [];
  seats.forEach((a, i) =>
    seats.slice(i + 1).forEach((b) => {
      const shared = taskKeys.filter((key) => bySeat.get(a).has(key) && bySeat.get(b).has(key));
      const xs = shared.map((key) => bySeat.get(a).get(key));
      const ys = shared.map((key) => bySeat.get(b).get(key));
      pairs.push({ a, b, tasks: shared.length, r: pearson(xs, ys), same_sign: xs.filter((x, k) => sign(x) === sign(ys[k])).length });
    }),
  );
  return {
    seats,
    seat_means: Object.fromEntries(seats.map((seat) => [seat, round4(mean([...bySeat.get(seat).values()]))])),
    pairs,
  };
}

/** Why a combined reading cannot give a label: fewer than 12 of every 16 tasks counted. Null when it can. */
function tooFew(name, reading) {
  if (!reading) return `${name} was not read in every rep`;
  const need = minCounted(reading.tasks);
  return reading.tasks_counted < need ? `${name} counts ${reading.tasks_counted} of ${reading.tasks} tasks on every rep together (needs ${need})` : null;
}

/**
 * One skill over the reps. `reads` holds each rep's read of the skill ({ summary (readSkill), outcomeJobs, itemsJobs,
 * bWaiting }). Returns { skill, A, B, label, why, verdict, verdict_why, agreement: { A, B } }.
 */
function combineSkill(skill, reads, { readRecord } = {}) {
  const A = combineReading(reads.map((read) => read.summary && read.summary.A));
  const B = combineReading(reads.map((read) => read.summary && read.summary.B));
  const waiting = [...new Set(reads.flatMap((read) => read.bWaiting || []))];
  const fewA = tooFew('A', A);
  const ruled = fewA
    ? { label: LABELS.noData, why: fewA }
    : waiting.length
      ? labelFor(A, null, { whyNoB: `reading B waits for a refreshed baseline in batch ${waiting.join(', ')}` })
      : tooFew('B', B)
        ? labelFor(A, null, { whyNoB: tooFew('B', B) })
        : labelFor(A, B);
  const verdict = verdictFor(ruled.label, ruled.label === LABELS.noData ? null : A, waiting.length ? null : B, { noDataWhy: ruled.why });
  const agree = (reading, jobsOf) =>
    reading
      ? seatAgreement(
          reads.map((read) => seatGaps(jobsOf(read), read.summary && read.summary[reading], readRecord ? { readRecord } : {})),
          (reading === 'A' ? A : B).per_task.map((row) => taskKey(row.batch, row.task_id)),
        )
      : null;
  return {
    skill,
    A,
    B: waiting.length ? null : B,
    label: ruled.label,
    why: ruled.why,
    verdict: verdict.verdict,
    verdict_why: verdict.why,
    agreement: {
      A: agree(A ? 'A' : null, (read) => read.outcomeJobs || []),
      B: waiting.length ? null : agree(B ? 'B' : null, (read) => read.itemsJobs || []),
    },
  };
}

/**
 * The runs together. `collected` holds each run's { runId, report (collectReport), reads (skill -> read) } in rep order;
 * every run must read the same skills. Returns { runs, controls, labels_published, skills }.
 */
function combineReps(collected, { readRecord } = {}) {
  const skills = Object.keys(collected[0].reads);
  for (const run of collected)
    if (Object.keys(run.reads).join() !== skills.join()) throw new TypeError(`run ${run.runId} reads other skills than run ${collected[0].runId}`);
  const controls = collected.map((run) => ({ run: run.runId, status: run.report.controls_status }));
  return {
    runs: collected.map((run) => run.runId),
    controls,
    labels_published: controls.every((entry) => entry.status === 'PASS'),
    skills: skills.map((skill) => combineSkill(skill, collected.map((run) => run.reads[skill]), { readRecord })),
  };
}

const gapText = (value) => `${value >= 0 ? '+' : ''}${value.toFixed(2)}`;
const readingText = (reading) =>
  reading
    ? `${gapText(reading.mean_gap)} ${reading.t_interval ? `[${gapText(reading.t_interval[0])}, ${gapText(reading.t_interval[1])}]` : '(no interval)'} n=${reading.tasks_counted}`
    : 'not read (rules stale or no judgments)';

/** The markdown of combineReps: one table of the readings with label and verdict, one of the seat agreement. */
function renderRepsMarkdown(result) {
  const failed = result.controls.filter((entry) => entry.status !== 'PASS').map((entry) => `${entry.run} ${entry.status}`);
  const withheld = `withheld (controls: ${failed.join(', ')})`;
  const lines = [
    '# Both reps together',
    '',
    `Runs: ${result.runs.join(', ')}. Controls: ${result.controls.map((entry) => `${entry.run} ${entry.status}`).join(', ')}.`,
    'Per task the reps are averaged; a task counts only when every rep counts it. 95% t interval over tasks.',
    '',
    '| Skill | Reading | Both reps | Label | Suggested verdict |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const skill of result.skills)
    for (const name of ['A', 'B'])
      lines.push(
        `| ${skill.skill} | ${name} | ${readingText(skill[name])} | ${name === 'A' ? (result.labels_published ? skill.label : withheld) : ''} | ${name === 'A' ? (result.labels_published ? skill.verdict : withheld) : ''} |`,
      );
  lines.push('', '| Skill, reading | Seat means | Pairs (r, same sign) |', '| --- | --- | --- |');
  for (const skill of result.skills)
    for (const name of ['A', 'B']) {
      const agreement = skill.agreement[name];
      if (!agreement) continue;
      const means = agreement.seats.map((seat) => `${seat} ${gapText(agreement.seat_means[seat])}`).join(', ');
      const pairs = agreement.pairs
        .map((pair) => `${pair.a} and ${pair.b}: r ${pair.r === null ? 'n/a' : gapText(pair.r)}, ${pair.same_sign}/${pair.tasks}`)
        .join('; ');
      lines.push(`| ${skill.skill} ${name} | ${means} | ${pairs} |`);
    }
  return `${lines.join('\n')}\n`;
}

module.exports = { combineReading, pearson, seatGaps, seatAgreement, combineSkill, combineReps, renderRepsMarkdown };
