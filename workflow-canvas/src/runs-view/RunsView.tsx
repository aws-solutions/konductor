// SPDX-License-Identifier: Apache-2.0
import Alert from '@cloudscape-design/components/alert';
import Button from '@cloudscape-design/components/button';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { WorkflowView } from '../api/types';
import type { Scheduler } from '../execution/core/ports';
import { RunFloor } from '../execution/RunFloor';
import type { FollowedRun } from '../execution/core/run-follow';
import {
  historyRows,
  runStateWord,
  startedText,
  type RunSummaryRow,
} from '../execution/core/run-history';
import { runProgress, type RunProgress } from '../execution/core/run-progress';
import {
  DURATION_NOT_IN_LIST,
  openedState,
  rowOf,
  runDurationLabel,
  waitingForRunEvents,
  type ReadRunHarness,
} from '../execution/core/runs-place';
import type { ReasonSentence } from '../execution/core/stage-detail';
import type { ReadEvents } from '../run-client/follow-run-events';
import { useFollowRun } from '../run-client/use-follow-run';
import type { RunSource } from '../run-view/run-source';
import { runTiming } from '../run-view/run-timing';
import { useRunClock } from '../run-view/use-run-clock';
import { useRunHarness } from './use-run-harness';
import './runs-view.css';

/** The run the page already follows, so this place does not read it twice. */
export interface LiveRun {
  readonly runId: string | undefined;
  readonly run: FollowedRun | undefined;
  readonly progress: RunProgress | undefined;
  readonly ended: boolean;
  /** The file the page draws that run from, which it keeps while it runs. */
  readonly source: RunSource;
  /**
   * Whether `source` is the file that run started from, which it is for a run
   * this page started itself.
   */
  readonly ofThisRun: boolean;
}

function Row({
  run,
  onOpen,
}: {
  run: RunSummaryRow;
  onOpen: (runId: string) => void;
}) {
  return (
    <li className="wf-runs-row" data-testid="runs-row">
      <span className={`wf-runs-state wf-runs-${run.status}`}>
        {runStateWord(run.status)}
      </span>
      <code className="wf-runs-id">{run.run_id}</code>
      <time className="wf-runs-muted" dateTime={run.started_at}>
        {startedText(run.started_at)}
      </time>
      <Button
        ariaLabel={`Open run ${run.run_id}`}
        onClick={() => onOpen(run.run_id)}
      >
        Open
      </Button>
    </li>
  );
}

function OpenedRun({
  row,
  runId,
  progress,
  failure,
  children,
  onBack,
}: {
  row: RunSummaryRow | undefined;
  runId: string;
  progress: RunProgress | undefined;
  /** Why the list of runs could not be read, if that happened. */
  failure: string | undefined;
  children: React.ReactNode;
  onBack: () => void;
}) {
  const duration = runDurationLabel(progress);
  // The state of the run as its own events have it, which the row of the list
  // only stands in for: a list read that failed must not leave Running here
  // beside a floor that says the run passed.
  const state = openedState(progress, row);
  return (
    <section className="wf-runs wf-runs-opened" aria-label={`Run ${runId}`}>
      <div className="wf-runs-opened-head">
        <Button iconName="arrow-left" onClick={onBack}>
          All runs
        </Button>
        <code className="wf-runs-id">{runId}</code>
        {state && (
          <span
            className={`wf-runs-state wf-runs-${state.token}`}
            data-testid="runs-opened-state"
          >
            {state.word}
          </span>
        )}
        {row && (
          <time className="wf-runs-muted" dateTime={row.started_at}>
            {startedText(row.started_at)}
          </time>
        )}
        {duration !== undefined && (
          <span className="wf-runs-muted" data-testid="runs-duration">
            {duration}
          </span>
        )}
      </div>
      {failure !== undefined && (
        <Alert type="warning" data-testid="runs-error">
          {failure}
        </Alert>
      )}
      {children}
    </section>
  );
}

/**
 * The Runs place: the past runs of this workflow, newest first, with the
 * state, the id and the start time of each, and the floor of the one that is
 * opened.
 *
 * The list is `GET /api/runs` as the page reads it, read again when this
 * place is opened and when a run opened here ends while the list still has
 * it running: the list holds the runs of other windows too, so leaving it as
 * the page last read it would keep a run that has since started or ended out
 * of it. A run opened here is read through its events, from the first one,
 * which is how the page takes a run up again after a reload. The run the page
 * is already following is not read again: its state comes straight from the
 * follower the page keeps.
 *
 * The list carries no duration, because `GET /api/runs` gives a run's start
 * and not its end. The run that is opened shows how long it took, read from
 * the `run_finished` event of that run, and a run still going has its clock
 * ticking.
 *
 * A past run is drawn against the file as it is saved now. This version of
 * the API keeps no workflow for a run, so the floor says that of any run
 * this page did not start itself.
 */
export function RunsView({
  runs,
  failure,
  refreshRuns,
  workflow,
  harness,
  text,
  readEvents,
  readRunHarness,
  scheduler,
  now,
  live,
  reasonSentence,
}: {
  /** The past runs, as `GET /api/runs` lists them. */
  runs: readonly RunSummaryRow[];
  /** Why the list could not be read, if that happened. */
  failure?: string | undefined;
  /** Reads the list of runs again. It must be stable across renders. */
  refreshRuns: () => void;
  /** The saved workflow, whose stages the floor of any other run draws. */
  workflow: WorkflowView;
  harness: string;
  /** The text of the saved file, for the YAML of a picked stage. */
  text: string;
  /** Reads the events of a run; `undefined` without a session. */
  readEvents: ReadEvents | undefined;
  /**
   * Reads the harness a run used; `undefined` without a session. A run this
   * page did not start has its own harness read through this, since neither
   * the list of runs nor the events of a run carry it.
   */
  readRunHarness: ReadRunHarness | undefined;
  scheduler: Scheduler;
  /** The time now, in milliseconds. */
  now: () => number;
  live: LiveRun;
  reasonSentence: ReasonSentence;
}) {
  const [opened, setOpened] = useState<string>();
  const rows = historyRows(runs);
  // This place is mounted when it is opened and dropped when it is left, and
  // `GET /api/runs` lists the runs of other windows too, so the list is read
  // again on the way in rather than left as the page last read it.
  useEffect(() => {
    refreshRuns();
  }, [refreshRuns]);
  const isLive = opened !== undefined && opened === live.runId;
  const order = useMemo(
    () => workflow.stages.map((stage) => stage.name),
    [workflow],
  );
  // The page follows its own run already, so only another run is read here.
  const follow = useFollowRun({
    readEvents,
    scheduler,
    now,
    runId: isLive ? undefined : opened,
    order,
  });
  // The session harness is the run's own only for a run this page started
  // itself: a run it joined after a 409, or took up again after a reload, ran
  // on whatever harness started it, which is the run's to report. So every
  // other run has its harness read once, the one the page follows included.
  // Until that read lands, or when it fails, the floor says the harness it
  // shows is the current setting rather than passing it off as the run's.
  const harnessOfThePage = isLive && live.ofThisRun;
  const readHarness = useRunHarness({
    read: readRunHarness,
    runId: harnessOfThePage ? undefined : opened,
  });
  const ofThisRunHarness =
    harnessOfThePage || readHarness.harness !== undefined;
  const runHarness = harnessOfThePage
    ? harness
    : (readHarness.harness ?? harness);
  const run = isLive ? live.run : follow.run;
  // The live run keeps the file it started from; any other run has no file of
  // its own to be had, so it is drawn against the one saved now.
  const drawn = isLive ? live.source : { view: workflow, text };
  const ended = isLive ? live.ended : follow.status.kind === 'finished';
  const over = ended || run?.outcome !== undefined;
  const row = rowOf(runs, opened);
  // The list already has this run as over and its events have not come yet,
  // so nothing here can say how far it got or how long it took.
  const waiting = !isLive && waitingForRunEvents(row, run);
  const followFailed = follow.status.kind === 'failed';
  // A run opened here has its own clock: the follower can hold one read for
  // twenty seconds, and a quiet stage renders nothing in between, so without
  // a tick the elapsed time of a run still going would stand still. A run
  // that cannot be read has no elapsed time to move on.
  const clockNow = useRunClock({
    scheduler,
    now,
    ticking:
      opened !== undefined && !isLive && !over && !waiting && !followFailed,
  });
  // When this place first opened the run, for a run `GET /api/runs` does not
  // name yet, whose start time is then the moment it was opened.
  const firstSeen = useRef<{ runId: string; at: number }>(undefined);
  if (opened !== undefined && firstSeen.current?.runId !== opened) {
    firstSeen.current = { runId: opened, at: now() };
  }
  // A run opened here can end while the list still has it as running: this
  // place follows it, the controller that read the list does not.
  const stillListedRunning = row?.status === 'running';
  useEffect(() => {
    if (!isLive && over && stillListedRunning) refreshRuns();
  }, [isLive, over, stillListedRunning, refreshRuns]);
  const progress =
    opened === undefined || waiting
      ? undefined
      : isLive
        ? live.progress
        : run &&
          runProgress(
            run,
            runTiming(opened, runs, firstSeen.current?.at ?? now()),
            () => clockNow,
            { ended },
          );

  if (opened !== undefined) {
    return (
      <OpenedRun
        row={row}
        runId={opened}
        progress={progress}
        failure={failure}
        onBack={() => setOpened(undefined)}
      >
        {follow.status.kind === 'failed' && (
          <Alert type="error" data-testid="runs-follow-error">
            {follow.status.message} The run could not be read again here.
          </Alert>
        )}
        <RunFloor
          workflow={drawn.view}
          harness={runHarness}
          harnessOfThisRun={ofThisRunHarness}
          text={drawn.text}
          workflowOfThisRun={isLive && live.ofThisRun}
          run={run}
          runId={opened}
          progress={progress}
          ended={ended}
          reasonSentence={reasonSentence}
        />
      </OpenedRun>
    );
  }
  return (
    <section className="wf-runs" aria-label="Past runs of this workflow">
      {failure !== undefined && (
        <Alert type="warning" data-testid="runs-error">
          {failure}
        </Alert>
      )}
      {rows.length === 0 ? (
        <p className="wf-runs-muted">No runs yet.</p>
      ) : (
        <>
          <p className="wf-runs-muted" data-testid="runs-duration-note">
            {DURATION_NOT_IN_LIST}
          </p>
          <ol className="wf-runs-list" role="list">
            {rows.map((run) => (
              <Row key={run.run_id} run={run} onOpen={setOpened} />
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
