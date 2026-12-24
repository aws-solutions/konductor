// SPDX-License-Identifier: Apache-2.0
import Alert from '@cloudscape-design/components/alert';
import { useRef } from 'react';
import SpaceBetween from '@cloudscape-design/components/space-between';
import type { WorkflowView } from '../api/types';
import type { ExecutionState } from '../execution/core';
import { RunFloor } from '../execution/RunFloor';
import type { ReasonSentence } from '../execution/core/stage-detail';
import type { ReadStageOutput } from '../execution/core/stage-output';
import { gateOffered } from '../execution/core/attention';
import type { StageInputPorts } from '../execution/use-stage-input';
import type { GatePorts } from '../execution/use-gate-answer';
import { TrustDialog } from '../execution/TrustDialog';
import { MessageText } from '../workflow/MessageText';
import { FollowAlerts } from './FollowAlerts';
import './run-view.css';
import {
  joinedGoalSentence,
  NOTE_GOAL_CHARS,
  type TerminalAsk,
  type TrustRefused,
} from './run-start';
import { STOP_FAILED, stopNote } from './run-stop';
import type { RunController } from './use-run-controller';

// A run this page did not ask for: another tab started it, or it was going
// before a reload. `GET /api/runs` gives back its goal but no call gives back
// its other params. The header's Run holds those boxes, and a run that is
// going has Stop run in its place, so this is where that is said.
const PARAMS_NOT_KNOWN =
  'The API does not give back the other params a run was started with.';

// TrustDialog reads its refusal from the same execution state shape, and the
// terminal question a held start is expected to wait on as a start.
function trustStateOf(
  trust: TrustRefused | undefined,
  asking: TerminalAsk | undefined,
): ExecutionState {
  if (!trust) {
    return asking ? { phase: 'starting', asking } : { phase: 'idle' };
  }
  return {
    phase: 'error',
    message: trust.message,
    started: false,
    trust: {
      message: trust.message,
      fix: trust.fix,
      goal: trust.goal,
      refusal: trust.refusal,
      ...(trust.closed === true ? { closed: true as const } : {}),
      ...(trust.afterQuestion === true ? { afterQuestion: true as const } : {}),
      ...(trust.declined === true ? { declined: true as const } : {}),
      ...(trust.reason !== undefined ? { reason: trust.reason } : {}),
    },
  };
}

/**
 * The Run view: the floor of the run, with the drawing of the recipe down the
 * middle and the Agent view of one stage down the side. The goal of the run
 * and the control that starts it are in the page header, which `App` builds
 * from the same controller through `RunGoalMenu`, and the declared checks are
 * a count on the floor bar. The past runs are not here: the Runs place is the
 * list of them. For a run this page did not start, a line above the floor
 * gives the goal the list of runs names, only its start when it is long, and
 * says its other params are not known, because the boxes that would have held
 * them are behind a Run that a going run replaces with Stop run. The
 * read-only Goal panel, shown once the reads give up, gives all of it the
 * list holds.
 *
 * It draws what `controller` holds and fetches nothing itself: the Agent view
 * reads a stage's kept output through `readStageOutput`. The run is followed by
 * the page, which keeps that controller whether this view is on show or not,
 * so a change of tab does not stop the only follower of a run. A trust
 * refusal opens a dialog with the command that trusts the recipe. It adds no
 * live region: the run status is announced once, elsewhere on the page, and
 * the sentence of a run waiting for the person rides with it.
 */
export function RunView({
  controller,
  workflow,
  harness,
  text,
  workflowOfThisRun = true,
  harnessOfThisRun = workflowOfThisRun,
  workflowChanged = false,
  workflowName,
  projectPath,
  reasonSentence = () => undefined,
  unsaved = false,
  liveOutputReason,
  stageOutputReason,
  readStageOutput,
  readStagePass,
  stageInput,
  gate,
}: {
  /** Where the run is, and the ways to act on it, as the page holds them. */
  controller: RunController;
  /**
   * The workflow the drawing and the run are read against: the file kept
   * when this page asked for the run, the copy the server kept for a run it
   * did not start, or else the file as it is saved now.
   */
  workflow: WorkflowView;
  /** The harness that runs the stages, shown on each card. */
  harness: string;
  /** The text of the saved file, for the YAML of the picked stage. */
  text: string;
  /**
   * Whether `workflow` and `text` are the file the run being followed
   * started from. Without it the panel says its keys are the file as it is
   * now.
   */
  workflowOfThisRun?: boolean;
  /**
   * Whether `harness` is the one the run used, which it is for a run this
   * page started. The run's own file can come from the server, its harness
   * cannot, so the two are told apart.
   */
  harnessOfThisRun?: boolean;
  /** Whether the server says the file saved now is not the run's own. */
  workflowChanged?: boolean;
  /** The name of the open workflow, for its trust command. */
  workflowName?: string;
  /** The project folder the header shows, named in the trust dialog. */
  projectPath?: string;
  /** The sentence for the reason code of a blocked stage. */
  reasonSentence?: ReasonSentence;
  /** Whether Design has changes that a run will not use. */
  unsaved?: boolean;
  /**
   * Why this server reports no output of a stage, when it does not. The run
   * is still followed: its stages and its end are read from the run itself.
   */
  liveOutputReason?: string;
  /** The same, in the words the Agent view's output box says it in. */
  stageOutputReason?: string;
  /**
   * Reads the output a stage kept; `undefined` on a server that does not
   * serve it.
   */
  readStageOutput?: ReadStageOutput | undefined;
  /** Whether the server reads a chosen pass of a stage's output. */
  readStagePass?: boolean;
  /** The calls of the Agent tab's typed-message box, on a server that has them. */
  stageInput?: StageInputPorts | undefined;
  /** The calls of the form that answers a waiting gate, on a server that has them. */
  gate?: GatePorts | undefined;
}) {
  const { follow, history, notice, stopState } = controller;
  const goingNote = stopNote(controller.stopServed, stopState);
  // A run that has just started takes the keyboard to the Agent view's
  // heading. The Run the person pressed goes with the panel it was in, so
  // without this the focus fell to the document body and a keyboard user
  // lost their place. A run taken from the list was not asked for, so it
  // leaves the keyboard where it is.
  // The run itself is announced once, by the one live region of the page.
  const startFocus = useRef({ runId: controller.runId, request: 0 });
  if (startFocus.current.runId !== controller.runId) {
    startFocus.current = {
      runId: controller.runId,
      request:
        controller.runId === undefined || controller.runFromList
          ? startFocus.current.request
          : startFocus.current.request + 1,
    };
  }
  return (
    <SpaceBetween size="m">
      {unsaved && (
        <Alert type="info" data-testid="unsaved-note">
          Design has changes that are not saved. A run uses the saved recipe.
        </Alert>
      )}
      {liveOutputReason !== undefined && (
        <Alert type="info" data-testid="no-live-progress-note">
          {liveOutputReason}
        </Alert>
      )}
      {/* A refusal the run is waiting on the person for says so once, in
          the attention notice, with the control that answers it and the
          page's own noun for a recipe. The server's sentence for it reaches
          the person through the dialog that notice opens, so this alert is
          for the refusals nothing is waiting on. */}
      {notice && controller.attention === undefined && (
        <Alert
          type="error"
          header={notice.header}
          data-testid="run-start-error"
        >
          <MessageText text={notice.message} />
        </Alert>
      )}
      {controller.runGoing && goingNote !== undefined && (
        <p className="wf-run-inputs-note" data-testid="run-going-note">
          {goingNote}
        </p>
      )}
      {controller.runGoing && stopState.kind === 'failed' && (
        <Alert type="error" header={STOP_FAILED} data-testid="run-stop-error">
          <MessageText text={stopState.message} />
        </Alert>
      )}
      {!controller.ofThisRun && (
        <p className="wf-run-inputs-note" data-testid="run-inputs-note">
          {`${joinedGoalSentence(controller.joinedRun, NOTE_GOAL_CHARS)} ${PARAMS_NOT_KNOWN}`}
        </p>
      )}
      <FollowAlerts
        status={follow.status}
        place="run"
        canFollowAgain={controller.canFollowAgain}
        onFollowAgain={controller.followAgain}
      />
      {history.failure !== undefined && (
        <Alert type="warning" data-testid="run-history-error">
          {history.failure}
        </Alert>
      )}
      <TrustDialog
        state={trustStateOf(controller.trust, controller.terminalAsk)}
        workflowName={workflowName}
        projectPath={projectPath}
        onRunAgain={controller.runAgain}
        onClose={controller.closeTrust}
      />
      <RunFloor
        workflow={workflow}
        harness={harness}
        // This view is given the harness of the session it is in, and reads
        // no run's own: for a run it did not start, that harness is the
        // current setting and not the one the run used.
        harnessOfThisRun={harnessOfThisRun}
        runJoined={controller.runJoined}
        text={text}
        workflowOfThisRun={workflowOfThisRun}
        workflowChanged={workflowChanged}
        run={controller.run}
        runId={controller.runId}
        progress={controller.progress}
        ended={controller.ended}
        checks={controller.checks}
        checksFailure={controller.checksFailure}
        spans={controller.stageSpans}
        nowMs={controller.nowMs}
        outputReason={stageOutputReason}
        readStageOutput={readStageOutput}
        readStagePass={readStagePass}
        attention={controller.attention}
        // The notice's button opens the trust dialog again: closing it does
        // not trust the recipe, so the run is still waiting for the person.
        onAttention={controller.openAttention}
        focusRequest={startFocus.current.request}
        reasonSentence={reasonSentence}
        stageInput={stageInput}
        // The form is offered while the run is followed: otherwise the page learns nothing of the stage.
        gate={
          gateOffered(
            gate !== undefined,
            controller.follow.status.kind,
            controller.runGoing,
          )
            ? gate
            : undefined
        }
      />
    </SpaceBetween>
  );
}
