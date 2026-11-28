// SPDX-License-Identifier: Apache-2.0
import Alert from '@cloudscape-design/components/alert';
import Button from '@cloudscape-design/components/button';
import Container from '@cloudscape-design/components/container';
import FormField from '@cloudscape-design/components/form-field';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import SpaceBetween from '@cloudscape-design/components/space-between';
import type { WorkflowView } from '../api/types';
import type { ExecutionState } from '../execution/core';
import { GOAL_MAX_LENGTH, goalProblem } from '../execution/core/goal';
import { RunFloor } from '../execution/RunFloor';
import type { ReasonSentence } from '../execution/core/stage-detail';
import { TrustDialog } from '../execution/TrustDialog';
import { MessageText } from '../workflow/MessageText';
import { ChecksPanel } from './ChecksPanel';
import { ParamFields } from './ParamFields';
import type { ParamBox } from './run-params';
import { startsOnEnter, type TrustRefused } from './run-start';
import type { RunController } from './use-run-controller';

const NO_GOAL_OF_JOINED_RUN =
  'This run was already going, so its goal is not known here.';

const GOAL_DESCRIPTION =
  'What the run should achieve. Every stage is given it.';

// TrustDialog reads its refusal from the same execution state shape.
function trustStateOf(trust: TrustRefused | undefined): ExecutionState {
  if (!trust) return { phase: 'idle' };
  return {
    phase: 'error',
    message: trust.message,
    started: false,
    trust: {
      fix: trust.fix,
      goal: trust.goal,
      refusal: trust.refusal,
      ...(trust.closed === true ? { closed: true as const } : {}),
    },
  };
}

function GoalPanel({
  goal,
  params,
  ofThisRun,
  touched,
  canStart,
  disabledReason,
  onGoal,
  onParam,
  onStart,
}: {
  goal: string;
  params: readonly ParamBox[];
  ofThisRun: boolean;
  /** Whether the person has typed a goal or asked for a run. */
  touched: boolean;
  canStart: boolean;
  disabledReason: string | undefined;
  onGoal: (goal: string) => void;
  onParam: (name: string, text: string) => void;
  onStart: () => void;
}) {
  // An untouched box of a workflow with no default goal is empty because
  // nothing has been typed yet, not because the person emptied it, so it is
  // not marked wrong. The disabled reason on Run already says a goal is
  // needed.
  const problem = touched ? goalProblem(goal) : undefined;
  return (
    <Container header={<Header variant="h2">Run</Header>}>
      <SpaceBetween size="m">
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
          onClick={onStart}
        >
          Run
        </Button>
      </SpaceBetween>
    </Container>
  );
}

/**
 * The Run view: a Goal box with the workflow's default goal in it, a box for
 * each param the workflow declares, a Run button, the checks of the workflow
 * with the state the run reports for each, how far the run has got, the
 * drawing of the workflow with the state of each stage on its card, the panel
 * of the stage picked in it, and the past runs.
 *
 * It draws what `controller` holds and asks it to start a run; the run is
 * followed by the page, which keeps that controller whether this view is on
 * show or not, so a change of tab does not stop the only follower of a run.
 * The Goal and param boxes are read-only while a run that was already going
 * is still going, because the API does not give that run's inputs. A trust
 * refusal opens a dialog with the command that trusts the workflow. It adds no
 * live region: the run status is announced once, elsewhere on the page.
 */
export function RunView({
  controller,
  workflow,
  harness,
  text,
  workflowOfThisRun = true,
  workflowName,
  reasonSentence = () => undefined,
  unsaved = false,
}: {
  /** Where the run is, and the ways to act on it, as the page holds them. */
  controller: RunController;
  /**
   * The workflow the drawing and the run are read against: the file kept
   * when this page asked for the run, or the file as it is saved now for a
   * run it did not start.
   */
  workflow: WorkflowView;
  /** The harness that runs the stages, shown on each card. */
  harness: string;
  /** The text of the saved file, for the YAML of the picked stage. */
  text: string;
  /**
   * Whether `workflow` and `text` are the file the run being followed
   * started from. A run this page did not start has none here, and the panel
   * says its keys are the file as it is now.
   */
  workflowOfThisRun?: boolean;
  /** The name of the open workflow, for its trust command. */
  workflowName?: string;
  /** The sentence for the reason code of a blocked stage. */
  reasonSentence?: ReasonSentence;
  /** Whether Design has changes that a run will not use. */
  unsaved?: boolean;
}) {
  const { follow, history, notice } = controller;
  return (
    <SpaceBetween size="m">
      {unsaved && (
        <Alert type="info" data-testid="unsaved-note">
          Design has changes that are not saved. A run uses the saved workflow.
        </Alert>
      )}
      <GoalPanel
        goal={controller.goal}
        params={controller.params}
        ofThisRun={controller.ofThisRun}
        touched={controller.goalTouched}
        canStart={controller.canStart}
        disabledReason={controller.disabledReason}
        onGoal={controller.goalTyped}
        onParam={controller.paramTyped}
        onStart={controller.startRun}
      />
      {notice && (
        <Alert
          type="error"
          header={notice.header}
          data-testid="run-start-error"
        >
          <MessageText text={notice.message} />
        </Alert>
      )}
      {follow.status.kind === 'failed' && (
        <Alert
          type="error"
          header="The run is no longer followed."
          data-testid="run-follow-error"
          action={
            <Button
              disabled={!controller.canFollowAgain}
              onClick={controller.followAgain}
            >
              Follow again
            </Button>
          }
        >
          <MessageText text={follow.status.message} /> The run may still be
          going on the server. Follow it again to read on from where this page
          stopped, or reload the page.
        </Alert>
      )}
      {follow.status.kind === 'session_lost' && (
        <Alert
          type="error"
          header="The server no longer knows this session."
          data-testid="run-session-error"
        >
          <MessageText text={follow.status.message} />
        </Alert>
      )}
      {history.failure !== undefined && (
        <Alert type="warning" data-testid="run-history-error">
          {history.failure}
        </Alert>
      )}
      <ChecksPanel
        checks={controller.checks}
        failure={controller.checksFailure}
      />
      <TrustDialog
        state={trustStateOf(controller.trust)}
        workflowName={workflowName}
        onRunAgain={controller.runAgain}
        onClose={controller.closeTrust}
      />
      <RunFloor
        workflow={workflow}
        harness={harness}
        // This view is given the harness of the session it is in, and reads
        // no run's own: for a run it did not start, that harness is the
        // current setting and not the one the run used, which is the same
        // thing the file it draws is.
        harnessOfThisRun={workflowOfThisRun}
        text={text}
        workflowOfThisRun={workflowOfThisRun}
        run={controller.run}
        runId={controller.runId}
        progress={controller.progress}
        history={history.runs}
        ended={controller.ended}
        checks={controller.checks}
        reasonSentence={reasonSentence}
      />
    </SpaceBetween>
  );
}
