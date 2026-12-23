// SPDX-License-Identifier: Apache-2.0
import Button from '@cloudscape-design/components/button';
import FormField from '@cloudscape-design/components/form-field';
import Textarea from '@cloudscape-design/components/textarea';
import { useId, useState } from 'react';
import {
  answersFilled,
  GATE_NOT_OPEN,
  GATE_SENDING,
  GATE_SENT,
  gateTakesAnswer,
  gateTimeLeft,
  inputAnswer,
  reviewAnswer,
  shownGateText,
  type GateSendState,
} from './core/gate-form';
import type { FollowedStage } from './core/run-follow';
import { useGateAnswer, type GatePorts } from './use-gate-answer';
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
      return '';
  }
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
  readonly ports: GatePorts;
  readonly runId: string | undefined;
  /** A stage that waits, as the follower keeps it. */
  readonly stage: FollowedStage;
  readonly nowMs: number;
}) {
  const heading = useId();
  const { gate, readFailure, send, submit } = useGateAnswer({
    ports,
    runId,
    stage,
  });
  // What was typed is kept with the stage and pass it was typed for.
  const draftKey = `${runId ?? ''}:${stage.name}:${stage.iteration ?? 1}`;
  const [draft, setDraft] = useState<{
    key: string;
    note: string;
    answers: Readonly<Record<string, string>>;
  }>({ key: draftKey, note: '', answers: {} });
  const note = draft.key === draftKey ? draft.note : '';
  const answers = draft.key === draftKey ? draft.answers : {};
  const timeLeft = gateTimeLeft(stage.waitEndsAt, nowMs);
  const text = statusText(send);
  const done = send.kind === 'sending' || send.kind === 'sent';
  return (
    <section
      className="wf-gate-form"
      data-testid="run-gate-form"
      aria-labelledby={heading}
    >
      <p className="wf-gate-pill" id={heading}>
        waiting for you
      </p>
      {gate === undefined ? (
        <p className="wf-stage-note" data-testid="run-gate-reading">
          {readFailure ?? 'Reading what this gate asks.'}
        </p>
      ) : (
        <>
          {gate.outcome !== undefined && (
            <p className="wf-gate-outcome" data-testid="run-gate-outcome">
              {shownGateText(gate.outcome)}
            </p>
          )}
          <p className="wf-gate-instruction" data-testid="run-gate-instruction">
            {gate.instruction}
          </p>
          {gate.answerOpen === false && (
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
                >
                  <Textarea
                    value={note}
                    rows={3}
                    disabled={done}
                    onChange={({ detail }) =>
                      setDraft({ key: draftKey, note: detail.value, answers })
                    }
                  />
                </FormField>
              )}
              <div className="wf-gate-buttons">
                <Button
                  variant="primary"
                  data-testid="run-gate-approve"
                  disabled={done}
                  onClick={() => submit(reviewAnswer(gate, 'approve', note))}
                >
                  Approve
                </Button>
                <Button
                  data-testid="run-gate-reject"
                  disabled={done}
                  onClick={() => submit(reviewAnswer(gate, 'reject', note))}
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
                >
                  <Textarea
                    value={answers[question.name] ?? ''}
                    rows={3}
                    disabled={done}
                    onChange={({ detail }) =>
                      setDraft({
                        key: draftKey,
                        note,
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
                  disabled={done || !answersFilled(gate, answers)}
                  onClick={() => submit(inputAnswer(gate, answers))}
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
      <p
        className="wf-stage-note"
        role="status"
        aria-live="polite"
        data-testid="run-gate-status"
      >
        {text}
      </p>
    </section>
  );
}
