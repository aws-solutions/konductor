// SPDX-License-Identifier: Apache-2.0
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import CopyToClipboard from '@cloudscape-design/components/copy-to-clipboard';
import Modal from '@cloudscape-design/components/modal';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { plainText } from '../workflow/message-parts';
import {
  TRUST_QUESTION_SECONDS,
  trustCommandFor,
  trustCommandOf,
  trustReasonOf,
  type ExecutionState,
  type TerminalQuestion,
  type TrustRefusal,
} from './core';

// What the dialog is about: a refusal that came back, or a question the page
// expects in the terminal while the start is held. One modal serves both, so
// the dialog stays open when the answer of the start turns the one into the
// other.
type Shown =
  | { kind: 'waiting'; ask: TerminalQuestion }
  | { kind: 'refused'; trust: TrustRefusal };

// The command, with a button that copies it. The page never runs it.
function CommandRow({ command }: { command: string }) {
  return (
    <SpaceBetween direction="horizontal" size="xs" alignItems="center">
      <Box variant="code" data-testid="trust-command">
        {command}
      </Box>
      <CopyToClipboard
        variant="button"
        copyButtonText="Copy"
        copyButtonAriaLabel="Copy command"
        textToCopy={command}
        copySuccessText="Command copied"
        copyErrorText="The command could not be copied. Select it and copy it yourself."
      />
    </SpaceBetween>
  );
}

// The start is held while `flow view` asks in its terminal. Nothing here can
// answer that question, and a second start is refused while it is open, so
// there is no Run again: the person answers there, or waits for the question
// to end and the refusal's own text takes this place.
function WaitingBody({
  workflowName,
  where,
}: {
  workflowName: string | undefined;
  where: string;
}) {
  const command = trustCommandFor(workflowName);
  return (
    <SpaceBetween size="m">
      <Box data-testid="trust-waiting">
        {`Answer y in the flow view terminal to trust this recipe and start the run. It waits about ${TRUST_QUESTION_SECONDS} seconds.`}
      </Box>
      <Box data-testid="trust-waiting-next">
        {command !== undefined
          ? `Or, once that question ends, run this in a terminal in ${where}, then press Run again:`
          : 'Or, once that question ends, this dialog says how else to trust it.'}
      </Box>
      {command !== undefined && <CommandRow command={command} />}
      <PageNote />
    </SpaceBetween>
  );
}

// The one quiet line that says what the page cannot do. It comes last, once.
function PageNote() {
  return (
    <Box
      variant="small"
      color="text-status-inactive"
      data-testid="trust-page-note"
    >
      This page cannot trust a recipe.
    </Box>
  );
}

// What the dialog says after the reason, by what the reason allows. The two
// ways to trust always have the same names, in this order: answer y in the
// flow view terminal, or run the command in a terminal in the project folder.
// Only a question that ran out of time is asked again by Run again, so only it
// says that Run again asks again. A pause and a project in use end by
// themselves, so they say that Run again helps. A line that leads to the
// command row ends with a colon, and one with no row to lead to ends with a
// full stop.
function introOf(
  kind: 'asked-again' | 'paused' | 'stopping' | 'command-only',
  hasCommand: boolean,
  where: string,
): string {
  switch (kind) {
    case 'asked-again':
      return hasCommand
        ? `Press Run again to be asked again, and answer y. Or run this in a terminal in ${where}, then press Run again:`
        : 'Press Run again to be asked again, and answer y.';
    case 'paused':
      return hasCommand
        ? `Then press Run again, or run this in a terminal in ${where}:`
        : 'Then press Run again.';
    case 'stopping':
      return 'Start flow view again, then press Run again.';
    case 'command-only':
      return hasCommand
        ? `To run it now, run this in a terminal in ${where}, then press Run again:`
        : 'To run it now, trust it as the text below says, then press Run again:';
  }
}

// The message of a refusal reaches the page as the server's sentence followed
// by its fix. The fix has its own place in the dialog, so the sentence alone
// goes on the first line.
function whyOf(message: string, fix: string): string {
  const tail = ` ${fix}`;
  return fix !== '' && message.endsWith(tail)
    ? message.slice(0, -tail.length)
    : message;
}

function RefusedBody({
  trust,
  workflowName,
  where,
}: {
  trust: TrustRefusal;
  workflowName: string | undefined;
  where: string;
}) {
  const why = whyOf(trust.message, trust.fix);
  // The line comes from the reason the server gave, never from its sentence.
  // The terminal asks the same bytes again at once only after a question that
  // ran out of time. A pause, and a run that holds the project, end by
  // themselves, so Run again helps. A server that is stopping has nothing to
  // trust with, so it gets no command row. Any other reason, one this page
  // does not know, and none at all (an older server) leave only the command.
  const kind = ((): Parameters<typeof introOf>[0] => {
    switch (trustReasonOf(trust.reason)) {
      case 'timed_out':
        return 'asked-again';
      case 'cooldown':
      case 'locked':
        return 'paused';
      case 'stopping':
        return 'stopping';
      case 'capped':
      case 'declined':
      case 'ended':
      case 'cannot_ask':
      case 'unknown':
        return 'command-only';
    }
  })();
  const command =
    kind === 'stopping' ? undefined : trustCommandOf(trust.fix, workflowName);
  return (
    <SpaceBetween size="m">
      {/* What the server says comes first. With no question asked, as in a
            pause or at the cap, it is the only reason the person gets for what
            to do next, and it reads before the command. */}
      <Box data-testid="trust-why">{plainText(why)}</Box>
      <Box data-testid="trust-intro">
        {introOf(kind, command !== undefined, where)}
      </Box>
      {/* The command shows once, in its row, and never as a sentence. A fix
            with no command to offer shows as plain text instead, so nothing in
            it looks like a command that is ready to paste. */}
      {kind !== 'stopping' && command === undefined && trust.fix !== '' && (
        <Box data-testid="trust-fix">{plainText(trust.fix)}</Box>
      )}
      {command !== undefined && <CommandRow command={command} />}
      <PageNote />
    </SpaceBetween>
  );
}

function TrustModal({
  shown,
  workflowName,
  projectPath,
  onRunAgain,
  onClose,
}: {
  shown: Shown;
  workflowName: string | undefined;
  projectPath: string | undefined;
  onRunAgain: (goal: string) => void;
  onClose: (refusal: number) => void;
}) {
  const detail = shown.kind === 'waiting' ? shown.ask : shown.trust;
  const close = () => onClose(detail.refusal);
  // The folder the header shows, so the person knows which terminal is meant.
  const where = projectPath ?? 'the project folder';
  // The waiting dialog turning into the refused one is announced by the page's
  // one attention region (`NextRunAnnouncements`), not by a live region here.
  return (
    <Modal
      visible={detail.closed !== true}
      onDismiss={close}
      closeAriaLabel="Close the dialog"
      header="Trust this recipe to run it"
      data-testid="trust-dialog"
      footer={
        <Box float="right">
          <SpaceBetween direction="horizontal" size="xs">
            <Button variant="link" onClick={close}>
              Close
            </Button>
            {shown.kind === 'refused' && (
              <Button
                variant="primary"
                onClick={() => onRunAgain(shown.trust.goal)}
              >
                Run again
              </Button>
            )}
          </SpaceBetween>
        </Box>
      }
    >
      {shown.kind === 'waiting' ? (
        <WaitingBody workflowName={workflowName} where={where} />
      ) : (
        <RefusedBody
          trust={shown.trust}
          workflowName={workflowName}
          where={where}
        />
      )}
    </Modal>
  );
}

// What the state says the dialog is about, or `undefined` for nothing.
function shownOf(state: ExecutionState): Shown | undefined {
  if (state.phase === 'starting' && state.asking) {
    return { kind: 'waiting', ask: state.asking };
  }
  if (state.phase === 'error' && state.trust) {
    return { kind: 'refused', trust: state.trust };
  }
  return undefined;
}

/**
 * Opens on a refusal, or earlier while a start is held. A refusal is a Run
 * refused because the recipe is not trusted. The dialog shows the `fix` of
 * the server and its command, with a button that copies the command and one
 * that asks for the same run again. The command and Copy show only when the
 * command is `konductor flow trust` and `workflowName`, the name of the
 * workflow on the page, since the text comes from the server and is meant for
 * a terminal; otherwise the dialog shows the `fix` alone. The page never
 * grants trust: the person runs the command in a terminal. Closing the dialog calls `onClose` with the
 * number of the refusal and leaves the error under the Run button. The state
 * keeps it closed, so it stays closed when the tab is left and opened again;
 * a refusal that comes again opens it.
 *
 * It also opens before the refusal, while a start is held and the page
 * expects `flow view` to ask in its terminal (`state.asking`). That dialog
 * says to answer there and offers no Run again, because a second start is
 * refused while the question is open. The answer of the start closes it, or
 * turns it into the refusal's own text.
 */
export function TrustDialog({
  state,
  workflowName,
  projectPath,
  onRunAgain,
  onClose,
}: {
  state: ExecutionState;
  workflowName: string | undefined;
  /** The project folder the header shows; "the project folder" without it. */
  projectPath?: string | undefined;
  onRunAgain: (goal: string) => void;
  onClose: (refusal: number) => void;
}) {
  const shown = shownOf(state);
  if (!shown) return null;
  return (
    <TrustModal
      shown={shown}
      workflowName={workflowName}
      projectPath={projectPath}
      onRunAgain={onRunAgain}
      onClose={onClose}
    />
  );
}
