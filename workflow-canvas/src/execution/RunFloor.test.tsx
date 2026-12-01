// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HELLO_TEXT, HELLO_VIEW } from '../test-support/fixtures';
import { RunFloor } from './RunFloor';
import {
  applyRunEvents,
  startFollowing,
  type FollowedRun,
  type RunEvent,
} from './core/run-follow';
import { CARD_CONSOLE_LINES } from './core/run-drawing';
import type { CheckRow } from './core/run-checks';
import type { RunSummaryRow } from './core/run-history';
import { runProgress } from './core/run-progress';

const reasonSentence = (code: string) =>
  code === 'TIMEOUT' ? 'The stage ran out of time.' : undefined;

const line = (
  seq: number,
  stage: string,
  n: number,
  text: string,
): RunEvent => ({
  seq,
  type: 'console',
  stage,
  n,
  text,
});

function runWith(events: RunEvent[]): FollowedRun {
  return applyRunEvents(startFollowing(['draft', 'review']), events);
}

const RUNNING = runWith([
  { seq: 1, type: 'stage_state', stage: 'draft', status: 'running' },
  line(2, 'draft', 1, 'Reading the goal'),
  { seq: 3, type: 'stage_state', stage: 'draft', status: 'passed' },
  { seq: 4, type: 'stage_state', stage: 'review', status: 'running' },
  line(5, 'review', 1, 'Reading PLAN.md'),
]);

const HISTORY: RunSummaryRow[] = [
  {
    run_id: '20261024-0412-a7b3c',
    started_at: '2026-10-24T04:12:05Z',
    status: 'running',
    goal: 'Plan the export',
    goal_truncated: false,
  },
];

const RUN_ID = '20261024-0412-a7b3c';

function floor(
  run: FollowedRun | undefined,
  {
    runId = RUN_ID,
    ended = false,
    checks = [],
    workflowOfThisRun = true,
    harness = 'kiro-cli',
    harnessOfThisRun = true,
  }: {
    runId?: string;
    ended?: boolean;
    checks?: readonly CheckRow[];
    workflowOfThisRun?: boolean;
    harness?: string;
    harnessOfThisRun?: boolean;
  } = {},
) {
  return (
    <RunFloor
      workflow={HELLO_VIEW}
      harness={harness}
      harnessOfThisRun={harnessOfThisRun}
      text={HELLO_TEXT}
      workflowOfThisRun={workflowOfThisRun}
      run={run}
      runId={run ? runId : undefined}
      progress={
        run
          ? runProgress(run, { startedAt: 0 }, () => 65_000, { ended })
          : undefined
      }
      history={HISTORY}
      ended={ended}
      checks={checks}
      reasonSentence={reasonSentence}
    />
  );
}

function renderFloor(run: FollowedRun | undefined, ended = false) {
  return render(floor(run, { ended }));
}

const card = (name: string) => screen.getByTestId(`node-stage-${name}`);
const cardText = (name: string) => card(name).textContent ?? '';
const pickedCard = (name: string) =>
  screen.getByRole('group', {
    name: new RegExp(`^Stage ${name}, .*, selected$`),
  });
const detail = (name: string) => screen.getByRole('region', { name });
const consoleBox = (name: string) =>
  screen.getByRole('region', { name: `Console lines of ${name}` });
const stageTab = (name: string) => screen.getByRole('tab', { name });

describe('RunFloor when the run is over with no last event', () => {
  it('says the run ended instead of naming a stage at work', () => {
    renderFloor(RUNNING, true);

    expect(screen.getByTestId('run-progress').textContent).toContain(
      'The run ended. 1 of 2 stages passed.',
    );
  });

  it('shows the stage that was running as not finished', () => {
    renderFloor(RUNNING, true);

    expect(cardText('draft')).toContain('Passed');
    expect(cardText('review')).toContain('Not finished');
  });

  it('says that no more console lines can come', () => {
    renderFloor(runWith([]), true);

    expect(
      within(
        screen.getByRole('region', { name: 'Console of draft' }),
      ).getByText('No live output is available.'),
    ).toBeTruthy();
  });
});

describe('RunFloor', () => {
  it('draws each stage with its state and its last console lines', () => {
    renderFloor(RUNNING);

    expect(screen.getByTestId('run-progress').textContent).toContain(
      'Running review. 1 of 2 stages passed.',
    );
    expect(cardText('draft')).toContain('Passed');
    expect(
      within(screen.getByTestId('run-lines-draft')).getByText(
        'Reading the goal',
      ),
    ).toBeTruthy();
    expect(cardText('review')).toContain('Running');
    expect(
      within(screen.getByTestId('run-lines-review')).getByText(
        'Reading PLAN.md',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Past runs' })).toBeTruthy();
  });

  it('keeps the newest console line on the card when earlier ones are cut', () => {
    const many = runWith([
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'running' },
      ...Array.from({ length: CARD_CONSOLE_LINES + 2 }, (_, index) =>
        line(index + 2, 'draft', index + 1, `step ${index + 1}`),
      ),
    ]);
    render(floor(many));
    const box = screen.getByTestId('run-lines-draft');

    // The box holds the last lines and nothing else: the note that earlier
    // ones are gone must not take a row from them.
    expect(box.children).toHaveLength(CARD_CONSOLE_LINES);
    expect(box.lastElementChild?.textContent).toBe(
      `step ${CARD_CONSOLE_LINES + 2}`,
    );
    expect(box.textContent).not.toContain('earlier lines');
    expect(cardText('draft')).toContain('earlier lines not shown');
  });

  it('says nothing about earlier lines when every one is on the card', () => {
    renderFloor(RUNNING);

    expect(cardText('draft')).not.toContain('earlier lines');
  });

  it('draws the intent and the run-order edges, with no editing control on them', () => {
    renderFloor(RUNNING);

    expect(screen.getByTestId('node-intent').textContent).toContain('params 1');
    expect(
      screen.queryByRole('button', { name: /edit declared parameters/ }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: /edit acceptance checks/ }),
    ).toBeNull();
  });

  it('opens the detail and the console of the stage at work', () => {
    renderFloor(RUNNING);

    expect(pickedCard('review')).toBeTruthy();
    expect(
      within(consoleBox('review')).getByText('Reading PLAN.md'),
    ).toBeTruthy();
  });

  it('shows the detail of a stage that is picked in the drawing', () => {
    renderFloor(RUNNING);
    fireEvent.click(card('draft'));

    expect(pickedCard('draft')).toBeTruthy();
    expect(detail('draft')).toBeTruthy();
    expect(
      within(consoleBox('draft')).getByText('Reading the goal'),
    ).toBeTruthy();
  });

  it('starts the console afresh for each stage it switches to', () => {
    renderFloor(RUNNING);
    const before = consoleBox('review');
    fireEvent.click(card('draft'));
    const draftBox = consoleBox('draft');
    fireEvent.click(card('review'));

    expect(draftBox).not.toBe(before);
    expect(consoleBox('review')).not.toBe(before);
    expect(
      within(consoleBox('review')).queryByText('Reading the goal'),
    ).toBeNull();
  });

  it('shows the checks the picked stage waits for', () => {
    render(
      floor(RUNNING, {
        checks: [
          {
            id: 'readme-exists',
            state: 'verified',
            verified: true,
            stages: ['review'],
          },
        ],
      }),
    );

    expect(
      within(detail('review')).getByTestId('stage-check-readme-exists')
        .textContent,
    ).toBe('readme-exists: Verified');
  });

  it('keeps the pick as the run goes on', () => {
    const { rerender } = renderFloor(RUNNING);
    fireEvent.click(card('draft'));
    const later = applyRunEvents(RUNNING, [line(6, 'review', 2, 'More')]);
    rerender(floor(later));

    expect(pickedCard('draft')).toBeTruthy();
  });

  it('keeps the chosen tab as the run moves on to the next stage', () => {
    const atDraft = runWith([
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'running' },
      line(2, 'draft', 1, 'Reading the goal'),
    ]);
    const { rerender } = renderFloor(atDraft);
    fireEvent.click(stageTab('Console'));

    rerender(floor(RUNNING));

    expect(pickedCard('review')).toBeTruthy();
    expect(stageTab('Console').getAttribute('aria-selected')).toBe('true');
    expect(stageTab('Agent').getAttribute('aria-selected')).toBe('false');
  });

  it('drops the pick when the floor moves to another run', () => {
    const { rerender } = renderFloor(RUNNING);
    fireEvent.click(card('draft'));
    expect(pickedCard('draft')).toBeTruthy();

    const second = runWith([
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'passed' },
      { seq: 2, type: 'stage_state', stage: 'review', status: 'running' },
    ]);
    rerender(floor(second, { runId: '20261024-0501-b8c4d' }));

    expect(pickedCard('review')).toBeTruthy();
  });

  it('draws the workflow before a run, with no state on its cards', () => {
    renderFloor(undefined);

    expect(screen.getByText('No run yet.')).toBeTruthy();
    expect(screen.queryByTestId('run-progress')).toBeNull();
    expect(card('draft')).toBeTruthy();
    // The card keeps the room a run needs, and says it has none yet.
    expect(cardText('draft')).toContain('No run yet');
    expect(screen.getByTestId('run-lines-draft').textContent).toBe(
      'Nothing has run yet',
    );
    expect(screen.getByRole('heading', { name: 'Past runs' })).toBeTruthy();
  });

  it('keeps a stage card the same size before a run and during one', () => {
    const { rerender } = renderFloor(undefined);
    const before = card('draft').querySelector('svg')?.getAttribute('height');

    rerender(floor(RUNNING));

    expect(card('draft').querySelector('svg')?.getAttribute('height')).toBe(
      before,
    );
  });

  it('says a run with no stages has none', () => {
    render(floor(startFollowing([])));

    expect(screen.getByText('This run has no stages.')).toBeTruthy();
  });

  it('shows a finished run with its blocked stage, its reason and the stages it did not run', () => {
    const halted = runWith([
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'running' },
      {
        seq: 2,
        type: 'stage_state',
        stage: 'draft',
        status: 'blocked',
        reason: 'TIMEOUT',
      },
      {
        seq: 3,
        type: 'run_finished',
        at: '2026-10-24T04:13:05Z',
        status: 'halted',
        exit_code: 1,
      },
    ]);
    render(floor(halted));

    expect(pickedCard('draft')).toBeTruthy();
    expect(cardText('draft')).toContain('Blocked');
    expect(cardText('review')).toContain('Not run');
    expect(
      within(detail('draft')).getByText('The stage ran out of time.'),
    ).toBeTruthy();
    expect(screen.getByTestId('run-progress').textContent).toContain(
      'Run halted at draft.',
    );
  });

  it('puts the file, what it holds and Fit above the drawing, with nothing to edit', () => {
    renderFloor(RUNNING);
    const bar = screen.getByTestId('floor-bar');

    expect(bar.textContent).toContain('hello');
    expect(screen.getByTestId('floor-summary').textContent).toBe(
      'recipe · 2 stages · 0 output links',
    );
    expect(within(bar).getByRole('button', { name: 'Fit' })).toBeTruthy();
    expect(within(bar).queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(within(bar).queryByRole('button', { name: 'Redo' })).toBeNull();
    // The check reads the text being edited in Design, which no run view
    // holds, so the pill is not drawn here.
    expect(screen.queryByTestId('yaml-check-status')).toBeNull();
  });

  // The drawing brings React Flow's own live region for the keys of the
  // graph. The floor adds none of its own: the run status is announced once,
  // elsewhere on the page.
  it('adds no live region of its own', () => {
    const { container } = renderFloor(RUNNING);

    expect(
      container.querySelector(
        '[aria-live]:not([id^="react-flow__aria-live"]), [role="status"], [role="alert"]',
      ),
    ).toBeNull();
  });
});

// A run the page did not start: it ran a stage the file no longer has, and
// never named one of the stages the file now carries.
const ELSEWHERE = applyRunEvents(startFollowing(['draft', 'review']), [
  { seq: 1, type: 'stage_state', stage: 'draft', status: 'passed' },
  { seq: 2, type: 'stage_state', stage: 'plan', status: 'passed' },
  {
    seq: 3,
    type: 'run_finished',
    at: '2026-10-24T04:12:23Z',
    status: 'passed',
    exit_code: 0,
  },
]);

describe('RunFloor drawing a run it is not the file of', () => {
  const drawElsewhere = (over = {}) =>
    render(
      floor(ELSEWHERE, {
        workflowOfThisRun: false,
        harness: 'claude-code',
        ...over,
      }),
    );

  it('says above the drawing that the stages are the file saved now', () => {
    drawElsewhere();

    const note = screen.getByTestId('run-file-note').textContent ?? '';
    expect(note).toContain('the workflow as it is saved now');
    expect(note).toContain('The API does not keep the file a run used');
  });

  it('names the stage the run reported that the file no longer has', () => {
    drawElsewhere();

    expect(screen.getByTestId('run-file-note').textContent).toContain(
      'stages the file no longer has: plan',
    );
  });

  it('counts no stages of the file, and fills no share of it', () => {
    drawElsewhere();
    const strip = screen.getByTestId('run-progress');

    // The file has two stages and the run named one of them: counting the
    // other into a total would be a claim about a run whose file is unknown.
    expect(strip.textContent).toContain('Run passed.');
    expect(strip.textContent).not.toContain('of 2');
    expect(strip.textContent).not.toContain('1 of 2 passed');
    expect(screen.queryByTestId('run-count-passed')).toBeNull();
    expect(screen.queryByTestId('run-progress-passed')).toBeNull();
    expect(screen.queryByTestId('run-progress-blocked')).toBeNull();
    // What the events do report stays: the outcome and the elapsed time.
    expect(strip.textContent).toContain('Elapsed');
  });

  it('keeps the state of a stage the run did report', () => {
    drawElsewhere();

    expect(cardText('draft')).toContain('Passed');
    expect(within(detail('draft')).getByText('State:').textContent).toBe(
      'State: Passed',
    );
  });

  it('reports no state of its own for a stage the run never named', () => {
    drawElsewhere();

    fireEvent.click(card('review'));

    const drawn = cardText('review');
    // Neither the state of a stage that was in the run and did not start, nor
    // the words of a page with no run: this run has been and gone.
    for (const claim of ['Not run', 'No run yet', 'Nothing has run yet']) {
      expect(drawn).not.toContain(claim);
    }
    expect(drawn).toContain('Not reported');
    expect(drawn).toContain('No output reported');
    const shown = detail('review');
    expect(within(shown).queryByText(/^State:/)).toBeNull();
    expect(
      within(shown).getByText(/This run reported nothing for this stage/),
    ).toBeTruthy();
  });

  it('keeps the bar of such a stage empty, claiming no share of it', () => {
    const { container } = drawElsewhere();

    const block = within(card('review')).getByTestId(
      'run-lines-review',
    ).parentElement;
    expect(block?.getAttribute('data-state')).toBe('unknown');
    expect(
      container
        .querySelector('.wf-run-block[data-state="unknown"] .wf-run-bar-fill')
        ?.getAttribute('style'),
    ).toBeNull();
  });

  it('says nothing of the sort for a run drawn from its own file', () => {
    render(floor(ELSEWHERE));

    expect(screen.queryByTestId('run-file-note')).toBeNull();
    expect(within(detail('draft')).getByText('State:').textContent).toBe(
      'State: Passed',
    );
  });

  it('shows the harness it is given, and says when it is not the run own', () => {
    drawElsewhere({ harnessOfThisRun: false });
    const agent = screen.getByRole('tabpanel', { name: 'Agent' });

    expect(within(agent).getByText('claude-code')).toBeTruthy();
    expect(
      within(agent).getByText(/The harness this run used could not be read/),
    ).toBeTruthy();
  });

  it('says nothing about the harness when it is the run own', () => {
    drawElsewhere();
    const agent = screen.getByRole('tabpanel', { name: 'Agent' });

    expect(within(agent).getByText('claude-code')).toBeTruthy();
    expect(
      within(agent).queryByText(/The harness this run used could not be read/),
    ).toBeNull();
  });
});
