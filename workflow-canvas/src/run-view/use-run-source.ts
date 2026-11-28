// SPDX-License-Identifier: Apache-2.0
import { useRef } from 'react';
import { runSourceOf, type RunSource, type RunSourceState } from './run-source';

// The run a file was kept for. A run started elsewhere has no file kept for
// it, and the entry then holds its id alone, so the keeping is not tried
// again on every render.
interface Kept {
  readonly runId: string;
  readonly source?: RunSource;
}

/**
 * The workflow the run being followed uses. The file is kept as it is at the
 * moment this page starts a run, and that copy is what the view draws from
 * until another run begins: a save while the run goes on must not relabel the
 * run with keys it never used.
 *
 * A run this page did not start has no such copy, and the state says the
 * file is the one saved now rather than the run's own.
 */
export function useRunSource({
  runId,
  startedHere,
  saved,
}: {
  /** The run being followed, or `undefined` when there is none. */
  readonly runId: string | undefined;
  /** Whether this page started that run, from `runStartedHere`. */
  readonly startedHere: boolean;
  /** The file as it is saved now. */
  readonly saved: RunSource;
}): RunSourceState {
  const kept = useRef<Kept | undefined>(undefined);
  if (runId === undefined) {
    kept.current = undefined;
  } else if (kept.current?.runId !== runId) {
    kept.current = { runId, ...(startedHere ? { source: saved } : {}) };
  }
  return runSourceOf({
    ...(kept.current?.source === undefined
      ? { kept: undefined }
      : { kept: kept.current.source }),
    saved,
  });
}
