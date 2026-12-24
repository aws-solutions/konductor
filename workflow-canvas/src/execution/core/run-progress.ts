// SPDX-License-Identifier: Apache-2.0
import type { FollowedRun } from './run-follow';

/** The time now, in milliseconds since the epoch. */
export type Clock = () => number;

/**
 * When the run started and, once it has, ended, in milliseconds since the
 * epoch: the `started_at` and `finished_at` of the run, parsed by the caller.
 */
export interface RunTiming {
  readonly startedAt: number;
  readonly finishedAt?: number;
}

/** How many of a run's stages have passed, out of all the run has. */
export interface StageCount {
  readonly passed: number;
  readonly total: number;
}

/** How far a run has got, for the progress strip. */
export interface RunProgress {
  /**
   * The stages that passed out of all of them, for a run drawn from the file
   * it used. A run read against the file as it is saved now has no count of
   * its own: the stages of that file are not the ones the run had, so there
   * is no total to count towards and no share of it to fill. What the events
   * of such a run do report stands on its own: its outcome, its elapsed time,
   * and the stage it has at work or stopped at.
   */
  readonly stages?: StageCount;
  /** The stage at work, if one is. */
  readonly running?: string;
  /** The stage at work waits for a person. Set with `running`. */
  readonly waiting?: true;
  /** The stage that stopped the run, if one did. */
  /**
   * The last blocked stage in file order, which is the one that halted the
   * run, and `count` when more than one stage is blocked.
   */
  readonly blocked?: {
    readonly name: string;
    readonly reason?: string;
    readonly count?: number;
  };
  /** Set once the run has ended. */
  readonly outcome?: 'passed' | 'halted';
  /**
   * Set when the run is over but no `run_finished` event said how it ended,
   * so nothing here is still at work.
   */
  readonly ended?: true;
  readonly elapsedMs: number;
}

/**
 * Where `run` is. The elapsed time runs from the start to the end of the run,
 * or to `clock()` while it goes on, and is never below zero. The end is the
 * `at` of the `run_finished` event once it is read, so a page that follows
 * only events stops the clock too, or else `timing.finishedAt`. With
 * `ended`, the follower says the server has no more events for the run, so a
 * run with no `run_finished` is over all the same.
 *
 * `ofThisRun` says whether the stages counted are the run's own. The follower
 * seeds them from the file the caller draws, which for a run this page did not
 * start and has no copy of is the file as it is saved now: counting those
 * stages would put a stage the run never named into the total of a run whose
 * workflow is not known, so with `false` the progress carries no count at all.
 */
export function runProgress(
  run: FollowedRun,
  timing: RunTiming,
  clock: Clock,
  {
    ended = false,
    ofThisRun = true,
  }: { readonly ended?: boolean; readonly ofThisRun?: boolean } = {},
): RunProgress {
  const running = run.stages.find((stage) => stage.status === 'running');
  // After a loop exhausted with `continue`, a later stage can block too, and
  // that later one halted the run.
  const blockedStages = run.stages.filter(
    (stage) => stage.status === 'blocked',
  );
  const blocked = blockedStages.at(-1);
  const end = run.finishedAt ?? timing.finishedAt ?? clock();
  return {
    ...(ofThisRun
      ? {
          stages: {
            passed: run.stages.filter((stage) => stage.status === 'passed')
              .length,
            total: run.stages.length,
          },
        }
      : {}),
    ...(running && !(ended && !run.outcome) ? { running: running.name } : {}),
    ...(running?.waiting === true && !(ended && !run.outcome)
      ? { waiting: true as const }
      : {}),
    ...(blocked
      ? {
          blocked: {
            name: blocked.name,
            ...(blocked.reason === undefined ? {} : { reason: blocked.reason }),
            ...(blockedStages.length > 1
              ? { count: blockedStages.length }
              : {}),
          },
        }
      : {}),
    ...(run.outcome ? { outcome: run.outcome.status } : {}),
    ...(ended && !run.outcome ? { ended: true as const } : {}),
    elapsedMs: Math.max(0, end - timing.startedAt),
  };
}

/**
 * The same progress without the count of stages, for a run drawn against a
 * file that is not the run's own. The caller that timed the run counted the
 * stages it was given, and the view that knows whose file those stages are
 * drops the count rather than leaving every caller to remember.
 */
export function withoutStageCount(progress: RunProgress): RunProgress {
  if (progress.stages === undefined) return progress;
  return {
    ...(progress.running === undefined ? {} : { running: progress.running }),
    ...(progress.waiting === undefined ? {} : { waiting: progress.waiting }),
    ...(progress.blocked === undefined ? {} : { blocked: progress.blocked }),
    ...(progress.outcome === undefined ? {} : { outcome: progress.outcome }),
    ...(progress.ended === undefined ? {} : { ended: progress.ended }),
    elapsedMs: progress.elapsedMs,
  };
}

/** One count on the progress strip. */
export interface ProgressCount {
  readonly id: 'passed' | 'working' | 'blocked';
  readonly label: string;
}

/**
 * The counts the progress strip shows: how many stages passed out of all of
 * them, then the stage at work and the blocked stages, each only when the run
 * has one. A run has at most one stage at work. After a loop exhausted with
 * `continue` it can have more than one blocked stage. A run with no count of its stages
 * shows none: the stage at work and the one that stopped it are still the
 * run's own, since only a stage its events named can be either.
 */
export function progressCounts(
  progress: RunProgress,
): readonly ProgressCount[] {
  const { stages } = progress;
  return [
    ...(stages === undefined
      ? []
      : [
          {
            id: 'passed' as const,
            label: `${stages.passed} of ${stages.total} passed`,
          },
        ]),
    ...(progress.running === undefined
      ? []
      : [{ id: 'working' as const, label: '1 working' }]),
    ...(progress.blocked === undefined
      ? []
      : [
          {
            id: 'blocked' as const,
            label: `${progress.blocked.count ?? 1} blocked`,
          },
        ]),
  ];
}

/**
 * The sentence that says where the run is, without the elapsed time. A run
 * with no count of its stages says where it is and no more: the stages of a
 * file that is not the run's own are nothing to count it against, and this
 * sentence is what the page announces.
 */
export function progressText(progress: RunProgress): string {
  const { stages } = progress;
  const where = whereRunIs(progress);
  return stages === undefined
    ? where
    : `${where} ${stages.passed} of ${stages.total} stages passed.`;
}

function whereRunIs(progress: RunProgress): string {
  if (progress.outcome === 'passed') return 'Run passed.';
  if (progress.outcome === 'halted') {
    const at = progress.blocked ? ` at ${progress.blocked.name}` : '';
    return `Run halted${at}.`;
  }
  // After a loop exhausted with `continue`, its tail stays blocked while the
  // later stages run, and the run reads running.
  if (progress.running && !progress.ended) {
    return `Running ${progress.running}.`;
  }
  if (progress.blocked) return `Blocked at ${progress.blocked.name}.`;
  if (progress.ended) return 'The run ended.';
  if (progress.running) return `Running ${progress.running}.`;
  return 'Waiting for the next stage.';
}

function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

/** An elapsed time as `m:ss`, or `h:mm:ss` from an hour on. */
export function formatElapsed(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = twoDigits(seconds % 60);
  return hours > 0
    ? `${hours}:${twoDigits(minutes)}:${rest}`
    : `${minutes}:${rest}`;
}
