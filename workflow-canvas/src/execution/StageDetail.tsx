// SPDX-License-Identifier: Apache-2.0
import { useEffect, useId, useRef } from 'react';
import { CheckState } from './CheckState';
import type { CheckRow } from './core/run-checks';
import type { FollowedStage } from './core/run-follow';
import {
  blockedText,
  stageStateWord,
  STATE_NOT_REPORTED,
  type ReasonSentence,
  type StageDeclared,
} from './core/stage-detail';
import './stage-detail.css';

/** The checks of a stage that the caller does not pass, as one object. */
const NO_CHECKS: readonly CheckRow[] = [];

/**
 * The head of one stage of a run: its name, a pill with where it is, the
 * checks its `done_when` waits for, and why it stopped the run when it is
 * blocked. What the stage is doing and its keys sit in the tabs below it.
 */
export function StageDetail({
  stage,
  runFinished,
  reported = true,
  checks = NO_CHECKS,
  focusRequest = 0,
  reasonSentence,
  declared,
}: {
  /** The stage as `applyRunEvents` keeps it. */
  stage: FollowedStage;
  /** Whether the run has ended. */
  runFinished: boolean;
  /**
   * Whether the state shown is this run's. With `false` no state is shown:
   * the run named nothing for the stage and the file is not the run's own,
   * so the pending state it carries says nothing about the run.
   */
  reported?: boolean;
  /** The checks this stage waits for, in the order of the file. */
  checks?: readonly CheckRow[];
  /**
   * A changed non-zero value takes the keyboard to this heading. The Run view
   * asks for that when a run starts: the Run the person pressed goes with the
   * panel it was in, so without this the focus would fall to the document
   * body.
   */
  focusRequest?: number;
  /** Gives the sentence for a reason code, as the run view says it. */
  reasonSentence: ReasonSentence;
  /** What the run's own file declares for the stage, named in why it stopped. */
  declared?: StageDeclared | undefined;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const blocked = blockedText(stage, reasonSentence, declared);
  useEffect(() => {
    if (focusRequest) heading.current?.focus({ preventScroll: true });
  }, [focusRequest]);
  return (
    <section className="wf-stage-detail" aria-labelledby={headingId}>
      <div className="wf-stage-detail-head">
        {/* `tabIndex` of -1 keeps the heading out of the Tab order and lets
            the view hand it the keyboard. */}
        <h2
          ref={heading}
          className="wf-stage-detail-title"
          id={headingId}
          tabIndex={-1}
        >
          {stage.name}
        </h2>
        {reported && (
          // The state of a stage changes as the run moves on, which the one
          // live region of the page announces, so this pill is not one.
          <span className="wf-stage-state-pill" data-state={stage.status}>
            {stageStateWord(stage.status, runFinished)}
          </span>
        )}
      </div>
      {!reported && (
        <p className="wf-stage-detail-state">{STATE_NOT_REPORTED}</p>
      )}
      {checks.length > 0 && (
        <p className="wf-stage-detail-checks">
          {checks.map((check) => (
            <CheckState key={check.id} check={check} inStage />
          ))}
        </p>
      )}
      {blocked !== undefined && (
        <p className="wf-stage-detail-reason">{blocked}</p>
      )}
    </section>
  );
}
