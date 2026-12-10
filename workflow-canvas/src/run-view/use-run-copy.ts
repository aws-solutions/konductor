// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';
import type { ValidatePort } from '../designer-view/yaml-draft';
import { readRunCopy, type ReadRunWorkflow, type RunCopy } from './run-copy';

/**
 * Where the read of a run's own file is. `none` means there is none to draw:
 * nothing to read, or a read that failed, was refused or gave a copy the
 * server now rejects.
 */
export type RunCopyState =
  | { readonly kind: 'none' }
  | { readonly kind: 'reading' }
  | { readonly kind: 'read'; readonly copy: RunCopy };

const NONE: RunCopyState = { kind: 'none' };
const READING: RunCopyState = { kind: 'reading' };

// The run a read settled for, so the copy of one run is never shown for
// another while the next read is in flight.
interface Settled {
  readonly runId: string;
  readonly copy: RunCopy | undefined;
}

/**
 * Reads the file `runId` started from, once per run, through `read` and then
 * `validate`. Either one `undefined` reads nothing, which is how a server
 * that does not serve the call is left alone.
 *
 * The read in flight is aborted by the next one and by unmounting, and no
 * state is set after that. A read that fails is not tried again: the caller
 * draws the file as it is saved now, as it would without the call.
 */
export function useRunCopy({
  read,
  validate,
  runId,
}: {
  readonly read: ReadRunWorkflow | undefined;
  readonly validate: ValidatePort | undefined;
  /** The run to read, or `undefined` when there is none to read. */
  readonly runId: string | undefined;
}): RunCopyState {
  const [settled, setSettled] = useState<Settled>();

  useEffect(() => {
    if (read === undefined || validate === undefined || runId === undefined) {
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const settle = (copy: RunCopy | undefined) => {
      if (!signal.aborted) setSettled({ runId, copy });
    };
    readRunCopy(read, validate, runId, signal).then(settle, () =>
      settle(undefined),
    );
    return () => controller.abort();
  }, [read, validate, runId]);

  if (read === undefined || validate === undefined || runId === undefined) {
    return NONE;
  }
  if (settled?.runId !== runId) return READING;
  return settled.copy === undefined
    ? NONE
    : { kind: 'read', copy: settled.copy };
}
