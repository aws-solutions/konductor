// SPDX-License-Identifier: Apache-2.0
import { formatElapsed, type RunProgress } from './run-progress';
import { rowStateWord, runStateWord, type RunSummaryRow } from './run-history';
import type { FollowedRun } from './run-follow';
import { timestampMs } from './timestamp';

/**
 * Reads the harness a run used, as `GET /api/runs/{id}` reports it. It must
 * reject when its signal aborts, as `fetch` does. It is for a run whose row in
 * `GET /api/runs` has no `harness`, as an older server's rows do not.
 */
export type ReadRunHarness = (
  runId: string,
  signal: AbortSignal,
) => Promise<string>;

/**
 * Reads every param value a run started with, as `GET /api/runs/{id}` gives
 * them, or `undefined` when the run has none there, as on a server from
 * before params were kept. It must reject when its signal aborts, as `fetch`
 * does.
 */
export type ReadRunParams = (
  runId: string,
  signal: AbortSignal,
) => Promise<Readonly<Record<string, string>> | undefined>;

/**
 * Why a row of the list has no duration. An older server's `GET /api/runs`
 * gives a run's `started_at` but no `finished_at`, and reading
 * `GET /api/runs/{id}` once per row would be one request per run, so the
 * duration is shown on the run that is opened, where that end is read.
 */
export const DURATION_NOT_IN_LIST =
  'Open a run to see how long it took. The list of runs does not carry it.';

/** Whether any row comes from a server that lists no `finished_at`. */
export function listLacksEnd(rows: readonly RunSummaryRow[]): boolean {
  return rows.some((row) => row.finished_at === undefined);
}

/**
 * How long a run of the list took, as `Took m:ss` from its `started_at` to
 * its `finished_at`. `undefined` for a run still going, since the list is not
 * read again on a timer and a figure would go stale, and for a row with no
 * end or a time not of the contract's form.
 */
export function rowDurationLabel(row: RunSummaryRow): string | undefined {
  if (row.status === 'running' || typeof row.finished_at !== 'string') {
    return undefined;
  }
  const started = timestampMs(row.started_at);
  const finished = timestampMs(row.finished_at);
  if (started === undefined || finished === undefined) return undefined;
  return `Took ${formatElapsed(finished - started)}`;
}

/**
 * How long the run has taken, as `Took m:ss` once it is over and `Running
 * for m:ss` while it goes on, from an hour on as `h:mm:ss`. `undefined`
 * before there is anything to time.
 */
export function runDurationLabel(
  progress: RunProgress | undefined,
): string | undefined {
  if (progress === undefined) return undefined;
  const time = formatElapsed(progress.elapsedMs);
  const over = progress.outcome !== undefined || progress.ended === true;
  return over ? `Took ${time}` : `Running for ${time}`;
}

/** Whether the run has ended, as the list reports its state. */
export function hasEnded(row: RunSummaryRow | undefined): boolean {
  return row !== undefined && row.status !== 'running';
}

/**
 * Whether any event of the run has been read. Until the first answer comes,
 * the follower holds a run of pending stages, which is the shape of a run and
 * not a word about this one.
 */
export function runReadYet(run: FollowedRun | undefined): boolean {
  return run !== undefined && run.next > 0;
}

/**
 * Whether the page is still waiting for the events of a run the list already
 * has as over. Drawing the follower's pending stages for such a run would
 * time it as one that is still going, so how far it got and how long it took
 * wait for the events that say.
 */
export function waitingForRunEvents(
  row: RunSummaryRow | undefined,
  run: FollowedRun | undefined,
): boolean {
  return hasEnded(row) && !runReadYet(run);
}

/** The row of `runId` in the list, when the list has it. */
export function rowOf(
  runs: readonly RunSummaryRow[],
  runId: string | undefined,
): RunSummaryRow | undefined {
  if (runId === undefined) return undefined;
  return runs.find((run) => run.run_id === runId);
}

/**
 * The row of the run this page follows, with the wait the followed run says. The list is read again only when a run
 * ends, so its word for a live run is only a start; the stage the run is at says more.
 */
export function liveRow(
  row: RunSummaryRow,
  live: {
    readonly runId: string | undefined;
    readonly progress: RunProgress | undefined;
  },
): RunSummaryRow {
  if (
    live.runId !== row.run_id ||
    row.status !== 'running' ||
    live.progress?.running === undefined
  ) {
    return row;
  }
  const rest = Object.fromEntries(
    Object.entries(row).filter(([key]) => key !== 'waiting'),
  ) as RunSummaryRow;
  return live.progress.waiting === true ? { ...rest, waiting: true } : rest;
}

/** The state of the run that is opened: the word and the token of its colour. */
export interface OpenedState {
  readonly word: string;
  readonly token: RunSummaryRow['status'] | 'ended';
}

/**
 * The state of the run that is opened. The events of the run come first and
 * the row of the list second: the list is read again when a run ends, and a
 * read that failed would otherwise leave the head saying Running beside a
 * floor that says the run passed. A run whose events stop without saying how
 * it ended has Ended, which is all that is known of it.
 */
export function openedState(
  progress: RunProgress | undefined,
  row: RunSummaryRow | undefined,
): OpenedState | undefined {
  if (progress?.outcome !== undefined) {
    return { word: runStateWord(progress.outcome), token: progress.outcome };
  }
  if (progress?.ended === true) return { word: 'Ended', token: 'ended' };
  // The stage the run is at says whether it waits for a person, as the list is read again only when a run ends.
  if (
    progress?.running !== undefined &&
    (row === undefined ? progress.waiting === true : row.status === 'running')
  ) {
    return {
      word: rowStateWord({
        status: 'running',
        ...(progress.waiting === true ? { waiting: true as const } : {}),
      }),
      token: 'running',
    };
  }
  if (row !== undefined) {
    return { word: rowStateWord(row), token: row.status };
  }
  return undefined;
}
