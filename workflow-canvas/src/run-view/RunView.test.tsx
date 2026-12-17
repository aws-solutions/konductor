// SPDX-License-Identifier: Apache-2.0
import { BLANK_OUTCOME } from '../designer/core/outcome-text';
import createWrapper from '@cloudscape-design/components/test-utils/dom';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  RunAlreadyActive,
  RunNeedsTrust,
  RunStartUnsure,
  type RunMemory,
} from '../execution/core/ports';
import { ApiError } from '../api/api';
import type { TrustHint, WorkflowChecks } from '../api/types';
import type { ParamDeclaration } from '../api/workflow-extras';
import type { CheckStates } from '../execution/core/run-checks';
import type { ParamsState } from './run-params';
import type { RunSummaryRow } from '../execution/core/run-history';
import {
  EventWaits,
  HeldEvents,
  HeldRunStates,
  runStateOf,
  blocked,
  eventsAnswer,
  finished,
  passed,
  running,
} from '../test-support/held-events';
import {
  HELLO_TEXT,
  HELLO_VIEW,
  savedSourceOf,
} from '../test-support/fixtures';
import { PARAM_MAX_LENGTH } from './run-params';
import { RunGoalMenu } from './RunGoalMenu';
import { RunView } from './RunView';
import type { RunLifecycle } from './run-start';
import {
  CANNOT_STOP_RUN,
  STOP_ASKING,
  STOP_FAILED,
  STOP_NOT_RUNNING,
  STOP_REQUESTED,
  type StopAnswer,
  type StopRun,
} from './run-stop';
import { useRunController, type RunViewPorts } from './use-run-controller';

/**
 * The view with the controller the page holds for it, and the run controls
 * the page puts in its header from that same controller, so these tests
 * drive the three together, as the page does.
 */
function Drawn({
  stages,
  goalDefault,
  declaredParams,
  paramsState,
  declaredChecks,
  ports,
  runMemory,
  reasonSentence,
  workflowName,
  projectPath,
  liveOutputReason,
  stageOutputReason,
  onRunState,
  outcome,
  trust,
}: {
  projectPath?: string;
  /** What the server said of trust for the saved file, when it did. */
  trust?: TrustHint;
  stages: readonly string[];
  goalDefault?: string;
  /** The outcome of the saved file, when not the fixture's. */
  outcome?: string;
  declaredParams?: readonly ParamDeclaration[];
  /** The state of the params; by default they are read and are those above. */
  paramsState?: ParamsState;
  declaredChecks?: WorkflowChecks;
  ports: RunViewPorts;
  runMemory?: RunMemory;
  reasonSentence?: (code: string) => string | undefined;
  workflowName?: string;
  liveOutputReason?: string;
  stageOutputReason?: string;
  onRunState?: (state: RunLifecycle) => void;
}) {
  const saved = savedSourceOf(stages);
  const controller = useRunController({
    saved:
      outcome === undefined
        ? saved
        : {
            ...saved,
            view: { ...saved.view, intent: { ...saved.view.intent, outcome } },
          },
    ...(goalDefault === undefined ? {} : { goalDefault }),
    params: paramsState ?? { kind: 'ready', declared: declaredParams ?? [] },
    ...(declaredChecks === undefined ? {} : { declaredChecks }),
    ports,
    ...(runMemory ? { runMemory } : {}),
    trust,
  });
  onRunState?.(controller.lifecycle);
  return (
    <>
      <RunGoalMenu
        goal={controller.goal}
        params={controller.params}
        ofThisRun={controller.ofThisRun}
        joinedRun={controller.joinedRun}
        touched={controller.goalTouched}
        canStart={controller.canStart}
        disabledReason={controller.disabledReason}
        running={controller.runGoing}
        stopServed={controller.stopServed}
        stopState={controller.stopState}
        onGoal={controller.goalTyped}
        onParam={controller.paramTyped}
        onStart={controller.startRun}
        onStop={controller.stopRun}
      />
      <RunView
        controller={controller}
        workflow={HELLO_VIEW}
        harness="kiro-cli"
        text={HELLO_TEXT}
        {...(workflowName === undefined ? {} : { workflowName })}
        {...(projectPath === undefined ? {} : { projectPath })}
        {...(reasonSentence ? { reasonSentence } : {})}
        {...(liveOutputReason === undefined ? {} : { liveOutputReason })}
        {...(stageOutputReason === undefined ? {} : { stageOutputReason })}
      />
    </>
  );
}

// A live region of the view's own. The drawing brings React Flow's, which
// announces the keys of the graph and is not the page's run announcer.
const OWN_LIVE_REGION = '[aria-live]:not([id^="react-flow__aria-live"])';

const RUN_ID = '20261024-0412-a7b3c';
const STAGES = ['draft', 'review'];
const GOAL_DEFAULT = 'Add a greeting to the README';
// Five seconds before the `at` of the run_finished event below.
const NOW = Date.parse('2026-10-24T04:12:00Z');

const settle = () => act(async () => {});

const historyRow = (over: Partial<RunSummaryRow> = {}): RunSummaryRow => ({
  run_id: RUN_ID,
  started_at: '2026-10-24T04:12:05Z',
  status: 'running',
  goal: GOAL_DEFAULT,
  goal_truncated: false,
  ...over,
});

// A memory like the page's, which keeps the run across a reload.
function memoryOf(runId?: string): RunMemory {
  let kept = runId;
  return {
    recall: () => kept,
    remember: (id) => {
      kept = id;
    },
    forget: () => {
      kept = undefined;
    },
  };
}
function drawn({
  startResult = Promise.resolve(RUN_ID),
  startAnswers,
  runs = [] as readonly RunSummaryRow[],
  listFails,
  memory,
  reasonSentence,
  workflowName,
  projectPath,
  goalDefault = GOAL_DEFAULT,
  noGoalDefault = false,
  outcome,
  declaredParams,
  paramsState,
  declaredChecks,
  checkStates = {},
  checksFail,
  clock,
  liveOutputReason,
  noEventStream = false,
  stageOutputReason,
  onRunState,
  stop,
  readsRun = false,
  trust,
}: {
  /** What the server said of trust for the saved file, when it did. */
  trust?: TrustHint;
  startResult?: Promise<string>;
  /** One answer per start, in order; the last stands for later starts. */
  startAnswers?: ReadonlyArray<Error | string>;
  runs?: readonly RunSummaryRow[];
  listFails?: string;
  memory?: RunMemory;
  reasonSentence?: (code: string) => string | undefined;
  workflowName?: string;
  projectPath?: string;
  goalDefault?: string;
  /** The workflow declares no default goal. */
  noGoalDefault?: boolean;
  /** The outcome of the saved file, when not the fixture's. */
  outcome?: string;
  /** The params the workflow declares beside the goal. */
  declaredParams?: readonly ParamDeclaration[];
  /** The state of the params; by default they are read and are those above. */
  paramsState?: ParamsState;
  /** The checks the workflow declares. */
  declaredChecks?: WorkflowChecks;
  /** The states the run reports for them. */
  checkStates?: CheckStates;
  /** Why the read of the states fails, when it should. */
  checksFail?: string;
  /** A clock the test moves, for the elapsed time. */
  clock?: { now: () => number };
  /** The reason the view says no output of a stage is reported, when none is. */
  liveOutputReason?: string;
  /**
   * The server does not serve `getRunEvents`, so the page follows the run by
   * reading it instead.
   */
  noEventStream?: boolean;
  /** The reason the Agent view says no output is reported, when none is. */
  stageOutputReason?: string;
  /** Told where the run is, as the page is. */
  onRunState?: (state: RunLifecycle) => void;
  /** Asks a run to stop, on a server that lists `stopRun`. */
  stop?: StopRun;
  /** The run itself can be read beside its events. */
  readsRun?: boolean;
} = {}) {
  const events = new HeldEvents();
  const states = new HeldRunStates();
  const waits = new EventWaits();
  let starts = 0;
  const start = vi.fn(() => {
    if (startAnswers === undefined) return startResult;
    const answer =
      startAnswers[Math.min(starts, startAnswers.length - 1)] ??
      new Error('No answer for this start.');
    starts += 1;
    return typeof answer === 'string'
      ? Promise.resolve(answer)
      : Promise.reject(answer);
  });
  const listRuns = vi.fn(() =>
    listFails === undefined
      ? Promise.resolve(runs)
      : Promise.reject(new Error(listFails)),
  );
  const readChecks = vi.fn(() =>
    checksFail === undefined
      ? Promise.resolve(checkStates)
      : Promise.reject(new Error(checksFail)),
  );
  const ports: RunViewPorts = {
    start,
    readEvents: noEventStream ? undefined : events.readEvents,
    ...(noEventStream || readsRun ? { readRunState: states.readRunState } : {}),
    listRuns,
    readChecks,
    ...(stop ? { stop } : {}),
    scheduler: waits,
    now: clock ? clock.now : () => NOW,
  };
  const view = (
    <Drawn
      stages={STAGES}
      {...(noGoalDefault ? {} : { goalDefault })}
      {...(outcome === undefined ? {} : { outcome })}
      {...(declaredParams === undefined ? {} : { declaredParams })}
      {...(paramsState === undefined ? {} : { paramsState })}
      {...(declaredChecks === undefined ? {} : { declaredChecks })}
      ports={ports}
      {...(trust ? { trust } : {})}
      {...(memory ? { runMemory: memory } : {})}
      {...(reasonSentence ? { reasonSentence } : {})}
      {...(workflowName === undefined ? {} : { workflowName })}
      {...(projectPath === undefined ? {} : { projectPath })}
      {...(liveOutputReason === undefined ? {} : { liveOutputReason })}
      {...(stageOutputReason === undefined ? {} : { stageOutputReason })}
      {...(onRunState ? { onRunState } : {})}
    />
  );
  const { rerender } = render(view);
  /** Draws the view again with the same calls, as any state change does. */
  const rerenderSame = () => rerender(view);
  /**
   * Draws the view again, as the page does when it opens another workflow:
   * fresh calls of the new session, and its own default goal.
   */
  const rerenderWith = ({
    goalDefault: nextDefault = goalDefault,
    declaredParams: nextParams = declaredParams,
  }: {
    goalDefault?: string;
    declaredParams?: readonly ParamDeclaration[];
  }) => {
    const nextEvents = new HeldEvents();
    const nextStart = vi.fn(() => startResult);
    const nextList = vi.fn(() => Promise.resolve(runs));
    const nextChecks = vi.fn(() => Promise.resolve(checkStates));
    rerender(
      <Drawn
        stages={STAGES}
        goalDefault={nextDefault}
        {...(nextParams === undefined ? {} : { declaredParams: nextParams })}
        ports={{
          start: nextStart,
          readEvents: nextEvents.readEvents,
          listRuns: nextList,
          readChecks: nextChecks,
          scheduler: waits,
          now: clock ? clock.now : () => NOW,
        }}
        {...(memory ? { runMemory: memory } : {})}
      />,
    );
    return { events: nextEvents, start: nextStart, listRuns: nextList };
  };
  /**
   * Draws the view again as the page does after a save: the same session, so
   * the same calls, with the workflow's fields read once more. The read
   * yields an equal declaration list under a new identity, and the caller may
   * pass the declarations the saved file now has.
   */
  const rerenderRead = (
    nextParams: readonly ParamDeclaration[] | undefined = declaredParams,
    nextState: ParamsState | undefined = paramsState,
  ) =>
    rerender(
      <Drawn
        stages={STAGES}
        {...(noGoalDefault ? {} : { goalDefault })}
        {...(nextParams === undefined
          ? {}
          : { declaredParams: nextParams.map((param) => ({ ...param })) })}
        {...(nextState === undefined ? {} : { paramsState: nextState })}
        {...(declaredChecks === undefined ? {} : { declaredChecks })}
        ports={ports}
        {...(memory ? { runMemory: memory } : {})}
        {...(reasonSentence ? { reasonSentence } : {})}
        {...(onRunState ? { onRunState } : {})}
      />,
    );
  return {
    events,
    states,
    start,
    listRuns,
    readChecks,
    waits,
    rerenderWith,
    rerenderRead,
    rerenderSame,
  };
}

/**
 * Opens the goal panel behind Run in the page header, where the Goal box, the
 * param boxes and the button that starts a run live. It is already open after
 * the first call, and a run that is going has no Run to open at all.
 */
function openGoal() {
  if (screen.queryByTestId('run-goal-panel')) return;
  const opener = screen.queryByTestId('run-open-goal');
  if (opener) fireEvent.click(opener);
}
const goalBox = () => {
  openGoal();
  return screen.getByLabelText('Goal') as HTMLInputElement;
};
const paramBox = (name: string) => {
  openGoal();
  return screen.getByLabelText(name) as HTMLTextAreaElement;
};
/** The button that starts the run, inside that panel. */
const runButton = () => {
  openGoal();
  return screen.getByTestId('run-start');
};
/** Whether the header offers a run to start at all. */
const canOpenGoal = () => screen.queryByTestId('run-open-goal') !== null;
/** Stop run, which the header shows in place of Run while a run goes on. */
const stopButton = () => screen.getByTestId('run-stop');
const followAgainButton = () =>
  screen.getByRole('button', { name: 'Follow again' });
// The error under the Goal box. The disabled Run button says the same
// sentence in its own tooltip, so the box is read by its class.
const goalError = () => {
  openGoal();
  return document.querySelector('[class*="error__message"]')?.textContent;
};
const isOff = (button: HTMLElement) =>
  button.hasAttribute('disabled') ||
  button.getAttribute('aria-disabled') === 'true';

async function type(text: string) {
  const box = goalBox();
  await act(async () => {
    fireEvent.change(box, { target: { value: text } });
  });
}

async function press() {
  const button = runButton();
  await act(async () => {
    fireEvent.click(button);
  });
}

async function answer(events: HeldEvents, body: unknown, status = 200) {
  await act(async () => {
    events.answer(body, status);
  });
}

describe('RunView before a run', () => {
  it('fills the Goal box with the default goal of the workflow', () => {
    drawn();

    expect(goalBox().value).toBe(GOAL_DEFAULT);
  });

  it('keeps what the person types', async () => {
    drawn();

    await type('Fix the build');

    expect(goalBox().value).toBe('Fix the build');
  });

  it('turns Run off for an empty goal', async () => {
    drawn();

    await type('');

    expect(isOff(runButton())).toBe(true);
  });

  it('says there is no run yet and reads no events', () => {
    const { events } = drawn();

    expect(screen.getByTestId('run-stages-only')).toBeTruthy();
    expect(events.calls).toEqual([]);
  });

  it('leaves the past runs to the Runs place, and still reads them', async () => {
    const { listRuns } = drawn({ runs: [historyRow({ status: 'passed' })] });

    await settle();

    // The list is the Runs place; the read stays here because the elapsed
    // time of a run comes from the `started_at` it carries.
    expect(screen.queryByTestId('run-history-row')).toBeNull();
    expect(listRuns).toHaveBeenCalled();
  });

  it('says so when the past runs cannot be read', async () => {
    drawn({ listFails: 'The server said no.' });

    await settle();

    expect(screen.getByTestId('run-history-error').textContent).toContain(
      'The server said no.',
    );
  });

  it('says nothing about the output of a stage when the server reports it', () => {
    drawn();

    expect(screen.queryByTestId('no-live-progress-note')).toBeNull();
  });
});

describe('RunView on a server with no event stream', () => {
  const REASON = 'This version does not report the output of a stage.';
  const PASSED = runStateOf(
    { draft: { status: 'passed' }, review: { status: 'passed' } },
    { status: 'passed', exitCode: 0 },
  );

  const open = () => drawn({ noEventStream: true, liveOutputReason: REASON });

  it('says the output of a stage is not reported', () => {
    open();

    expect(screen.getByTestId('no-live-progress-note').textContent).toContain(
      REASON,
    );
  });

  it('starts the run and follows it by reading the run', async () => {
    const { start, states } = open();

    await press();

    expect(start).toHaveBeenCalled();
    expect(states.calls).toEqual([RUN_ID]);
    expect(screen.queryByTestId('run-follow-error')).toBeNull();
  });

  it('shows each stage as the run reports it', async () => {
    const { states } = open();
    await press();

    await act(async () => {
      states.answer(
        runStateOf({
          draft: { status: 'running' },
          review: { status: 'pending' },
        }),
      );
    });

    expect(screen.getByTestId('run-progress').textContent).toContain('draft');
  });

  it('says the run passed and swaps Stop run back for Run', async () => {
    const { states } = open();
    await press();

    await act(async () => {
      states.answer(PASSED);
    });

    expect(screen.getByTestId('run-progress').textContent).toContain(
      'Run passed.',
    );
    expect(isOff(runButton())).toBe(false);
  });

  it('says why the Agent view shows no output', async () => {
    const { states } = drawn({
      noEventStream: true,
      liveOutputReason: REASON,
      stageOutputReason: 'No output is reported here.',
    });
    await press();

    await act(async () => {
      states.answer(
        runStateOf({
          draft: { status: 'running' },
          review: { status: 'pending' },
        }),
      );
    });

    const box = screen.getByTestId('run-harness-output').textContent;
    expect(box).toContain('No output is reported here.');
    expect(box).not.toContain('Live only, not saved.');
  });
});

describe('RunView when a run starts', () => {
  it('starts the run with the goal in the box and follows it', async () => {
    const { events, start } = drawn();

    await press();

    expect(start).toHaveBeenCalledWith(
      { goal: GOAL_DEFAULT },
      expect.anything(),
    );
    expect(events.calls).toEqual([{ runId: RUN_ID, after: 0 }]);
  });

  it('starts the run on Enter in the Goal box', async () => {
    const { start } = drawn();
    const enterBox = goalBox();

    await act(async () => {
      fireEvent.keyDown(enterBox, { key: 'Enter' });
    });

    expect(start).toHaveBeenCalledTimes(1);
  });

  it('takes the keyboard to the Agent view heading when the run starts', async () => {
    drawn();

    await press();

    // Stop run is disabled and cannot hold focus, and the Run that was
    // pressed went with the panel, so the keyboard lands on the heading of
    // the stage the run is watched by.
    const heading = screen.getByRole('heading', { level: 2, name: 'draft' });
    expect(document.activeElement).toBe(heading);
    expect(heading.getAttribute('tabindex')).toBe('-1');
  });

  it('shows the newest run of the list when it has none of its own, and leaves the keyboard alone', async () => {
    const states: RunLifecycle[] = [];
    const { events } = drawn({
      runs: [
        historyRow({ run_id: 'older', started_at: '2026-10-23T09:00:00Z' }),
        historyRow({ status: 'passed' }),
      ],
      onRunState: (state) => states.push(state),
    });
    await settle();

    expect(events.calls.at(-1)?.runId).toBe(RUN_ID);
    await answer(
      events,
      eventsAnswer([running(1, 'draft'), finished(2, 'passed')], {
        done: true,
      }),
    );

    expect(screen.getByTestId('run-progress').textContent).toContain(
      'Run passed.',
    );
    expect(document.activeElement).toBe(document.body);
    expect(states.every((state) => state.status === '')).toBe(true);
  });

  it('leaves the keyboard where the person put it when the run moves on', async () => {
    const { events } = drawn();
    await press();
    await answer(events, eventsAnswer([running(1, 'draft')]));
    const output = screen.getByRole('tab', { name: 'Output' });
    output.focus();

    await answer(
      events,
      eventsAnswer([passed(2, 'draft'), running(3, 'review')]),
    );

    expect(
      screen.queryByRole('heading', { level: 2, name: 'review' }),
    ).not.toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('tab', { name: 'Output' }),
    );
  });

  it('shows the YAML of the next stage from the top, keeping the keyboard in it', async () => {
    const { events } = drawn();
    await press();
    await answer(events, eventsAnswer([running(1, 'draft')]));
    fireEvent.click(screen.getByRole('tab', { name: 'YAML' }));
    const yamlBox = screen.getByRole('region', {
      name: 'Lines of stage draft',
    });
    yamlBox.scrollTop = 40;
    yamlBox.focus();

    await answer(
      events,
      eventsAnswer([passed(2, 'draft'), running(3, 'review')]),
    );

    expect(yamlBox.getAttribute('aria-label')).toBe('Lines of stage review');
    expect(yamlBox.scrollTop).toBe(0);
    expect(document.activeElement).toBe(yamlBox);
  });

  it('keeps that heading out of the Tab order', async () => {
    drawn();

    await press();

    // It is reachable only because the view hands it the keyboard; Tab
    // still walks the controls of the page.
    expect(
      screen.getByRole('heading', { level: 2, name: 'draft' }).tabIndex,
    ).toBe(-1);
  });

  it('offers Stop run in place of Run while the run goes on', async () => {
    drawn();

    await press();

    expect(canOpenGoal()).toBe(false);
    // A server that does not list `stopRun` cannot stop a run, which the
    // control and the line under the header say rather than pretending.
    expect(isOff(stopButton())).toBe(true);
    expect(stopButton().textContent).toContain('Stop run');
    expect(screen.getByTestId('run-going-note').textContent).toBe(
      CANNOT_STOP_RUN,
    );
  });

  it('starts one run for two presses, because Run goes off at the first', async () => {
    const { start } = drawn({ startResult: new Promise(() => undefined) });

    await press();
    await press();

    expect(start).toHaveBeenCalledTimes(1);
    expect(isOff(runButton())).toBe(true);
  });

  it('shows every stage of the workflow as queued', async () => {
    drawn();

    await press();

    expect(screen.getByTestId('node-stage-draft').textContent).toContain(
      'Queued',
    );
  });

  it('says why a start failed, and lets the person try again', async () => {
    drawn({ startResult: Promise.reject(new Error('The server said no.')) });

    await press();

    expect(screen.getByTestId('run-start-error').textContent).toContain(
      'The server said no.',
    );
    expect(isOff(runButton())).toBe(false);
  });

  it('follows the run that was already going, and says its goal is unknown', async () => {
    drawn({
      startResult: Promise.reject(new RunAlreadyActive('Busy.', RUN_ID)),
    });

    await press();

    expect(screen.getByTestId('run-inputs-note').textContent).toContain(
      'goal is not known here',
    );
  });

  it('asks for a reload when it cannot tell whether the run started', async () => {
    drawn({ startResult: Promise.reject(new RunStartUnsure('No answer.')) });

    await press();

    expect(screen.getByTestId('run-start-error').textContent).toContain(
      'Reload the page',
    );
    // The page cannot say a run is going, so Run stays and says why it is
    // off rather than a Stop run that claims there is a run to stop.
    expect(canOpenGoal()).toBe(true);
    expect(isOff(runButton())).toBe(true);
  });

  it('tells the page a run may be going when a start is unsure', async () => {
    const told: RunLifecycle[] = [];
    drawn({
      startResult: Promise.reject(new RunStartUnsure('No answer.')),
      onRunState: (state) => told.push(state),
    });

    await press();

    // The server may have taken the start, so the swap guard must still warn.
    const last = told.at(-1);
    expect(last?.active).toBe(true);
    expect(last?.error).toContain('No answer.');
  });
});

describe('RunView while a run goes on', () => {
  it('shows a run that reaches Passed, and offers another run', async () => {
    const { events } = drawn();
    await press();

    await answer(
      events,
      eventsAnswer(
        [
          running(1, 'draft'),
          passed(2, 'draft'),
          running(3, 'review'),
          passed(4, 'review'),
          finished(5, 'passed'),
        ],
        { done: true },
      ),
    );

    expect(screen.getByTestId('run-progress').textContent).toContain(
      'Run passed.',
    );
    expect(isOff(runButton())).toBe(false);
  });

  it('times the run from the first event to its end', async () => {
    const { events } = drawn();
    await press();

    await answer(events, eventsAnswer([finished(1, 'passed')], { done: true }));

    expect(screen.getByTestId('run-progress').textContent).toContain(
      'Elapsed 0:05',
    );
  });

  it('shows the stage that stopped the run with its reason', async () => {
    const { events } = drawn({
      reasonSentence: (code) =>
        code === 'RESULT_MISSING'
          ? 'The stage left no result behind.'
          : undefined,
    });
    await press();

    await answer(
      events,
      eventsAnswer(
        [
          running(1, 'draft'),
          blocked(2, 'draft', 'RESULT_MISSING'),
          finished(3, 'halted'),
        ],
        { done: true },
      ),
    );

    expect(
      screen.getAllByText('The stage left no result behind.'),
    ).toHaveLength(2);
  });

  it('reads the past runs again once the run has ended', async () => {
    const { events, listRuns } = drawn();
    await press();
    const before = listRuns.mock.calls.length;

    await answer(events, eventsAnswer([finished(1, 'passed')], { done: true }));

    expect(listRuns.mock.calls.length).toBeGreaterThan(before);
  });

  it('adds no live region of its own', async () => {
    const { events } = drawn();
    await press();

    await answer(events, eventsAnswer([running(1, 'draft')]));

    expect(document.querySelector(OWN_LIVE_REGION)).toBeNull();
  });
});

// A stop whose answer the test gives.
function heldStop() {
  let settle: { resolve: (a: StopAnswer) => void; reject: (e: Error) => void };
  const stop = vi.fn<StopRun>(
    () =>
      new Promise<StopAnswer>((resolve, reject) => {
        settle = { resolve, reject };
      }),
  );
  return {
    stop,
    answer: (value: StopAnswer) => act(async () => settle.resolve(value)),
    refuse: (error: Error) => act(async () => settle.reject(error)),
  };
}

async function pressStop() {
  const button = stopButton();
  await act(async () => {
    fireEvent.click(button);
  });
}

const goingNote = () => screen.queryByTestId('run-going-note')?.textContent;

describe('RunView, Stop run on a server that can stop a run', () => {
  it('asks the server to stop the run it follows, then says it is stopping', async () => {
    const held = heldStop();
    drawn({ stop: held.stop });
    await press();

    expect(isOff(stopButton())).toBe(false);
    expect(goingNote()).toBeUndefined();
    await pressStop();

    expect(held.stop).toHaveBeenCalledWith(RUN_ID, expect.any(AbortSignal));
    expect(stopButton().textContent).toContain('Stopping');
    expect(goingNote()).toBe(STOP_ASKING);

    await held.answer('requested');
    expect(stopButton().textContent).toContain('Stop run');
    expect(goingNote()).toBe(STOP_REQUESTED);
    expect(document.querySelector(OWN_LIVE_REGION)).toBeNull();
  });

  it('keeps the keyboard on Stop run while it asks, and asks again once saved', async () => {
    const held = heldStop();
    drawn({ stop: held.stop });
    await press();
    stopButton().focus();

    await pressStop();
    // Off by `aria-disabled`, which a focused button keeps its focus through.
    expect(isOff(stopButton())).toBe(true);
    expect(document.activeElement).toBe(stopButton());
    await pressStop();
    expect(held.stop).toHaveBeenCalledTimes(1);

    await held.answer('requested');
    expect(isOff(stopButton())).toBe(false);
    await pressStop();
    expect(held.stop).toHaveBeenCalledTimes(2);
  });

  it('gives the keyboard to Run when the run ends while Stop run holds it', async () => {
    const held = heldStop();
    const { events } = drawn({ stop: held.stop });
    await press();
    stopButton().focus();
    await pressStop();
    await held.answer('requested');

    await answer(
      events,
      eventsAnswer(
        [
          running(1, 'draft'),
          blocked(2, 'draft', 'STOPPED'),
          finished(3, 'halted'),
        ],
        { done: true },
      ),
    );

    expect(document.activeElement).toBe(screen.getByTestId('run-open-goal'));
  });

  it('leaves the keyboard alone when the run ends while it is elsewhere', async () => {
    const held = heldStop();
    const { events } = drawn({ stop: held.stop });
    await press();
    stopButton().focus();
    stopButton().blur();

    await answer(
      events,
      eventsAnswer([running(1, 'draft'), finished(2, 'halted')], {
        done: true,
      }),
    );

    expect(document.activeElement).not.toBe(
      screen.getByTestId('run-open-goal'),
    );
  });

  it('does not take the keyboard to Run for a later run that ends while it is elsewhere', async () => {
    const held = heldStop();
    const { events } = drawn({
      stop: held.stop,
      startAnswers: [RUN_ID, '20261024-0430-k2m9q'],
    });
    await press();
    stopButton().focus();
    await answer(
      events,
      eventsAnswer([running(1, 'draft'), finished(2, 'halted')], {
        done: true,
      }),
    );
    expect(document.activeElement).toBe(screen.getByTestId('run-open-goal'));

    await press();
    await answer(
      events,
      eventsAnswer([running(1, 'draft'), finished(2, 'halted')], {
        done: true,
      }),
    );

    expect(document.activeElement).not.toBe(
      screen.getByTestId('run-open-goal'),
    );
  });

  it('drops the refusal alert once the run ends', async () => {
    const held = heldStop();
    const { events } = drawn({ stop: held.stop });
    await press();
    await pressStop();
    await held.refuse(new Error('There is no run with this id.'));

    await answer(
      events,
      eventsAnswer([running(1, 'draft'), finished(2, 'halted')], {
        done: true,
      }),
    );

    expect(screen.queryByTestId('run-stop-error')).toBeNull();
  });

  it('says there was nothing to stop when the run was not running', async () => {
    const held = heldStop();
    drawn({ stop: held.stop });
    await press();
    await pressStop();

    await held.answer('not_running');

    expect(goingNote()).toBe(STOP_NOT_RUNNING);
    expect(stopButton().textContent).toContain('Stop run');
    expect(screen.queryByTestId('run-stop-error')).toBeNull();
  });

  it('reads the run once when the server says it is not running, and shows its end', async () => {
    const held = heldStop();
    const { states, events } = drawn({ stop: held.stop, readsRun: true });
    await press();
    await pressStop();
    expect(states.calls).toEqual([]);

    await held.answer('not_running');
    expect(states.calls).toEqual([RUN_ID]);
    await act(async () => {
      states.answer(
        runStateOf(
          { draft: { status: 'passed' }, review: { status: 'passed' } },
          { status: 'passed', exitCode: 0 },
        ),
      );
    });
    // The last events are read before the end is shown.
    await act(async () =>
      events.answerNewest(eventsAnswer([], { done: true })),
    );

    expect(screen.getByTestId('run-progress').textContent).toContain(
      'Run passed.',
    );
    expect(goingNote()).toBeUndefined();
    expect(isOff(runButton())).toBe(false);
  });

  it('shows a refusal and lets the person ask again', async () => {
    const held = heldStop();
    drawn({ stop: held.stop });
    await press();
    await pressStop();

    await held.refuse(new Error('There is no run with this id.'));

    const alert = screen.getByTestId('run-stop-error').textContent;
    expect(alert).toContain(STOP_FAILED);
    expect(alert).toContain('There is no run with this id.');
    expect(isOff(stopButton())).toBe(false);
    await pressStop();
    expect(held.stop).toHaveBeenCalledTimes(2);
  });

  it('gives Run back once the stopped run ends, with the reason of its stage', async () => {
    const held = heldStop();
    const { events } = drawn({
      stop: held.stop,
      reasonSentence: (code) =>
        code === 'STOPPED' ? 'The run was asked to stop.' : undefined,
    });
    await press();
    await pressStop();
    await held.answer('requested');

    await answer(
      events,
      eventsAnswer(
        [
          running(1, 'draft'),
          blocked(2, 'draft', 'STOPPED'),
          finished(3, 'halted'),
        ],
        { done: true },
      ),
    );

    expect(screen.getByTestId('run-progress').textContent).toContain(
      'Run halted at draft.',
    );
    expect(screen.getAllByText('The run was asked to stop.')).toHaveLength(2);
    expect(goingNote()).toBeUndefined();
    expect(isOff(runButton())).toBe(false);
  });
});

describe('RunView after a reload', () => {
  it('follows the run that the page kept, without starting one', async () => {
    const { events, start } = drawn({ memory: memoryOf(RUN_ID) });

    await settle();

    expect(start).not.toHaveBeenCalled();
    expect(events.calls).toEqual([{ runId: RUN_ID, after: 0 }]);
  });

  it('says the goal of that run is not known while it goes on', async () => {
    drawn({ memory: memoryOf(RUN_ID) });

    await settle();

    expect(screen.getByTestId('run-inputs-note')).toBeTruthy();
    expect(canOpenGoal()).toBe(false);
  });

  it('shows the goal the past runs give for that run, and says its other params are not known', async () => {
    drawn({
      memory: memoryOf(RUN_ID),
      runs: [historyRow({ goal: 'Fix the build' })],
    });
    await settle();

    const note = screen.getByTestId('run-inputs-note').textContent;
    expect(note).toContain('with the goal "Fix the build"');
    expect(note).toContain('does not give back the other params');
  });

  it('gives the goal of the followed run when another run is listed first', async () => {
    drawn({
      memory: memoryOf(RUN_ID),
      runs: [
        historyRow({
          run_id: '20261025-0000-other',
          started_at: '2026-10-25T00:00:00Z',
          goal: 'Not this one',
        }),
        historyRow({ goal: 'Fix the build' }),
      ],
    });
    await settle();

    const note = screen.getByTestId('run-inputs-note').textContent;
    expect(note).toContain('with the goal "Fix the build"');
    expect(note).not.toContain('Not this one');
  });

  it('says that run has no goal when the past runs give an empty one', async () => {
    drawn({ memory: memoryOf(RUN_ID), runs: [historyRow({ goal: '' })] });
    await settle();

    expect(screen.getByTestId('run-inputs-note').textContent).toContain(
      'with no goal',
    );
  });

  it('names a cut goal as cut, and never puts it in the Goal box or sends it', async () => {
    const { events, start } = drawn({
      memory: memoryOf(RUN_ID),
      runs: [historyRow({ goal: 'Fix the', goal_truncated: true })],
    });
    await settle();

    expect(screen.getByTestId('run-inputs-note').textContent).toContain(
      'too long to show whole. It starts "Fix the".',
    );
    await answer(events, eventsAnswer([finished(1, 'passed')], { done: true }));
    expect(goalBox().value).toBe(GOAL_DEFAULT);
    await press();
    expect(start).toHaveBeenCalledWith(
      { goal: GOAL_DEFAULT },
      expect.anything(),
    );
  });

  it('gives that goal beside an empty Goal box once the reads give up', async () => {
    const { events } = drawn({
      memory: memoryOf(RUN_ID),
      runs: [historyRow({ goal: 'Fix the build' })],
    });
    await settle();

    while (events.waiting) {
      await act(async () => {
        events.drop();
      });
    }

    const box = goalBox();
    expect(box.value).toBe('');
    expect(box.readOnly).toBe(true);
    expect(box.placeholder).toBe('');
    expect(screen.getByTestId('run-goal-panel').textContent).toContain(
      'with the goal "Fix the build"',
    );
  });

  it('quotes only the start of a long goal in the note, and all of it in the Goal panel', async () => {
    const goal = 'word '.repeat(60).trim();
    const { events } = drawn({
      memory: memoryOf(RUN_ID),
      runs: [historyRow({ goal })],
    });
    await settle();

    const note = screen.getByTestId('run-inputs-note').textContent;
    expect(note).toContain('with a long goal. It starts "word word');
    expect(note).not.toContain(goal);

    while (events.waiting) {
      await act(async () => {
        events.drop();
      });
    }
    openGoal();

    expect(screen.getByTestId('run-goal-panel').textContent).toContain(
      `with the goal "${goal}"`,
    );
  });

  it('shows how far the kept run has got', async () => {
    const { events } = drawn({
      memory: memoryOf(RUN_ID),
      runs: [historyRow()],
    });
    await settle();

    await answer(
      events,
      eventsAnswer([passed(1, 'draft'), running(2, 'review')]),
    );

    expect(screen.getByTestId('run-progress').textContent).toContain('review');
  });

  it('gives the Goal box back once the kept run has ended, with the default goal', async () => {
    const memory = memoryOf(RUN_ID);
    const { events } = drawn({ memory });
    await settle();

    await answer(events, eventsAnswer([finished(1, 'passed')], { done: true }));

    expect(goalBox().value).toBe(GOAL_DEFAULT);
    expect(goalBox().readOnly).toBe(false);
    expect(isOff(runButton())).toBe(false);
  });

  it('keeps Run off for a workflow with no default goal or outcome until one is typed', async () => {
    const memory = memoryOf(RUN_ID);
    const { events } = drawn({ memory, noGoalDefault: true, outcome: '' });
    await settle();

    await answer(events, eventsAnswer([finished(1, 'passed')], { done: true }));

    expect(goalBox().value).toBe('');
    expect(isOff(runButton())).toBe(true);
    await type('Fix the build');
    expect(isOff(runButton())).toBe(false);
  });

  it('forgets the kept run once it has ended, so a reload starts afresh', async () => {
    const memory = memoryOf(RUN_ID);
    const { events } = drawn({ memory });
    await settle();

    await answer(events, eventsAnswer([finished(1, 'passed')], { done: true }));

    expect(memory.recall()).toBeUndefined();
  });

  it('keeps the run that ended on show, with its stages', async () => {
    const { events } = drawn({
      memory: memoryOf(RUN_ID),
      runs: [historyRow({ status: 'passed' })],
    });
    await settle();

    await answer(
      events,
      eventsAnswer(
        [passed(1, 'draft'), passed(2, 'review'), finished(3, 'passed')],
        { done: true },
      ),
    );

    expect(screen.getByTestId('run-progress').textContent).toContain(
      'Run passed.',
    );
    expect(screen.queryByText('No run yet.')).toBeNull();
    expect(screen.getByTestId('node-stage-draft')).toBeTruthy();
  });

  it('forgets the kept run when it can no longer be followed', async () => {
    const memory = memoryOf(RUN_ID);
    const { events } = drawn({ memory });
    await settle();

    while (events.waiting) {
      await act(async () => {
        events.drop();
      });
    }

    expect(memory.recall()).toBeUndefined();
  });

  it('forgets the kept run when the server no longer knows the session', async () => {
    const memory = memoryOf(RUN_ID);
    const { events } = drawn({ memory });
    await settle();

    await answer(events, { error: 'The session is gone.' }, 401);

    expect(memory.recall()).toBeUndefined();
  });
});

describe('RunView when the run ends without a last event', () => {
  // The server can report a run as over in a read that brings no
  // `run_finished`, and the run has ended all the same.
  const endWithoutEvent = async (events: HeldEvents) => {
    await answer(events, eventsAnswer([running(1, 'draft')], { done: true }));
    if (events.waiting) await answer(events, eventsAnswer([], { done: true }));
  };

  it('offers another run', async () => {
    const { events } = drawn();
    await press();

    await endWithoutEvent(events);

    expect(isOff(runButton())).toBe(false);
  });

  it('reads the past runs again', async () => {
    const { events, listRuns } = drawn();
    await press();
    const before = listRuns.mock.calls.length;

    await endWithoutEvent(events);

    expect(listRuns.mock.calls.length).toBeGreaterThan(before);
  });

  it('forgets the run, so a reload does not take it up again', async () => {
    const memory = memoryOf();
    const { events } = drawn({ memory });
    await press();
    expect(memory.recall()).toBe(RUN_ID);

    await endWithoutEvent(events);

    expect(memory.recall()).toBeUndefined();
  });

  it('says the run ended instead of naming a stage at work', async () => {
    const { events } = drawn();
    await press();

    await endWithoutEvent(events);

    expect(screen.getByTestId('run-progress').textContent).toContain(
      'The run ended.',
    );
  });

  it('shows the stage it was reading as not finished', async () => {
    const { events } = drawn();
    await press();

    await endWithoutEvent(events);

    expect(screen.getByTestId('node-stage-draft').textContent).toContain(
      'Not finished',
    );
  });

  it('says that no more console lines can come', async () => {
    const { events } = drawn();
    await press();

    await endWithoutEvent(events);

    // The Agent view holds the one source of the run's lines, so it says it.
    expect(
      within(screen.getByTestId('run-harness-output')).getByText(
        'No live output is available.',
      ),
    ).toBeTruthy();
  });

  it('says what to do about the goal, not that a run is in progress', async () => {
    const { events } = drawn();
    await press();
    await endWithoutEvent(events);

    await type('');

    expect(isOff(runButton())).toBe(true);
    expect(runButton().textContent).not.toContain('A run is in progress.');
  });
});

describe('RunView when the page opens another workflow', () => {
  it('shows the default goal of the new workflow, not the text typed for the one before', async () => {
    const { rerenderWith } = drawn();
    await type('Fix the build');
    expect(goalBox().value).toBe('Fix the build');

    const other = rerenderWith({ goalDefault: 'Write the release note' });

    expect(goalBox().value).toBe('Write the release note');
    await press();
    expect(other.start).toHaveBeenCalledWith(
      { goal: 'Write the release note' },
      expect.anything(),
    );
  });

  it('keeps what was typed while the workflow stays the same', async () => {
    const { rerenderSame } = drawn();
    await type('Fix the build');

    rerenderSame();

    expect(goalBox().value).toBe('Fix the build');
  });
});

describe('RunView, the elapsed time', () => {
  it('moves on through a stage that sends nothing', async () => {
    const clock = { at: NOW, now: () => clock.at };
    const { events, waits } = drawn({ clock });
    await press();
    await answer(events, eventsAnswer([running(1, 'draft')]));

    clock.at = NOW + 3000;
    await act(async () => {
      waits.passSecond();
    });

    expect(screen.getByTestId('run-progress').textContent).toContain(
      'Elapsed 0:03',
    );
  });

  it('times a run kept across a reload from the start the past runs give', async () => {
    const clock = { at: NOW, now: () => clock.at };
    const { events } = drawn({
      clock,
      memory: memoryOf(RUN_ID),
      runs: [historyRow({ started_at: '2026-10-24T04:10:00Z' })],
    });
    await settle();
    await answer(events, eventsAnswer([running(1, 'draft')]));

    expect(screen.getByTestId('run-progress').textContent).toContain(
      'Elapsed 2:00',
    );
  });

  it('stops reading the clock once the run has ended', async () => {
    const clock = { at: NOW, now: () => clock.at };
    const { events, waits } = drawn({ clock });
    await press();
    await answer(events, eventsAnswer([running(1, 'draft')]));
    expect(waits.pendingTicks).toBe(1);

    await answer(events, eventsAnswer([finished(2, 'passed')], { done: true }));

    expect(waits.pendingTicks).toBe(0);
  });
});

describe('RunView when the server is gone', () => {
  it('says the run is no longer followed once the reads give up', async () => {
    const { events } = drawn();
    await press();

    while (events.waiting) {
      await act(async () => {
        events.drop();
      });
    }

    expect(screen.getByTestId('run-follow-error').textContent).toContain(
      'did not answer',
    );
  });

  it('says so when the server no longer knows the session', async () => {
    const { events } = drawn();
    await press();

    await answer(events, { error: 'The session is gone.' }, 401);

    expect(screen.getByTestId('run-session-error').textContent).toContain(
      'The session is gone.',
    );
  });

  it('offers Follow again and keeps Run shut once the reads give up', async () => {
    const { events } = drawn();
    await press();

    while (events.waiting) {
      await act(async () => {
        events.drop();
      });
    }
    const alert = screen.getByTestId('run-follow-error');

    expect(alert.textContent).toContain('Follow it again');
    expect(alert.textContent).toContain('reload the page');
    expect(isOff(runButton())).toBe(true);
    expect(followAgainButton()).toBeTruthy();
  });

  it('reads the run on when Follow again is pressed', async () => {
    const { events } = drawn();
    await press();

    while (events.waiting) {
      await act(async () => {
        events.drop();
      });
    }
    await act(async () => {
      fireEvent.click(followAgainButton());
    });

    expect(screen.queryByTestId('run-follow-error')).toBeNull();
    await answer(events, eventsAnswer([running(1, 'draft')]));
    expect(screen.getByTestId('run-progress').textContent).toContain('draft');
  });
});

describe('RunView, the Goal box of a workflow with no default goal', () => {
  it('starts with the outcome of the saved file', () => {
    drawn({ noGoalDefault: true, outcome: 'Write a greeting and check it' });

    expect(goalBox().value).toBe('Write a greeting and check it');
    expect(isOff(runButton())).toBe(false);
  });

  it('starts empty for a blank recipe, whose outcome is still the placeholder', () => {
    drawn({ noGoalDefault: true, outcome: BLANK_OUTCOME });

    expect(goalBox().value).toBe('');
    expect(isOff(runButton())).toBe(true);
    expect(runButton().textContent).toContain('Enter a goal to run.');
  });

  it('shows no error before the person has typed, with no outcome either', () => {
    drawn({ noGoalDefault: true, outcome: '' });

    expect(goalBox().value).toBe('');
    expect(goalError()).toBeUndefined();
    expect(isOff(runButton())).toBe(true);
    expect(runButton().textContent).toContain('Enter a goal to run.');
  });

  it('shows the error once the person has typed and emptied the box', async () => {
    drawn({ noGoalDefault: true, outcome: '' });

    await type('Plan it');
    expect(goalError()).toBeUndefined();

    await type('');

    expect(goalError()).toBe('Enter a goal to run.');
  });
});

describe('RunView, the params the workflow declares', () => {
  const DIFF: ParamDeclaration = {
    name: 'diff_input',
    type: 'string',
    description: 'The diff to read.',
    required: true,
  };
  const BRANCH: ParamDeclaration = {
    name: 'branch',
    default: 'main',
    required: false,
  };

  async function typeParam(name: string, text: string) {
    const box = paramBox(name);
    await act(async () => {
      fireEvent.change(box, { target: { value: text } });
    });
  }

  it('asks for each declared param, in the order of the file', () => {
    drawn({ declaredParams: [DIFF, BRANCH] });

    expect(paramBox('diff_input')).toBeTruthy();
    expect(paramBox('branch')).toBeTruthy();
  });

  it('says what a param is for', () => {
    drawn({ declaredParams: [DIFF] });
    openGoal();

    expect(screen.getByText('The diff to read.')).toBeTruthy();
  });

  it('prefills the declared default', () => {
    drawn({ declaredParams: [BRANCH] });

    expect(paramBox('branch').value).toBe('main');
  });

  it('asks for nothing when the goal is the only param', () => {
    drawn({ declaredParams: [] });
    openGoal();

    expect(screen.getAllByRole('textbox')).toHaveLength(1);
  });

  it('sends the params with the goal when the run starts', async () => {
    const { start } = drawn({ declaredParams: [DIFF, BRANCH] });
    await typeParam('diff_input', 'the.diff');

    await press();

    expect(start).toHaveBeenCalledWith(
      { goal: GOAL_DEFAULT, diff_input: 'the.diff', branch: 'main' },
      expect.anything(),
    );
  });

  it('leaves an empty box out, so the server applies the default', async () => {
    const { start } = drawn({ declaredParams: [BRANCH] });

    await typeParam('branch', '');
    await press();

    expect(start).toHaveBeenCalledWith(
      { goal: GOAL_DEFAULT },
      expect.anything(),
    );
  });

  it('keeps Run off while a required param has no value, and says why', () => {
    drawn({ declaredParams: [DIFF] });

    expect(isOff(runButton())).toBe(true);
    expect(runButton().textContent).toContain(
      'Enter a value for diff_input to run.',
    );
  });

  it('turns Run on once the required param has a value', async () => {
    drawn({ declaredParams: [DIFF] });

    await typeParam('diff_input', 'the.diff');

    expect(isOff(runButton())).toBe(false);
  });

  it('runs a required param cleared back to its default, with its key left out', async () => {
    const required = { ...BRANCH, required: true };
    const { start } = drawn({ declaredParams: [required] });

    await typeParam('branch', '');

    expect(isOff(runButton())).toBe(false);
    await press();
    expect(start).toHaveBeenCalledWith(
      { goal: GOAL_DEFAULT },
      expect.anything(),
    );
  });

  it('sends a value of white space as it was typed', async () => {
    const { start } = drawn({ declaredParams: [DIFF] });

    await typeParam('diff_input', '   ');
    await press();

    expect(start).toHaveBeenCalledWith(
      { goal: GOAL_DEFAULT, diff_input: '   ' },
      expect.anything(),
    );
  });

  // A param is any string the API takes, a diff among them, so the box must
  // keep the line breaks of a value that has them.
  it('keeps the line breaks of a value, and sends them as typed', async () => {
    const { start } = drawn({ declaredParams: [DIFF] });

    await typeParam('diff_input', 'line 1\nline 2');

    expect(paramBox('diff_input').value).toBe('line 1\nline 2');
    await press();
    expect(start).toHaveBeenCalledWith(
      { goal: GOAL_DEFAULT, diff_input: 'line 1\nline 2' },
      expect.anything(),
    );
  });

  it('takes several lines in a box, which Enter adds to', () => {
    drawn({ declaredParams: [DIFF] });

    expect(paramBox('diff_input').tagName).toBe('TEXTAREA');
    expect(paramBox('diff_input').rows).toBeGreaterThan(1);
  });

  it('starts no run on Enter in a param box', async () => {
    const { start } = drawn({ declaredParams: [DIFF] });
    await typeParam('diff_input', 'the.diff');
    const diffBox = paramBox('diff_input');

    await act(async () => {
      fireEvent.keyDown(diffBox, { key: 'Enter' });
    });

    expect(start).not.toHaveBeenCalled();
  });

  it('says what an empty box gets only when the param has a default', () => {
    drawn({
      declaredParams: [DIFF, BRANCH, { name: 'note', required: false }],
    });
    openGoal();

    expect(
      screen.getByText(
        'Left empty, the run takes the value the recipe declares.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('A value is needed to run.')).toBeTruthy();
    expect(screen.getByText('Optional.')).toBeTruthy();
  });

  it('takes a required param that the file gives a default', () => {
    drawn({ declaredParams: [{ ...BRANCH, required: true }] });

    expect(isOff(runButton())).toBe(false);
  });

  it('marks a value over the limit and keeps Run off', async () => {
    drawn({ declaredParams: [BRANCH] });

    await typeParam('branch', 'a'.repeat(PARAM_MAX_LENGTH + 1));

    expect(isOff(runButton())).toBe(true);
    expect(runButton().textContent).toContain('branch');
  });

  it('shows what the server said about params it refused', async () => {
    const refused = Promise.reject(
      new Error('The workflow does not declare the param "branch".'),
    );
    const { start } = drawn({
      declaredParams: [BRANCH],
      startResult: refused,
    });

    await press();

    expect(start).toHaveBeenCalled();
    expect(screen.getByTestId('run-start-error').textContent).toContain(
      'does not declare the param "branch"',
    );
  });

  it('keeps the boxes of a run that was already going out of reach', async () => {
    const { start } = drawn({
      declaredParams: [BRANCH],
      startResult: Promise.reject(new RunAlreadyActive('Busy.', RUN_ID)),
    });

    await press();

    expect(start).toHaveBeenCalled();
    // The boxes are behind Run, which a going run replaces with Stop run, so
    // nothing of that run's inputs can be typed over or read as its own.
    expect(canOpenGoal()).toBe(false);
    expect(screen.queryByLabelText('branch')).toBeNull();
  });

  // A save makes the page read the workflow's fields again, which yields an
  // equal list of declarations under a new identity. What a person typed is
  // theirs and must outlive that read.
  it('keeps the typed goal and param values when the workflow is read again', async () => {
    const { start, rerenderRead } = drawn({ declaredParams: [DIFF, BRANCH] });
    await type('Fix the build');
    await typeParam('diff_input', 'the.diff');
    await typeParam('branch', 'release');

    rerenderRead();

    expect(goalBox().value).toBe('Fix the build');
    expect(paramBox('diff_input').value).toBe('the.diff');
    expect(paramBox('branch').value).toBe('release');
    await press();
    expect(start).toHaveBeenCalledWith(
      {
        goal: 'Fix the build',
        diff_input: 'the.diff',
        branch: 'release',
      },
      expect.anything(),
    );
  });

  it('keeps a cleared box cleared when the workflow is read again', async () => {
    const { rerenderRead } = drawn({ declaredParams: [BRANCH] });
    await typeParam('branch', '');

    rerenderRead();

    expect(paramBox('branch').value).toBe('');
  });

  it('draws a param the save added from its own default, keeping the rest', async () => {
    const { rerenderRead } = drawn({ declaredParams: [BRANCH] });
    await typeParam('branch', 'release');

    rerenderRead([BRANCH, { name: 'note', default: 'none', required: false }]);

    expect(paramBox('branch').value).toBe('release');
    expect(paramBox('note').value).toBe('none');
  });

  it('drops the text of a param the save took out of the file', async () => {
    const { start, rerenderRead } = drawn({ declaredParams: [BRANCH] });
    await typeParam('branch', 'release');

    rerenderRead([]);

    await press();
    expect(start).toHaveBeenCalledWith(
      { goal: GOAL_DEFAULT },
      expect.anything(),
    );
  });

  // The text of a param the file no longer declares is dropped, not merely
  // hidden, so declaring the name again starts from the new default.
  it('starts a param declared again from its new default, not the old text', async () => {
    const { rerenderRead } = drawn({ declaredParams: [BRANCH] });
    await typeParam('branch', 'release');

    await act(async () => rerenderRead([]));
    await act(async () => rerenderRead([{ ...BRANCH, default: 'trunk' }]));

    expect(paramBox('branch').value).toBe('trunk');
  });

  it('keeps the text of a param that was there all along', async () => {
    const { rerenderRead } = drawn({ declaredParams: [DIFF, BRANCH] });
    await typeParam('diff_input', 'the.diff');
    await typeParam('branch', 'release');

    await act(async () => rerenderRead([DIFF]));
    await act(async () => rerenderRead([DIFF, BRANCH]));

    expect(paramBox('diff_input').value).toBe('the.diff');
    expect(paramBox('branch').value).toBe('main');
  });

  it('keeps every typed value while the read of the fields is going', async () => {
    const { rerenderRead } = drawn({ declaredParams: [BRANCH] });
    await typeParam('branch', 'release');

    // A save sends the page back to a read in flight before the new
    // declarations arrive. Nothing is pruned then: the file still declares
    // whatever it declares, and the page has not been told otherwise.
    await act(async () => rerenderRead([], { kind: 'loading' }));
    await act(async () => rerenderRead([BRANCH]));

    expect(paramBox('branch').value).toBe('release');
  });

  it('keeps Run off with a reason while the fields are not known', async () => {
    drawn({ declaredParams: [BRANCH], paramsState: { kind: 'loading' } });

    expect(isOff(runButton())).toBe(true);
    expect(runButton().textContent).toContain('still being read');
    expect(screen.queryByLabelText('branch')).toBeNull();
  });

  it('says why the fields could not be read, and keeps Run off', () => {
    drawn({
      declaredParams: [BRANCH],
      paramsState: { kind: 'failed', reason: 'The server said no.' },
    });

    expect(isOff(runButton())).toBe(true);
    expect(runButton().textContent).toContain('The server said no.');
  });

  it('puts the goal first when both the goal and the fields stop a run', () => {
    drawn({
      noGoalDefault: true,
      outcome: '',
      paramsState: { kind: 'loading' },
    });

    expect(runButton().textContent).toContain('Enter a goal to run.');
  });

  it('starts another workflow afresh, the goal and the params alike', async () => {
    const { rerenderWith } = drawn({ declaredParams: [BRANCH] });
    await type('Fix the build');
    await typeParam('branch', 'release');

    rerenderWith({ goalDefault: 'Write the release note' });

    expect(goalBox().value).toBe('Write the release note');
    expect(paramBox('branch').value).toBe('main');
  });

  it('starts the next workflow from its own param defaults', async () => {
    const { rerenderWith } = drawn({ declaredParams: [BRANCH] });
    await typeParam('branch', 'release');
    expect(paramBox('branch').value).toBe('release');

    rerenderWith({ declaredParams: [{ ...BRANCH, default: 'trunk' }] });

    expect(paramBox('branch').value).toBe('trunk');
  });
});

describe('the Run view and the controller the page keeps', () => {
  // The page holds the controller, so the view can come and go, as it does
  // when a person looks at the Design view and comes back. The run controls
  // stay in the page header through that change, as they do on the page.
  function Page({ shown, ports }: { shown: boolean; ports: RunViewPorts }) {
    const controller = useRunController({
      saved: savedSourceOf(STAGES),
      goalDefault: GOAL_DEFAULT,
      params: { kind: 'ready', declared: [] },
      ports,
    });
    return (
      <>
        <RunGoalMenu
          goal={controller.goal}
          params={controller.params}
          ofThisRun={controller.ofThisRun}
          joinedRun={controller.joinedRun}
          touched={controller.goalTouched}
          canStart={controller.canStart}
          disabledReason={controller.disabledReason}
          running={controller.runGoing}
          stopServed={controller.stopServed}
          stopState={controller.stopState}
          onGoal={controller.goalTyped}
          onParam={controller.paramTyped}
          onStart={controller.startRun}
          onStop={controller.stopRun}
        />
        {shown ? (
          <RunView
            controller={controller}
            workflow={HELLO_VIEW}
            harness="kiro-cli"
            text={HELLO_TEXT}
          />
        ) : (
          <p>Another view</p>
        )}
      </>
    );
  }

  function opened() {
    const events = new HeldEvents();
    const ports: RunViewPorts = {
      start: vi.fn(() => Promise.resolve(RUN_ID)),
      readEvents: events.readEvents,
      listRuns: vi.fn(() => Promise.resolve([])),
      readChecks: vi.fn(() => Promise.resolve({})),
      scheduler: new EventWaits(),
      now: () => NOW,
    };
    const { rerender } = render(<Page shown ports={ports} />);
    const show = (shown: boolean) =>
      act(async () => {
        rerender(<Page shown={shown} ports={ports} />);
      });
    return { events, ports, show };
  }

  it('follows the run while the view is off the page, and shows what came', async () => {
    const { events, show } = opened();
    await press();
    await answer(events, eventsAnswer([running(1, 'draft')]));

    await show(false);
    // The events of the run go on arriving with no view to draw them.
    await answer(
      events,
      eventsAnswer([passed(2, 'draft'), running(3, 'review')]),
    );
    await show(true);

    expect(screen.getByTestId('run-progress').textContent).toContain('review');
    expect(events.waiting).toBe(true);
  });

  it('shows a run that ended while the view was off the page', async () => {
    const { events, show } = opened();
    await press();
    await answer(events, eventsAnswer([running(1, 'draft')]));

    await show(false);
    await answer(
      events,
      eventsAnswer(
        [passed(2, 'draft'), passed(3, 'review'), finished(4, 'passed')],
        { done: true },
      ),
    );
    await show(true);

    expect(screen.getByTestId('run-progress').textContent).toContain(
      'Run passed.',
    );
  });

  it('keeps reading the run, so the follower is not aborted', async () => {
    const { events, show } = opened();
    await press();
    await answer(events, eventsAnswer([running(1, 'draft')]));

    await show(false);

    // The read of the next events is still out: nothing took it off.
    expect(events.waiting).toBe(true);
    expect(events.calls.length).toBeGreaterThan(1);
  });
});

describe('RunView, the checks on the floor bar', () => {
  /** Opens the list behind the count of the checks on the floor bar. */
  function openChecks() {
    fireEvent.click(screen.getByTestId('run-checks-count'));
  }

  const DECLARED: WorkflowChecks = {
    declared: [
      { id: 'readme-exists', kind: 'file' },
      { id: 'tests-pass', kind: 'run' },
    ],
    doneWhen: { draft: ['readme-exists'] },
  };

  const stateOf = (id: string) =>
    screen.getByTestId(`check-state-${id}`).textContent;

  it('shows no count for a workflow that declares none', async () => {
    drawn();
    await settle();

    expect(screen.queryByTestId('run-checks-count')).toBeNull();
  });

  it('counts them on the floor bar, verified out of declared', async () => {
    drawn({
      declaredChecks: DECLARED,
      checkStates: { 'readme-exists': 'verified' },
    });

    await press();

    expect(screen.getByTestId('run-checks-count').textContent).toBe(
      'Checks 1/2',
    );
  });

  it('lists each declared check and the stage that waits for it', async () => {
    drawn({ declaredChecks: DECLARED });
    await settle();
    openChecks();

    expect(screen.getByText('readme-exists')).toBeTruthy();
    expect(screen.getByText('Stage draft')).toBeTruthy();
    expect(screen.getByText('No stage waits for it.')).toBeTruthy();
  });

  it('defers every check before a run has reported one', async () => {
    drawn({ declaredChecks: DECLARED });
    await settle();
    openChecks();

    expect(stateOf('readme-exists')).toBe('Deferred');
    expect(stateOf('tests-pass')).toBe('Deferred');
  });

  it('reads the states of the run it started and shows them', async () => {
    const { readChecks } = drawn({
      declaredChecks: DECLARED,
      checkStates: { 'readme-exists': 'verified' },
    });

    await press();
    openChecks();

    expect(readChecks).toHaveBeenCalled();
    expect(stateOf('readme-exists')).toBe('Verified');
    expect(stateOf('tests-pass')).toBe('Deferred');
  });

  it('reads them again as a stage passes', async () => {
    const { events, readChecks } = drawn({ declaredChecks: DECLARED });
    await press();
    const reads = readChecks.mock.calls.length;

    await answer(events, eventsAnswer([passed(1, 'draft')]));

    expect(readChecks.mock.calls.length).toBeGreaterThan(reads);
  });

  it('shows the state of a check beside the stage that waits for it', async () => {
    drawn({
      declaredChecks: DECLARED,
      checkStates: { 'readme-exists': 'verified' },
    });

    await press();

    expect(screen.getByTestId('stage-check-readme-exists').textContent).toBe(
      'readme-exists: Verified',
    );
    expect(screen.queryByTestId('stage-check-tests-pass')).toBeNull();
  });

  it('says why the states could not be read, and keeps the checks listed', async () => {
    drawn({
      declaredChecks: DECLARED,
      checksFail: 'The server said no.',
    });

    await press();
    openChecks();

    expect(screen.getByTestId('run-checks-error').textContent).toContain(
      'The server said no.',
    );
    expect(stateOf('readme-exists')).toBe('Deferred');
  });

  it('adds no live region of its own', async () => {
    drawn({ declaredChecks: DECLARED });
    await settle();

    expect(document.querySelectorAll(OWN_LIVE_REGION)).toHaveLength(0);
  });
});

describe('RunView when Run is pressed on a recipe that is not trusted', () => {
  const HINT: TrustHint = {
    trusted: false,
    canAsk: true,
    hash: 'a'.repeat(64),
  };
  const FIX =
    'Run `konductor flow trust hello` in a terminal in the project folder, then press Run again.';
  const COMMAND = 'konductor flow trust hello';
  const ONLY_LINE =
    'To run it now, run this in a terminal in the project folder, then press Run again:';
  const DECLINED_TEXT =
    'You answered no in the flow view terminal, so it will not ask about this version of the recipe again until flow view restarts.';

  const modal = () => createWrapper(document.body).findModal();
  const open = () => modal()?.isVisible() ?? false;
  const inDialog = (name: string) =>
    within(screen.getByTestId('trust-dialog')).getByRole('button', { name });

  // A start the server holds while the terminal asks, answered by the test.
  function held() {
    let resolve: (runId: string) => void = () => undefined;
    let reject: (error: Error) => void = () => undefined;
    const promise = new Promise<string>((ok, no) => {
      resolve = ok;
      reject = no;
    });
    return { promise, resolve, reject };
  }
  const waiting = (trust: TrustHint | undefined = HINT) => {
    const call = held();
    const view = drawn({
      startResult: call.promise,
      workflowName: 'hello',
      ...(trust ? { trust } : {}),
    });
    return { call, ...view };
  };

  it('opens the dialog at once, and still sends the start', async () => {
    const { start } = waiting();

    await press();

    expect(start).toHaveBeenCalledTimes(1);
    expect(open()).toBe(true);
    expect(screen.getByTestId('trust-waiting').textContent).toBe(
      'Answer y in the flow view terminal to trust this recipe and start the run. It waits about 12 seconds.',
    );
    expect(screen.getByTestId('trust-command').textContent).toBe(COMMAND);
  });

  it('hides Run again while the question is open, and Run does nothing', async () => {
    const { start } = waiting();
    await press();

    expect(
      within(screen.getByTestId('trust-dialog')).queryByRole('button', {
        name: 'Run again',
      }),
    ).toBeNull();
    await press();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('closes the dialog and shows the run when the start answers 202', async () => {
    const { call, events } = waiting();
    await press();

    await act(async () => call.resolve(RUN_ID));
    await answer(events, eventsAnswer([finished(1, 'passed')], { done: true }));

    expect(open()).toBe(false);
    expect(screen.getByTestId('run-progress').textContent).toContain(
      'Run passed.',
    );
  });

  it('switches to the text of the refusal when the question ended with no answer, and offers Run again', async () => {
    const { call } = waiting();
    await press();

    await act(async () =>
      call.reject(
        new RunNeedsTrust(
          `The question in the flow view terminal timed out. ${FIX}`,
          FIX,
          false,
          'timed_out',
        ),
      ),
    );

    expect(open()).toBe(true);
    expect(screen.queryByTestId('trust-waiting')).toBeNull();
    expect(screen.getByTestId('trust-why').textContent).toBe(
      'The question in the flow view terminal timed out.',
    );
    expect(screen.getByTestId('trust-intro').textContent).toBe(
      'Press Run again to be asked again, and answer y. Or run this in a terminal in the project folder, then press Run again:',
    );
    // The command shows once, in its own row.
    expect(screen.queryByTestId('trust-fix')).toBeNull();
    expect(screen.getByTestId('trust-command').textContent).toBe(
      'konductor flow trust hello',
    );
    expect(inDialog('Run again')).toBeTruthy();
  });

  it('opens the dialog again with the text of the refusal when it was closed meanwhile', async () => {
    const { call } = waiting();
    await press();
    await act(async () => {
      fireEvent.click(inDialog('Close'));
    });
    expect(open()).toBe(false);

    await act(async () =>
      call.reject(
        new RunNeedsTrust(
          `The question in the flow view terminal timed out. ${FIX}`,
          FIX,
          false,
          'timed_out',
        ),
      ),
    );

    expect(open()).toBe(true);
    expect(screen.getByTestId('trust-intro').textContent).toContain(
      'Press Run again to be asked again, and answer y.',
    );
  });

  it('does not say to answer y again when the cap came after the waiting dialog', async () => {
    const { call } = waiting();
    await press();

    await act(async () =>
      call.reject(
        new RunNeedsTrust(
          `flow view stopped asking after three questions went unanswered or were refused. It asks again after it restarts. ${FIX}`,
          FIX,
        ),
      ),
    );

    expect(open()).toBe(true);
    expect(screen.getByTestId('trust-why').textContent).toBe(
      'flow view stopped asking after three questions went unanswered or were refused. It asks again after it restarts.',
    );
    expect(screen.getByTestId('trust-intro').textContent).toBe(ONLY_LINE);
    expect(screen.getByTestId('trust-intro').textContent).not.toContain(
      'answer y',
    );
    expect(screen.getByTestId('trust-command').textContent).toBe(
      'konductor flow trust hello',
    );
  });

  it('opens the refused dialog, not a failed notice, when the person said no in the terminal', async () => {
    const { call } = waiting();
    await press();

    await act(async () =>
      call.reject(new RunNeedsTrust(`${DECLINED_TEXT} ${FIX}`, FIX, true)),
    );

    expect(open()).toBe(true);
    expect(screen.getByTestId('trust-why').textContent).toBe(DECLINED_TEXT);
    expect(screen.getByTestId('trust-intro').textContent).toBe(ONLY_LINE);
    expect(screen.getByTestId('trust-command').textContent).toBe(
      'konductor flow trust hello',
    );
    expect(inDialog('Run again')).toBeTruthy();
    expect(inDialog('Close')).toBeTruthy();
  });

  it("closes the dialog and keeps today's sentence when the person said no in the terminal", async () => {
    const { call } = waiting();
    await press();

    await act(async () =>
      call.reject(
        new ApiError(
          'The workflow was not trusted in the terminal.',
          409,
          'trust_declined',
        ),
      ),
    );

    expect(open()).toBe(false);
    expect(screen.getByTestId('run-start-error').textContent).toContain(
      'The workflow was not trusted in the terminal.',
    );
  });

  it('closes the dialog and shows the message of a start that is refused for another reason', async () => {
    const { call } = waiting();
    await press();

    await act(async () =>
      call.reject(new ApiError('kiro-cli is not installed.', 503)),
    );

    expect(open()).toBe(false);
    expect(screen.getByTestId('run-start-error').textContent).toContain(
      'kiro-cli is not installed.',
    );
  });

  it('shows no dialog for a recipe that is trusted', async () => {
    const { start } = waiting({ ...HINT, trusted: true });

    await press();

    expect(start).toHaveBeenCalledTimes(1);
    expect(open()).toBe(false);
  });

  it('shows no dialog before the answer when the terminal cannot ask, and the refusal opens it', async () => {
    const { call, start } = waiting({ ...HINT, canAsk: false });

    await press();
    expect(start).toHaveBeenCalledTimes(1);
    expect(open()).toBe(false);
    await act(async () =>
      call.reject(
        new RunNeedsTrust(
          `This recipe is not trusted yet, and flow view cannot ask in its terminal. ${FIX}`,
          FIX,
        ),
      ),
    );

    expect(open()).toBe(true);
    expect(screen.getByTestId('trust-command').textContent).toBe(
      'konductor flow trust hello',
    );
  });

  it('shows no dialog before the answer when the server said nothing of trust', async () => {
    const call = held();
    const { start } = drawn({
      startResult: call.promise,
      workflowName: 'hello',
    });

    await press();

    expect(start).toHaveBeenCalledTimes(1);
    expect(open()).toBe(false);
  });
});

describe('RunView when a run is refused because the recipe is not trusted', () => {
  const FIX =
    'Run `konductor flow trust hello` in a terminal in the project folder, then press Run again.';
  const COMMAND = 'konductor flow trust hello';
  const untrusted = () =>
    new RunNeedsTrust(
      `This recipe is not trusted yet, and flow view cannot ask in its terminal. ${FIX}`,
      FIX,
    );

  const modal = () => createWrapper(document.body).findModal();
  const dialog = () => screen.getByTestId('trust-dialog');
  const inDialog = (name: string) =>
    within(dialog()).getByRole('button', { name });

  const refused = (...startAnswers: Array<Error | string>) =>
    drawn({ startAnswers, workflowName: 'hello' });

  it('opens a dialog with the fix of the server and its command', async () => {
    refused(untrusted());

    await press();

    expect(modal()?.isVisible()).toBe(true);
    expect(screen.getByTestId('trust-command').textContent).toBe(COMMAND);
    // The command shows once, in its row, with one line before it.
    expect(screen.queryByTestId('trust-fix')).toBeNull();
    expect(screen.getByTestId('trust-intro').textContent).toBe(
      'To run it now, run this in a terminal in the project folder, then press Run again:',
    );
  });

  it('picks the line before the command by the reason of the server', async () => {
    refused(
      new RunNeedsTrust(
        `The question in the flow view terminal timed out. ${FIX}`,
        FIX,
        false,
        'timed_out',
      ),
    );

    await press();

    expect(screen.getByTestId('trust-intro').textContent).toBe(
      'Press Run again to be asked again, and answer y. Or run this in a terminal in the project folder, then press Run again:',
    );
  });

  it('names the project folder the header shows in the line before the command', async () => {
    drawn({
      startAnswers: [untrusted()],
      workflowName: 'hello',
      projectPath: '~/workflows-trial/project',
    });

    await press();

    expect(screen.getByTestId('trust-intro').textContent).toBe(
      'To run it now, run this in a terminal in ~/workflows-trial/project, then press Run again:',
    );
  });

  it('copies the command with Copy', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    try {
      refused(untrusted());
      await press();

      await act(async () => {
        fireEvent.click(inDialog('Copy command'));
      });

      await waitFor(() => expect(writeText).toHaveBeenCalledWith(COMMAND));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('starts the run again with the goal of the refused start', async () => {
    const { start, events } = refused(untrusted(), RUN_ID);
    await type('Ship it');
    await press();

    await act(async () => {
      fireEvent.click(inDialog('Run again'));
    });

    expect(start).toHaveBeenNthCalledWith(
      1,
      { goal: 'Ship it' },
      expect.anything(),
    );
    expect(start).toHaveBeenNthCalledWith(
      2,
      { goal: 'Ship it' },
      expect.anything(),
    );
    expect(modal()?.isVisible() ?? false).toBe(false);
    await answer(events, eventsAnswer([finished(1, 'passed')], { done: true }));
    expect(screen.getByTestId('run-progress').textContent).toContain(
      'Run passed.',
    );
  });

  it('keeps every param of the refused start when the boxes move on', async () => {
    const { start } = drawn({
      startAnswers: [untrusted(), RUN_ID],
      workflowName: 'hello',
      declaredParams: [{ name: 'diff_input', required: true }],
    });
    await type('Ship it');
    const first = paramBox('diff_input');
    await act(async () => {
      fireEvent.change(first, { target: { value: 'first.diff' } });
    });
    await press();
    const second = paramBox('diff_input');
    await act(async () => {
      fireEvent.change(second, { target: { value: 'second.diff' } });
      fireEvent.click(inDialog('Run again'));
    });

    expect(start).toHaveBeenNthCalledWith(
      1,
      { goal: 'Ship it', diff_input: 'first.diff' },
      expect.anything(),
    );
    expect(start).toHaveBeenNthCalledWith(
      2,
      { goal: 'Ship it', diff_input: 'first.diff' },
      expect.anything(),
    );
  });

  it('keeps the goal of the refused start when the box has moved on', async () => {
    const { start } = refused(untrusted(), RUN_ID);
    await type('Ship it');
    await press();
    await type('Something else');

    await act(async () => {
      fireEvent.click(inDialog('Run again'));
    });

    expect(start).toHaveBeenNthCalledWith(
      1,
      { goal: 'Ship it' },
      expect.anything(),
    );
    expect(start).toHaveBeenNthCalledWith(
      2,
      { goal: 'Ship it' },
      expect.anything(),
    );
  });

  it('opens the dialog afresh when Run again is refused for trust again', async () => {
    const { start } = refused(untrusted(), untrusted());
    await press();

    await act(async () => {
      fireEvent.click(inDialog('Run again'));
    });

    expect(start).toHaveBeenCalledTimes(2);
    expect(modal()?.isVisible()).toBe(true);
  });

  it('shows another error of Run again under the Run button, with no dialog', async () => {
    refused(untrusted(), new Error('kiro-cli is not installed.'));
    await press();

    await act(async () => {
      fireEvent.click(inDialog('Run again'));
    });

    expect(modal()?.isVisible() ?? false).toBe(false);
    expect(screen.getByTestId('run-start-error').textContent).toContain(
      'kiro-cli is not installed.',
    );
  });

  it('leaves the Run view as it was when the dialog is closed', async () => {
    refused(untrusted());
    await press();

    await act(async () => {
      fireEvent.click(inDialog('Close'));
    });

    expect(modal()?.isVisible()).toBe(false);
    // One message for this refusal: the attention notice, with the control
    // that answers it and the page's own noun. The server's sentence, which
    // says "workflow", reaches the person through the dialog the notice
    // opens, so there is no second alert saying the same thing.
    expect(screen.queryByTestId('run-start-error')).toBeNull();
    const notice = screen.getByTestId('attention-notice');
    expect(notice.textContent).toContain(
      'This recipe is waiting for you: trust it to run',
    );
    expect(notice.textContent).not.toContain('workflow');
    expect(goalBox().value).toBe(GOAL_DEFAULT);
    expect(isOff(runButton())).toBe(false);
  });

  it('keeps the alert for a refusal nothing is waiting on the person for', async () => {
    const { start } = drawn({
      startAnswers: [new Error('kiro-cli is not installed.')],
    });
    void start;

    await press();

    expect(screen.getByTestId('run-start-error').textContent).toContain(
      'kiro-cli is not installed.',
    );
    expect(screen.queryByTestId('attention-notice')).toBeNull();
  });

  it('opens the dialog again when Run is refused again after Close', async () => {
    const { start } = refused(untrusted(), untrusted());
    await press();
    await act(async () => {
      fireEvent.click(inDialog('Close'));
    });

    await press();

    expect(start).toHaveBeenCalledTimes(2);
    expect(modal()?.isVisible()).toBe(true);
  });

  it('gives the keyboard back to the Run opener when Escape shuts the panel', async () => {
    drawn();
    const opener = screen.getByTestId('run-open-goal');
    openGoal();
    expect(screen.getByTestId('run-goal-panel')).toBeTruthy();

    await act(async () => {
      fireEvent.keyDown(screen.getByTestId('run-goal-panel'), {
        key: 'Escape',
      });
    });

    // The Goal box that held the keyboard went with the panel, so the
    // keyboard goes back to the control that opened it, not to the document.
    expect(screen.queryByTestId('run-goal-panel')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('moves focus into the dialog, and back to Run when it closes', async () => {
    refused(untrusted());
    runButton().focus();

    await press();

    expect(dialog().contains(document.activeElement)).toBe(true);
    await act(async () => {
      fireEvent.click(inDialog('Close'));
    });

    // The panel stays open behind a refused start, so the keyboard goes
    // back to the Run inside it with the typed values still there.
    expect(document.activeElement).toBe(screen.getByTestId('run-start'));
  });

  it('adds no live region of its own while the dialog is open', async () => {
    refused(untrusted());

    await press();

    expect(document.querySelector(OWN_LIVE_REGION)).toBeNull();
  });

  describe('the waiting-for-you pattern it puts on the page', () => {
    // The refusal leaves no run, so the stage that would have run first is
    // the one nothing can start at: the pattern marks that stage.
    const FIRST = 'draft';

    it('says on the notice what is waiting and what answers it', async () => {
      refused(untrusted());

      await press();

      const notice = screen.getByTestId('attention-notice');
      expect(notice.textContent).toContain(
        'This recipe is waiting for you: trust it to run',
      );
      expect(notice.getAttribute('data-reason')).toBe('trust_required');
      expect(screen.getByTestId('attention-action').textContent).toContain(
        'Trust this recipe',
      );
    });

    it('ribbons the card of the first stage and no other', async () => {
      refused(untrusted());

      await press();

      expect(screen.getByTestId(`attention-ribbon-${FIRST}`).textContent).toBe(
        'waiting for you',
      );
      expect(screen.queryByTestId('attention-ribbon-review')).toBeNull();
      expect(
        screen
          .getByTestId(`node-stage-${FIRST}`)
          .getAttribute('data-attention'),
      ).toBe('true');
    });

    it('puts that stage first in the Stages list and marks its row', async () => {
      refused(untrusted());

      await press();
      const rows = [...screen.getByTestId('stages-list').children].map((row) =>
        row.firstElementChild?.getAttribute('data-testid'),
      );

      expect(rows).toEqual(['stages-row-draft', 'stages-row-review']);
      expect(
        screen.getByTestId(`stages-row-${FIRST}`).getAttribute('data-waiting'),
      ).toBe('true');
    });

    it('opens the dialog again from the notice after it was closed', async () => {
      refused(untrusted());
      await press();
      await act(async () => {
        fireEvent.click(inDialog('Close'));
      });
      expect(modal()?.isVisible()).toBe(false);

      await act(async () => {
        fireEvent.click(screen.getByTestId('attention-action'));
      });

      expect(modal()?.isVisible()).toBe(true);
    });

    it('keeps the pattern on the page while the dialog is closed', async () => {
      refused(untrusted());
      await press();

      await act(async () => {
        fireEvent.click(inDialog('Close'));
      });

      // Closing the dialog does not trust the recipe, so the run is still
      // waiting for the person and the page still says so.
      expect(screen.getByTestId('attention-notice')).toBeTruthy();
      expect(screen.getByTestId(`attention-ribbon-${FIRST}`)).toBeTruthy();
    });

    it('announces one sentence, in the page words, in one region', async () => {
      const told: RunLifecycle[] = [];
      drawn({
        startAnswers: [untrusted()],
        workflowName: 'hello',
        onRunState: (state) => told.push(state),
      });

      await press();

      const latest = told.at(-1);
      expect(latest?.attention).toBe(
        'This recipe is waiting for you: trust it to run',
      );
      // Only that sentence: the server's own, which says "workflow", is not
      // announced beside it.
      expect(latest?.error).toBeUndefined();
      // The notice and the ribbon carry no region of their own, so the
      // sentence is heard once.
      expect(document.querySelector(OWN_LIVE_REGION)).toBeNull();
    });

    it('takes the pattern off the page once a run starts', async () => {
      refused(untrusted(), RUN_ID);
      await press();
      expect(screen.getByTestId('attention-notice')).toBeTruthy();

      await act(async () => {
        fireEvent.click(inDialog('Run again'));
      });

      expect(screen.queryByTestId('attention-notice')).toBeNull();
      expect(screen.queryByTestId(`attention-ribbon-${FIRST}`)).toBeNull();
    });

    it('shows nothing of the pattern when no run is waiting', async () => {
      drawn();

      await press();

      expect(screen.queryByTestId('attention-notice')).toBeNull();
      expect(document.querySelector('[data-attention="true"]')).toBeNull();
    });
  });

  it('shows the fix alone when the command is not one this page offers', async () => {
    drawn({
      startAnswers: [
        new RunNeedsTrust('Not trusted.', 'Run `konductor flow trust other`.'),
      ],
      workflowName: 'hello',
    });

    await press();

    expect(screen.queryByTestId('trust-command')).toBeNull();
    expect(screen.getByTestId('trust-fix').textContent).toBe(
      'Run konductor flow trust other.',
    );
  });
});
