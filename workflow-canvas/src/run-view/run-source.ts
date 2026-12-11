// SPDX-License-Identifier: Apache-2.0
import type { WorkflowView } from '../api/types';
import type { RunCopy } from './run-copy';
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
   * Whether `source` is the file the run started from: the one this page kept
   * when it started the run, or the copy the server kept of it. A run with
   * neither is drawn against the file as it is now, and the view says so.
   */
  readonly ofThisRun: boolean;
  /**
   * Whether this page started the run, so the session's harness is the one
   * the run used too.
   */
  readonly startedHere: boolean;
  /**
   * Whether the server says the file saved now is not the one the run used,
   * or could not compare them. Only a copy read from the server says so.
   */
  readonly changed: boolean;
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
 * run, else the copy the server kept of it, else the file as it is now.
 */
export function runSourceOf({
  kept,
  copy,
  saved,
}: {
  /** The file kept when this page asked for the run, if it asked for it. */
  readonly kept: RunSource | undefined;
  /** The copy the server kept of the run's file, once it has been read. */
  readonly copy?: RunCopy | undefined;
  /** The file as it is saved now. */
  readonly saved: RunSource;
}): RunSourceState {
  if (kept !== undefined) {
    return { source: kept, ofThisRun: true, startedHere: true, changed: false };
  }
  if (copy !== undefined) {
    return {
      source: copy.source,
      ofThisRun: true,
      startedHere: false,
      changed: copy.changed,
    };
  }
  return {
    source: saved,
    ofThisRun: false,
    startedHere: false,
    changed: false,
  };
}
