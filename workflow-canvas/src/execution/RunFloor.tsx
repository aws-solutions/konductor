// SPDX-License-Identifier: Apache-2.0
import { useMemo, useRef, useState } from 'react';
import type { WorkflowView } from '../api/types';
import { ConsoleDock } from './ConsoleDock';
import { RunDrawing } from './RunDrawing';
import { RunHistoryList } from './RunHistoryList';
import { RunProgressStrip } from './RunProgressStrip';
import { StagePanel, STAGE_PANEL_FIRST_TAB } from './StagePanel';
import { shownStage } from './core/run-floor';
import type { FollowedRun } from './core/run-follow';
import type { RunSummaryRow } from './core/run-history';
import type { RunProgress } from './core/run-progress';
import { runDrawingSpec } from './core/run-drawing';
import { stageCheckRows, type CheckRow } from './core/run-checks';
import type { ReasonSentence } from './core/stage-detail';
import './run-floor.css';

function Stages({
  workflow,
  harness,
  runId,
  text,
  workflowOfThisRun,
  run,
  ended,
  checks,
  reasonSentence,
}: {
  workflow: WorkflowView;
  harness: string;
  runId: string | undefined;
  text: string;
  workflowOfThisRun: boolean;
  run: FollowedRun | undefined;
  ended: boolean;
  checks: readonly CheckRow[];
  reasonSentence: ReasonSentence;
}) {
  const [picked, setPicked] = useState<string>();
  // The chosen tab is held here, above the key of the panel below: with no
  // stage picked the panel follows the stage at work, so a tab held inside it
  // would drop back to Agent every time the run moved on, and someone who
  // opened Console to watch a live run would have to choose it again at each
  // stage.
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
  const shown = run ? shownStage(run, picked) : undefined;
  // The drawing must not be rebuilt on every render: the canvas measures the
  // ports of a card it is given afresh, and until it has, it draws no edge
  // between the cards. A run ticks the clock of the page every second, so a
  // spec built each time would leave the drawing without its edges.
  const spec = useMemo(
    () => runDrawingSpec(workflow, run, { runFinished }),
    [workflow, run, runFinished],
  );
  return (
    <>
      <div className="wf-floor-stages">
        <RunDrawing
          spec={spec}
          harness={harness}
          picked={shown?.name}
          onPick={setPicked}
        />
        {run === undefined ? (
          <p className="wf-floor-note">No run yet.</p>
        ) : shown === undefined ? (
          <p className="wf-floor-note">This run has no stages.</p>
        ) : (
          <StagePanel
            key={shown.name}
            stage={shown}
            workflow={workflow}
            harness={harness}
            text={text}
            ofThisRun={workflowOfThisRun}
            runFinished={runFinished}
            checks={stageCheckRows(shown.name, checks)}
            reasonSentence={reasonSentence}
            tab={tab}
            onTab={setTab}
          />
        )}
      </div>
      {shown && (
        <ConsoleDock stage={shown} runId={runId} runFinished={runFinished} />
      )}
    </>
  );
}

/** A run whose checks the caller does not pass, as one object for every render. */
const NO_CHECKS: readonly CheckRow[] = [];

/**
 * The run as it is followed: how far it has got across the top, the drawing
 * of the workflow with the state of each stage on its card, the detail and
 * console of the stage that is picked, and the past runs at the side. It
 * takes what it shows and fetches nothing. The drawing is the Design drawing
 * without its editing; picking a card in it opens that stage's panel, which
 * comes next in the Tab order. Runs of one workflow share stage names, so the
 * pick is dropped whenever `runId` changes. The tab chosen in the panel is
 * held here, so it stays chosen as the run moves from stage to stage.
 */
export function RunFloor({
  workflow,
  harness,
  text,
  workflowOfThisRun = true,
  run,
  runId,
  progress,
  history,
  ended = false,
  checks = NO_CHECKS,
  reasonSentence,
}: {
  /**
   * The workflow to draw this run against: the file kept for a run this page
   * started, or the file as it is saved now, which `workflowOfThisRun` tells
   * apart.
   */
  workflow: WorkflowView;
  /** The harness that runs the stages. */
  harness: string;
  /** The text of the saved file, for the YAML of the picked stage. */
  text: string;
  /**
   * Whether `workflow` and `text` are the file this run was started from,
   * which holds for a run this page started itself. With `false` the floor
   * and the panel say the keys are the file as it is saved now.
   */
  workflowOfThisRun?: boolean;
  /** The run as `applyRunEvents` keeps it, or `undefined` before there is one. */
  run: FollowedRun | undefined;
  /**
   * The id of the run `run` holds the events of. The picked stage is dropped
   * when it changes, so a pick of one run does not carry into the next.
   */
  runId: string | undefined;
  /** How far the run has got, from `runProgress`. */
  progress: RunProgress | undefined;
  /** The past runs, as `GET /api/runs` lists them. */
  history: readonly RunSummaryRow[];
  /**
   * The run is over although no `run_finished` event said how it ended, as
   * the follower can report. Nothing is then shown as still at work.
   */
  ended?: boolean;
  /**
   * The checks the run reports, so the picked stage shows the ones its
   * `done_when` waits for. A view with none shows no mark.
   */
  checks?: readonly CheckRow[];
  reasonSentence: ReasonSentence;
}) {
  return (
    <div className="wf-floor">
      <div className="wf-floor-main">
        {progress && <RunProgressStrip progress={progress} />}
        <Stages
          workflow={workflow}
          runId={runId}
          harness={harness}
          text={text}
          workflowOfThisRun={workflowOfThisRun}
          run={run}
          ended={ended}
          checks={checks}
          reasonSentence={reasonSentence}
        />
      </div>
      <div className="wf-floor-side">
        <RunHistoryList runs={history} />
      </div>
    </div>
  );
}
