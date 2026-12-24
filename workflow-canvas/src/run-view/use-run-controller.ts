// SPDX-License-Identifier: Apache-2.0
import { useEffect, useMemo, useState } from 'react';
import type { TrustHint, WorkflowChecks } from '../api/types';
import type { ValidatePort } from '../designer-view/yaml-draft';
import { shownOutcome } from '../designer/core/outcome-text';
import { goalProblem } from '../execution/core/goal';
import type { RunMemory, Scheduler } from '../execution/core/ports';
import {
  checkRows,
  checksRereadKey,
  type CheckRow,
  type ReadChecks,
} from '../execution/core/run-checks';
import {
  progressText,
  runProgress,
  type RunProgress,
} from '../execution/core/run-progress';
import {
  attentionFor,
  gateAnnouncement,
  gateAttention,
  gateOffered,
  type Attention,
} from '../execution/core/attention';
import type { AnswerStage } from '../execution/core/gate-answer';
import type { FollowedRun } from '../execution/core/run-follow';
import { historyRows, type RunSummaryRow } from '../execution/core/run-history';
import { hasEnded, rowOf } from '../execution/core/runs-place';
import { stageIsGate } from '../execution/core/stage-detail';
import { stageDeclared } from '../execution/core/stage-panel';
import type { StageSpans } from '../execution/core/stage-clock';
import { useStageClock } from '../execution/use-stage-clock';
import type { ReadEvents } from '../run-client/follow-run-events';
import type { ReadRunState } from '../run-client/poll-run';
import {
  useFollowRun,
  type FollowRunState,
} from '../run-client/use-follow-run';
import {
  declaredParamsOf,
  keptParams,
  paramBoxes,
  paramsProblem,
  paramsUnknownProblem,
  PARAMS_LOADING,
  runParams,
  withParam,
  type ParamBox,
  type ParamsState,
  type ParamTexts,
  type ReadTrust,
  type StartRun,
} from './run-params';
import {
  canStartRun,
  followedRunId,
  goalIsOfThisRun,
  goalText,
  sameGoalSource,
  startDisabledReason,
  runWasJoined,
  startNotice,
  terminalAskOf,
  trustRefusalOf,
  type GoalSource,
  type RunLifecycle,
  type RunStart,
  type StartNotice,
  type TerminalAsk,
  type TrustRefused,
} from './run-start';
import {
  runStartedHere,
  runStartRequested,
  type RunSource,
  type RunSourceState,
} from './run-source';
import type { ReadRunWorkflow } from './run-copy';
import type { RunStopState, StopRun } from './run-stop';
import { useRunCopy } from './use-run-copy';
import { useRunSource } from './use-run-source';
import { runTiming } from './run-timing';
import { useRunClock } from './use-run-clock';
import {
  useRunHistory,
  type ListRuns,
  type RunHistory,
} from './use-run-history';
import { useRunChecks } from './use-run-checks';
import { useRunStart } from './use-run-start';
import { useRunStop } from './use-run-stop';

/** The calls of the session that following a run makes. */
export interface RunViewPorts {
  /** Starts a run with its params, as `POST /api/run` does. */
  readonly start: StartRun;
  /**
   * Reads what the server says of trust for the file `start` runs, which Run
   * again does before it starts. Left out, Run again starts with no hint.
   */
  readonly readTrust?: ReadTrust | undefined;
  /**
   * Reads the events of a run; `undefined` without a session, and for a
   * server that does not serve the event stream.
   */
  readonly readEvents: ReadEvents | undefined;
  /**
   * Reads the state of a run, which follows it when `readEvents` is
   * undefined and checks for its end when its events stay quiet; `undefined`
   * without a session.
   */
  readonly readRunState?: ReadRunState | undefined;
  /** Lists the past runs; `undefined` without a session. */
  readonly listRuns: ListRuns | undefined;
  /** Reads the state of the run's checks; `undefined` without a session. */
  readonly readChecks: ReadChecks | undefined;
  /**
   * Reads the file a run started from; `undefined` without a session, and for
   * a server that does not serve it.
   */
  readonly readRunWorkflow?: ReadRunWorkflow | undefined;
  /** Checks that file for its drawing; `undefined` without a session. */
  readonly validate?: ValidatePort | undefined;
  /**
   * Asks a run to stop; `undefined` without a session, and for a server that
   * does not serve it.
   */
  readonly stop?: StopRun | undefined;
  /**
   * Answers a gate that waits; `undefined` without a session, and for a server that does not serve it. A waiting
   * stage is announced as waiting for the person only when it is there.
   */
  readonly answer?: AnswerStage | undefined;
  /** Waits between the reads of a run. */
  readonly scheduler: Scheduler;
  /** The time now, in milliseconds. */
  readonly now: () => number;
}

/** Where the run is, and the ways to act on it, for a view to draw. */
export interface RunController {
  /** The text of the Goal box. */
  readonly goal: string;
  /** One box per param the workflow declares, in the order of the file. */
  readonly params: readonly ParamBox[];
  /**
   * The checks the workflow declares with the state the run reports for
   * each, in the order of the file. It is empty when it declares none.
   */
  readonly checks: readonly CheckRow[];
  /** Why the checks of the run could not be read, if that happened. */
  readonly checksFailure: string | undefined;
  /** Whether that text is the goal of the run being followed. */
  readonly ofThisRun: boolean;
  /**
   * The row of the past runs for the run being followed when `ofThisRun` is
   * false, which holds the goal it was started with. It is `undefined` until
   * the list names that run.
   */
  readonly joinedRun: RunSummaryRow | undefined;
  /**
   * The workflow the run being followed uses: the file kept the moment this
   * page asked for that run, or for a run it did not start the copy the
   * server kept, else the file as it is saved now. The run is read and drawn
   * against it, stage order included, so a save while the run goes on cannot
   * relabel it.
   */
  readonly runSource: RunSourceState;
  readonly canStart: boolean;
  /** Why a run cannot be started, for the button to say. */
  readonly disabledReason: string | undefined;
  /** What went wrong with a start, for the alert under the button. */
  readonly notice: StartNotice | undefined;
  /** Where the follower of the run is. */
  readonly follow: FollowRunState;
  /** The run as its events have it, once there is one. */
  readonly run: FollowedRun | undefined;
  /** The past runs, why they could not be read, and the way to read again. */
  readonly history: RunHistory;
  /** How far the run has got, once there is a run. */
  readonly progress: RunProgress | undefined;
  /** Whether the run has ended, which the stages and the console say too. */
  readonly ended: boolean;
  /**
   * A run of this workflow is going and the page is following it. The header
   * swaps Run for Stop run on this, and not on `lifecycle.active`: a start
   * whose outcome is unknown is a run at risk, but the page cannot say one is
   * going, so Run stays there and says why it is off.
   */
  readonly runGoing: boolean;
  /** Whether Stop run can ask the server to stop the run. */
  readonly stopServed: boolean;
  /** Where the ask to stop the run being followed is. */
  readonly stopState: RunStopState;
  /** Asks the run being followed to stop. */
  stopRun(): void;
  /** The id of the run being followed, so a view can key its state on it. */
  readonly runId: string | undefined;
  /**
   * Whether that run is the newest ended run of the list, shown because this
   * page has no run of its own. Nobody here asked for it, so it takes no focus and
   * is not announced.
   */
  readonly runFromList: boolean;
  /**
   * When each stage of the run started and ended; `watchStages` says where
   * each time comes from.
   */
  readonly stageSpans: StageSpans;
  /**
   * Whether the page joined a run the server already had, so a stage time it
   * watched starts from the join. The Agent tab says so beside it.
   */
  readonly runJoined: boolean;
  /**
   * The time the elapsed figures are read against, in milliseconds. It moves
   * while the run goes on and stops with it, so every elapsed time on the
   * page is read against one clock.
   */
  readonly nowMs: number;
  /**
   * Whether the person has typed a goal or asked for a run, so the Goal box
   * holds back its error until then.
   */
  readonly goalTouched: boolean;
  /**
   * Whether the follower gave up, so the run can be followed again. The run
   * may still be going on the server, which is why Run stays disabled.
   */
  readonly canFollowAgain: boolean;
  /**
   * What the page outside the view needs: whether a run would be lost, and
   * the sentences for the one live region it keeps.
   */
  readonly lifecycle: RunLifecycle;
  /** Takes the text of the Goal box. */
  goalTyped(text: string): void;
  /** Takes the text of one param box. */
  paramTyped(name: string, text: string): void;
  /** Starts a run with the goal and the params in the boxes. */
  startRun(): void;
  /**
   * Follows a run that a resume started, in place of the one followed now,
   * and says whether it did: not while a start of the page's own is in flight.
   */
  followRun(runId: string): boolean;
  /** The last start refused because the recipe is not trusted. */
  readonly trust: TrustRefused | undefined;
  /**
   * The terminal question the start in flight is expected to wait on, when the
   * page opened its dialog at once. It ends with the answer of the start.
   */
  readonly terminalAsk: TerminalAsk | undefined;
  /**
   * What the run is waiting for the person to do, when it is waiting. This
   * release has one such moment: a start the server refused because the
   * recipe is not trusted, which only a person can put right. It stands while
   * the refusal stands, whether its dialog is open or closed, because closing
   * the dialog does not trust the recipe.
   */
  readonly attention: Attention | undefined;
  /** Opens again what answers the attention: for a trust refusal, its dialog. */
  openAttention(): void;
  /** Repeats the refused start with the same params. */
  runAgain(goal: string): void;
  /** Records that the trust dialog was closed. */
  closeTrust(refusal: number): void;
  /**
   * Follows the run again from where the reads stopped. It does nothing
   * unless `canFollowAgain`.
   */
  followAgain(): void;
}

// The sentence of a follow that ended badly, for the live region. The view
// says which of the two it is in the header of its alert; the live region has
// one sentence to say it in, so it carries that word itself.
function followMessage(follow: FollowRunState): string {
  const { status } = follow;
  if (status.kind === 'failed') {
    return `The run is no longer followed. ${status.message}`;
  }
  if (status.kind === 'session_lost') {
    return `The server no longer knows this session. ${status.message}`;
  }
  return '';
}

/** No typed text, as one object for every render. */
const NO_TEXTS: ParamTexts = {};

// What a person has typed for one workflow: the goal, if they typed one, and
// the text of each param box they typed into.
interface Typed {
  readonly source: GoalSource;
  readonly goal?: string;
  readonly params: ParamTexts;
}

// A run taken from the list is not announced, not even when it cannot be
// read: the live alert would interrupt a person who never asked for it, in
// Design too. Its state and any failure are on the floor for whoever looks.
// What the person's own start said is still announced.
function quietLifecycle(
  lifecycle: RunLifecycle,
  startSaid: Pick<RunLifecycle, 'error' | 'attention'>,
): RunLifecycle {
  return { active: lifecycle.active, status: '', ...startSaid };
}

// Whether a start is still waiting on the server or may have started a run,
// so the newest run of the list must not stand in for it.
function startPending(start: RunStart): boolean {
  return start.kind === 'starting' || start.kind === 'unsure';
}

/**
 * Follows a run of one workflow: the state of a start, the events of the run,
 * the past runs and the clock of the elapsed time, with the ways to type a
 * goal, fill in the declared params and start a run.
 *
 * It keeps the file the moment a run is asked for and follows the run against
 * that copy, so the run's stage order and the file a view draws are the ones
 * the run was started from and a save cannot relabel either.
 *
 * The page holds this, not the view that draws it, so a run goes on while a
 * person looks at something else: the only follower of a run must not be
 * taken off the page by a change of tab. `ports` are the calls of one
 * workflow, so another workflow is another `ports` object, and the state
 * here starts again for it, the run its session kept included. Ports whose
 * reads are `undefined` are a page with no session: nothing is read.
 */
export function useRunController({
  saved,
  goalDefault,
  params: paramsState = PARAMS_LOADING,
  declaredChecks,
  ports,
  runMemory,
  trust,
}: {
  /**
   * What the server said of trust for the file as it is saved now, while that
   * still describes it (`currentTrustHint`). Without it the page does not know
   * and a Run opens no dialog before the server answers.
   */
  readonly trust?: TrustHint | undefined;
  /**
   * The workflow file as it is saved now. A copy of it is kept the moment
   * this page asks for a run, and that copy is what the run is followed
   * against, so a save while the run goes on changes neither the stage order
   * the events are replayed in nor the file the view draws.
   */
  readonly saved: RunSource;
  /**
   * The `params.goal.default` of the workflow, when it declares one. Without
   * it the Goal box starts with the outcome of the saved file, or empty for a
   * blank recipe's placeholder outcome.
   */
  readonly goalDefault?: string;
  /**
   * What the page knows about the params the workflow declares. A page that
   * has not been told yet keeps Run off, because a run started then would
   * send the goal alone and leave every typed value behind.
   */
  readonly params?: ParamsState;
  /** The checks the workflow declares, when it declares any. */
  readonly declaredChecks?: WorkflowChecks;
  readonly ports: RunViewPorts;
  /** Keeps the run across a reload; a page without it starts afresh. */
  readonly runMemory?: RunMemory;
}): RunController {
  // What a person types belongs to the workflow it was typed for, which the
  // calls of its session name. Reading the workflow's fields again, as a save
  // does, leaves those calls alone, so the typed goal and param values
  // survive it; another workflow brings its own calls and starts afresh.
  const goalSource: GoalSource = {
    start: ports.start,
    list: ports.listRuns,
  };
  const [typedFor, setTypedFor] = useState<Typed>();
  const own = sameGoalSource(typedFor?.source, goalSource)
    ? typedFor
    : undefined;
  // A recipe with no default goal still says what it is for in its outcome,
  // which is a goal the person can run as it is or change. A blank recipe's
  // outcome is still the ask to write one, so its box starts empty.
  const goal = goalText(
    own?.goal,
    goalDefault ?? shownOutcome(saved.view.intent.outcome),
  );
  const declared = declaredParamsOf(paramsState);
  const params = paramBoxes(declared, own?.params ?? NO_TEXTS);
  // The names the server last said the workflow declares, as one value the
  // effect below compares. A param name has no line break in it, so the join
  // cannot run two names together.
  const declaredNames =
    paramsState.kind === 'ready'
      ? declared.map((param) => param.name).join('\n')
      : undefined;
  // A save can take a param out of the file. Its text is dropped once the new
  // declarations are read, so declaring that name again later starts from the
  // new declaration's default instead of reviving what was typed for the old
  // one. A read still going, or one that failed, declares nothing and so
  // prunes nothing.
  useEffect(() => {
    if (declaredNames === undefined) return;
    const kept = new Set(declaredNames === '' ? [] : declaredNames.split('\n'));
    setTypedFor((held) => {
      if (!held) return held;
      const texts = keptParams(held.params, kept);
      return Object.keys(texts).length === Object.keys(held.params).length
        ? held
        : { ...held, params: texts };
    });
  }, [declaredNames]);
  const typeInto = (change: (held: Typed) => Typed) =>
    setTypedFor((held) =>
      change(
        sameGoalSource(held?.source, goalSource) && held
          ? held
          : { source: goalSource, params: NO_TEXTS },
      ),
    );
  const {
    start: started,
    begin,
    rerun,
    adopt,
    forget,
    closeTrust,
    openTrust,
  } = useRunStart({
    port: { start: ports.start },
    ...(runMemory ? { memory: runMemory } : {}),
  });
  // A page with no run of its own follows the newest ended run of the list,
  // so the Run view shows the last run of the recipe rather than an empty
  // floor. A start the server refused leaves it on show.
  const [newestListed, setNewestListed] = useState<string>();
  const listedRunId =
    followedRunId(started) === undefined && !startPending(started)
      ? newestListed
      : undefined;
  const runFromList = listedRunId !== undefined;
  const runId = followedRunId(started) ?? listedRunId;
  const startedHere = runStartedHere(started);
  const copy = useRunCopy({
    read: ports.readRunWorkflow,
    validate: ports.validate,
    runId: startedHere ? undefined : runId,
  });
  const runSource = useRunSource({
    runId,
    startRequested: runStartRequested(started),
    startedHere,
    copy: copy.kind === 'read' ? copy.copy : undefined,
    saved,
  });
  // The run order of the file the run uses, not of the file as it is saved
  // now: renaming a stage and saving mid-run must not move the run's events
  // onto a stage it never had.
  const stages = useMemo(
    () => runSource.source.view.stages.map((stage) => stage.name),
    [runSource.source],
  );
  // The follower waits for the run's own file, so it reads the events once,
  // in that file's order, rather than starting again when the copy lands.
  const follow = useFollowRun({
    readEvents: ports.readEvents,
    readRunState: ports.readRunState,
    scheduler: ports.scheduler,
    now: ports.now,
    runId: copy.kind === 'reading' ? undefined : runId,
    order: stages,
  });
  const run = follow.run;
  const status = follow.status.kind;
  // The follower has its own finished state: the server can report a run as
  // over in a read that brings no `run_finished` event, and the run has then
  // ended all the same. A run taken from the list has ended too: only a row
  // the list has as ended is taken, so it never reads as a run going.
  const runFinished =
    status === 'finished' || run?.outcome !== undefined || runFromList;
  const ended = status === 'finished' || status === 'failed';
  const gone = status === 'session_lost';
  const history = useRunHistory({
    list: ports.listRuns,
    // A run taken from the list has ended and is in it already, so following
    // it is no reason to read the list again.
    reread: runFromList
      ? 'listed'
      : `${runId ?? ''}:${runFinished ? 'ended' : status}`,
  });
  // Only the newest run, and only once it has ended: one still going belongs
  // to whoever started it, and a Run pressed here joins it through the
  // server's 409. An older run shown under it would read as the last one.
  const top = historyRows(history.runs)[0];
  const newest = hasEnded(top) ? top?.run_id : undefined;
  if (newest !== newestListed) setNewestListed(newest);
  // A run that has ended, or one that cannot be followed any more, must not
  // be taken up again by a reload. What the view shows is left as it is.
  useEffect(() => {
    if (runId !== undefined && (ended || gone)) forget();
  }, [runId, ended, gone, forget]);
  // When each run was first followed, so the progress strip can time a run
  // that the list of past runs does not name yet.
  const [seen, setSeen] = useState<{ runId: string; at: number }>();
  if (runId !== undefined && seen?.runId !== runId) {
    setSeen({ runId, at: ports.now() });
  }
  const clockNow = useRunClock({
    scheduler: ports.scheduler,
    now: ports.now,
    ticking: status === 'following' && !runFinished,
  });
  const stageSpans = useStageClock({ runId, run, now: ports.now });
  // A 409 `not_running` asks for a read of the run, as the contract says.
  const stop = useRunStop({
    stop: ports.stop,
    runId,
    onNotRunning: follow.readEnd,
  });
  const decision = {
    start: started,
    runFinished,
    goalProblem: goalProblem(goal),
    paramsProblem: paramsUnknownProblem(paramsState) ?? paramsProblem(params),
    followFailed: status === 'failed',
    // A page with neither reader never learns that the run ended, so Run
    // would otherwise stay off under a sentence about a run in progress.
    noRunRead:
      ports.readEvents === undefined && ports.readRunState === undefined,
  };
  const followedRow = rowOf(history.runs, runId);
  const timing = runTiming(followedRow, seen?.at ?? ports.now());
  // The follower seeds its stages from the file the page draws the run
  // against. Without the run's own file that is the file as it is saved now,
  // so there is no total of this run's stages to count, and the sentence
  // this view announces says where the run is and no more.
  const progress = run
    ? runProgress(run, timing, () => clockNow, {
        ended: status === 'finished',
        ofThisRun: runSource.ofThisRun,
      })
    : undefined;
  const checks = useRunChecks({
    read: ports.readChecks,
    runId,
    reread: checksRereadKey(runId, run, runFinished),
  });
  const notice = startNotice(started);
  // The recipe is not trusted, so the run is waiting for the person. The
  // pattern is keyed by a stage, and the stage that would have run first is
  // the one nothing can start at: that card, that row and the notice all say
  // the same thing.
  const refusedForTrust = trustRefusalOf(started);
  const firstStage = runSource.source.view.stages[0]?.name;
  const attention =
    refusedForTrust !== undefined && firstStage !== undefined
      ? attentionFor(firstStage, 'trust_required')
      : undefined;
  // A start whose outcome is unknown counts as a run at risk: the server may
  // have taken it, and this page is the only one that could pick it up again,
  // so it must still warn before it swaps the workflow away.
  const atRisk =
    started.kind === 'starting' ||
    started.kind === 'going' ||
    started.kind === 'unsure';
  // A follow that ended badly follows nothing: the reads have stopped and the
  // kept run id is dropped, so no swap warning could save the run. A person
  // who wants it back presses Follow again, which the view offers, or reloads;
  // warning about a lost run on the way out would only talk them out of the
  // very thing that gets them going again. A page with no read of a run at
  // all follows nothing either, and never will, so a run started against it
  // must not leave Run as Stop run for the life of the page.
  const unfollowed =
    status === 'failed' ||
    gone ||
    (ports.readEvents === undefined && ports.readRunState === undefined);
  const blockedDeclared =
    runSource.ofThisRun && progress?.blocked
      ? stageDeclared(runSource.source.view, progress.blocked.name)
      : undefined;
  // A refusal the person is waited on for is announced as the attention
  // sentence alone: one message, in the page's own words. The server's
  // sentence for it says "workflow", which is the word the command line
  // uses, and it reaches the person through the dialog instead.
  const startSaid = {
    ...(notice && !attention
      ? { error: `${notice.header} ${notice.message}` }
      : {}),
    ...(attention ? { attention: attention.sentence } : {}),
  };
  // A stage that waits for a person is said once, in the same region.
  const gateWaiting = attention
    ? undefined
    : gateAttention(
        run,
        gateOffered(
          ports.answer !== undefined,
          status,
          !runFinished && !unfollowed,
        ),
      );
  const blockedStage = run?.stages.find(
    (stage) => stage.name === progress?.blocked?.name,
  );
  const lifecycle: RunLifecycle = {
    active: atRisk && !runFinished && !unfollowed,
    status: progress ? progressText(progress) : '',
    ...(progress?.outcome === 'halted' && progress.blocked?.reason !== undefined
      ? {
          reason: progress.blocked.reason,
          ...(blockedDeclared === undefined
            ? {}
            : { declared: blockedDeclared }),
          ...(blockedStage !== undefined &&
          stageIsGate(blockedStage, blockedDeclared)
            ? { gate: true as const }
            : {}),
          ...(blockedStage?.detail === undefined
            ? {}
            : { detail: blockedStage.detail }),
        }
      : {}),
    ...startSaid,
    ...(gateWaiting ? { attention: gateAnnouncement(gateWaiting, run) } : {}),
    ...(follow.status.kind === 'failed' || gone
      ? { error: followMessage(follow) }
      : {}),
  };
  const ofThisRun = goalIsOfThisRun(started, runFinished);
  return {
    goal,
    params,
    checks: checkRows(declaredChecks, checks.states, stages),
    checksFailure: checks.failure,
    ofThisRun,
    joinedRun: ofThisRun ? undefined : followedRow,
    runSource,
    canStart: canStartRun(decision),
    disabledReason: startDisabledReason(decision),
    notice,
    follow,
    run,
    history,
    progress,
    ended: status === 'finished',
    runGoing: runId !== undefined && !runFinished && !unfollowed,
    stopServed: ports.stop !== undefined,
    stopState: stop.state,
    stopRun: stop.ask,
    runId,
    runFromList,
    stageSpans,
    // A run taken from the list is watched from when it was taken, as a
    // joined run is.
    runJoined: runWasJoined(started) || runFromList,
    nowMs: clockNow,
    goalTouched: own?.goal !== undefined || started.kind !== 'idle',
    canFollowAgain: status === 'failed',
    lifecycle: runFromList ? quietLifecycle(lifecycle, startSaid) : lifecycle,
    goalTyped: (text) => typeInto((held) => ({ ...held, goal: text })),
    paramTyped: (name, text) =>
      typeInto((held) => ({
        ...held,
        params: withParam(held.params, name, text),
      })),
    startRun: () => {
      const wanted = runParams(goal, params);
      // After a question that was put in the terminal, the same bytes may be
      // asked about again at once, which the hint held since the document was
      // read cannot say. Run reads it afresh, as Run again does.
      if (trustRefusalOf(started)?.afterQuestion === true && ports.readTrust) {
        rerun(wanted, ports.readTrust);
        return;
      }
      begin(wanted, trust);
    },
    followRun: adopt,
    trust: trustRefusalOf(started),
    terminalAsk: terminalAskOf(started),
    runAgain: () => {
      const refused = trustRefusalOf(started);
      // The terminal may or may not be able to ask now, so the hint is read
      // again for the bytes the server will see, and the old one is not used.
      if (refused) rerun(refused.params, ports.readTrust);
    },
    closeTrust,
    attention,
    openAttention: openTrust,
    followAgain: follow.retry,
  };
}
