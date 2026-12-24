// SPDX-License-Identifier: Apache-2.0
import Button from '@cloudscape-design/components/button';
import FormField from '@cloudscape-design/components/form-field';
import Textarea from '@cloudscape-design/components/textarea';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  answerOf,
  GATE_NOT_OPEN,
  GATE_UNVERIFIED,
  GATE_SENDING,
  GATE_SENT,
  gateTakesAnswer,
  NOTHING_HELD,
  gateTimeLeft,
  inputAnswer,
  reviewAnswer,
  shownGateText,
  textProblem,
  type GateSendState,
} from './core/gate-form';
import { UNVERIFIED_KIND } from './core/gate-rules';
import type { FollowedStage } from './core/run-follow';
import { useGateAnswer, type GatePanelPorts } from './use-gate-answer';
import './gate-form.css';

function statusText(send: GateSendState): string {
  switch (send.kind) {
    case 'sending':
      return GATE_SENDING;
    case 'sent':
      return GATE_SENT;
    case 'refused':
      return send.message;
    case 'idle':
    case 'unverified':
      return '';
  }
}

/**
 * What a stage that waits says when the server could not check the workflow of its run: it waits for a person, and
 * this page has no form for it. The panel draws it when the followed stage has the kind `unknown`. A form that learns it
 * from its own read, or from a refused answer, draws the same words inside itself, with the keyboard on the note.
 */
export function GateUnverified({
  stage,
  nowMs,
}: {
  readonly stage: FollowedStage;
  /** The page's clock, or `undefined` when it has none, so no time is said. */
  readonly nowMs: number | undefined;
}) {
  const timeLeft =
    nowMs === undefined ? undefined : gateTimeLeft(stage.waitEndsAt, nowMs);
  return (
    <section
      className="wf-gate-form"
      aria-label={`Stage ${stage.name}, waiting for a person`}
    >
      <p className="wf-gate-pill">waiting for a person</p>
      {/* Plain text, as it is read with the panel: a region that is added already full is not announced. */}
      <p className="wf-stage-note" data-testid="run-gate-unverified">
        {GATE_UNVERIFIED}
      </p>
      {timeLeft !== undefined && (
        <p className="wf-stage-note" data-testid="run-gate-time">
          {timeLeft}
        </p>
      )}
    </section>
  );
}

/**
 * What a stage that waits for a person asks, and the controls that answer it. A review shows Approve and Reject,
 * with a note field when the stage declares a note path. An input shows one field for each question. The controls
 * are drawn only when the server says it can take the answer. What was typed stays after a refusal, and goes only
 * when the stage stops waiting.
 */
export function GateForm({
  ports,
  runId,
  stage,
  nowMs,
}: {
  readonly ports: GatePanelPorts;
  readonly runId: string | undefined;
  /** A stage that waits, as the follower keeps it. */
  readonly stage: FollowedStage;
  readonly nowMs: number;
}) {
  // What was typed and the state of the last answer are kept by the floor, with the stage and pass they are of.
  const draftKey = `${runId ?? ''}:${stage.name}:${stage.iteration ?? 1}`;
  const { note, answers, send: held } = ports.held[draftKey] ?? NOTHING_HELD;
  const { gate, readFailure, send, submit } = useGateAnswer({
    ports,
    runId,
    stage,
    send: held,
    setSend: (value) => ports.hold(draftKey, { send: value }),
  });
  const timeLeft = gateTimeLeft(stage.waitEndsAt, nowMs);
  const text = statusText(send);
  // No button is turned off by an answer, so the keyboard stays where it was; `submit` sends nothing a second time.
  // A form that goes with the keyboard inside it (its answer was taken, or the wait ended) hands the keyboard on.
  // Which button was pressed, so only that one shows it is busy.
  const [pressed, setPressed] = useState<'approve' | 'reject' | 'send'>();
  const root = useRef<HTMLElement>(null);
  const leave = useRef(ports.onLeave);
  leave.current = ports.onLeave;
  useLayoutEffect(() => {
    const section = root.current;
    return () => {
      if (section?.contains(document.activeElement)) leave.current();
    };
  }, []);
  const sending = send.kind === 'sending';
  const sent = send.kind === 'sent';
  // A button that is off keeps the keyboard and says why: the answer is taken, or a text is too long.
  const off = (taken: boolean, problem: string | undefined) =>
    taken || problem !== undefined
      ? { disabled: true, disabledReason: taken ? GATE_SENT : problem }
      : {};
  const unverified = gate?.kind === UNVERIFIED_KIND;
  // A refused answer takes the buttons away, so the keyboard goes to the note that says why.
  const noted = useRef<HTMLParagraphElement>(null);
  const wasPressed = pressed !== undefined;
  useEffect(() => {
    if (unverified && wasPressed) noted.current?.focus();
  }, [unverified, wasPressed]);
  return (
    <section
      ref={root}
      className="wf-gate-form"
      data-testid="run-gate-form"
      aria-label={
        unverified
          ? `Stage ${stage.name}, waiting for a person`
          : `Gate ${stage.name}, waiting for you`
      }
    >
      <p className="wf-gate-pill">
        {unverified ? 'waiting for a person' : 'waiting for you'}
      </p>
      {gate === undefined ? (
        <p className="wf-stage-note" data-testid="run-gate-reading">
          {readFailure ?? 'Reading what this gate asks.'}
        </p>
      ) : unverified ? (
        <p
          ref={noted}
          tabIndex={-1}
          className="wf-stage-note"
          role="status"
          data-testid="run-gate-unverified"
        >
          {GATE_UNVERIFIED}
        </p>
      ) : (
        <>
          {gate.outcome !== undefined && (
            <p className="wf-gate-outcome" data-testid="run-gate-outcome">
              {shownGateText(gate.outcome)}
            </p>
          )}
          <p className="wf-gate-instruction" data-testid="run-gate-instruction">
            {shownGateText(gate.instruction ?? '')}
          </p>
          {!gateTakesAnswer(gate) && (
            <p className="wf-stage-note" data-testid="run-gate-not-open">
              {GATE_NOT_OPEN}
            </p>
          )}
          {gateTakesAnswer(gate) && gate.kind === 'human_review' && (
            <div className="wf-gate-controls">
              {gate.notePath !== undefined && (
                <FormField
                  label="Note"
                  description={`Written to ${gate.notePath}`}
                  errorText={textProblem(note)}
                >
                  <Textarea
                    value={note}
                    rows={3}
                    readOnly={sending || sent}
                    onChange={({ detail }) =>
                      ports.hold(draftKey, { note: detail.value })
                    }
                  />
                </FormField>
              )}
              <div className="wf-gate-buttons">
                <Button
                  variant="primary"
                  data-testid="run-gate-approve"
                  loading={sending && pressed === 'approve'}
                  {...off(sent, textProblem(note))}
                  onClick={() => {
                    setPressed('approve');
                    submit(reviewAnswer(gate, 'approve', note));
                  }}
                >
                  Approve
                </Button>
                <Button
                  data-testid="run-gate-reject"
                  loading={sending && pressed === 'reject'}
                  {...off(sent, textProblem(note))}
                  onClick={() => {
                    setPressed('reject');
                    submit(reviewAnswer(gate, 'reject', note));
                  }}
                >
                  Reject
                </Button>
              </div>
            </div>
          )}
          {gateTakesAnswer(gate) && gate.kind === 'human_input' && (
            <div className="wf-gate-controls">
              {(gate.questions ?? []).map((question) => (
                <FormField
                  key={question.name}
                  label={question.name}
                  description={`Written to ${question.path}`}
                  errorText={textProblem(answerOf(answers, question.name))}
                >
                  <Textarea
                    value={answerOf(answers, question.name)}
                    rows={3}
                    readOnly={sending || sent}
                    onChange={({ detail }) =>
                      ports.hold(draftKey, {
                        answers: { ...answers, [question.name]: detail.value },
                      })
                    }
                  />
                </FormField>
              ))}
              <div className="wf-gate-buttons">
                <Button
                  variant="primary"
                  data-testid="run-gate-send"
                  loading={sending && pressed === 'send'}
                  {...off(
                    sent,
                    (gate.questions ?? [])
                      .map((question) =>
                        textProblem(answerOf(answers, question.name)),
                      )
                      .find((problem) => problem !== undefined),
                  )}
                  onClick={() => {
                    setPressed('send');
                    submit(inputAnswer(gate, answers));
                  }}
                >
                  Send
                </Button>
              </div>
            </div>
          )}
        </>
      )}
      {timeLeft !== undefined && (
        <p className="wf-stage-note" data-testid="run-gate-time">
          {timeLeft}
        </p>
      )}
      <div data-testid="run-gate-status">
        {/* Two regions, so that a refusal is an alert of its own and is not a change of role of a region already there. */}
        <p className="wf-stage-note" role="status" aria-live="polite">
          {send.kind === 'refused' ? '' : text}
        </p>
        {send.kind === 'refused' && (
          <p className="wf-stage-note" role="alert">
            {text}
          </p>
        )}
      </div>
    </section>
  );
}
