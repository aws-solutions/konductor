// SPDX-License-Identifier: Apache-2.0
import Button from '@cloudscape-design/components/button';
import FormField from '@cloudscape-design/components/form-field';
import Input, { type InputProps } from '@cloudscape-design/components/input';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { useEffect, useRef, useState } from 'react';
import { DropPanel } from '../chrome/DropPanel';
import { GOAL_MAX_LENGTH, goalProblem } from '../execution/core/goal';
import type { RunSummaryRow } from '../execution/core/run-history';
import { ParamFields } from './ParamFields';
import type { ParamBox } from './run-params';
import { joinedGoalSentence, startsOnEnter } from './run-start';
import { CANNOT_STOP_RUN, type RunStopState } from './run-stop';

const GOAL_DESCRIPTION =
  'What the run should achieve. Every agent stage is given it.';

/**
 * Run in the page header, with the goal of the run behind it. Run opens a
 * panel with the Goal box, a box for each param the recipe declares and the
 * button that starts the run; Enter in the Goal box starts it too. While a
 * run goes on, the same place holds Stop run, which asks the server to stop
 * it, or on a server that cannot stop a run is off and says why.
 *
 * A start that the server refuses leaves the panel open, with the refusal on
 * the page and the typed values still in their boxes; a start the server
 * takes closes it, and the Run view takes the keyboard to the Agent view's
 * heading, the thing a person watches the run by.
 *
 * With `openOnShow` it is drawn with the panel open, as Run in Design asks,
 * and calls `onShown` so the next time it is drawn it is shut again.
 */
export function RunGoalMenu({
  goal,
  params,
  ofThisRun,
  joinedRun,
  touched,
  canStart,
  disabledReason,
  running,
  stopServed,
  stopState,
  onGoal,
  onParam,
  onStart,
  onStop,
  openOnShow = false,
  onShown,
}: {
  goal: string;
  params: readonly ParamBox[];
  /** Whether the goal shown is the goal of the run being followed. */
  ofThisRun: boolean;
  /** The row of the past runs for that run when `ofThisRun` is false. */
  joinedRun: RunSummaryRow | undefined;
  /** Whether the person has typed a goal or asked for a run. */
  touched: boolean;
  canStart: boolean;
  disabledReason: string | undefined;
  /** Whether a run is going, so the header offers Stop run instead. */
  running: boolean;
  /** Whether the server can be asked to stop a run. */
  stopServed: boolean;
  /** Where the ask to stop the run is. */
  stopState: RunStopState;
  onGoal: (goal: string) => void;
  onParam: (name: string, text: string) => void;
  onStart: () => void;
  onStop: () => void;
  /** Whether it is drawn with the goal panel open. */
  openOnShow?: boolean;
  /** Told once it has been drawn after `openOnShow`. */
  onShown?: () => void;
}) {
  // A run that is going has Stop run here, so there is no panel to open.
  const [open, setOpen] = useState(openOnShow && !running);
  const goalBox = useRef<InputProps.Ref>(null);
  // The view switch moves the keyboard to the Run tab as the view changes,
  // after the box's own autofocus, so the box takes it back here.
  useEffect(() => {
    if (!openOnShow) return;
    goalBox.current?.focus();
    onShown?.();
  }, [openOnShow, onShown]);
  const wasRunning = useRef(running);
  const stopHasFocus = useRef(false);
  const [runFocus, setRunFocus] = useState(0);
  // A start the server took replaces Run with Stop run, so the panel closes.
  // The keyboard is not sent to that Stop run: on a server that cannot stop
  // a run it is disabled and cannot hold focus. The Run view moves the
  // keyboard to the Agent view's heading instead. When the run ends while
  // Stop run holds the keyboard, Run takes its place and the keyboard with
  // it, as the focused button leaves the page.
  useEffect(() => {
    if (running && !wasRunning.current) {
      setOpen(false);
      setRunFocus(0);
    }
    if (!running && wasRunning.current && stopHasFocus.current) {
      stopHasFocus.current = false;
      setRunFocus((request) => request + 1);
    }
    wasRunning.current = running;
  }, [running]);
  // An untouched box of a recipe with no default goal and no outcome is
  // empty because nothing has been typed yet, not because the person emptied
  // it, so it is not marked wrong. The disabled reason on Run already says a
  // goal is needed.
  const problem = touched ? goalProblem(goal) : undefined;
  if (running && !stopServed) {
    return (
      <Button
        disabled
        // Not `disabledReason`: that draws a Cloudscape tooltip into a
        // portal at the end of the document, which lands outside every
        // landmark of the page and covers the panel beside it while this
        // control holds the keyboard. The sentence is on the page instead,
        // in the view, where it is read without hovering anything.
        nativeButtonAttributes={{ title: CANNOT_STOP_RUN }}
        data-testid="run-stop"
        iconName="close"
      >
        Stop run
      </Button>
    );
  }
  if (running) {
    const asking = stopState.kind === 'asking';
    // `loading` keeps the button focusable and ignores a press, so the
    // keyboard stays where the person pressed it. The run view says what the
    // ask is waiting on. The span only hears where the keyboard is, and
    // `display: contents` keeps it out of the layout.
    return (
      <span
        style={{ display: 'contents' }}
        onFocus={() => {
          stopHasFocus.current = true;
        }}
        onBlur={() => {
          stopHasFocus.current = false;
        }}
      >
        <Button
          loading={asking}
          data-testid="run-stop"
          iconName="close"
          onClick={onStop}
        >
          {asking ? 'Stopping' : 'Stop run'}
        </Button>
      </span>
    );
  }
  return (
    <DropPanel
      label="Run"
      variant="primary"
      open={open}
      onOpen={setOpen}
      focusRequest={runFocus}
      testId="run-open-goal"
      panelTestId="run-goal-panel"
    >
      <SpaceBetween size="s">
        <FormField
          label="Goal"
          description={
            ofThisRun ? GOAL_DESCRIPTION : joinedGoalSentence(joinedRun)
          }
          constraintText={`At most ${GOAL_MAX_LENGTH} characters.`}
          errorText={ofThisRun ? problem : undefined}
        >
          {/* The goal of a run this page did not start stays out of the
              box, so a goal the server cut is never sent again as if whole. */}
          <Input
            ref={goalBox}
            value={ofThisRun ? goal : ''}
            placeholder={ofThisRun || joinedRun ? undefined : 'Not known'}
            readOnly={!ofThisRun}
            autoFocus
            onChange={({ detail }) => onGoal(detail.value)}
            onKeyDown={({ detail }) => {
              if (startsOnEnter(detail) && canStart) onStart();
            }}
          />
        </FormField>
        <ParamFields params={params} readOnly={!ofThisRun} onParam={onParam} />
        <Button
          variant="primary"
          disabled={!canStart}
          disabledReason={disabledReason}
          data-testid="run-start"
          onClick={onStart}
        >
          Run
        </Button>
      </SpaceBetween>
    </DropPanel>
  );
}
