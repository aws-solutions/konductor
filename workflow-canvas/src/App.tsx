// SPDX-License-Identifier: Apache-2.0
import AppLayout from '@cloudscape-design/components/app-layout';
import Alert from '@cloudscape-design/components/alert';
import ContentLayout from '@cloudscape-design/components/content-layout';
import Header from '@cloudscape-design/components/header';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  createReasonOf,
  libraryReasonsOf,
  libraryRunServed,
  liveOutputReasonOf,
  runResumeServed,
  runStopServed,
  stageOutputIterationServed,
  stageOutputServed,
  stageAnswerServed,
  stageInputServed,
  runWorkflowServed,
  serves,
  STAGE_OUTPUT_UNAVAILABLE,
} from './api/capabilities';
import { Breadcrumbs } from './chrome/Breadcrumbs';
import './chrome/chrome.css';
import { ModePanels, type PageView } from './chrome/ModeSwitch';
import { PageHeaderActions } from './chrome/PageHeaderActions';
import { PageTitle } from './chrome/PageTitle';
import { TOP_BAR_ID, TopBar } from './chrome/TopBar';
import { DesignView } from './design-view/DesignView';
import { isDirty, textOf as draftTextOf } from './designer/core';
import { useEditor } from './designer/use-editor';
import { useLeaveGuard } from './designer/use-leave-guard';
import { useSettled } from './designer/use-settled';
import {
  reasonSentence,
  type RunMemory,
  type Scheduler,
} from './execution/core';
import { timerScheduler } from './execution/timer-scheduler';
import type { SwapRisk } from './launch/swap-guard';
import {
  COPY_AND_EDIT,
  COPY_AND_RUN,
  LibraryView,
} from './library-view/LibraryView';
import { TrustNote } from './library-view/TrustNote';
import type { WorkflowDocument } from './api/types';
import type { LibraryDocument, NextPorts } from './next-ui/next-http';
import { NextRunAnnouncements } from './next-ui/NextRunAnnouncements';
import { oneCheck } from './next-ui/one-check';
import { useNextData, type NextData } from './next-ui/use-next-data';
import { PARAMS_LOADING, type ParamsState } from './run-view/run-params';
import { RunGoalMenu } from './run-view/RunGoalMenu';
import { RunView } from './run-view/RunView';
import { stopAnnouncement } from './run-view/run-stop';
import { currentTrustHint } from './run-view/trust-hint';
import { RunsView } from './runs-view/RunsView';
import {
  resumedForEarlierRecipe,
  type ResumeRun,
} from './runs-view/run-resume';
import { StartScreen } from './start-view/StartScreen';
import type { YoursPorts } from './start-view/YourRecipes';
import { viewTabId } from './chrome/ModeSwitch';
import {
  useRunController,
  type RunViewPorts,
} from './run-view/use-run-controller';
import { useThemeMode } from './theme/use-theme-mode';
import {
  openWorkflowName,
  withDocument,
  type LoadedWorkflow,
  type LoadResult,
  type NothingOpen,
} from './workflow/load-workflow';
import { WorkflowGate } from './workflow/WorkflowGate';

type ViewId = 'designer' | 'execution' | 'library' | 'runs';
type CanvasView = Extract<ViewId, 'designer' | 'execution'>;

/** The places of the top bar that are not the canvas. */
const OTHER_PLACES = { library: 'Library', runs: 'Runs' } as const;

/** Whether a view is one of those places rather than a canvas view. */
function isPlace(view: ViewId): view is keyof typeof OTHER_PLACES {
  return Object.hasOwn(OTHER_PLACES, view);
}

/**
 * The title of a place. The list of runs holds the runs of the open recipe
 * only, so its title names that recipe.
 */
export function placeTitle(
  place: keyof typeof OTHER_PLACES,
  recipe: string | undefined,
): string {
  return place === 'runs' && recipe ? `Runs of ${recipe}` : OTHER_PLACES[place];
}

/** The canvas views before either can draw. */
const LOADING_CANVAS_VIEWS: readonly { id: CanvasView; label: string }[] = [
  { id: 'designer', label: 'Design' },
  { id: 'execution', label: 'Run' },
];

const LOADING_VIEWS: readonly { id: ViewId; label: string }[] = [
  ...LOADING_CANVAS_VIEWS,
  { id: 'library', label: 'Library' },
  { id: 'runs', label: 'Runs' },
];

const ACTIVE_RUN_REASON = 'A run is already active in this workspace.';

// A run whose reads gave up may still be going; a Library pick would drop it.
const FOLLOW_LOST_REASON =
  'A run may still be going. Follow it again on Run before you start another.';

// The Library opens beside a recipe that is open, so it waits for the first.
const NOTHING_OPEN_LIBRARY =
  'The Library opens once a recipe is open. Start blank, or open one of yours.';

// The file of a page with nothing loaded yet. The Run view is not drawn then,
// so nothing reads it; it is one object so the run source stays still.
const EMPTY_RUN_SOURCE = {
  view: { name: '', intent: { outcome: '' }, stages: [] },
  text: '',
};

// The calls of a page that has no session to run anything through. It is one
// object for the life of the page, so the run controller holds one state for
// as long as there is nothing to follow.
const NO_RUN_PORTS: RunViewPorts = {
  start: () =>
    Promise.reject(new Error('The page has no session to start a run with.')),
  readEvents: undefined,
  readRunState: undefined,
  listRuns: undefined,
  readChecks: undefined,
  scheduler: timerScheduler,
  now: () => Date.now(),
};

/** What the page knows about the workflow's declared params. */
function paramsState(
  next: Pick<NextData, 'extras' | 'ready' | 'failure'>,
): ParamsState {
  if (next.failure !== undefined) {
    return { kind: 'failed', reason: next.failure };
  }
  if (!next.ready) return PARAMS_LOADING;
  return { kind: 'ready', declared: next.extras.params ?? [] };
}

/**
 * Failures from the independent workflow-fields and agent-list reads. With no
 * recipe open the fields have nothing to read, so their failure is not shown.
 */
function dataFailures(next: NextData, recipeOpen: boolean): readonly string[] {
  return [recipeOpen ? next.failure : undefined, next.agentsFailure].filter(
    (reason): reason is string => reason !== undefined,
  );
}

/**
 * Root component: the product bar and places, then the page header with the
 * label, the outcome of the recipe with its file name, the Design and Run
 * switch, the state, Save, and Run with the goal of the run behind it, then
 * the selected view. The flow check is
 * not up there: it is the pill on the floor bar of the drawing, which the
 * Design view words itself. Design and Run use the loaded
 * workflow, Library lists shipped workflows through the same session, and
 * Runs lists the past runs of the loaded workflow and draws the floor of the
 * one that is opened.
 *
 * `nextPortsFor` gives the views the calls they need beyond the session's
 * own. The page, not the view that draws it, follows a run, so a change of
 * view does not stop the only follower, and the run drives the swap guard
 * and the live region.
 *
 * With `startScreen`, the canvas place first asks how to start: a blank
 * recipe, a Library copy for Design or for Run, or the recipe the page opened
 * on. It steps aside once the root moves or the person keeps that recipe.
 */
export function App({
  load,
  startScreen = false,
  notice,
  scheduler = timerScheduler,
  runMemory,
  swapRisk,
  nextPortsFor,
  nextPortsForNothingOpen,
}: {
  load: Promise<LoadResult>;
  /** Whether the canvas place opens on the start screen. */
  startScreen?: boolean;
  /** Shown above the view, such as the refusal of a pasted launch address. */
  notice?: ReactNode;
  scheduler?: Scheduler;
  /** Keeps the latest run across a reload; a page without it starts afresh. */
  runMemory?: RunMemory;
  /** Told what another workflow would take from the page. */
  swapRisk?: SwapRisk;
  /**
   * Builds the calls the views make for the workflow that has just loaded.
   * It is called once per load, with that workflow, so each one has its own
   * calls and they address the session it was loaded with.
   */
  nextPortsFor: (workflow: LoadedWorkflow) => NextPorts;
  /**
   * The same for a server with no recipe open, which has no workflow to build
   * them for. `main.tsx` always passes it. Left out, such a load has no calls,
   * so the start screen is not drawn and the places say that no recipe is open.
   */
  nextPortsForNothingOpen?: (nothingOpen: NothingOpen) => NextPorts;
}) {
  // Read here, not in a view, so switching views does not load again.
  const result = useSettled(load);
  const source = result?.ok ? result.workflow : undefined;
  // A server with no recipe open, until a recipe is opened, copied or made.
  const nothing = result?.ok ? result.nothingOpen : undefined;
  // What a recipe that is opened later takes the place of: the load that was
  // made, whether or not it had a recipe.
  const base = source ?? nothing;
  const [copied, setCopied] = useState<{
    source: LoadedWorkflow | NothingOpen;
    document: LoadedWorkflow['document'];
  }>();
  const displayed = useMemo(
    () =>
      base && copied?.source === base
        ? withDocument(result, copied.document)
        : result,
    [copied, result, base],
  );
  // The calls of the views belong to the workflow that loaded, so each load
  // gets its own; the hooks of those views tell workflows apart by them.
  const nextPorts = useMemo(() => {
    if (!result?.ok) return undefined;
    return result.workflow
      ? nextPortsFor(result.workflow)
      : nextPortsForNothingOpen?.(result.nothingOpen);
  }, [result, nextPortsFor, nextPortsForNothingOpen]);
  const [mode, toggleMode] = useThemeMode();
  // The load the page draws, held by its identity as well as its content: the
  // editor is opened with it, and the views that keep anything of their own
  // tell one workflow from another by it.
  const opened = displayed?.ok ? displayed.workflow : undefined;
  // One check of a text for the two readers of it: the editor, which judges
  // the draft by its findings, and the Design view, which draws the keys and
  // the lines of each stage. Both ask after the same pause, so without this
  // one edit would send two of the same request.
  const checks = useMemo(
    () =>
      nextPorts && opened
        ? oneCheck(nextPorts.validate, opened.document.name)
        : undefined,
    [nextPorts, opened],
  );
  // The editor checks the draft through that one call.
  const loaded = useMemo(
    () =>
      opened && checks
        ? { ...opened, edits: { ...opened.edits, check: checks.check } }
        : opened,
    [opened, checks],
  );
  // The Design view edits a draft; a run uses the file as it is saved.
  const editor = useEditor(loaded, scheduler);
  const unsaved = editor ? isDirty(editor.state) : false;
  // The draft lives in the page, so leaving the page loses the changes.
  useLeaveGuard(unsaved, window);
  // One object until the saved file changes, as the view draws a new canvas
  // for each new result.
  const document = editor?.state.saved;
  const saved = useMemo(
    () => (document ? withDocument(displayed, document) : displayed),
    [displayed, document],
  );
  // What this server serves, as its session listed it. A control for an
  // operation it has not got is greyed with the reason, and the handler
  // behind it refuses too, so the usual way to the server's own 404 sentence
  // is shut. The ports themselves still carry every call, so a new caller
  // has to read this list as the views do.
  const session = opened ?? nothing;
  const capabilities = session?.capabilities;
  const libraryReasons = libraryReasonsOf(capabilities);
  const createReason = createReasonOf(capabilities);
  const liveOutputReason = liveOutputReasonOf(capabilities);
  // Without the event stream a run is followed by reading the run itself,
  // which reports the state of every stage and no console line. With it, the
  // follower reads the run only when the events stay quiet. Both reads go to
  // both followers: the one of the Run view and the one a run opened in the
  // Runs place has.
  const readEvents =
    liveOutputReason === undefined ? nextPorts?.readEvents : undefined;
  const readRunState = nextPorts?.readRunState;
  // A run the page did not start is drawn from the file it used only on a
  // server that lists the read of that file.
  const readRunWorkflow = runWorkflowServed(capabilities)
    ? nextPorts?.readRunWorkflow
    : undefined;
  const stopRun = runStopServed(capabilities) ? nextPorts?.stopRun : undefined;
  const readStageOutput = stageOutputServed(capabilities)
    ? nextPorts?.readStageOutput
    : undefined;
  const readStagePass = stageOutputIterationServed(capabilities);
  const resumeServed = runResumeServed(capabilities);
  // The run each resume this page made picked up, by the new run's id. The
  // Runs place is dropped when it is left, so this lives here.
  const [resumes, setResumes] = useState<Readonly<Record<string, string>>>({});
  const inputServed = stageInputServed(capabilities);
  const stageInput = useMemo(
    () =>
      inputServed && nextPorts
        ? {
            send: nextPorts.sendStageInput,
            readRunState: nextPorts.readRunState,
            scheduler,
          }
        : undefined,
    [inputServed, nextPorts, scheduler],
  );
  const answerServed = stageAnswerServed(capabilities);
  const gate = useMemo(
    () =>
      answerServed && nextPorts
        ? {
            answer: nextPorts.answerStage,
            readRunState: nextPorts.readRunState,
            scheduler,
          }
        : undefined,
    [answerServed, nextPorts, scheduler],
  );
  const [view, setView] = useState<ViewId>('designer');
  const [canvasView, setCanvasView] = useState<CanvasView>('designer');
  const [submittedText, setSubmittedText] = useState<string>();
  const [rootBlocked, setRootBlocked] = useState<string>();
  const [libraryAnnouncement, setLibraryAnnouncement] = useState('');
  const [starting, setStarting] = useState(startScreen);
  // An open of one of your recipes moves the server's root; until it settles
  // nothing else on the page may move or edit the root the reply replaces.
  const [rootMoving, setRootMoving] = useState(false);
  // Where the next Library copy lands: Run only when the start screen asked
  // to start from a Library recipe as it is.
  const [landing, setLanding] = useState<CanvasView>('designer');
  const [trustNoteFor, setTrustNoteFor] = useState<string>();
  // A Library recipe taken to Run to run as it ships, for the load it was
  // picked under. Run draws and starts it in place of the root, which stays.
  const [runFocus, setRunFocus] = useState(0);
  const [libraryPick, setLibraryPick] = useState<{
    of: LoadedWorkflow | NothingOpen;
    document: LibraryDocument;
  }>();
  const libraryRun =
    libraryPick && libraryPick.of === base && libraryPick.document.view
      ? {
          name: libraryPick.document.name,
          extras: libraryPick.document.extras,
          trust: currentTrustHint(libraryPick.document),
          source: {
            view: libraryPick.document.view,
            text: libraryPick.document.text ?? '',
          },
        }
      : undefined;
  // The outcome the Design view draws, kept with the load it is of so a
  // title never shows the outcome of the recipe open before.
  const [drawn, setDrawn] = useState<{ of: unknown; outcome: string }>();
  const onOutcome = useCallback(
    (outcome: string) => setDrawn({ of: loaded, outcome }),
    [loaded],
  );
  const workflowName = openWorkflowName(saved);
  const next = useNextData({
    ports: nextPorts,
    reload: document?.hash,
  });
  const runName = libraryRun?.name ?? workflowName;
  // The header names what the view on show is of: on Run, a Library recipe
  // taken there to run as it ships.
  const shownRun = view === 'execution' ? libraryRun : undefined;
  const runInputs = libraryRun
    ? { extras: libraryRun.extras, ready: true }
    : next;
  // The file as it is saved now. The run controller keeps a copy of it the
  // moment this page asks for a run, and that copy is what the run is
  // followed and drawn against: a save while the start is in flight, or while
  // the run goes on, must not relabel it.
  const librarySource = libraryRun?.source;
  const savedSource = useMemo(
    () =>
      librarySource ??
      (editor
        ? { view: editor.state.saved.view, text: editor.state.saved.text }
        : undefined),
    [editor, librarySource],
  );
  // The calls the Run view follows a run through, which belong to the
  // workflow that loaded: another workflow is another object, and the
  // controller starts again for it, the run its session kept included.
  const nextRunPorts = useMemo(
    () =>
      nextPorts && opened && runName
        ? {
            start: (params, signal) =>
              nextPorts.startRun(runName, params, signal),
            // Built beside `start`, so both name the document that runs.
            readTrust: (signal) => nextPorts.readTrust(runName, signal),
            readEvents,
            readRunState,
            listRuns: (signal) => nextPorts.listRuns(signal),
            readChecks: nextPorts.readChecks,
            readRunWorkflow,
            validate: nextPorts.validate,
            stop: stopRun,
            answer: answerServed ? nextPorts.answerStage : undefined,
            scheduler,
            now: () => Date.now(),
          }
        : NO_RUN_PORTS,
    [
      nextPorts,
      opened,
      readEvents,
      readRunState,
      readRunWorkflow,
      scheduler,
      stopRun,
      answerServed,
      runName,
    ],
  );
  // A resume answered after another recipe opened made a run of the recipe
  // before, so it is not followed, nor kept for a reload, in this one.
  const runPortsNow = useRef(nextRunPorts);
  useEffect(() => {
    runPortsNow.current = nextRunPorts;
  });
  const resumeRun = useMemo<ResumeRun | undefined>(() => {
    if (!nextPorts) return undefined;
    const askedUnder = nextRunPorts;
    return (runId, signal) =>
      nextPorts.resumeRun(runId, signal).then((resumed) => {
        if (runPortsNow.current !== askedUnder) {
          throw resumedForEarlierRecipe(resumed.runId);
        }
        return resumed;
      });
  }, [nextPorts, nextRunPorts]);
  // The page follows the run, not the view that draws it: a person who looks
  // at Design must not take the only follower off the page.
  const nextRunner = useRunController({
    saved: savedSource ?? EMPTY_RUN_SOURCE,
    ...(runInputs.extras.goalDefault === undefined
      ? {}
      : { goalDefault: runInputs.extras.goalDefault }),
    params: paramsState(runInputs),
    ...(runInputs.extras.checks === undefined
      ? {}
      : { declaredChecks: runInputs.extras.checks }),
    ports: nextRunPorts,
    // What the server said of trust for the file this Run would start, only
    // while it still describes the saved bytes: a save that changed them, or
    // a server before 1.39.0, leaves the page not knowing.
    trust: libraryRun ? libraryRun.trust : currentTrustHint(document),
    // Only once there is a session: the page has no run of its own to keep
    // before one, and the controller drops the run of the session it is
    // handed a new one in place of.
    ...(runMemory && nextRunPorts !== NO_RUN_PORTS ? { runMemory } : {}),
  });
  const nextRun = nextRunner.lifecycle;
  // Off Run, with no run going, the page is on the root again, however the
  // person left Run and whenever the Library run ended. A run whose reads gave
  // up may still be going, so it stays until Follow again ends it.
  const offRun = view !== 'execution';
  const followLost = nextRunner.canFollowAgain;
  const libraryRunReason = nextRun.active
    ? ACTIVE_RUN_REASON
    : followLost
      ? FOLLOW_LOST_REASON
      : undefined;
  useEffect(() => {
    if (offRun && !nextRun.active && !followLost) setLibraryPick(undefined);
  }, [offRun, nextRun.active, followLost]);
  // The answer to an ask to stop is said in the page's one live region.
  const stopSaid = nextRunner.runGoing
    ? stopAnnouncement(nextRunner.stopState)
    : undefined;
  const runSource = nextRunner.runSource;
  // Run in Design opens the Run view with the goal panel open, so the person
  // presses Run once to be asked for the goal.
  const [goalOnShow, setGoalOnShow] = useState(false);
  const goalShown = useCallback(() => setGoalOnShow(false), []);
  // The goal of the run and the control that starts or stops it, in the page
  // header beside the view switch. They read the one controller the page
  // keeps, so the goal typed here is the goal the run is started with.
  const runControls = (
    <RunGoalMenu
      goal={nextRunner.goal}
      params={nextRunner.params}
      ofThisRun={nextRunner.ofThisRun}
      joinedRun={nextRunner.joinedRun}
      touched={nextRunner.goalTouched}
      canStart={nextRunner.canStart}
      disabledReason={nextRunner.disabledReason}
      running={nextRunner.runGoing}
      stopServed={nextRunner.stopServed}
      stopState={nextRunner.stopState}
      onGoal={nextRunner.goalTyped}
      onParam={nextRunner.paramTyped}
      onStart={nextRunner.startRun}
      onStop={nextRunner.stopRun}
      openOnShow={goalOnShow}
      onShown={goalShown}
    />
  );
  const saveFromHeader = useCallback(() => {
    if (!editor) return;
    const text = draftTextOf(editor.state);
    if (text === undefined) return;
    setSubmittedText(text);
    editor.save();
  }, [editor]);
  const workflowViews: PageView<CanvasView>[] =
    editor && nextPorts && loaded && checks && base
      ? [
          {
            id: 'designer',
            label: 'Design',
            content: (
              <DesignView
                editor={editor}
                loaded={loaded}
                harness={loaded.harness}
                validate={checks.validate}
                scheduler={scheduler}
                stageFields={next.extras.stageFields}
                agents={next.agents}
                submittedText={submittedText}
                controlsInPageHeader
                onOutcome={onOutcome}
              />
            ),
          },
          {
            id: 'execution',
            label: 'Run',
            content: (
              <RunView
                controller={nextRunner}
                workflow={runSource.source.view}
                harness={loaded.harness}
                text={runSource.source.text}
                workflowOfThisRun={runSource.ofThisRun}
                harnessOfThisRun={runSource.startedHere}
                workflowChanged={runSource.changed}
                reasonSentence={reasonSentence}
                readStageOutput={readStageOutput}
                readStagePass={readStagePass}
                stageInput={stageInput}
                gate={gate}
                unsaved={libraryRun ? false : unsaved}
                {...(runName === undefined ? {} : { workflowName: runName })}
                {...(session?.projectRoot === undefined
                  ? {}
                  : { projectPath: session.projectRoot })}
                {...(liveOutputReason === undefined
                  ? {}
                  : {
                      liveOutputReason,
                      stageOutputReason: STAGE_OUTPUT_UNAVAILABLE,
                    })}
              />
            ),
          },
        ]
      : LOADING_CANVAS_VIEWS.map((candidate) => ({
          ...candidate,
          content: <WorkflowGate result={result}>{() => null}</WorkflowGate>,
        }));
  const openMovedRoot = (
    moved: { source: LoadedWorkflow | NothingOpen; document: WorkflowDocument },
    target: CanvasView,
  ) => {
    setCopied(moved);
    setLibraryPick(undefined);
    setStarting(false);
    setLanding('designer');
    setTrustNoteFor(target === 'execution' ? moved.document.name : undefined);
    setCanvasView(target);
    setView(target);
  };
  // The one question before anything moves the root while the draft has
  // changes: a Library copy, a new recipe, or one of yours.
  const confirmRootMove = (what: string) =>
    !unsaved ||
    window.confirm(`Opening ${what} drops unsaved changes. Continue?`);
  // Your recipes, as the start screen and the Library both list them. With no
  // recipe open, `base` is the load that has none, and the start screen lists
  // them from it.
  const yours: YoursPorts | undefined =
    nextPorts && base && serves(capabilities, 'listWorkflows')
      ? {
          list: nextPorts.listWorkflows,
          ...(serves(capabilities, 'openWorkflow')
            ? { open: nextPorts.openWorkflow }
            : {}),
          ...(nextRun.active ? { openRefusal: ACTIVE_RUN_REASON } : {}),
          beforeOpen: confirmRootMove,
          onMoving: setRootMoving,
          onOpened: (document: WorkflowDocument) => {
            setLibraryAnnouncement(`${document.name} opened.`);
            openMovedRoot({ source: base, document }, 'designer');
          },
        }
      : undefined;
  const libraryView: PageView<ViewId> = {
    id: 'library',
    label: 'Library',
    content:
      nextPorts && loaded && base ? (
        <LibraryView
          ports={nextPorts}
          workflow={loaded}
          agents={next.agents}
          scheduler={scheduler}
          activeRunReason={nextRun.active ? ACTIVE_RUN_REASON : undefined}
          {...(libraryReasons === undefined ? {} : { library: libraryReasons })}
          {...(createReason === undefined ? {} : { createReason })}
          beforeRootMove={confirmRootMove}
          {...(yours === undefined ? {} : { yours })}
          moving={rootMoving}
          copyAction={landing === 'execution' ? COPY_AND_RUN : COPY_AND_EDIT}
          {...(libraryRunServed(capabilities)
            ? {
                ...(libraryRunReason === undefined
                  ? {}
                  : { runReason: libraryRunReason }),
                onRun: (picked: LibraryDocument) => {
                  if (libraryRunReason !== undefined) return;
                  setLibraryPick({ of: base, document: picked });
                  setStarting(false);
                  setLanding('designer');
                  setLibraryAnnouncement(
                    `${picked.name} is on Run. Press Run to start it.`,
                  );
                  setCanvasView('execution');
                  setView('execution');
                  setRunFocus((request) => request + 1);
                },
              }
            : {})}
          onAnnounce={setLibraryAnnouncement}
          onRootUncertain={(message) => {
            setRootBlocked(message);
            setCanvasView('designer');
            setView('designer');
          }}
          onRootMoved={(movedDocument, via) =>
            openMovedRoot(
              { source: base, document: movedDocument },
              via === 'copy' ? landing : 'designer',
            )
          }
        />
      ) : (
        <WorkflowGate result={result}>{() => null}</WorkflowGate>
      ),
  };
  const runsView: PageView<ViewId> = {
    id: 'runs',
    label: 'Runs',
    content:
      nextPorts && editor && loaded && base ? (
        <RunsView
          runs={nextRunner.history.runs}
          failure={nextRunner.history.failure}
          refreshRuns={nextRunner.history.refresh}
          workflow={editor.state.saved.view}
          harness={loaded.harness}
          text={editor.state.saved.text}
          readEvents={readEvents}
          readRunState={readRunState}
          stageInput={stageInput}
          gate={gate}
          {...(liveOutputReason === undefined
            ? {}
            : { outputReason: STAGE_OUTPUT_UNAVAILABLE })}
          readRunHarness={nextPorts.readRunHarness}
          readRunWorkflow={readRunWorkflow}
          readStageOutput={readStageOutput}
          readStagePass={readStagePass}
          readChecks={nextPorts.readChecks}
          readRunParams={nextPorts.readRunParams}
          {...(workflowName === undefined ? {} : { recipe: workflowName })}
          validate={nextPorts.validate}
          scheduler={scheduler}
          now={() => Date.now()}
          live={{
            runId: nextRunner.runId,
            run: nextRunner.run,
            progress: nextRunner.progress,
            ended: nextRunner.ended,
            source: runSource.source,
            ofThisRun: runSource.ofThisRun,
            startedHere: runSource.startedHere,
            changed: runSource.changed,
            joined: nextRunner.runJoined,
            stageSpans: nextRunner.stageSpans,
            nowMs: nextRunner.nowMs,
            status: nextRunner.follow.status,
            canFollowAgain: nextRunner.canFollowAgain,
            followAgain: nextRunner.followAgain,
          }}
          reasonSentence={reasonSentence}
          {...(resumeServed
            ? {
                resumeRun,
                resumes,
              }
            : {})}
          runActive={nextRun.active}
          onResumed={(resumed) => {
            setResumes((held) => ({
              ...held,
              [resumed.runId]: resumed.resumedFrom,
            }));
            return nextRunner.followRun(resumed.runId);
          }}
          onAnnounce={setLibraryAnnouncement}
        />
      ) : (
        <WorkflowGate result={result}>{() => null}</WorkflowGate>
      ),
  };
  const views: PageView<ViewId>[] = rootBlocked
    ? LOADING_VIEWS.map((blockedView) => ({
        ...blockedView,
        content: (
          <Alert type="error" header="Reload the page">
            {rootBlocked}
          </Alert>
        ),
      }))
    : [...workflowViews, libraryView, runsView];
  // With no recipe open the page has nothing else to show, so it starts here.
  // The run controls are not drawn then, even when the start screen is not
  // (`nextPortsForNothingOpen` left out): there is nothing to run, and the
  // run controller holds `NO_RUN_PORTS`, which sends nothing.
  const noRecipeOpen = nothing !== undefined && !opened;
  const startShown = starting || noRecipeOpen;
  const startView =
    startShown &&
    !isPlace(view) &&
    !rootBlocked &&
    nextPorts &&
    base &&
    (opened === undefined || loaded) ? (
      <StartScreen
        {...(loaded ? { root: loaded.document.name } : {})}
        agents={next.agents.map((agent) => agent.id)}
        createWorkflow={nextPorts.createWorkflow}
        createRefusal={
          createReason ?? (nextRun.active ? ACTIVE_RUN_REASON : undefined)
        }
        libraryRefusal={
          loaded
            ? (libraryReasons?.list ??
              libraryReasons?.copy ??
              (nextRun.active ? ACTIVE_RUN_REASON : undefined))
            : NOTHING_OPEN_LIBRARY
        }
        onCreated={(document) => {
          setLibraryAnnouncement(`${document.name} created and opened.`);
          openMovedRoot({ source: base, document }, 'designer');
        }}
        onRootUncertain={(message) => {
          setRootBlocked(message);
          setStarting(false);
        }}
        onLibrary={(target) => {
          setLanding(target);
          // The choice's own button goes with the start screen, so focus
          // moves to the place the person went to.
          window.document.getElementById(viewTabId('library'))?.focus();
          setView('library');
        }}
        onKeep={() => {
          setStarting(false);
          setLanding('designer');
        }}
        {...(yours === undefined ? {} : { yours })}
        moving={rootMoving}
      />
    ) : undefined;
  useEffect(
    () => swapRisk?.set({ draft: unsaved, run: nextRun.active }),
    [swapRisk, unsaved, nextRun.active],
  );
  return (
    <>
      <TopBar
        mode={mode}
        placesLocked={rootMoving}
        {...(session?.projectRoot === undefined
          ? {}
          : { project: session.projectRoot })}
        place={isPlace(view) ? view : 'canvas'}
        onPlace={(place) => {
          setLibraryAnnouncement('');
          if (place !== 'library') setLanding('designer');
          setView(place === 'canvas' ? canvasView : place);
        }}
        onToggle={toggleMode}
      />
      <AppLayout
        headerSelector={`#${TOP_BAR_ID}`}
        disableContentPaddings
        maxContentWidth={Number.MAX_VALUE}
        navigationHide
        toolsHide
        content={
          <ContentLayout
            defaultPadding
            breadcrumbs={
              <Breadcrumbs
                workflowName={
                  isPlace(view)
                    ? OTHER_PLACES[view]
                    : startView
                      ? undefined
                      : (shownRun?.name ?? workflowName)
                }
              />
            }
            header={
              <Header
                variant="h1"
                actions={
                  !isPlace(view) && !startView ? (
                    <PageHeaderActions
                      views={workflowViews}
                      active={view}
                      state={rootBlocked ? undefined : editor?.state}
                      running={nextRun.active}
                      {...(rootBlocked || noRecipeOpen ? {} : { runControls })}
                      focusRequest={
                        rootBlocked
                          ? 2
                          : runFocus > 0
                            ? 3 + runFocus
                            : copied
                              ? 1
                              : startScreen
                                ? 3
                                : 0
                      }
                      onView={(nextView) => {
                        setLibraryAnnouncement('');
                        setCanvasView(nextView);
                        setView(nextView);
                      }}
                      onRun={() => {
                        setLibraryAnnouncement('');
                        setGoalOnShow(true);
                        setCanvasView('execution');
                        setView('execution');
                      }}
                      onSave={saveFromHeader}
                    />
                  ) : undefined
                }
              >
                {isPlace(view) ? (
                  placeTitle(view, workflowName)
                ) : startView ? (
                  'How do you want to start?'
                ) : (
                  <PageTitle
                    outcome={
                      shownRun
                        ? shownRun.source.view.intent.outcome
                        : drawn && drawn.of === loaded
                          ? drawn.outcome
                          : (editor?.state.saved.view.intent.outcome ?? '')
                    }
                    file={shownRun?.name ?? workflowName ?? 'Workflow canvas'}
                  />
                )}
              </Header>
            }
          >
            {notice}
            {dataFailures(next, opened !== undefined).map((reason) => (
              <Alert key={reason} type="warning" data-testid="next-data-error">
                {reason}
              </Alert>
            ))}
            <NextRunAnnouncements
              run={nextRun}
              reasonSentence={reasonSentence}
              announcement={stopSaid ?? libraryAnnouncement}
            />
            {trustNoteFor !== undefined &&
              trustNoteFor === workflowName &&
              view === 'execution' && (
                <TrustNote
                  name={trustNoteFor}
                  onDismiss={() => {
                    // The close button goes with the note, so focus moves to
                    // the Run tab instead of dropping to the page.
                    window.document
                      .getElementById(viewTabId('execution'))
                      ?.focus();
                    setTrustNoteFor(undefined);
                  }}
                />
              )}
            {startView ?? <ModePanels views={views} active={view} />}
          </ContentLayout>
        }
      />
    </>
  );
}
