// SPDX-License-Identifier: Apache-2.0
import { checkStateWord, type CheckRow } from '../execution/core/run-checks';
import type { FollowedRun } from '../execution/core/run-follow';
import type { RunSummaryRow } from '../execution/core/run-history';
import { localTimeText, type TimeZoneChoice } from '../execution/local-time';
import {
  formatElapsed,
  type RunProgress,
} from '../execution/core/run-progress';
import type { RunParams } from '../run-view/run-params';

/** One line of the Details of an opened run. */
export interface RunDetail {
  readonly label: string;
  readonly value: string;
  /** Whether the value may be long, so it scrolls in a box of its own. */
  readonly long?: boolean;
}

/** What the page knows of an opened run, for its Details. */
export interface RunDetailsInput {
  /** The harness the run used, or `undefined` when only the setting is known. */
  readonly harness: string | undefined;
  /** The run's row of `GET /api/runs`, while the list has it. */
  readonly row: RunSummaryRow | undefined;
  /** The run as its events have it. */
  readonly run: FollowedRun | undefined;
  readonly progress: RunProgress | undefined;
  /**
   * The checks the drawn file declares, with the state the run reports for
   * each, as `checkRows` gives them; `undefined` until a read has answered.
   */
  readonly checks: readonly CheckRow[] | undefined;
  /**
   * Every param value the run started with, the goal included, as
   * `GET /api/runs/{id}` gives them; `undefined` until a read has answered,
   * and for a server or a run that keeps none.
   */
  readonly params: RunParams | undefined;
  /** Whether the drawing is the file the run used. */
  readonly fileOfThisRun: boolean;
  /** Whether the server says the file saved now differs from that one. */
  readonly fileChanged: boolean;
  readonly zone?: TimeZoneChoice;
}

const NOT_KNOWN = 'Not known';
const STILL_RUNNING = 'Still running';

function isOver(progress: RunProgress | undefined): boolean {
  return progress?.outcome !== undefined || progress?.ended === true;
}

function finishedText(input: RunDetailsInput): string {
  const finished = input.row?.finished_at;
  if (typeof finished === 'string') return localTimeText(finished, input.zone);
  return finished === null && !isOver(input.progress)
    ? STILL_RUNNING
    : NOT_KNOWN;
}

function tookText(progress: RunProgress | undefined): string {
  if (progress === undefined) return NOT_KNOWN;
  return isOver(progress) ? formatElapsed(progress.elapsedMs) : STILL_RUNNING;
}

function exitCodeText(input: RunDetailsInput): string {
  const outcome = input.run?.outcome;
  if (outcome !== undefined) return String(outcome.exitCode);
  return input.progress !== undefined && !isOver(input.progress)
    ? 'None while it runs'
    : NOT_KNOWN;
}

function checksText(checks: readonly CheckRow[] | undefined): string {
  if (checks === undefined) return NOT_KNOWN;
  if (checks.length === 0) return 'None declared';
  return checks
    .map((check) => `${check.id}: ${checkStateWord(check.state)}`)
    .join(', ');
}

function fileText(input: RunDetailsInput): string {
  if (!input.fileOfThisRun) return 'Not read. The page could not get it.';
  return input.fileChanged
    ? 'Differs from the file saved now under the same name, or the server could not compare the two.'
    : 'The same as the file saved now under the same name.';
}

// The goal the run kept is whole, where the list may have cut it short.
function goalText(input: RunDetailsInput): string {
  const { row, params } = input;
  if (params !== undefined && Object.hasOwn(params, 'goal')) {
    return params.goal === '' ? 'No goal' : (params.goal ?? '');
  }
  if (row === undefined) return NOT_KNOWN;
  if (row.goal === '') return 'No goal';
  return row.goal_truncated ? `${row.goal}… (cut short by the list)` : row.goal;
}

/**
 * The Details of an opened run, after its id: what the server already sends
 * of it, gathered in one place. A figure the page has not got says so rather
 * than standing in a guess.
 */
export function runDetails(input: RunDetailsInput): readonly RunDetail[] {
  return [
    { label: 'Harness', value: input.harness ?? NOT_KNOWN },
    {
      label: 'Started',
      value: input.row
        ? localTimeText(input.row.started_at, input.zone)
        : NOT_KNOWN,
    },
    { label: 'Finished', value: finishedText(input) },
    { label: 'Took', value: tookText(input.progress) },
    { label: 'Exit code', value: exitCodeText(input) },
    { label: 'Checks', value: checksText(input.checks) },
    { label: 'Recipe file', value: fileText(input) },
    { label: 'Goal', value: goalText(input), long: true },
  ];
}

/** One param a run started with, as its Details list it. */
export interface RunParamLine {
  readonly name: string;
  readonly value: string;
}

/** What the Details say of a run that started with no param but its goal. */
export const NO_OTHER_PARAMS = 'None besides the goal';

/**
 * The params a run started with, but the goal, which has its own line, in
 * the order the server gave them. `undefined` when the page has none to
 * show, so the Details then have no Params line at all.
 */
export function runParamLines(
  params: RunParams | undefined,
): readonly RunParamLine[] | undefined {
  if (params === undefined) return undefined;
  return Object.entries(params)
    .filter(([name]) => name !== 'goal')
    .map(([name, value]) => ({ name, value }));
}
