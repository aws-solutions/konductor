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

export const LIVE_OUTPUT_UNAVAILABLE =
  'This version of Konductor does not report the output of a stage. The state of each stage is read again while the run goes on.';

/** What the Agent view says in place of the output it will not be sent. */
export const STAGE_OUTPUT_UNAVAILABLE =
  'This version of Konductor does not report the output of a stage.';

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

// Unlike `serves`, a session that lists nothing does not count: such a server
// predates the operations this is asked about, and the page goes on as it did
// without them.
function lists(capabilities: Capabilities, operation: string): boolean {
  return capabilities?.includes(operation) === true;
}

/**
 * Whether the page may read the file a past run used. A server that does not
 * list it has the saved file drawn without asking.
 */
export function runWorkflowServed(capabilities: Capabilities): boolean {
  return lists(capabilities, 'getRunWorkflow');
}

/**
 * Whether a ready Library recipe can be run as it ships, with no copy. A
 * server that does not list it keeps the Library as it was, with no Run.
 */
export function libraryRunServed(capabilities: Capabilities): boolean {
  return lists(capabilities, 'startLibraryRun');
}

/**
 * Whether Stop run may ask a run to stop. A server that does not list it
 * keeps Stop run off, with `CANNOT_STOP_RUN` to say why.
 */
export function runStopServed(capabilities: Capabilities): boolean {
  return lists(capabilities, 'stopRun');
}

/**
 * Whether the page may answer a waiting gate. A server that does not list it
 * draws no form for one.
 */
export function stageAnswerServed(capabilities: Capabilities): boolean {
  return lists(capabilities, 'answerStage');
}

/**
 * Whether the page may read the output a stage kept. A server that does not
 * list it cannot serve that file, so the page shows the live lines only, as it
 * did before.
 */
export function stageOutputServed(capabilities: Capabilities): boolean {
  return lists(capabilities, 'getStageOutput');
}

/**
 * Whether the page may read a chosen pass of a stage's kept output. A server
 * that does not list it offers no pass choice, and the page reads the newest.
 */
export function stageOutputIterationServed(
  capabilities: Capabilities,
): boolean {
  return lists(capabilities, 'stageOutputIteration');
}

/**
 * Whether an opened halted run may be resumed. A server that does not list
 * it shows no Resume and reads no `resumed_from`, so the page is as it was.
 */
export function runResumeServed(capabilities: Capabilities): boolean {
  return lists(capabilities, 'resumeRun');
}

/**
 * Whether the Agent tab may offer a box to type to a running stage. A server
 * that does not list it shows the tab as it was before the box.
 */
export function stageInputServed(capabilities: Capabilities): boolean {
  return lists(capabilities, 'sendStageInput');
}

/**
 * Why the output of a stage cannot be shown, when it cannot. Without the
 * event stream the run is followed by reading the run itself, which reports
 * the state of every stage and no console line.
 */
export function liveOutputReasonOf(
  capabilities: Capabilities,
): string | undefined {
  return serves(capabilities, 'getRunEvents')
    ? undefined
    : LIVE_OUTPUT_UNAVAILABLE;
}
