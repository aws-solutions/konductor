// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';
import type { ReadResumedFrom } from './run-resume';

interface Read {
  readonly runId: string;
  readonly resumedFrom: string | undefined;
}

/**
 * The run that `runId` resumed, read once per run through `read`. It is
 * `undefined` while the read is in flight, when it fails, and for a run no
 * resume started. The read in flight is aborted by the next one and on
 * unmount.
 */
export function useResumedFrom({
  read,
  runId,
}: {
  /** `undefined` for a server that does not serve `resumeRun`, which reads nothing. */
  readonly read: ReadResumedFrom | undefined;
  readonly runId: string | undefined;
}): string | undefined {
  const [held, setHeld] = useState<Read>();
  useEffect(() => {
    if (read === undefined || runId === undefined) return;
    const controller = new AbortController();
    const { signal } = controller;
    void read(runId, signal)
      .then((resumedFrom) => {
        if (!signal.aborted) setHeld({ runId, resumedFrom });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [read, runId]);
  return held !== undefined && held.runId === runId
    ? held.resumedFrom
    : undefined;
}
