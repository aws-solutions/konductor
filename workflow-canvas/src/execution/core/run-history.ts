// SPDX-License-Identifier: Apache-2.0

/**
 * One run of `GET /api/runs`, the `RunSummary` of `api/openapi.yaml`, as
 * `listRuns` of `createNextPorts` reads it.
 */
export interface RunSummaryRow {
  readonly run_id: string;
  /** A UTC time to the whole second, such as `2026-10-24T04:12:05Z`. */
  readonly started_at: string;
  /**
   * When the run ended, of the same form as `started_at`, or `null` while it
   * runs. `undefined` from a server older than this field, which says
   * nothing about the end.
   */
  readonly finished_at?: string | null;
  /** The harness the run used; `undefined` from a server older than it. */
  readonly harness?: string;
  readonly status: 'running' | 'passed' | 'halted';
  /** The run is `waiting` for a person; `status` reads `running`, as it does wherever a live run is read. */
  readonly waiting?: true;
  /** May be empty, for a run that took a workflow's empty default goal. */
  readonly goal: string;
  /** True when the server cut `goal`. */
  readonly goal_truncated: boolean;
}

/** The most runs the list shows, as the API sends at most 200. */
export const RUN_HISTORY_LIMIT = 200;

/**
 * The runs to list, newest first by `started_at`, at most
 * `RUN_HISTORY_LIMIT`. The sort is stable, so runs that started in the same
 * second keep the order the server gave, which is newest first too.
 */
export function historyRows(
  runs: readonly RunSummaryRow[],
): readonly RunSummaryRow[] {
  return [...runs]
    .sort((a, b) => compareText(b.started_at, a.started_at))
    .slice(0, RUN_HISTORY_LIMIT);
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

const STATE_WORDS: Readonly<Record<RunSummaryRow['status'], string>> = {
  running: 'Running',
  passed: 'Passed',
  halted: 'Halted',
};

/** The word for the state of a run. */
export function runStateWord(status: RunSummaryRow['status']): string {
  return STATE_WORDS[status];
}

/** The word for the state of a listed run: a run that waits for a person says so. */
export function rowStateWord(
  row: Pick<RunSummaryRow, 'status' | 'waiting'>,
): string {
  return row.waiting === true
    ? 'Waiting for a person'
    : runStateWord(row.status);
}
