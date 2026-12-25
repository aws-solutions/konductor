// SPDX-License-Identifier: Apache-2.0
import { useMemo, useRef, useState } from 'react';
import type { WorkflowView } from '../api/types';
import { AttentionNotice } from './AttentionNotice';
import { ChecksCount } from './ChecksCount';
import { RunDrawing } from './RunDrawing';
import { RunProgressStrip } from './RunProgressStrip';
import { StagePanel, STAGE_PANEL_FIRST_TAB } from './StagePanel';
import { StagesList } from './StagesList';
import { runEndText, runFileNote, shownStage } from './core/run-floor';
import { stageReported, type FollowedRun } from './core/run-follow';
import { withoutStageCount, type RunProgress } from './core/run-progress';
import { runDrawingSpec } from './core/run-drawing';
import { shownOutcome } from '../designer/core/outcome-text';
import { stageCheckRows, type CheckRow } from './core/run-checks';
import { attentionFor, gateAttention, type Attention } from './core/attention';
import { UNVERIFIED_KIND } from './core/gate-rules';
import type { StageSpans } from './core/stage-clock';
import { NO_STAGE_SPANS } from './core/stage-clock';
import { stageRows } from './core/stage-rows';
import type { ReasonSentence } from './core/stage-detail';
import type { ReadStageOutput } from './core/stage-output';
import type { StageInputPorts } from './use-stage-input';
import type { GatePorts, GatePanelPorts } from './use-gate-answer';
import { NOTHING_HELD, type GateHeld } from './core/gate-form';
import './run-floor.css';

/** A run whose checks the caller does not pass, as one object for every render. */
const NO_CHECKS: readonly CheckRow[] = [];

/**
 * The run as it is followed: the drawing of the recipe down the middle, with
 * the state and the latest output of each stage on its card, and the Agent
 * view of one stage down the side. The floor bar above the drawing reads the
 * file, counts the stages that passed, opens the declared checks and offers
 * Fit. It takes what it shows and fetches nothing itself: the Agent view
 * reads a stage's kept output through `readStageOutput`.
 *
 * The drawing is the Design drawing without its editing; picking a card in it
 * opens that stage's Agent view, which comes next in the Tab order. With no
 * card picked the panel follows the stage at work, so a run is watched
 * without choosing anything. Runs of one workflow share stage names, so the
 * pick is dropped whenever `runId` changes. The tab chosen in the panel is
 * held here, so it stays chosen as the run moves from stage to stage.
 */
export function RunFloor({
  workflow,
  harness,
  harnessOfThisRun,
  text,
  workflowOfThisRun,
  workflowChanged = false,
  run,
  runId,
  progress,
  ended = false,
  checks = NO_CHECKS,
  checksFailure,
  runJoined = false,
  spans = NO_STAGE_SPANS,
  nowMs = 0,
  outputReason,
  readStageOutput,
  readStagePass,
  attention,
  onAttention,
  focusRequest = 0,
  reasonSentence,
  stageInput,
  gate,
}: {
  /**
   * The workflow to draw this run against: the file kept for a run this page
   * started, the copy the server kept of a run's file, or the file as it is
   * saved now, which `workflowOfThisRun` tells apart.
   */
  workflow: WorkflowView;
  /** The harness that runs the stages. */
  harness: string;
  /**
   * Whether `harness` is the one this run used. With `false` it is the
   * current setting, which the panel says, since the harness of that run
   * could not be read. Every caller says which it is: a default of true
   * would make a caller that forgot the flag claim the run's own harness.
   */
  harnessOfThisRun: boolean;
  /** The text of the saved file, for the YAML of the picked stage. */
  text: string;
  /**
   * Whether `workflow` and `text` are the file this run was started from,
   * which holds for a run this page started itself and for one drawn from
   * the server's copy. With `false` the floor and the panel say the keys are
   * the file as it is saved now, and the bar drops any count of that file's
   * stages. Every caller says which it is, for the same reason as
   * `harnessOfThisRun`.
   */
  workflowOfThisRun: boolean;
  /**
   * Whether the server says the file saved now is not the run's own, which
   * the floor then says above the drawing of that run's own file.
   */
  workflowChanged?: boolean;
  /** The run as `applyRunEvents` keeps it, or `undefined` before there is one. */
  run: FollowedRun | undefined;
  /**
   * The id of the run `run` holds the events of. The picked stage is dropped
   * when it changes, so a pick of one run does not carry into the next.
   */
  runId: string | undefined;
  /** How far the run has got, from `runProgress`. */
  progress: RunProgress | undefined;
  /**
   * The run is over although no `run_finished` event said how it ended, as
   * the follower can report. Nothing is then shown as still at work.
   */
  ended?: boolean;
  /**
   * The checks the run reports, for the count on the floor bar and for the
   * ones a picked stage's `done_when` waits for. A view with none shows no
   * count.
   */
  checks?: readonly CheckRow[];
  /** Why the states of those checks could not be read, if that happened. */
  checksFailure?: string | undefined;
  /**
   * Whether the page came to the run after it started, by joining it or by
   * opening it in the Runs place, so a stage time it watched is counted
   * from then.
   */
  runJoined?: boolean;
  /** The span of each stage, from `useStageClock`. */
  spans?: StageSpans;
  /** The time the elapsed figures are read against, in milliseconds. */
  nowMs?: number;
  /**
   * Why no output of a stage is reported at all, on a server that reports
   * none. The Agent view says it in place of the output box's notes.
   */
  outputReason?: string | undefined;
  /**
   * Reads the output a stage kept, for the Agent view; `undefined` on a
   * server that does not serve it.
   */
  readStageOutput?: ReadStageOutput | undefined;
  /** Whether the server reads a chosen pass of a stage's output. */
  readStagePass?: boolean;
  /**
   * What the run is waiting for the person to do, when it is waiting. The
   * stage it names takes the ribbon on its card and the first row of the
   * Stages list, and the notice in the floor bar says it.
   */
  attention?: Attention | undefined;
  /** Opens what answers that, which the notice's button asks for. */
  onAttention?: () => void;
  /**
   * A changed non-zero value takes the keyboard to the heading of the stage
   * on show. The Run view asks for that when a run starts.
   */
  focusRequest?: number;
  reasonSentence: ReasonSentence;
  /** The calls of the Agent tab's typed-message box, on a server that has them. */
  stageInput?: StageInputPorts | undefined;
  /** The calls of the form that answers a waiting gate, on a server that has them. */
  gate?: GatePorts | undefined;
}) {
  const [picked, setPicked] = useState<string>();
  // The form's typed text and answer state, kept here so a pick of another stage does not lose them.
  const [focusBump, setFocusBump] = useState(0);
  const [gateHeld, setGateHeld] = useState<Readonly<Record<string, GateHeld>>>(
    {},
  );
  const gatePanel = useMemo<GatePanelPorts | undefined>(
    () =>
      gate && {
        ...gate,
        // The form goes once the stage stops waiting: the keyboard is taken to the panel's heading.
        onLeave: () => setFocusBump((bump) => bump + 1),
        held: gateHeld,
        hold: (key, patch) => {
          setGateHeld((held) => ({
            ...held,
            [key]: { ...(held[key] ?? NOTHING_HELD), ...patch },
          }));
        },
      },
    [gate, gateHeld],
  );
  // The chosen tab is held here, above the panel: with no stage picked the
  // panel follows the stage at work, so someone who opened YAML to read a
  // stage would otherwise have to choose it again at each stage.
  const [tab, setTab] = useState(STAGE_PANEL_FIRST_TAB);
  // Runs of one workflow share stage names, so a pick of one run must not
  // carry into the next. The pick is dropped here rather than by keying this
  // on the run id: that would mount the drawing again, and a canvas that has
  // to measure its cards again draws no edge between them for a frame, which
  // a person sees as a flicker and a capture sees as a different picture.
  const followed = useRef(runId);
  if (followed.current !== runId) {
    followed.current = runId;
    if (picked !== undefined) setPicked(undefined);
  }
  const runFinished = run?.outcome !== undefined || ended;
  // A stage that waits for a person is marked as the trust refusal is, and its notice opens the stage's panel.
  // It is kept by the stage that waits: the drawing is not rebuilt at every tick of the clock.
  const waitingStage =
    attention === undefined && !runFinished
      ? gateAttention(run, gate !== undefined)?.stage
      : undefined;
  // The form tells the floor, through the state it keeps, that the server could not check the workflow of the run.
  const waitingPass =
    run?.stages.find((stage) => stage.name === waitingStage)?.iteration ?? 1;
  // Once the form has spoken it is right: a stage that the run read gave as unknown may be a gate it can check after all.
  // The form has spoken when it says so itself (`unverified`), or when its read gave the gate, which leaves an idle state
  // with nothing typed. Typing alone is not that: a later run read that gives the stage as unknown is the newer word.
  const held = gateHeld[`${runId ?? ''}:${waitingStage ?? ''}:${waitingPass}`];
  const runSaysUnknown =
    run?.stages.find((stage) => stage.name === waitingStage)?.kind ===
    UNVERIFIED_KIND;
  const formReadTheGate =
    held !== undefined &&
    held.send.kind === 'idle' &&
    held.note === '' &&
    Object.keys(held.answers).length === 0;
  const unverified =
    held?.send.kind === 'unverified' || (runSaysUnknown && !formReadTheGate);
  const asked = useMemo(
    () =>
      waitingStage === undefined
        ? undefined
        : attentionFor(
            waitingStage,
            unverified ? 'gate_unverified' : 'gate_waiting',
          ),
    [waitingStage, unverified],
  );
  attention = attention ?? asked;
  const onAct =
    asked === undefined
      ? onAttention
      : () => {
          // The panel then follows the stage at work, which is the gate that waits, and the next one after it.
          setPicked(undefined);
          setTab(STAGE_PANEL_FIRST_TAB);
          setFocusBump((bump) => bump + 1);
        };
  const shown = run ? shownStage(run, picked) : undefined;
  // A stage carries a state of this run when the run named it, or when the
  // file drawn is the one the run used and its pending stages are the run's.
  const shownReported =
    workflowOfThisRun || (run && shown ? stageReported(run, shown.name) : true);
  // The drawing must not be rebuilt on every render: the canvas measures the
  // ports of a card it is given afresh, and until it has, it draws no edge
  // between the cards. A run ticks the clock of the page every second, so a
  // spec built each time would leave the drawing without its edges.
  const spec = useMemo(
    () =>
      runDrawingSpec(
        {
          ...workflow,
          intent: {
            ...workflow.intent,
            outcome: shownOutcome(workflow.intent.outcome),
          },
        },
        run,
        {
          runFinished,
          ofThisRun: workflowOfThisRun,
          outputUnreported: outputReason !== undefined,
          attention,
        },
      ),
    [workflow, run, runFinished, workflowOfThisRun, outputReason, attention],
  );
  // The rows of the Stages list. They are the stages of the recipe, with
  // whatever the run says of each, so the list stands before a run too: a
  // start the server refused leaves no run and still has a stage waiting.
  const rows = useMemo(
    () =>
      stageRows(workflow.stages, run, {
        runFinished,
        ofThisRun: workflowOfThisRun,
        spans,
        nowMs,
        attention,
        outputUnreported: outputReason !== undefined,
      }),
    [
      outputReason,
      workflow.stages,
      run,
      runFinished,
      workflowOfThisRun,
      spans,
      nowMs,
      attention,
    ],
  );
  const fileNote = runFileNote(run, workflowOfThisRun, workflowChanged);
  const endText = runEndText(run, workflow, workflowOfThisRun, reasonSentence);
  return (
    <div className="wf-floor">
      <div className="wf-floor-drawing">
        <RunDrawing
          spec={spec}
          harness={harness}
          picked={shown?.name}
          onPick={setPicked}
          floorControls={
            <ChecksCount checks={checks} failure={checksFailure} />
          }
          floorBelow={
            <>
              {/* What the run waits for goes in the flow of the bar, above
                  the drawing: nothing of the drawing is ever under it. */}
              <AttentionNotice
                attention={attention}
                onAct={onAct ?? (() => undefined)}
              />
              {progress && (
                <RunProgressStrip
                  bare
                  progress={
                    workflowOfThisRun ? progress : withoutStageCount(progress)
                  }
                />
              )}
              {endText !== undefined && (
                <p className="wf-floor-end" data-testid="run-end-line">
                  {endText}
                </p>
              )}
            </>
          }
        />
      </div>
      <div className="wf-floor-side">
        {fileNote !== undefined && (
          <p className="wf-floor-note" data-testid="run-file-note">
            {fileNote}
          </p>
        )}
        {run === undefined ? (
          // No run to open a panel on, so the side holds the list of the
          // recipe's stages: before a run it says so on every row, and a
          // start the run never got past still marks the stage it waits at.
          <section className="wf-floor-stages" data-testid="run-stages-only">
            <p className="wf-floor-stages-title">Stages</p>
            {/* No run, so nothing a pick could open: the rows are there to
                read. The waiting row is the one with somewhere to go, and it
                goes where the notice's button goes. */}
            <StagesList
              rows={rows}
              picked={undefined}
              {...(onAttention ? { onAttention } : {})}
              label="Stages of this recipe"
            />
          </section>
        ) : shown === undefined ? (
          <p className="wf-floor-note">This run has no stages.</p>
        ) : (
          <StagePanel
            // Not keyed on the stage: remounting it on a pick, or as the run
            // moved on, destroyed the control the person was on, such as the
            // Stages row just pressed, and replayed the start's focus request
            // onto the new heading. What each stage needs reset, its boxes
            // reset themselves: `HarnessOutput` its follow and scroll, and
            // the YAML tab its scroll.
            stage={shown}
            workflow={workflow}
            harness={harness}
            harnessOfThisRun={harnessOfThisRun}
            text={text}
            ofThisRun={workflowOfThisRun}
            reported={shownReported}
            runId={runId}
            runFinished={runFinished}
            outputReason={outputReason}
            readStageOutput={readStageOutput}
            readStagePass={readStagePass}
            checks={stageCheckRows(shown.name, checks)}
            reasonSentence={reasonSentence}
            runJoined={runJoined}
            spans={spans}
            nowMs={nowMs}
            rows={rows}
            onPick={setPicked}
            focusRequest={focusRequest + focusBump}
            tab={tab}
            onTab={setTab}
            stageInput={stageInput}
            gate={gatePanel}
          />
        )}
      </div>
    </div>
  );
}
