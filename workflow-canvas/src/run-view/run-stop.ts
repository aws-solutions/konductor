// SPDX-License-Identifier: Apache-2.0

/**
 * What `POST /api/runs/{id}/stop` answered: the server saved the request
 * (202), or the run was not running by then (409 `not_running`).
 */
export type StopAnswer = 'requested' | 'not_running';

/**
 * Asks a run to stop, as `POST /api/runs/{id}/stop` does. It rejects on any
 * other refusal, on no answer, and when its signal aborts.
 */
export type StopRun = (
  runId: string,
  signal: AbortSignal,
) => Promise<StopAnswer>;

/**
 * Where the page's own ask to stop the run is. The run shows no sign that a
 * request was saved, so `requested` lasts until the run ends.
 */
export type RunStopState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'asking' }
  | { readonly kind: 'requested' }
  | { readonly kind: 'not_running' }
  | { readonly kind: 'failed'; readonly message: string };

/** What Stop run says on a server whose session does not list `stopRun`. */
export const CANNOT_STOP_RUN =
  'This version of the API has no call that stops a run. Closing the page stops the reading, not the run.';

export const STOP_ASKING = 'Asking the server to stop the run.';

// The contract allows about 12 seconds for the stage to read `blocked`.
export const STOP_REQUESTED =
  'Stop requested. The stage that is going should be stopped within about 12 seconds.';

export const STOP_NOT_RUNNING =
  'The server says the run is not going any more, so there was nothing to stop.';

/** The header of the alert of a stop the server did not take. */
export const STOP_FAILED = 'The run could not be asked to stop';

/** Whether Stop run is pressed and waits for the run to end. */
export function isStopping(state: RunStopState): boolean {
  return state.kind === 'asking' || state.kind === 'requested';
}

/**
 * The line under the header while a run goes on: why Stop run is off on a
 * server that cannot stop a run, else where the ask to stop is. A failed ask
 * has its own alert, so it has no line here.
 */
export function stopNote(
  served: boolean,
  state: RunStopState,
): string | undefined {
  if (!served) return CANNOT_STOP_RUN;
  if (state.kind === 'asking') return STOP_ASKING;
  if (state.kind === 'requested') return STOP_REQUESTED;
  if (state.kind === 'not_running') return STOP_NOT_RUNNING;
  return undefined;
}
