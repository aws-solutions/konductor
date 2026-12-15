// SPDX-License-Identifier: Apache-2.0
import Alert from '@cloudscape-design/components/alert';
import Button, { type ButtonProps } from '@cloudscape-design/components/button';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import type { WorkflowView } from '../api/types';
import type { ValidatePort } from '../designer-view/yaml-draft';
import type { Scheduler } from '../execution/core/ports';
import { RunFloor } from '../execution/RunFloor';
import { RunGoalText } from '../execution/RunGoalText';
import type { FollowedRun } from '../execution/core/run-follow';
import {
  historyRows,
  runStateWord,
  type RunSummaryRow,
} from '../execution/core/run-history';
import { localTimeText } from '../execution/local-time';
import { runProgress, type RunProgress } from '../execution/core/run-progress';
import {
  DURATION_NOT_IN_LIST,
  listLacksEnd,
  openedState,
  rowDurationLabel,
  rowOf,
  runDurationLabel,
  waitingForRunEvents,
  type ReadRunHarness,
} from '../execution/core/runs-place';
import type { StageSpans } from '../execution/core/stage-clock';
import type { ReasonSentence } from '../execution/core/stage-detail';
import { useStageClock } from '../execution/use-stage-clock';
import type { ReadEvents } from '../run-client/follow-run-events';
import type { FollowStatus } from '../run-client/use-follow-run';
import { useFollowRun } from '../run-client/use-follow-run';
import type { ReadRunState } from '../run-client/poll-run';
import { FollowAlerts } from '../run-view/FollowAlerts';
import type { ReadRunWorkflow } from '../run-view/run-copy';
import type { RunSource } from '../run-view/run-source';
import { useRunCopy } from '../run-view/use-run-copy';
import { runTiming } from '../run-view/run-timing';
import { useRunClock } from '../run-view/use-run-clock';
import type { ReadChecks } from '../execution/core/run-checks';
import { RunDetails } from './RunDetails';
import type { RunDetailsInput } from './run-details';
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
   * this page started itself and for one drawn from the server's copy.
   */
  readonly ofThisRun: boolean;
  /** Whether this page started that run, so the session harness is its own. */
  readonly startedHere: boolean;
  /** Whether the server says the file saved now is not that run's own. */
  readonly changed: boolean;
  /**
   * Where the page's own follower of that run got to. This place reads no
   * events for it, so a follow that failed or lost its session is only known
   * here through this, and without it an opened live run would go on showing
   * the state it was last read in with nothing to say the reads had stopped.
   */
  readonly status: FollowStatus;
  /** Whether the page joined that run instead of starting it. */
  readonly joined: boolean;
  /** The span of each stage of that run, from `useStageClock`. */
  readonly stageSpans: StageSpans;
  /** The time its elapsed figures are read against, in milliseconds. */
  readonly nowMs: number;
  /** Whether the page can take its following of that run up again. */
  readonly canFollowAgain: boolean;
  /** Takes the page's following of that run up again. */
  readonly followAgain: () => void;
}

function Row({
  run,
  openRef,
  onOpen,
}: {
  run: RunSummaryRow;
  /** Held by the place, so Open takes the focus back from the opened run. */
  openRef: Ref<ButtonProps.Ref>;
  onOpen: (runId: string) => void;
}) {
  const duration = rowDurationLabel(run);
  const goalMuted = run.goal === '' ? ' wf-runs-muted' : '';
  return (
    <li className="wf-runs-row" data-testid="runs-row">
      <span className={`wf-runs-state wf-runs-${run.status}`}>
        {runStateWord(run.status)}
      </span>
      <time className="wf-runs-when" dateTime={run.started_at}>
        {localTimeText(run.started_at)}
      </time>
      {duration !== undefined && (
        <span className="wf-runs-muted" data-testid="runs-row-duration">
          {duration}
        </span>
      )}
      {run.harness !== undefined && (
        <code className="wf-runs-muted" data-testid="runs-row-harness">
          {run.harness}
        </code>
      )}
      <code className="wf-runs-id wf-runs-muted">{run.run_id}</code>
      <Button
        ref={openRef}
        ariaLabel={`Open run ${run.run_id}`}
        onClick={() => onOpen(run.run_id)}
      >
        Open
      </Button>
      <p className={`wf-runs-goal${goalMuted}`} data-testid="runs-row-goal">
        <RunGoalText run={run} />
      </p>
    </li>
  );
}

function OpenedRun({
  row,
  runId,
  recipe,
  known,
  workflow,
  readChecks,
  progress,
  failure,
  children,
  regionRef,
  onBack,
}: {
  row: RunSummaryRow | undefined;
  runId: string;
  /** The recipe the list is of, which names the run in its head. */
  recipe: string | undefined;
  /** What the page holds of the run, for its Details. */
  known: Omit<RunDetailsInput, 'checks'>;
  /** The file the run is drawn against. */
  workflow: WorkflowView;
  readChecks: ReadChecks | undefined;
  progress: RunProgress | undefined;
  /** Why the list of runs could not be read, if that happened. */
  failure: string | undefined;
  children: React.ReactNode;
  /** Held by the place, which moves the focus here when the run is opened. */
  regionRef: Ref<HTMLElement>;
  onBack: () => void;
}) {
  const duration = runDurationLabel(progress);
  // The state of the run as its own events have it, which the row of the list
  // only stands in for: a list read that failed must not leave Running here
  // beside a floor that says the run passed.
  const state = openedState(progress, row);
  return (
    <section
      ref={regionRef}
      tabIndex={-1}
      className="wf-runs wf-runs-opened"
      aria-label={`Run ${runId}`}
    >
      <div className="wf-runs-opened-head">
        <Button iconName="arrow-left" onClick={onBack}>
          All runs
        </Button>
        {recipe === undefined ? (
          <code className="wf-runs-id">{runId}</code>
        ) : (
          <code className="wf-runs-recipe" data-testid="runs-opened-recipe">
            {recipe}
          </code>
        )}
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
            {localTimeText(row.started_at)}
          </time>
        )}
        {duration !== undefined && (
          <span className="wf-runs-muted" data-testid="runs-duration">
            {duration}
          </span>
        )}
      </div>
      {row && (
        <p className="wf-runs-goal" data-testid="runs-opened-goal">
          <RunGoalText run={row} />
        </p>
      )}
      <RunDetails
        runId={runId}
        known={known}
        workflow={workflow}
        readChecks={readChecks}
        reread={state?.token}
      />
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
 * state, the start time in the reader's time zone, the id and the goal of
 * each, and the floor of the one that is opened. The head of an opened run
 * names the recipe, and its Details gather what the server sends of it.
 *
 * The list is `GET /api/runs` as the page reads it, read again when this
 * place is opened and when a run opened here ends while the list still has
 * it running: the list holds the runs of other windows too, so leaving it as
 * the page last read it would keep a run that has since started or ended out
 * of it. A run opened here is read through its events, from the first one, or
 * by reading the run itself on a server that does not serve those events,
 * which is how the page takes a run up again after a reload. The run the page
 * is already following is not read again: its state comes straight from the
 * follower the page keeps.
 *
 * A row that has its `finished_at` shows how long the run took, and its
 * `harness` the harness it ran on. A running row shows no figure, as the list
 * is not read again on a timer. An older server lists neither field, so the
 * list then says to open a run to see how long it took. The run that is
 * opened shows how long it took, read from the `run_finished` event of that
 * run, and a run still going has its clock ticking.
 *
 * A past run is drawn against the copy of its file the server kept, read
 * before the run is followed so its events are read once, in that file's
 * order. A server that does not serve that copy, a run that kept none, or a
 * copy the server now rejects leaves the file as it is saved now, and the
 * floor says so.
 *
 * Open and All runs each take away the control that was pressed, so the focus
 * moves with the screen: to the opened run's region on the way in, and back to
 * that row's Open button on the way out.
 */
export function RunsView({
  runs,
  failure,
  refreshRuns,
  workflow,
  harness,
  text,
  readEvents,
  readRunState,
  readRunHarness,
  readRunWorkflow,
  readChecks,
  validate,
  scheduler,
  now,
  live,
  reasonSentence,
  outputReason,
  recipe,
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
  /**
   * Reads the events of a run; `undefined` without a session, and for a
   * server that does not serve the event stream.
   */
  readEvents: ReadEvents | undefined;
  /**
   * Reads the state of a run, which follows a run opened here when
   * `readEvents` is undefined and checks for its end when its events stay
   * quiet; `undefined` without a session.
   */
  readRunState?: ReadRunState | undefined;
  /**
   * Reads the harness a run used; `undefined` without a session. A run this
   * page did not start, whose row in the list has no `harness`, has its own
   * harness read through this, since the events of a run do not carry it.
   */
  readRunHarness: ReadRunHarness | undefined;
  /**
   * Reads the file a run started from; `undefined` without a session, and for
   * a server that does not serve it.
   */
  readRunWorkflow?: ReadRunWorkflow | undefined;
  /**
   * Reads the state of the checks of a run, for its Details; `undefined`
   * without a session.
   */
  readChecks?: ReadChecks | undefined;
  /** Checks that file for its drawing; `undefined` without a session. */
  validate?: ValidatePort | undefined;
  scheduler: Scheduler;
  /** The time now, in milliseconds. */
  now: () => number;
  live: LiveRun;
  reasonSentence: ReasonSentence;
  /** Why no stage output is reported, on a server that reports none. */
  outputReason?: string | undefined;
  /** The name of the recipe whose runs these are. */
  recipe?: string | undefined;
}) {
  const [opened, setOpened] = useState<string>();
  const rows = historyRows(runs);
  // Opening a run swaps the list for its floor, and All runs swaps it back, so
  // the control that was pressed is gone by the time the next screen is drawn.
  // The focus is moved to what took its place, or else the keyboard is left on
  // the document body and a screen reader says nothing about the change.
  const openedRegion = useRef<HTMLElement>(null);
  const listRegion = useRef<HTMLElement>(null);
  const openButtons = useRef(new Map<string, ButtonProps.Ref>());
  const moveFocus = useRef<
    { readonly to: 'opened' } | { readonly to: 'row'; readonly runId: string }
  >(undefined);
  useLayoutEffect(() => {
    const pending = moveFocus.current;
    if (!pending) return;
    moveFocus.current = undefined;
    if (pending.to === 'opened') {
      openedRegion.current?.focus();
      return;
    }
    // A list read can drop the row that was opened, and the region it would
    // have been in then takes the focus instead of nothing taking it.
    const button = openButtons.current.get(pending.runId);
    if (button) button.focus();
    else listRegion.current?.focus();
  });
  const open = (runId: string) => {
    moveFocus.current = { to: 'opened' };
    setOpened(runId);
  };
  const back = (runId: string) => {
    moveFocus.current = { to: 'row', runId };
    setOpened(undefined);
  };
  // This place is mounted when it is opened and dropped when it is left, and
  // `GET /api/runs` lists the runs of other windows too, so the list is read
  // again on the way in rather than left as the page last read it.
  useEffect(() => {
    refreshRuns();
  }, [refreshRuns]);
  const isLive = opened !== undefined && opened === live.runId;
  // The page follows its own run already, so only another run is read here.
  const copy = useRunCopy({
    read: readRunWorkflow,
    validate,
    runId: isLive ? undefined : opened,
  });
  const pastView = copy.kind === 'read' ? copy.copy.source.view : workflow;
  const order = useMemo(
    () => pastView.stages.map((stage) => stage.name),
    [pastView],
  );
  // The follower waits for the copy, so the events are read once, in the
  // order of the file the run used.
  const follow = useFollowRun({
    readEvents,
    readRunState,
    scheduler,
    now,
    runId: isLive || copy.kind === 'reading' ? undefined : opened,
    order,
  });
  const row = rowOf(runs, opened);
  // The session harness is the run's own only for a run this page started
  // itself: a run it joined after a 409, or took up again after a reload, ran
  // on whatever harness started it, which is the run's to report. Any other
  // run takes the harness of its row, and a row from a server that lists none
  // has the run read once for it, the one the page follows included. Until
  // that read lands, or when it fails, the floor says the harness it shows is
  // the current setting rather than passing it off as the run's.
  const harnessOfThePage = isLive && live.startedHere;
  const knownHarness = harnessOfThePage ? harness : row?.harness;
  const readHarness = useRunHarness({
    read: readRunHarness,
    runId: knownHarness === undefined ? opened : undefined,
  });
  const ofThisRunHarness =
    knownHarness !== undefined || readHarness.harness !== undefined;
  const runHarness = knownHarness ?? readHarness.harness ?? harness;
  const run = isLive ? live.run : follow.run;
  // The live run keeps the file it started from; any other run is drawn from
  // the server's copy, or else against the one saved now.
  const drawn = isLive
    ? live.source
    : copy.kind === 'read'
      ? copy.copy.source
      : { view: workflow, text };
  const drawnOfThisRun = isLive ? live.ofThisRun : copy.kind === 'read';
  const drawnChanged = isLive
    ? live.changed
    : copy.kind === 'read' && copy.copy.changed;
  const ended = isLive ? live.ended : follow.status.kind === 'finished';
  const over = ended || run?.outcome !== undefined;
  const pastSpans = useStageClock({
    runId: isLive ? undefined : opened,
    run: isLive ? undefined : run,
    now,
  });
  // The list already has this run as over and its events have not come yet,
  // so the floor cannot say how far it got, and its head times a run only
  // from those events.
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
            runTiming(row, firstSeen.current?.at ?? now()),
            () => clockNow,
            { ended },
          );

  if (opened !== undefined) {
    return (
      <OpenedRun
        row={row}
        runId={opened}
        recipe={recipe}
        known={{
          harness: ofThisRunHarness ? runHarness : undefined,
          row,
          run,
          progress,
          fileOfThisRun: drawnOfThisRun,
          fileChanged: drawnChanged,
        }}
        workflow={drawn.view}
        readChecks={readChecks}
        progress={progress}
        failure={failure}
        regionRef={openedRegion}
        onBack={() => back(opened)}
      >
        {/* The live run is followed by the page, so its failure and its way
            back to following come from there, in the words the Run view uses.
            Any other run is read by the follower above. */}
        {isLive ? (
          <FollowAlerts
            status={live.status}
            place="runs"
            canFollowAgain={live.canFollowAgain}
            onFollowAgain={live.followAgain}
          />
        ) : (
          follow.status.kind === 'failed' && (
            <Alert type="error" data-testid="runs-follow-error">
              {follow.status.message} The run could not be read again here.
            </Alert>
          )
        )}
        <RunFloor
          workflow={drawn.view}
          harness={runHarness}
          harnessOfThisRun={ofThisRunHarness}
          text={drawn.text}
          workflowOfThisRun={drawnOfThisRun}
          workflowChanged={drawnChanged}
          run={run}
          runId={opened}
          progress={progress}
          ended={ended}
          reasonSentence={reasonSentence}
          outputReason={outputReason}
          // Any run but the live one is read here from when this place
          // opened it, so a time it watched is counted from then.
          runJoined={isLive ? live.joined : true}
          spans={isLive ? live.stageSpans : pastSpans}
          nowMs={isLive ? live.nowMs : clockNow}
        />
      </OpenedRun>
    );
  }
  return (
    <section
      ref={listRegion}
      tabIndex={-1}
      className="wf-runs"
      aria-label="Past runs of this recipe"
    >
      {failure !== undefined && (
        <Alert type="warning" data-testid="runs-error">
          {failure}
        </Alert>
      )}
      {rows.length === 0 ? (
        <p className="wf-runs-muted">No runs yet.</p>
      ) : (
        <>
          {listLacksEnd(rows) && (
            <p className="wf-runs-muted" data-testid="runs-duration-note">
              {DURATION_NOT_IN_LIST}
            </p>
          )}
          <ol className="wf-runs-list" role="list">
            {rows.map((run) => (
              <Row
                key={run.run_id}
                run={run}
                openRef={(button) => {
                  if (button) openButtons.current.set(run.run_id, button);
                  else openButtons.current.delete(run.run_id);
                }}
                onOpen={open}
              />
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
