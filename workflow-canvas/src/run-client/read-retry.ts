// SPDX-License-Identifier: Apache-2.0
import type { Scheduler } from '../execution/core/ports';

/** The wait after the first failed call. It doubles with each failure. */
export const RETRY_FIRST_MS = 1000;

/** The longest wait between two failed calls. */
export const RETRY_MAX_MS = 16_000;

/** How many calls in a row may fail before a follower gives up. */
export const MAX_FAILURES_IN_A_ROW = 8;

/** The wait before the call after `failures` failures in a row. */
export function retryDelay(failures: number): number {
  return Math.min(RETRY_FIRST_MS * 2 ** (failures - 1), RETRY_MAX_MS);
}

/**
 * Runs `call` with a signal that aborts when `outer` does or when `limitMs`
 * passes, so a server that never answers does not hold a follower for ever.
 * It leaves no wait or listener behind.
 */
export async function withLimit<T>(
  scheduler: Scheduler,
  outer: AbortSignal,
  limitMs: number,
  call: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (outer.aborted) stop();
  outer.addEventListener('abort', stop, { once: true });
  void scheduler.wait(limitMs, controller.signal).then(stop);
  try {
    return await call(controller.signal);
  } finally {
    stop();
    outer.removeEventListener('abort', stop);
  }
}
