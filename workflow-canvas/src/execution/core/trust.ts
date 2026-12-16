// SPDX-License-Identifier: Apache-2.0

// The contract has the command as the only text between backticks in `fix`,
// so a `fix` with more than one pair of backticks offers no command.
const COMMAND = /^[^`]*`([^`]+)`[^`]*$/;

// The one command the page offers to copy: `konductor flow trust` and a
// workflow name, as the contract's `Name` pattern has it, or a `library/` and
// such a name, with nothing after. The text comes from the server and is meant
// for a terminal, so anything else in it, such as a `;`, a `$(...)` or a
// second line, is not offered.
const TRUST_COMMAND =
  /^konductor flow trust (?:library\/)?[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * How long `flow view` waits for a person to answer its trust question, in
 * seconds. The dialog says "about" this many; a test holds it equal to
 * `TRUST_ASK_LIMIT` in `trust_ask.rs`.
 */
export const TRUST_QUESTION_SECONDS = 12;

/**
 * Why the server refused a start for trust, as the dialog tells them apart.
 * The first eight are the values of the `reason` of a `trust_required` or
 * `trust_declined` body; `unknown` is a body with no `reason` (an older
 * server) or one this page does not know. The reason picks the line the
 * dialog says, never the server's sentence.
 */
export type TrustReason =
  | 'timed_out'
  | 'cooldown'
  | 'capped'
  | 'declined'
  | 'ended'
  | 'stopping'
  | 'cannot_ask'
  | 'locked'
  | 'unknown';

// `Error.reason` is a plain string in the contract, shared with
// `cannot_resume`, so the page keeps its own list of the trust values.
const TRUST_REASONS: Readonly<Record<string, TrustReason>> = {
  timed_out: 'timed_out',
  cooldown: 'cooldown',
  capped: 'capped',
  declined: 'declined',
  ended: 'ended',
  stopping: 'stopping',
  cannot_ask: 'cannot_ask',
  locked: 'locked',
};

/**
 * The reason of a refusal as the dialog reads it: one of the eight, or
 * `unknown` for none and for a value this page does not know.
 */
export function trustReasonOf(reason: string | undefined): TrustReason {
  return (
    (reason !== undefined && Object.hasOwn(TRUST_REASONS, reason)
      ? TRUST_REASONS[reason]
      : undefined) ?? 'unknown'
  );
}

/**
 * The command that trusts the workflow `workflowName`, for a dialog that
 * explains it before the server's own `fix` has come. It is `undefined` for a
 * name that is not a workflow name, so no text the page was given reaches a
 * terminal unchecked.
 */
export function trustCommandFor(
  workflowName: string | undefined,
): string | undefined {
  const command = `konductor flow trust ${workflowName ?? ''}`;
  return workflowName !== undefined && TRUST_COMMAND.test(command)
    ? command
    : undefined;
}

/**
 * The command in the `fix` of a `trust_required` answer, such as
 * `konductor flow trust hello`, for the person to copy and run in a terminal.
 * It is `undefined` when the `fix` has no text in backticks or more than one
 * pair, when that text is not `konductor flow trust` and a workflow name, or
 * when that name is not `workflowName`, the name of the workflow on the page.
 * An unknown `workflowName` offers no command.
 */
export function trustCommandOf(
  fix: string,
  workflowName: string | undefined,
): string | undefined {
  const command = COMMAND.exec(fix)?.[1];
  return command !== undefined &&
    workflowName !== undefined &&
    TRUST_COMMAND.test(command) &&
    command === `konductor flow trust ${workflowName}`
    ? command
    : undefined;
}
