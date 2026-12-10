// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';
import type { ReadRunHarness } from '../execution/core/runs-place';

/** The harness a run used, once it has been read. */
export interface RunHarnessState {
  /** The harness of the run, or `undefined` while that is not known. */
  readonly harness: string | undefined;
}

// The run a harness was read for, so the harness of one run is never shown
// for another while the next read is still in flight.
interface Read {
  readonly runId: string;
  readonly harness: string;
}

/**
 * Reads the harness of `runId` through `read`, once per run. It is for a run
 * whose row in `GET /api/runs` has no `harness`, as an older server's rows do
 * not, since the events of a run report none: the run's own harness then
 * takes this one read of `GET /api/runs/{id}`.
 *
 * The read in flight is aborted by the next one and by unmounting, and no
 * state is set after that. A read that fails leaves the harness unknown, and
 * is not tried again: the caller says the harness is not the run's rather
 * than waiting on it.
 */
export function useRunHarness({
  read,
  runId,
}: {
  /** `undefined` without a session, which reads nothing. */
  readonly read: ReadRunHarness | undefined;
  /** The run to read, or `undefined` when there is none to read. */
  readonly runId: string | undefined;
}): RunHarnessState {
  const [held, setHeld] = useState<Read>();

  useEffect(() => {
    if (read === undefined || runId === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    void read(runId, signal)
      .then((harness) => {
        if (!signal.aborted) setHeld({ runId, harness });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [read, runId]);

  return {
    harness:
      held !== undefined && held.runId === runId ? held.harness : undefined,
  };
}
