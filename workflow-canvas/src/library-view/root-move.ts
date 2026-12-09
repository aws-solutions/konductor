// SPDX-License-Identifier: Apache-2.0
import { ApiError } from '../api/api';
import type { WorkflowDocument } from '../api/types';
import { ROOT_UNCERTAIN_CODE } from '../next-ui/next-http';

/** The message of a failure, or `fallback` when it has none. */
export function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== ''
    ? error.message
    : fallback;
}

/** The three ways a call that moves the session root can end. */
export interface RootMoveHandlers {
  onMoved: (document: WorkflowDocument) => void;
  /** The server cannot say where the root is now, so the page must reload. */
  onUncertain: (message: string) => void;
  /** The server refused, and the root stayed where it was. */
  onRefused: (message: string) => void;
}

/**
 * Settles a create or a copy, which both move the root on success. It never
 * rejects, so the caller only clears its own busy state afterwards.
 */
export async function settleRootMove(
  call: Promise<WorkflowDocument>,
  handlers: RootMoveHandlers,
  fallback: string,
): Promise<void> {
  try {
    handlers.onMoved(await call);
  } catch (error) {
    if (error instanceof ApiError && error.code === ROOT_UNCERTAIN_CODE) {
      handlers.onUncertain(error.message);
    } else {
      handlers.onRefused(messageOf(error, fallback));
    }
  }
}
