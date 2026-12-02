// SPDX-License-Identifier: Apache-2.0
import Button, { type ButtonProps } from '@cloudscape-design/components/button';
import FormField from '@cloudscape-design/components/form-field';
import Input from '@cloudscape-design/components/input';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { useEffect, useRef, useState } from 'react';
import { DropPanel } from '../chrome/DropPanel';
import { GOAL_MAX_LENGTH, goalProblem } from '../execution/core/goal';
import { ParamFields } from './ParamFields';
import type { ParamBox } from './run-params';
import { startsOnEnter } from './run-start';

const NO_GOAL_OF_JOINED_RUN =
  'This run was already going, so its goal is not known here.';

const GOAL_DESCRIPTION =
  'What the run should achieve. Every stage is given it.';

// This version of the API has no call that stops a run: `POST /api/run`
// starts one and the events are read until it ends. Stop run says so rather
// than offering a button that could only pretend, and nothing here closes a
// run the server is still working on.
export const CANNOT_STOP_RUN =
  'This version of the API has no call that stops a run. Closing the page stops the reading, not the run.';

/**
 * Run in the page header, with the goal of the run behind it. Run opens a
 * panel with the Goal box, a box for each param the recipe declares and the
 * button that starts the run; Enter in the Goal box starts it too. While a
 * run goes on, the same place holds Stop run, which says why it cannot.
 *
 * A start that the server refuses leaves the panel open, with the refusal on
 * the page and the typed values still in their boxes; a start the server
 * takes puts the keyboard on Stop run, which is what stands in Run's place
 * from then on.
 */
export function RunGoalMenu({
  goal,
  params,
  ofThisRun,
  touched,
  canStart,
  disabledReason,
  running,
  onGoal,
  onParam,
  onStart,
}: {
  goal: string;
  params: readonly ParamBox[];
  /** Whether the goal shown is the goal of the run being followed. */
  ofThisRun: boolean;
  /** Whether the person has typed a goal or asked for a run. */
  touched: boolean;
  canStart: boolean;
  disabledReason: string | undefined;
  /** Whether a run is going, so the header offers Stop run instead. */
  running: boolean;
  onGoal: (goal: string) => void;
  onParam: (name: string, text: string) => void;
  onStart: () => void;
}) {
  const [open, setOpen] = useState(false);
  const stop = useRef<ButtonProps.Ref>(null);
  const wasRunning = useRef(running);
  // A start the server took replaces Run with Stop run. The keyboard was on
  // the Run inside the panel, which goes with it, so it is moved to the
  // control that takes its place rather than left on the document.
  useEffect(() => {
    if (running && !wasRunning.current) {
      setOpen(false);
      stop.current?.focus();
    }
    wasRunning.current = running;
  }, [running]);
  // An untouched box of a recipe with no default goal is empty because
  // nothing has been typed yet, not because the person emptied it, so it is
  // not marked wrong. The disabled reason on Run already says a goal is
  // needed.
  const problem = touched ? goalProblem(goal) : undefined;
  if (running) {
    return (
      <Button
        ref={stop}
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
  return (
    <DropPanel
      label="Run"
      variant="primary"
      open={open}
      onOpen={setOpen}
      testId="run-open-goal"
      panelTestId="run-goal-panel"
    >
      <SpaceBetween size="s">
        <FormField
          label="Goal"
          description={ofThisRun ? GOAL_DESCRIPTION : NO_GOAL_OF_JOINED_RUN}
          constraintText={`At most ${GOAL_MAX_LENGTH} characters.`}
          errorText={ofThisRun ? problem : undefined}
        >
          <Input
            value={ofThisRun ? goal : ''}
            placeholder={ofThisRun ? undefined : 'Not known'}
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
