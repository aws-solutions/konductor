// SPDX-License-Identifier: Apache-2.0
import type { Session } from './types';

/** The `operationId`s of a session, or nothing when it listed none. */
export type Capabilities = Session['capabilities'];

/**
 * Whether the server serves this operation, by the `capabilities` of its
 * session.
 */
export function serves(capabilities: Capabilities, operation: string): boolean {
  // A session that lists nothing counts as serving everything: a server from
  // before the field, and a test that answers with a session of its own, send
  // no list, and greying every control for them would hide what those servers
  // do answer.
  return capabilities === undefined || capabilities.includes(operation);
}

/** What this page says about a part of Konductor that this server has not got. */
export const LIBRARY_UNAVAILABLE =
  'This version of Konductor does not have the recipe library yet.';

export const CREATE_UNAVAILABLE =
  'This version of Konductor cannot create a recipe from the page yet.';

export const LIVE_PROGRESS_UNAVAILABLE =
  'This version of Konductor does not report live progress. Open Runs to see how the run ended.';

/**
 * Why each part of the Library is unavailable on this server. A part the
 * server serves has no reason here, and the control for it stays on.
 */
export interface LibraryReasons {
  /** The list of shipped recipes, from `listLibrary`. */
  readonly list?: string;
  /** Opening one read-only, from `getLibraryWorkflow`. */
  readonly open?: string;
  /** Starting from one, from `copyLibraryWorkflow`. */
  readonly copy?: string;
}

/** The Library parts this session cannot reach, each with its reason. */
export function libraryReasonsOf(
  capabilities: Capabilities,
): LibraryReasons | undefined {
  const reasons: LibraryReasons = {
    ...(serves(capabilities, 'listLibrary')
      ? {}
      : { list: LIBRARY_UNAVAILABLE }),
    ...(serves(capabilities, 'getLibraryWorkflow')
      ? {}
      : { open: LIBRARY_UNAVAILABLE }),
    ...(serves(capabilities, 'copyLibraryWorkflow')
      ? {}
      : { copy: LIBRARY_UNAVAILABLE }),
  };
  return Object.keys(reasons).length === 0 ? undefined : reasons;
}

/** Why a recipe cannot be created from the page, when it cannot. */
export function createReasonOf(capabilities: Capabilities): string | undefined {
  return serves(capabilities, 'createWorkflow')
    ? undefined
    : CREATE_UNAVAILABLE;
}

/** Why a run cannot be watched as it goes, when it cannot. */
export function liveProgressReasonOf(
  capabilities: Capabilities,
): string | undefined {
  return serves(capabilities, 'getRunEvents')
    ? undefined
    : LIVE_PROGRESS_UNAVAILABLE;
}
