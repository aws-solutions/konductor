// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';

/** Reads one thing of a run. It must reject when its signal aborts. */
export type ReadOfRun<T> = (runId: string, signal: AbortSignal) => Promise<T>;

// The run a value was read for, so the value of one run is never shown for
// another while the next read is still in flight.
interface Read<T> {
  readonly runId: string;
  readonly value: T;
}

/**
 * Reads one thing of `runId` through `read`, once per run, and gives it, or
 * `undefined` until a read for this run has answered. It reads nothing while
 * `read` or `runId` is `undefined`.
 *
 * The read in flight is aborted by the next one and by unmounting, and no
 * state is set after that. A read that fails leaves the value unknown and is
 * not tried again.
 */
export function useRunRead<T>({
  read,
  runId,
}: {
  readonly read: ReadOfRun<T> | undefined;
  readonly runId: string | undefined;
}): T | undefined {
  const [held, setHeld] = useState<Read<T>>();

  useEffect(() => {
    if (read === undefined || runId === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    void read(runId, signal)
      .then((value) => {
        if (!signal.aborted) setHeld({ runId, value });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [read, runId]);

  return held !== undefined && held.runId === runId ? held.value : undefined;
}
