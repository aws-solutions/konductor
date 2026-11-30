// SPDX-License-Identifier: Apache-2.0
import { formatElapsed, type RunProgress } from './run-progress';
import { runStateWord, type RunSummaryRow } from './run-history';
import type { FollowedRun } from './run-follow';

/**
 * Reads the harness a run used, as `GET /api/runs/{id}` reports it. It must
 * reject when its signal aborts, as `fetch` does. `GET /api/runs` carries no
 * harness, so a past run's own harness takes this one read.
 */
export type ReadRunHarness = (
  runId: string,
  signal: AbortSignal,
) => Promise<string>;

/**
 * Why the list of runs has no duration. `GET /api/runs` gives a run's
 * `started_at` but no end, and reading `GET /api/runs/{id}` once per row
 * would be one request per run, so the duration is shown on the run that is
 * opened, where that end is read.
 */
export const DURATION_NOT_IN_LIST =
  'Open a run to see how long it took. The list of runs does not carry it.';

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
  if (row !== undefined) {
    return { word: runStateWord(row.status), token: row.status };
  }
  return undefined;
}
