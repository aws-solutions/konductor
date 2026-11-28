// SPDX-License-Identifier: Apache-2.0
import type { WorkflowView } from '../api/types';
import type { RunStart } from './run-start';

/** The workflow a run uses: the file as it stood when that run started. */
export interface RunSource {
  readonly view: WorkflowView;
  readonly text: string;
}

/** The workflow the Run view draws a run from, and whether it is that run's. */
export interface RunSourceState {
  readonly source: RunSource;
  /**
   * Whether `source` is the file the run started from. A run this page did
   * not start, one it joined or took up again after a reload, has no such
   * file here: this version of the API does not give a run's own workflow,
   * so the view shows the file as it is now and says so.
   */
  readonly ofThisRun: boolean;
}

/**
 * Whether this page started the run it is following, so the file it kept when
 * it asked for that run is the one the run uses. A run the server already had,
 * or one recalled after a reload, was started elsewhere.
 */
export function runStartedHere(start: RunStart): boolean {
  return start.kind === 'going' && !start.joined;
}

/**
 * Whether a start this page asked for is in flight, so the file it reads is
 * the one saved now. The run it becomes is drawn from that file, not from one
 * a save lands while the server is answering.
 */
export function runStartRequested(start: RunStart): boolean {
  return start.kind === 'starting';
}

/**
 * The workflow to draw a run from: the file kept when this page asked for the
 * run, or, with none, the file as it is now.
 */
export function runSourceOf({
  kept,
  saved,
}: {
  /** The file kept when this page asked for the run, if it asked for it. */
  readonly kept: RunSource | undefined;
  /** The file as it is saved now. */
  readonly saved: RunSource;
}): RunSourceState {
  return kept === undefined
    ? { source: saved, ofThisRun: false }
    : { source: kept, ofThisRun: true };
}
