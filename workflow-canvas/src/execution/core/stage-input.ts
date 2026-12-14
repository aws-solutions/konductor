// SPDX-License-Identifier: Apache-2.0
import type { WorkflowView } from '../../api/types';
import type { FollowedStage } from './run-follow';
import { formatElapsed } from './run-progress';

/**
 * Sends one typed message to a running stage, as
 * `POST /api/runs/{id}/stages/{stage}/input` does, and resolves to how many
 * messages wait ahead of it. It rejects with the server's `ApiError` on any
 * refusal, and when its signal aborts.
 */
export type SendStageInput = (
  runId: string,
  stage: string,
  text: string,
  signal: AbortSignal,
) => Promise<number>;

/** Whether the server takes typed messages for the stage, as `getRun` last said. */
export type InputOpenRead =
  | { readonly kind: 'unread' }
  | { readonly kind: 'failed' }
  | {
      readonly kind: 'read';
      readonly open: boolean;
      readonly endsAt?: number;
      /** The stage took messages earlier and has closed its input since. */
      readonly closed?: true;
    };

/** Where the person's last message is. */
export type InputSendState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'sending' }
  | { readonly kind: 'sent'; readonly queued: number }
  /**
   * The page or the server refused it, with the server's sentence, or the
   * server gave no answer the page can read, which says it may have been sent.
   */
  | {
      readonly kind: 'refused';
      readonly message: string;
      readonly code?: string;
    };

export const INPUT_MAYBE_SENT =
  'The server gave no answer the page can read, so the message may have been sent. Check the output above before you send it again.';
export const INPUT_NOT_RUNNING =
  'The stage is not running, so it takes no message.';
export const INPUT_RECIPE_OFF =
  'The recipe does not turn on typed messages for this stage.';
export const INPUT_HARNESS_OFF =
  'Only the claude harness takes typed messages for now.';
export const INPUT_RUN_OFF =
  'This stage takes no typed messages in this run, as when the run was started in a terminal.';
export const INPUT_CLOSED =
  'The stage is ending, so it takes no more messages.';
export const INPUT_CHECKING =
  'Checking whether this stage takes typed messages.';
export const INPUT_READ_FAILED =
  'Whether this stage takes typed messages could not be read.';
/** The server's own sentence for `input_command`. */
export const INPUT_COMMAND =
  'A typed message may not start with `/` or hold an `@` that does not follow a letter or digit.';
export const INPUT_SENDING = 'Sending.';
export const INPUT_SENT = 'Sent. The agent gets it when its current step ends.';

/** The codes after which the stage takes no more messages this time. */
const CLOSING_CODES: ReadonlySet<string> = new Set([
  'stage_ending',
  'input_limit',
]);

// The server's own rule: a `/` at the start, past white space and characters a
// reader shows as nothing, or an `@` at the start or after any character that
// is not a letter or digit, could read as a command, a saved prompt or a file
// to attach. `a@b.com` passes.
// shortcut: the JavaScript Unicode tables can be older than Rust's, so a letter
// new to Unicode before `@` is refused here first; the server decides.
const COMMAND_LIKE =
  /^[\p{White_Space}\p{Default_Ignorable_Code_Point}]*\/|(^|[^\p{Alphabetic}\p{N}])@/u;

/** Whether the server would refuse `text` with `input_command`. */
export function looksLikeCommand(text: string): boolean {
  return COMMAND_LIKE.test(text);
}

/** Whether the recipe drawn has any stage that takes typed messages. */
export function recipeTakesInput(workflow: WorkflowView): boolean {
  return workflow.stages.some((stage) => stage.typed_input === true);
}

/** Whether the recipe drawn turns typed messages on for `stage`. */
export function stageTakesInput(
  workflow: WorkflowView,
  stage: string,
): boolean {
  return workflow.stages.some(
    (candidate) => candidate.name === stage && candidate.typed_input === true,
  );
}

/**
 * Why the box is off, or `undefined` when a message can be sent. The page
 * rules come first, then what the server last said: it alone knows whether
 * this server started the run and whether the agent can take a message.
 */
export function inputOffReason({
  stage,
  turnedOn,
  harness,
  read,
  send,
}: {
  readonly stage: Pick<FollowedStage, 'status'>;
  readonly turnedOn: boolean;
  readonly harness: string;
  readonly read: InputOpenRead;
  readonly send: InputSendState;
}): string | undefined {
  if (stage.status !== 'running') return INPUT_NOT_RUNNING;
  if (!turnedOn) return INPUT_RECIPE_OFF;
  if (send.kind === 'refused' && CLOSING_CODES.has(send.code ?? '')) {
    return send.message;
  }
  if (read.kind === 'unread') return INPUT_CHECKING;
  if (read.kind === 'failed') return INPUT_READ_FAILED;
  if (read.open) return undefined;
  if (read.closed) return INPUT_CLOSED;
  return harness === 'claude' ? INPUT_RUN_OFF : INPUT_HARNESS_OFF;
}

/** What the status line says of the last message, or nothing before one. */
export function inputStatusText(send: InputSendState): string | undefined {
  switch (send.kind) {
    case 'idle':
      return undefined;
    case 'sending':
      return INPUT_SENDING;
    case 'sent':
      return send.queued === 0
        ? INPUT_SENT
        : `Queued behind ${send.queued} ${send.queued === 1 ? 'message' : 'messages'}. They all reach the agent when its current step ends.`;
    case 'refused':
      return send.message;
  }
}

/** The time left on the stage, as `Time left 4:59`, when the server gave one. */
export function inputTimeLeft(
  read: InputOpenRead,
  nowMs: number,
): string | undefined {
  if (read.kind !== 'read' || !read.open || read.endsAt === undefined) {
    return undefined;
  }
  return `Time left ${formatElapsed(read.endsAt - nowMs)}`;
}
