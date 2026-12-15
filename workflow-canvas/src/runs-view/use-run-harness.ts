// SPDX-License-Identifier: Apache-2.0
import type { ReadRunHarness } from '../execution/core/runs-place';
import { useRunRead } from './use-run-read';

/** The harness a run used, once it has been read. */
export interface RunHarnessState {
  /** The harness of the run, or `undefined` while that is not known. */
  readonly harness: string | undefined;
}

/**
 * Reads the harness of `runId` through `read`, once per run. It is for a run
 * whose row in `GET /api/runs` has no `harness`, as an older server's rows do
 * not, since the events of a run report none: the run's own harness then
 * takes this one read of `GET /api/runs/{id}`.
 *
 * A read that fails leaves the harness unknown, as `useRunRead` does: the
 * caller says the harness is not the run's rather than waiting on it.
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
  return { harness: useRunRead({ read, runId }) };
}
