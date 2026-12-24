// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  applyRunEvents,
  startFollowing,
  type FollowedRun,
} from '../execution/core/run-follow';
import type { WorkflowView } from '../api/types';
import type { RunSummaryRow } from '../execution/core/run-history';
import { localTimeText } from '../execution/local-time';
import { runProgress } from '../execution/core/run-progress';
import type { GatePorts } from '../execution/use-gate-answer';
import {
  DURATION_NOT_IN_LIST,
  type ReadRunHarness,
  type ReadRunParams,
} from '../execution/core/runs-place';
import {
  FILE_CHANGED_SINCE_RUN,
  FILE_NOT_OF_RUN,
} from '../execution/core/run-floor';
import { NO_STAGE_SPANS } from '../execution/core/stage-clock';
import { STATE_NOT_REPORTED } from '../execution/core/stage-detail';
import {
  EventWaits,
  HeldEvents,
  eventsAnswer,
  finished,
  passed,
  running,
} from '../test-support/held-events';
import {
  checkAnswerOf,
  HELLO_TEXT,
  HELLO_VIEW,
  stageViewOf,
} from '../test-support/fixtures';
import type { FollowStatus } from '../run-client/use-follow-run';
import type { ValidatePort } from '../designer-view/yaml-draft';
import type { ReadRunWorkflow, RunWorkflowAnswer } from '../run-view/run-copy';
import type { ReadChecks } from '../execution/core/run-checks';
import { RunsView, type LiveRun } from './RunsView';

const PASSED_ID = '20261024-0412-a7b3c';
// The harness a row of the list names, which differs from what a read of the
// run and the session would give, so a test can tell where it came from.
const ROW_HARNESS = 'codex';
const LIVE_ID = '20261024-0430-k2m9q';
// Six seconds after the started_at of the passed row below.
const NOW = Date.parse('2026-10-24T04:12:11Z');

const RUNS: RunSummaryRow[] = [
  {
    run_id: PASSED_ID,
    started_at: '2026-10-24T04:12:05Z',
    status: 'passed',
    goal: 'Add a greeting',
    goal_truncated: false,
  },
  {
    run_id: LIVE_ID,
    started_at: '2026-10-24T04:30:11Z',
    status: 'running',
    goal: 'Add another greeting',
    goal_truncated: false,
  },
];

// The same runs from a server that lists the end and harness of each.
const RUNS_WITH_END: RunSummaryRow[] = [
  {
    ...RUNS[0]!,
    finished_at: '2026-10-24T04:12:49Z',
    harness: ROW_HARNESS,
  },
  { ...RUNS[1]!, finished_at: null, harness: ROW_HARNESS },
];

const SAVED_SOURCE = { view: HELLO_VIEW, text: HELLO_TEXT };

const FOLLOWING: FollowStatus = { kind: 'following' };

const NO_LIVE_RUN: LiveRun = {
  runId: undefined,
  run: undefined,
  progress: undefined,
  ended: false,
  source: SAVED_SOURCE,
  ofThisRun: false,
  startedHere: false,
  changed: false,
  joined: false,
  stageSpans: NO_STAGE_SPANS,
  nowMs: 0,
  status: FOLLOWING,
  canFollowAgain: false,
  followAgain: () => {},
};

/** One `console` event of a run, as the API sends it. */
const consoleAt = (seq: number, stage: string, text: string) => ({
  seq,
  type: 'console',
  stage,
  n: 1,
  text,
});

// The harness of a past run, as `GET /api/runs/{id}` reports it. The session
// of these tests runs on another one.
const RUN_HARNESS = 'claude-code';
const SESSION_HARNESS = 'kiro-cli';

const reasonSentence = (code: string) =>
  code === 'TIMEOUT' ? 'The stage ran out of time.' : undefined;

function drawn({
  runs = RUNS,
  failure,
  live = NO_LIVE_RUN,
  events = new HeldEvents(),
  refreshRuns = vi.fn(),
  workflow = HELLO_VIEW,
  waits = new EventWaits(),
  now = () => NOW,
  readRunHarness = vi.fn(() => Promise.resolve(RUN_HARNESS)),
  readRunWorkflow,
  validate,
  recipe,
  readChecks,
  readRunParams,
  gate,
  onAnnounce,
}: {
  onAnnounce?: (text: string) => void;
  gate?: GatePorts;
  runs?: readonly RunSummaryRow[];
  failure?: string;
  live?: LiveRun;
  events?: HeldEvents;
  refreshRuns?: () => void;
  workflow?: WorkflowView;
  waits?: EventWaits;
  now?: () => number;
  readRunHarness?: ReadRunHarness | undefined;
  readRunWorkflow?: ReadRunWorkflow;
  validate?: ValidatePort;
  recipe?: string;
  readChecks?: ReadChecks;
  readRunParams?: ReadRunParams;
} = {}) {
  const view = (shown: readonly RunSummaryRow[]) => (
    <RunsView
      runs={shown}
      {...(failure === undefined ? {} : { failure })}
      refreshRuns={refreshRuns}
      workflow={workflow}
      harness={SESSION_HARNESS}
      text={HELLO_TEXT}
      readEvents={events.readEvents}
      readRunHarness={readRunHarness}
      readRunWorkflow={readRunWorkflow}
      validate={validate}
      scheduler={waits}
      now={now}
      live={live}
      reasonSentence={reasonSentence}
      recipe={recipe}
      readChecks={readChecks}
      readRunParams={readRunParams}
      gate={gate}
      onAnnounce={onAnnounce}
    />
  );
  const { rerender } = render(view(runs));
  return {
    events,
    refreshRuns,
    waits,
    readRunHarness,
    /** Draws again with another list, as a read of `GET /api/runs` does. */
    listAgain: (shown: readonly RunSummaryRow[]) => rerender(view(shown)),
  };
}

const openRun = (runId: string) =>
  fireEvent.click(screen.getByRole('button', { name: `Open run ${runId}` }));

const settle = () => act(async () => {});

function liveRunOf(over: Partial<LiveRun> = {}): LiveRun {
  const run: FollowedRun = applyRunEvents(startFollowing(['draft', 'review']), [
    { seq: 1, type: 'stage_state', stage: 'draft', status: 'passed' },
    { seq: 2, type: 'stage_state', stage: 'review', status: 'running' },
  ]);
  return {
    runId: LIVE_ID,
    run,
    progress: runProgress(run, { startedAt: 0 }, () => 65_000),
    ended: false,
    source: SAVED_SOURCE,
    ofThisRun: true,
    startedHere: true,
    changed: false,
    joined: false,
    stageSpans: NO_STAGE_SPANS,
    nowMs: 0,
    status: FOLLOWING,
    canFollowAgain: false,
    followAgain: () => {},
    ...over,
  };
}

describe('RunsView, the list', () => {
  it('lists the runs newest first, with the state, the local start time and then the id', () => {
    drawn();
    const rows = screen.getAllByTestId('runs-row');

    expect(rows).toHaveLength(2);
    const first = rows[0]?.textContent ?? '';
    const time = localTimeText('2026-10-24T04:30:11Z');
    expect(first).toContain('Running');
    expect(first).toContain(time);
    expect(first.indexOf(time)).toBeLessThan(first.indexOf(LIVE_ID));
    expect(within(rows[0]!).getByText(LIVE_ID).className).toContain(
      'wf-runs-muted',
    );
    expect(rows[1]?.textContent).toContain(PASSED_ID);
    expect(rows[1]?.textContent).toContain('Passed');
  });

  it('says a run that waits for a person waits', () => {
    drawn({ runs: [{ ...RUNS[1]!, waiting: true }] });

    expect(screen.getByTestId('runs-row').textContent).toContain(
      'Waiting for a person',
    );
  });

  const liveWaiting = (): LiveRun => {
    const run = applyRunEvents(startFollowing(['draft', 'review']), [
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'passed' },
      {
        seq: 2,
        type: 'stage_state',
        stage: 'review',
        status: 'running',
        waiting: true,
        wait_ends_at: '2026-10-24T05:12:05Z',
      },
    ]);
    return liveRunOf({
      run,
      progress: runProgress(run, { startedAt: 0 }, () => 65_000),
    });
  };

  it('says a listed running run waits when the run it follows waits', () => {
    drawn({ live: liveWaiting() });

    expect(screen.getAllByTestId('runs-row')[0]?.textContent).toContain(
      'Waiting for a person',
    );
  });

  it('says a listed waiting run runs when the run it follows has moved on', () => {
    drawn({
      live: liveRunOf(),
      runs: [RUNS[0]!, { ...RUNS[1]!, waiting: true }],
    });

    const first = screen.getAllByTestId('runs-row')[0]?.textContent ?? '';
    expect(first).toContain('Running');
    expect(first).not.toContain('Waiting for a person');
  });

  it('says where the duration is when the list does not carry it', () => {
    drawn();

    expect(screen.getByTestId('runs-duration-note').textContent).toBe(
      DURATION_NOT_IN_LIST,
    );
  });

  it('shows how long each finished run took, from its row', () => {
    drawn({ runs: RUNS_WITH_END });
    const [running, passed] = screen.getAllByTestId('runs-row');

    expect(passed?.textContent).toContain('Took 0:44');
    expect(running?.textContent).toContain('Running');
    expect(running?.textContent).not.toContain('Took');
    expect(running?.textContent).not.toContain('Running for');
    expect(screen.queryByTestId('runs-duration-note')).toBeNull();
  });

  it('gives a passed row of an older server no time, and keeps the note', () => {
    drawn();
    const [, passed] = screen.getAllByTestId('runs-row');

    expect(passed?.textContent).not.toContain('Running for');
    expect(passed?.textContent).not.toContain('Took');
    expect(screen.getByTestId('runs-duration-note')).toBeTruthy();
  });

  it('keeps the note when any row lacks its end', () => {
    drawn({ runs: [RUNS_WITH_END[0]!, RUNS[1]!] });

    expect(screen.getByTestId('runs-duration-note')).toBeTruthy();
  });

  it('shows the harness of a row that names one, and none for one that does not', () => {
    drawn({ runs: [RUNS_WITH_END[0]!, RUNS[1]!] });
    const harnesses = screen.getAllByTestId('runs-row-harness');

    expect(harnesses.map((each) => each.textContent)).toEqual([ROW_HARNESS]);
  });

  it('shows the goal of each run, marks a cut one, and says when there is none', () => {
    drawn({
      runs: [
        { ...RUNS[0]!, goal: 'Add a long greeting', goal_truncated: true },
        { ...RUNS[1]!, goal: '' },
      ],
    });
    const [none, cut] = screen.getAllByTestId('runs-row-goal');

    expect(cut?.textContent).toBe('Goal: Add a long greeting… (cut short)');
    expect(none?.textContent).toBe('No goal');
  });

  it('says a workflow with no run has none, and reads nothing', () => {
    const { events } = drawn({ runs: [] });

    expect(screen.getByText('No runs yet.')).toBeTruthy();
    expect(screen.queryByTestId('runs-duration-note')).toBeNull();
    expect(events.calls).toEqual([]);
  });

  it('says why the list could not be read', () => {
    drawn({ failure: 'The runs could not be read.' });

    expect(screen.getByTestId('runs-error').textContent).toContain(
      'The runs could not be read.',
    );
  });
});

describe('RunsView, a run that is opened', () => {
  it('reads that run from its first event and draws its floor', async () => {
    const { events } = drawn();

    openRun(PASSED_ID);
    await settle();

    expect(events.calls).toEqual([{ runId: PASSED_ID, after: 0 }]);
    await act(async () => {
      events.answer(
        eventsAnswer(
          [passed(1, 'draft'), passed(2, 'review'), finished(3, 'passed')],
          { done: true },
        ),
      );
    });

    expect(screen.getByTestId('node-stage-draft').textContent).toContain(
      'Passed',
    );
    expect(screen.getByTestId('run-progress').textContent).toContain(
      'Run passed.',
    );
  });

  it('says how long the run took, from its own last event', async () => {
    const { events } = drawn();

    openRun(PASSED_ID);
    await settle();
    await act(async () => {
      events.answer(
        eventsAnswer([passed(1, 'draft'), finished(2, 'passed')], {
          done: true,
        }),
      );
    });

    // The run started at 04:12:05 and its run_finished says 04:12:05.
    expect(screen.getByTestId('runs-duration').textContent).toBe('Took 0:00');
  });

  it('names the recipe in its head, and keeps the id for its Details', async () => {
    drawn({ recipe: 'hello' });

    openRun(PASSED_ID);
    await settle();

    const head = screen.getByTestId('runs-opened-recipe');
    expect(head.textContent).toBe('hello');
    expect(screen.getByTestId('runs-opened-goal').textContent).toContain(
      'Add a greeting',
    );
    expect(head.closest('.wf-runs-opened-head')?.textContent).not.toContain(
      PASSED_ID,
    );
  });

  it('gathers what the server sends of the run in its Details', async () => {
    const readChecks = vi.fn(() =>
      Promise.resolve({ 'readme-exists': 'verified' }),
    );
    const { events } = drawn({
      runs: RUNS_WITH_END,
      recipe: 'hello',
      readChecks,
    });

    openRun(PASSED_ID);
    await settle();
    await act(async () => {
      events.answer(
        eventsAnswer([passed(1, 'draft'), finished(2, 'passed')], {
          done: true,
        }),
      );
    });
    const details = screen.getByTestId('run-details');
    // The checks are read only once the Details are opened.
    expect(readChecks).not.toHaveBeenCalled();
    fireEvent.click(within(details).getByRole('button', { name: 'Details' }));
    await settle();

    expect(readChecks).toHaveBeenCalledWith(PASSED_ID, expect.anything());
    const text = details.textContent ?? '';
    expect(text).toContain(PASSED_ID);
    expect(text).toContain(ROW_HARNESS);
    expect(text).toContain('Exit code0');
    expect(text).toContain('readme-exists: Verified');
    expect(text).toContain('GoalAdd a greeting');
    expect(
      within(details).getByRole('button', { name: 'Copy run id' }),
    ).toBeTruthy();
  });

  it('says the checks are not known in its Details until their read answers', async () => {
    drawn({ readChecks: vi.fn(() => new Promise<never>(() => {})) });

    openRun(PASSED_ID);
    await settle();
    const details = screen.getByTestId('run-details');
    fireEvent.click(within(details).getByRole('button', { name: 'Details' }));
    await settle();

    expect(details.textContent).toContain('ChecksNot known');
  });

  // Opens the past run and its Details, and gives the Details as drawn.
  async function openDetailsWith(readRunParams: ReadRunParams | undefined) {
    drawn({ ...(readRunParams === undefined ? {} : { readRunParams }) });
    openRun(PASSED_ID);
    await settle();
    const details = screen.getByTestId('run-details');
    fireEvent.click(within(details).getByRole('button', { name: 'Details' }));
    await settle();
    return details;
  }

  it('lists the params the run started with in its Details, the goal whole', async () => {
    const goal = 'Add a greeting '.repeat(20);
    const readRunParams = vi.fn(() =>
      Promise.resolve({ goal, feature: 'CSV export', ticket: 'T-42' }),
    );

    const details = await openDetailsWith(readRunParams);

    expect(readRunParams).toHaveBeenCalledWith(PASSED_ID, expect.anything());
    const list = within(details).getByTestId('run-details-params');
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['feature CSV export', 'ticket T-42']);
    expect(details.textContent).toContain(`Goal${goal}`);
  });

  it('reads the params only once the Details are opened', async () => {
    const readRunParams = vi.fn(() => Promise.resolve({ goal: 'Add' }));
    drawn({ readRunParams });

    openRun(PASSED_ID);
    await settle();

    expect(readRunParams).not.toHaveBeenCalled();
  });

  it('shows a param value as text, never as markup', async () => {
    const value = '<img src=x onerror="alert(1)"><b>bold</b>';

    const details = await openDetailsWith(() =>
      Promise.resolve({ goal: 'Add', note: value }),
    );

    const list = within(details).getByTestId('run-details-params');
    expect(list.querySelector('img, b')).toBeNull();
    expect(list.textContent).toContain(value);
  });

  it('says a run started with no param but its goal', async () => {
    const details = await openDetailsWith(() =>
      Promise.resolve({ goal: 'Add' }),
    );

    expect(details.textContent).toContain('ParamsNone besides the goal');
  });

  it('has no Params line for a server that gives none', async () => {
    const details = await openDetailsWith(() => Promise.resolve(undefined));

    expect(details.textContent).not.toContain('Params');
    expect(details.textContent).toContain('GoalAdd a greeting');
  });

  it('leaves out the column of past runs, since the place is the list', async () => {
    const { events } = drawn();

    openRun(PASSED_ID);
    await settle();
    await act(async () => {
      events.answer(eventsAnswer([passed(1, 'draft')], { done: true }));
    });

    expect(screen.queryByRole('heading', { name: 'Past runs' })).toBeNull();
  });

  it('comes back to the list, and reads nothing more', async () => {
    const { events } = drawn();
    openRun(PASSED_ID);
    await settle();
    await act(async () => {
      events.answer(eventsAnswer([passed(1, 'draft')], { done: true }));
    });
    const read = events.calls.length;

    fireEvent.click(screen.getByRole('button', { name: 'All runs' }));

    expect(screen.getAllByTestId('runs-row')).toHaveLength(2);
    expect(events.calls.length).toBe(read);
  });

  it('takes the run the page already follows from it, without reading again', async () => {
    const { events } = drawn({ live: liveRunOf() });

    openRun(LIVE_ID);
    await settle();

    expect(events.calls).toEqual([]);
    expect(screen.getByTestId('node-stage-draft').textContent).toContain(
      'Passed',
    );
    expect(screen.getByTestId('node-stage-review').textContent).toContain(
      'Running',
    );
    expect(screen.getByTestId('runs-duration').textContent).toBe(
      'Running for 1:05',
    );
  });

  it('says a run that could not be read is not shown', async () => {
    const { events } = drawn();

    openRun(PASSED_ID);
    await settle();
    while (events.waiting) {
      await act(async () => {
        events.drop();
      });
    }

    expect(screen.getByTestId('runs-follow-error').textContent).toContain(
      'The run could not be read again here.',
    );
  });

  it('picks a stage of the opened run in its drawing', async () => {
    const { events } = drawn();
    openRun(PASSED_ID);
    await settle();
    await act(async () => {
      events.answer(
        eventsAnswer(
          [
            passed(1, 'draft'),
            running(2, 'review'),
            consoleAt(3, 'review', 'Reading'),
          ],
          { done: true },
        ),
      );
    });

    fireEvent.click(screen.getByTestId('node-stage-draft'));

    expect(
      screen
        .getByRole('region', { name: 'draft' })
        .querySelector('.wf-stage-state-pill')?.textContent,
    ).toBe('Passed');
  });

  it('adds no live region of its own', async () => {
    const { events } = drawn();
    openRun(PASSED_ID);
    await settle();
    await act(async () => {
      events.answer(eventsAnswer([passed(1, 'draft')], { done: true }));
    });

    expect(
      document.querySelector(
        '[aria-live]:not([id^="react-flow__aria-live"]), [role="status"], [role="alert"]',
      ),
    ).toBeNull();
  });
});

describe('RunsView, the stage time of a run that is opened', () => {
  const TIME_FROM_WATCHING =
    'The server sent no start time for this stage, so the time above is counted from when this page began watching the run, not from when the stage began.';

  const timeTile = () =>
    [
      ...screen
        .getByTestId('run-stage-panel')
        .querySelectorAll('.wf-stage-tile'),
    ]
      .map((tile) => tile.textContent ?? '')
      .find((text) => text.startsWith('Time')) ?? '';

  const asking = (over: Partial<LiveRun> = {}): LiveRun => {
    const run = applyRunEvents(startFollowing(['draft', 'review']), [
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'passed' },
      {
        seq: 2,
        type: 'stage_state',
        stage: 'review',
        status: 'running',
        waiting: true,
        wait_ends_at: '2026-10-24T05:12:05Z',
      },
    ]);
    const withFields = {
      ...run,
      stages: run.stages.map((stage) =>
        stage.name === 'review'
          ? {
              ...stage,
              kind: 'human_review',
              answerOpen: true,
              instruction: 'Look at it.',
            }
          : stage,
      ),
    };
    return liveRunOf({
      run: withFields,
      progress: runProgress(withFields, { startedAt: 0 }, () => 65_000),
      ...over,
    });
  };
  // A read of the run that fails, and a wait that ends only when it is aborted, so the form's read does not spin.
  const GATE: GatePorts = {
    answer: vi.fn(() => Promise.resolve()),
    readRunState: vi.fn(() =>
      Promise.resolve({ ok: false, status: 500, message: 'Failed.' } as const),
    ),
    scheduler: {
      wait: (_ms, signal) =>
        new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve()),
        ),
    },
  };

  it('offers the form of a gate that waits in a run it follows', async () => {
    drawn({ live: asking(), gate: GATE });

    openRun(LIVE_ID);
    await settle();

    expect(screen.getByTestId('run-gate-form')).toBeTruthy();
  });

  it('says once that a run it follows here waits for a person', async () => {
    const onAnnounce = vi.fn();
    const { events } = drawn({ gate: GATE, onAnnounce });

    openRun(LIVE_ID);
    await settle();
    await act(async () => {
      events.answer({
        events: [
          {
            seq: 1,
            type: 'stage_state',
            stage: 'draft',
            status: 'waiting',
            wait_ends_at: '2026-10-24T05:12:05Z',
          },
        ],
        next: 1,
        finished: false,
      });
    });

    expect(onAnnounce).toHaveBeenCalledWith(
      'This run is waiting for a person: open the gate (draft)',
    );
    expect(onAnnounce).toHaveBeenCalledTimes(1);
  });

  it('offers no form for a gate when the follow of its run has failed', async () => {
    drawn({
      live: asking({ status: { kind: 'failed', message: 'It stopped.' } }),
      gate: GATE,
    });

    openRun(LIVE_ID);
    await settle();

    expect(screen.queryByTestId('run-gate-form')).toBeNull();
    expect(screen.queryByTestId('attention-notice')).toBeNull();
    expect(screen.getByTestId('run-gate-not-answerable').textContent).toContain(
      'not following this run',
    );
  });

  it('offers no form for a gate when the page has no answer call', async () => {
    drawn({ live: asking() });

    openRun(LIVE_ID);
    await settle();

    expect(screen.queryByTestId('run-gate-form')).toBeNull();
  });

  it('shows what the page watched of the live run it is given', async () => {
    drawn({
      live: liveRunOf({
        stageSpans: { review: { startedAt: 2_000 } },
        nowMs: 9_000,
      }),
    });

    openRun(LIVE_ID);
    await settle();

    expect(timeTile()).toBe('Time0:07');
  });

  it('says the time is counted from the join for a live run it joined', async () => {
    drawn({
      live: liveRunOf({
        joined: true,
        stageSpans: { review: { startedAt: 2_000, watched: true } },
        nowMs: 9_000,
      }),
    });

    openRun(LIVE_ID);
    await settle();

    expect(screen.getByText(TIME_FROM_WATCHING)).toBeTruthy();
  });

  it('times a past run from the at of its events', async () => {
    const { events } = drawn();

    openRun(PASSED_ID);
    await settle();
    await act(async () => {
      events.answer(
        eventsAnswer(
          [
            running(1, 'draft', '2026-10-24T04:12:05Z'),
            passed(2, 'draft', '2026-10-24T04:12:12Z'),
            finished(3, 'passed'),
          ],
          { done: true },
        ),
      );
    });
    await settle();

    expect(timeTile()).toBe('Time0:07');
  });

  it('times a stage of another run still going up to now', async () => {
    const { events } = drawn({ now: () => Date.parse('2026-10-24T04:30:20Z') });

    openRun(LIVE_ID);
    await settle();
    await act(async () => {
      events.answer(
        eventsAnswer([running(1, 'draft', '2026-10-24T04:30:11Z')]),
      );
    });
    await settle();

    expect(timeTile()).toBe('Time0:09');
  });

  it('says a time it watched counts from when it opened the run', async () => {
    const { events } = drawn();

    openRun(LIVE_ID);
    await settle();
    await act(async () => {
      events.answer(eventsAnswer([running(1, 'draft')]));
    });
    await settle();

    expect(screen.getByText(TIME_FROM_WATCHING)).toBeTruthy();
  });

  // Events with no at give a past run no time, and nothing to say about where
  // one came from.
  it('leaves a past run with no time when its events carry none', async () => {
    const { events } = drawn();

    openRun(PASSED_ID);
    await settle();
    await act(async () => {
      events.answer(
        eventsAnswer([passed(1, 'draft'), finished(2, 'passed')], {
          done: true,
        }),
      );
    });
    await settle();

    expect(timeTile()).toBe('TimeNot watched');
    expect(screen.queryByText(TIME_FROM_WATCHING)).toBeNull();
  });
});

describe('RunsView, where the keyboard lands', () => {
  // Open and All runs each take away the control that was pressed, so the
  // focus has to be put on what replaced it.
  it('focuses the opened run when a row is opened', async () => {
    drawn();

    openRun(PASSED_ID);
    await settle();

    expect(document.activeElement).toBe(
      screen.getByRole('region', { name: `Run ${PASSED_ID}` }),
    );
  });

  it('gives the focus back to the row that was opened on All runs', async () => {
    drawn();
    openRun(PASSED_ID);
    await settle();

    fireEvent.click(screen.getByRole('button', { name: 'All runs' }));
    await settle();

    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: `Open run ${PASSED_ID}` }),
    );
  });

  it('focuses the list when the row that was opened is no longer in it', async () => {
    const { listAgain } = drawn();
    openRun(PASSED_ID);
    await settle();
    listAgain(RUNS.filter((run) => run.run_id !== PASSED_ID));

    fireEvent.click(screen.getByRole('button', { name: 'All runs' }));
    await settle();

    expect(document.activeElement).toBe(
      screen.getByRole('region', { name: 'Past runs of this recipe' }),
    );
  });
});

describe('RunsView and the reads it makes', () => {
  it('reads no run until one is opened', async () => {
    const { events } = drawn();

    await settle();

    expect(events.calls).toEqual([]);
  });

  it('reads another run when the opened one changes', async () => {
    const { events } = drawn();
    openRun(PASSED_ID);
    await settle();
    await act(async () => {
      events.answer(eventsAnswer([passed(1, 'draft')], { done: true }));
    });

    fireEvent.click(screen.getByRole('button', { name: 'All runs' }));
    openRun(LIVE_ID);
    await settle();

    // An answer that says the run finished can still lack its last events,
    // so the follower of the first run may read once more. What matters here
    // is which runs were read, and that each started from its first event.
    expect([...new Set(events.calls.map((call) => call.runId))]).toEqual([
      PASSED_ID,
      LIVE_ID,
    ]);
    expect(events.calls.filter((call) => call.after === 0)).toEqual([
      { runId: PASSED_ID, after: 0 },
      { runId: LIVE_ID, after: 0 },
    ]);
  });
});

// The file as a later save left it: the stage the run ran is gone, the one
// that is left runs another agent, and a third stage has been added.
const SAVED_SINCE: WorkflowView = {
  ...HELLO_VIEW,
  stages: [
    { ...HELLO_VIEW.stages[1]!, agent: 'k-architect' },
    stageViewOf('release', 'k-developer'),
  ],
};

describe('RunsView, a run drawn against the file saved now', () => {
  it('says the file is not the run own, and names the stages it lost', async () => {
    const { events } = drawn({ workflow: SAVED_SINCE });

    openRun(PASSED_ID);
    await settle();
    await act(async () => {
      events.answer(
        eventsAnswer(
          [passed(1, 'draft'), passed(2, 'review'), finished(3, 'passed')],
          { done: true },
        ),
      );
    });

    const note = screen.getByTestId('run-file-note').textContent ?? '';
    expect(note).toContain('recipe as it is saved now');
    expect(note).toContain('The page could not get the file this run used');
    expect(note).toContain(
      'This run also reported stages the file no longer has: draft.',
    );
  });

  it('claims no state for a stage the run never named', async () => {
    const { events } = drawn({ workflow: SAVED_SINCE });

    openRun(PASSED_ID);
    await settle();
    await act(async () => {
      events.answer(
        eventsAnswer([passed(1, 'review'), finished(2, 'passed')], {
          done: true,
        }),
      );
    });

    fireEvent.click(screen.getByTestId('node-stage-release'));

    const panel = screen.getByRole('region', { name: 'release' });
    expect(panel.querySelector('.wf-stage-state-pill')).toBeNull();
    expect(within(panel).getByText(STATE_NOT_REPORTED)).toBeTruthy();
    // Nor does its card in the drawing carry the Not run of a stage that was
    // in the run and did not start.
    expect(screen.getByTestId('node-stage-release').textContent).not.toContain(
      'Not run',
    );
    expect(screen.getByTestId('node-stage-review').textContent).toContain(
      'Passed',
    );
  });

  it('keeps the file of the run the page started, and claims it', async () => {
    drawn({ live: liveRunOf(), workflow: SAVED_SINCE });

    openRun(LIVE_ID);
    await settle();

    expect(screen.queryByTestId('run-file-note')).toBeNull();
    // The floor is drawn from the file the live run started from, which still
    // has the stage a later save took out.
    expect(screen.getByTestId('node-stage-draft').textContent).toContain(
      'Passed',
    );
  });
});

// The run's own file is the one the stub serves; the file saved now has lost
// its draft stage.
const checksAs =
  (view: WorkflowView | null): ValidatePort =>
  () =>
    Promise.resolve(checkAnswerOf(view));
const copyOf =
  (changed: boolean): ReadRunWorkflow =>
  () =>
    Promise.resolve({ text: HELLO_TEXT, changed });

describe('RunsView, a past run drawn from the file it used', () => {
  const ranBoth = (events: HeldEvents) =>
    act(async () => {
      events.answer(
        eventsAnswer(
          [passed(1, 'draft'), passed(2, 'review'), finished(3, 'passed')],
          { done: true },
        ),
      );
    });

  it('reads the events only once the copy is in, and draws the copy', async () => {
    let land: (answer: RunWorkflowAnswer) => void = () => {};
    const { events } = drawn({
      workflow: SAVED_SINCE,
      readRunWorkflow: () =>
        new Promise((resolve) => {
          land = resolve;
        }),
      validate: checksAs(HELLO_VIEW),
    });

    openRun(PASSED_ID);
    await settle();
    expect(events.calls).toEqual([]);

    await act(async () => land({ text: HELLO_TEXT, changed: false }));
    await ranBoth(events);

    expect(events.calls).toHaveLength(1);
    expect(screen.queryByTestId('run-file-note')).toBeNull();
    expect(screen.getByTestId('node-stage-draft').textContent).toContain(
      'Passed',
    );
    expect(screen.queryByTestId('node-stage-release')).toBeNull();
  });

  it('says the saved file is not the one the run used when the server says so', async () => {
    const { events } = drawn({
      workflow: SAVED_SINCE,
      readRunWorkflow: copyOf(true),
      validate: checksAs(HELLO_VIEW),
    });

    openRun(PASSED_ID);
    await settle();
    await ranBoth(events);

    expect(screen.getByTestId('run-file-note').textContent).toBe(
      FILE_CHANGED_SINCE_RUN,
    );
  });

  it.each([
    [
      'the read fails',
      () => Promise.reject(new Error('Not kept.')),
      HELLO_VIEW,
    ],
    ['the server now rejects the copy', copyOf(true), null],
  ] as const)(
    'keeps the saved file and its note when %s',
    async (_what, read, view) => {
      const { events } = drawn({
        workflow: SAVED_SINCE,
        readRunWorkflow: read,
        validate: checksAs(view),
      });

      openRun(PASSED_ID);
      await settle();
      await ranBoth(events);

      const note = screen.getByTestId('run-file-note').textContent ?? '';
      expect(note).toContain(FILE_NOT_OF_RUN);
      expect(note).not.toContain(FILE_CHANGED_SINCE_RUN);
      expect(screen.getByTestId('node-stage-release')).toBeTruthy();
    },
  );

  it('reads no copy of the run the page follows', async () => {
    const readRunWorkflow = vi.fn(copyOf(false));
    drawn({
      live: liveRunOf(),
      readRunWorkflow,
      validate: checksAs(HELLO_VIEW),
    });

    openRun(LIVE_ID);
    await settle();

    expect(readRunWorkflow).not.toHaveBeenCalled();
  });

  it('still reads the harness of a live run drawn from the copy of the server', async () => {
    const { readRunHarness } = drawn({
      live: liveRunOf({ ofThisRun: true, startedHere: false }),
    });

    openRun(LIVE_ID);
    await settle();

    expect(readRunHarness).toHaveBeenCalledWith(LIVE_ID, expect.anything());
  });
});

describe('RunsView, the state of the run that is opened', () => {
  it('says what the events of the run say, not a list row left behind', async () => {
    // The list still has the run as running and could not be read again, as
    // a failed refresh leaves it.
    const { events } = drawn({
      runs: [RUNS[1]!],
      failure: 'The past runs could not be read.',
    });

    openRun(LIVE_ID);
    await settle();
    await act(async () => {
      events.answer(
        eventsAnswer([passed(1, 'draft'), finished(2, 'passed')], {
          done: true,
        }),
      );
    });

    expect(screen.getByTestId('runs-opened-state').textContent).toBe('Passed');
    expect(screen.getByTestId('runs-duration').textContent).toContain('Took');
  });

  it('says the list could not be read while a run is open', async () => {
    drawn({ failure: 'The past runs could not be read.' });

    openRun(PASSED_ID);
    await settle();

    expect(screen.getByTestId('runs-error').textContent).toContain(
      'The past runs could not be read.',
    );
  });

  it('says a run whose events stopped without an outcome has ended', async () => {
    const { events } = drawn({ runs: [RUNS[1]!] });

    openRun(LIVE_ID);
    await settle();
    // No `run_finished` comes: the server has no more events for this run,
    // which is all the page can say about how it ended.
    while (events.waiting) {
      await act(async () => {
        events.answer(eventsAnswer([passed(1, 'draft')], { done: true }));
      });
    }

    expect(screen.getByTestId('runs-opened-state').textContent).toBe('Ended');
  });

  it('falls back to the row of the list before any event is read', async () => {
    drawn();

    openRun(PASSED_ID);
    await settle();

    expect(screen.getByTestId('runs-opened-state').textContent).toBe('Passed');
  });
});

describe('RunsView, a run the list already has as over', () => {
  it('times nothing until the events of the run come', async () => {
    const { events, waits } = drawn();

    openRun(PASSED_ID);
    await settle();

    // The follower holds a run of pending stages until its first answer.
    // Timing that would say a run the list calls passed is still going.
    expect(screen.queryByTestId('runs-duration')).toBeNull();
    expect(screen.queryByTestId('run-progress')).toBeNull();
    expect(waits.pendingTicks).toBe(0);
    expect(screen.getByTestId('runs-opened-state').textContent).toBe('Passed');

    await act(async () => {
      events.answer(
        eventsAnswer([passed(1, 'draft'), finished(2, 'passed')], {
          done: true,
        }),
      );
    });

    expect(screen.getByTestId('runs-duration').textContent).toContain('Took');
    expect(screen.getByTestId('run-progress').textContent).toContain(
      'Run passed.',
    );
  });

  it('times nothing, and runs no clock, when the run cannot be read', async () => {
    const { events, waits } = drawn();

    openRun(PASSED_ID);
    await settle();
    while (events.waiting) {
      await act(async () => {
        events.drop();
      });
    }

    expect(screen.getByTestId('runs-follow-error')).toBeTruthy();
    expect(screen.queryByTestId('runs-duration')).toBeNull();
    expect(waits.pendingTicks).toBe(0);
  });

  it('times a run the list has as running from its start', async () => {
    const { events } = drawn();

    openRun(LIVE_ID);
    await settle();
    await act(async () => {
      events.answer(eventsAnswer([running(1, 'draft')]));
    });

    expect(screen.getByTestId('runs-duration').textContent).toContain(
      'Running for',
    );
  });
});

describe('RunsView, the harness of the run that is opened', () => {
  async function openPastRun(over: Parameters<typeof drawn>[0] = {}) {
    const drawing = drawn(over);
    openRun(PASSED_ID);
    await settle();
    await act(async () => {
      drawing.events.answer(
        eventsAnswer([passed(1, 'draft'), finished(2, 'passed')], {
          done: true,
        }),
      );
    });
    fireEvent.click(screen.getByTestId('node-stage-draft'));
    return drawing;
  }

  it('shows the harness that run used, not the one of this session', async () => {
    const { readRunHarness } = await openPastRun();

    const agent = screen.getByRole('tabpanel', { name: 'Agent' });
    expect(agent.textContent).toContain(RUN_HARNESS);
    expect(agent.textContent).not.toContain(SESSION_HARNESS);
    expect(readRunHarness).toHaveBeenCalledWith(PASSED_ID, expect.anything());
  });

  it('shows the harness a past run used while the page follows its own run', async () => {
    const { readRunHarness } = await openPastRun({ live: liveRunOf() });

    const agent = screen.getByRole('tabpanel', { name: 'Agent' });
    expect(agent.textContent).toContain(RUN_HARNESS);
    expect(agent.textContent).not.toContain(SESSION_HARNESS);
    expect(readRunHarness).toHaveBeenCalledWith(PASSED_ID, expect.anything());
  });

  it('says the harness is the current setting when the run read failed', async () => {
    await openPastRun({
      readRunHarness: vi.fn(() => Promise.reject(new Error('No run.'))),
    });

    const agent = screen.getByRole('tabpanel', { name: 'Agent' });
    expect(agent.textContent).toContain(SESSION_HARNESS);
    expect(agent.textContent).toContain(
      'The harness this run used could not be read',
    );
  });

  it('reads no harness for a run the page started and still follows', async () => {
    const { readRunHarness } = drawn({ live: liveRunOf() });

    openRun(LIVE_ID);
    await settle();
    fireEvent.click(screen.getByTestId('node-stage-draft'));

    expect(readRunHarness).not.toHaveBeenCalled();
    const agent = screen.getByRole('tabpanel', { name: 'Agent' });
    expect(agent.textContent).toContain(SESSION_HARNESS);
    expect(agent.textContent).not.toContain(
      'The harness this run used could not be read',
    );
  });

  // A run the page follows but did not start: one it joined after a 409, or
  // took up again after a reload. It runs on whatever harness started it, so
  // the session's is no more the run's here than it is for a past run.
  it('reads the harness of a live run the page did not start', async () => {
    const { readRunHarness } = drawn({
      live: liveRunOf({ ofThisRun: false, startedHere: false }),
    });

    openRun(LIVE_ID);
    await settle();
    fireEvent.click(screen.getByTestId('node-stage-draft'));

    expect(readRunHarness).toHaveBeenCalledWith(LIVE_ID, expect.anything());
    const agent = screen.getByRole('tabpanel', { name: 'Agent' });
    expect(agent.textContent).toContain(RUN_HARNESS);
    expect(agent.textContent).not.toContain(SESSION_HARNESS);
  });

  it('takes the harness from the row of the list, and reads none', async () => {
    const { readRunHarness } = await openPastRun({ runs: RUNS_WITH_END });

    const agent = screen.getByRole('tabpanel', { name: 'Agent' });
    expect(agent.textContent).toContain(ROW_HARNESS);
    expect(agent.textContent).not.toContain(
      'The harness this run used could not be read',
    );
    expect(readRunHarness).not.toHaveBeenCalled();
  });

  it('takes the row harness of a live run the page did not start', async () => {
    const { readRunHarness } = drawn({
      runs: RUNS_WITH_END,
      live: liveRunOf({ ofThisRun: false, startedHere: false }),
    });

    openRun(LIVE_ID);
    await settle();
    fireEvent.click(screen.getByTestId('node-stage-draft'));

    expect(readRunHarness).not.toHaveBeenCalled();
    const agent = screen.getByRole('tabpanel', { name: 'Agent' });
    expect(agent.textContent).toContain(ROW_HARNESS);
  });

  it('keeps the session harness for a run the page started, whatever its row says', async () => {
    const { readRunHarness } = drawn({
      runs: RUNS_WITH_END,
      live: liveRunOf(),
    });

    openRun(LIVE_ID);
    await settle();
    fireEvent.click(screen.getByTestId('node-stage-draft'));

    expect(readRunHarness).not.toHaveBeenCalled();
    const agent = screen.getByRole('tabpanel', { name: 'Agent' });
    expect(agent.textContent).toContain(SESSION_HARNESS);
    expect(agent.textContent).not.toContain(ROW_HARNESS);
  });

  it('says the harness of such a run is the current setting until it is read', async () => {
    drawn({
      live: liveRunOf({ ofThisRun: false, startedHere: false }),
      readRunHarness: vi.fn(() => Promise.reject(new Error('No run.'))),
    });

    openRun(LIVE_ID);
    await settle();
    fireEvent.click(screen.getByTestId('node-stage-draft'));

    const agent = screen.getByRole('tabpanel', { name: 'Agent' });
    expect(agent.textContent).toContain(SESSION_HARNESS);
    expect(agent.textContent).toContain(
      'The harness this run used could not be read',
    );
  });
});

describe('RunsView, the clock of an opened run', () => {
  it('ticks the duration of a run still going while no event arrives', async () => {
    let clock = NOW;
    const { events, waits } = drawn({ now: () => clock });

    openRun(PASSED_ID);
    await settle();
    await act(async () => {
      events.answer(eventsAnswer([running(1, 'draft')]));
    });
    expect(screen.getByTestId('runs-duration').textContent).toBe(
      'Running for 0:06',
    );

    clock = NOW + 4_000;
    await act(async () => {
      waits.passSecond();
    });

    expect(screen.getByTestId('runs-duration').textContent).toBe(
      'Running for 0:10',
    );
  });

  it('stops the clock once the run has ended', async () => {
    const { events, waits } = drawn();

    openRun(PASSED_ID);
    await settle();
    await act(async () => {
      events.answer(eventsAnswer([running(1, 'draft')]));
    });
    expect(waits.pendingTicks).toBe(1);

    await act(async () => {
      events.answer(
        eventsAnswer([passed(2, 'draft'), finished(3, 'passed')], {
          done: true,
        }),
      );
    });

    expect(waits.pendingTicks).toBe(0);
  });
});

describe('RunsView and the list it was given', () => {
  it('reads the runs again when the place is opened', () => {
    const { refreshRuns } = drawn();

    expect(refreshRuns).toHaveBeenCalledTimes(1);
  });

  it('reads them again when an opened run ends that the list has running', async () => {
    const { events, refreshRuns } = drawn();

    openRun(LIVE_ID);
    await settle();
    expect(refreshRuns).toHaveBeenCalledTimes(1);

    await act(async () => {
      events.answer(
        eventsAnswer([passed(1, 'draft'), finished(2, 'passed')], {
          done: true,
        }),
      );
    });

    expect(refreshRuns).toHaveBeenCalledTimes(2);
  });

  it('reads the checks in the Details again when the opened run ends', async () => {
    const readChecks = vi.fn(() => Promise.resolve({}));
    const { events } = drawn({ readChecks });

    openRun(LIVE_ID);
    await settle();
    const details = screen.getByTestId('run-details');
    fireEvent.click(within(details).getByRole('button', { name: 'Details' }));
    await settle();
    expect(readChecks).toHaveBeenCalledTimes(1);

    await act(async () => {
      events.answer(
        eventsAnswer([passed(1, 'draft'), finished(2, 'passed')], {
          done: true,
        }),
      );
    });
    await settle();

    expect(readChecks).toHaveBeenCalledTimes(2);
  });

  it('reads them no more for a run the list already has finished', async () => {
    const { events, refreshRuns } = drawn();

    openRun(PASSED_ID);
    await settle();
    await act(async () => {
      events.answer(
        eventsAnswer([passed(1, 'draft'), finished(2, 'passed')], {
          done: true,
        }),
      );
    });

    expect(refreshRuns).toHaveBeenCalledTimes(1);
  });
});

describe('RunsView with no session', () => {
  it('reads nothing and still lists the runs it was given', async () => {
    render(
      <RunsView
        runs={RUNS}
        refreshRuns={vi.fn()}
        workflow={HELLO_VIEW}
        harness={SESSION_HARNESS}
        text={HELLO_TEXT}
        readEvents={undefined}
        readRunHarness={undefined}
        scheduler={new EventWaits()}
        now={() => NOW}
        live={NO_LIVE_RUN}
        reasonSentence={vi.fn()}
      />,
    );

    expect(screen.getAllByTestId('runs-row')).toHaveLength(2);

    openRun(PASSED_ID);
    await settle();

    expect(screen.getByTestId('node-stage-draft')).toBeTruthy();
  });
});

describe('RunsView, the page follower of the live run', () => {
  const FAILED: FollowStatus = {
    kind: 'failed',
    message: 'The server stopped answering.',
  };
  const SESSION_LOST: FollowStatus = {
    kind: 'session_lost',
    message: 'The session is no longer known.',
  };

  it('says the opened live run is no longer followed, and offers Follow again', async () => {
    const followAgain = vi.fn();
    drawn({
      live: liveRunOf({
        status: FAILED,
        canFollowAgain: true,
        followAgain,
      }),
    });

    openRun(LIVE_ID);
    await settle();

    const alert = screen.getByTestId('runs-follow-error');
    expect(alert.textContent).toContain('The run is no longer followed.');
    expect(alert.textContent).toContain('The server stopped answering.');
    fireEvent.click(
      within(alert).getByRole('button', { name: 'Follow again' }),
    );
    expect(followAgain).toHaveBeenCalledTimes(1);
  });

  it('leaves Follow again off while the page cannot take it up again', async () => {
    const followAgain = vi.fn();
    drawn({
      live: liveRunOf({ status: FAILED, canFollowAgain: false, followAgain }),
    });

    openRun(LIVE_ID);
    await settle();

    const button = within(screen.getByTestId('runs-follow-error')).getByRole(
      'button',
      { name: 'Follow again' },
    );
    fireEvent.click(button);

    expect(followAgain).not.toHaveBeenCalled();
  });

  it('says the server no longer knows the session', async () => {
    drawn({ live: liveRunOf({ status: SESSION_LOST }) });

    openRun(LIVE_ID);
    await settle();

    expect(screen.getByTestId('runs-session-error').textContent).toContain(
      'The server no longer knows this session.',
    );
    expect(screen.queryByTestId('runs-follow-error')).toBeNull();
  });

  it('says nothing while the page is still following the run', async () => {
    drawn({ live: liveRunOf() });

    openRun(LIVE_ID);
    await settle();

    expect(screen.queryByTestId('runs-follow-error')).toBeNull();
    expect(screen.queryByTestId('runs-session-error')).toBeNull();
  });

  it('keeps its own follower reason for a run the page does not follow', async () => {
    const { events } = drawn({ live: liveRunOf({ status: FAILED }) });

    openRun(PASSED_ID);
    await settle();
    while (events.waiting) {
      await act(async () => {
        events.drop();
      });
    }

    expect(screen.getByTestId('runs-follow-error').textContent).toContain(
      'The run could not be read again here.',
    );
  });
});
