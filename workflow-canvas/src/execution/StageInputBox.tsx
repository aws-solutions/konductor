// SPDX-License-Identifier: Apache-2.0
import Button from '@cloudscape-design/components/button';
import Textarea, {
  type TextareaProps,
} from '@cloudscape-design/components/textarea';
import { useId, useRef, useState } from 'react';
import type { FollowedStage } from './core/run-follow';
import {
  inputOffReason,
  inputStatusText,
  inputTimeLeft,
} from './core/stage-input';
import { useStageInput, type StageInputPorts } from './use-stage-input';

const ROWS = 2;

/**
 * The box under the stage's output where a person types to its agent. It is
 * on only while the server says the stage takes typed messages, and says why
 * when it is off. What is sent shows in the output above as the server's
 * `[input]` lines, so the box echoes nothing itself. Enter sends, and
 * Shift+Enter starts a new line.
 */
export function StageInputBox({
  ports,
  runId,
  stage,
  turnedOn,
  harness,
  nowMs,
}: {
  readonly ports: StageInputPorts;
  readonly runId: string | undefined;
  readonly stage: FollowedStage;
  /** Whether the recipe drawn turns typed messages on for this stage. */
  readonly turnedOn: boolean;
  /** The harness of the run, which names why a stage takes no message. */
  readonly harness: string;
  readonly nowMs: number;
}) {
  // The draft is kept with the stage it was typed for, so a switch to another
  // stage shows an empty box. A `key` on the box would do it too, but its
  // unmount would abort a send in flight.
  const draftKey = `${runId ?? ''}:${stage.name}`;
  const [draft, setDraft] = useState({ key: draftKey, text: '' });
  const text = draft.key === draftKey ? draft.text : '';
  const setText = (next: string) => setDraft({ key: draftKey, text: next });
  const box = useRef<TextareaProps.Ref>(null);
  const noteId = useId();
  const input = useStageInput({
    ports,
    runId,
    stage: stage.name,
    active: stage.status === 'running' && turnedOn,
  });
  const off = inputOffReason({
    stage,
    turnedOn,
    harness,
    read: input.read,
    send: input.send,
  });
  const sending = input.send.kind === 'sending';
  const status = inputStatusText(input.send);
  // A refusal that turned the box off is said once, in the live status line.
  const saidAsStatus = off !== undefined && off === status;
  const timeLeft =
    off === undefined ? inputTimeLeft(input.read, nowMs) : undefined;
  const submit = () => {
    if (off !== undefined || sending || text.trim() === '') return;
    const sent = text;
    const at = draftKey;
    // Only the part that was sent goes, so text typed meanwhile stays and is
    // not sent twice.
    input.submit(sent, () =>
      setDraft((now) =>
        now.key === at && now.text.startsWith(sent)
          ? { key: at, text: now.text.slice(sent.length) }
          : now,
      ),
    );
    box.current?.focus();
  };
  return (
    <section className="wf-stage-input" data-testid="run-stage-input">
      <Textarea
        ref={box}
        value={text}
        rows={ROWS}
        // Read-only, not disabled, so a refusal that turns it off leaves the
        // keyboard in the box rather than on the page body.
        readOnly={off !== undefined}
        ariaLabel={`Message to the agent of ${stage.name}`}
        ariaDescribedby={noteId}
        placeholder={
          off === undefined
            ? 'Type to the agent. Enter sends, Shift+Enter adds a line.'
            : undefined
        }
        onChange={({ detail }) => setText(detail.value)}
        onKeyDown={(event) => {
          const { key, shiftKey, isComposing } = event.detail;
          // Safari ends a composition with an Enter whose keyCode is 229 and
          // whose isComposing is false.
          const composing = isComposing || event.detail.keyCode === 229;
          if (key !== 'Enter' || shiftKey || composing) return;
          event.preventDefault();
          submit();
        }}
      />
      <div className="wf-stage-input-foot">
        <p className="wf-stage-note" id={noteId}>
          {saidAsStatus
            ? ''
            : (off ??
              timeLeft ??
              'It reaches the agent when its current step ends.')}
        </p>
        <Button
          data-testid="run-stage-input-send"
          disabled={off !== undefined || sending || text.trim() === ''}
          onClick={submit}
        >
          Send
        </Button>
      </div>
      <p
        className="wf-stage-note"
        role="status"
        aria-live="polite"
        data-testid="run-stage-input-status"
      >
        {status ?? ''}
      </p>
    </section>
  );
}
