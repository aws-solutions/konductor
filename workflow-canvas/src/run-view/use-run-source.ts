// SPDX-License-Identifier: Apache-2.0
import { useRef } from 'react';
import type { RunCopy } from './run-copy';
import { runSourceOf, type RunSource, type RunSourceState } from './run-source';

// The run a file was kept for. A run started elsewhere has no file kept for
// it, and the entry then holds its id alone, so the keeping is not tried
// again on every render.
interface Kept {
  readonly runId: string;
  readonly source?: RunSource;
}

/**
 * The workflow the run being followed uses. The file is kept as it is the
 * moment this page asks for a run, and that copy is what the view draws from
 * until another run begins: a save while the run goes on must not relabel the
 * run with keys it never used.
 *
 * The copy is taken when the start is asked for, not when the server answers
 * it. `POST /api/run` can be in flight for as long as the server takes, Save
 * stays available while it is, and the file the run reads is the one on disk
 * when the request goes out; a save that lands while the page waits for the
 * run id must not become that run's file.
 *
 * A run this page did not start has no such copy. It is drawn from `copy`,
 * the file the server kept for it, once that has been read, and otherwise
 * the state says the file is the one saved now rather than the run's own.
 */
export function useRunSource({
  runId,
  startRequested,
  startedHere,
  copy,
  saved,
}: {
  /** The run being followed, or `undefined` when there is none. */
  readonly runId: string | undefined;
  /**
   * Whether a start this page asked for is in flight, from
   * `runStartRequested`. The file is kept while it is.
   */
  readonly startRequested: boolean;
  /** Whether this page started that run, from `runStartedHere`. */
  readonly startedHere: boolean;
  /** The copy the server kept of the run's file, once it has been read. */
  readonly copy?: RunCopy | undefined;
  /** The file as it is saved now. */
  readonly saved: RunSource;
}): RunSourceState {
  const kept = useRef<Kept | undefined>(undefined);
  // The file as it was when the start went out, held until the run it belongs
  // to has an id. The first render of a start keeps it; later renders of the
  // same start leave it alone, so a save in between cannot replace it.
  const asked = useRef<RunSource | undefined>(undefined);
  if (startRequested) {
    asked.current ??= saved;
  } else if (runId === undefined) {
    // The start failed, was refused or was never made: nothing to attach the
    // file to, and the next start keeps its own.
    asked.current = undefined;
  }
  if (runId === undefined) {
    kept.current = undefined;
  } else if (kept.current?.runId !== runId) {
    const source = startedHere ? (asked.current ?? saved) : undefined;
    kept.current = { runId, ...(source === undefined ? {} : { source }) };
    asked.current = undefined;
  }
  return runSourceOf({
    ...(kept.current?.source === undefined
      ? { kept: undefined }
      : { kept: kept.current.source }),
    copy,
    saved,
  });
}
