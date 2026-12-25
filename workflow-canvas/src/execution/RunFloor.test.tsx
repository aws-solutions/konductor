// SPDX-License-Identifier: Apache-2.0
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/api';
import type { WorkflowView } from '../api/types';
import { HELLO_TEXT, HELLO_VIEW } from '../test-support/fixtures';
import { BLANK_OUTCOME } from '../designer/core/outcome-text';
import { NO_OUTCOME } from '../graph';
import { RunFloor } from './RunFloor';
import {
  applyRunEvents,
  startFollowing,
  type FollowedRun,
  type RunEvent,
} from './core/run-follow';
import { CARD_CONSOLE_LINES } from './core/run-drawing';
import { attentionFor, type Attention } from './core/attention';
import type { GatePorts } from './use-gate-answer';
import type { CheckRow } from './core/run-checks';
import { runProgress } from './core/run-progress';
import { watchStages } from './core/stage-clock';

const SENTENCES: Record<string, string> = {
  TIMEOUT: 'The stage ran out of time.',
  OUTPUT_MISSING: 'A file is missing.',
};
const reasonSentence = (code: string) => SENTENCES[code];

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
    runJoined = false,
    attention,
    onAttention,
    checksFailure,
    workflow = HELLO_VIEW,
    gate,
  }: {
    runId?: string;
    ended?: boolean;
    checks?: readonly CheckRow[];
    workflowOfThisRun?: boolean;
    harness?: string;
    harnessOfThisRun?: boolean;
    runJoined?: boolean;
    attention?: Attention;
    onAttention?: () => void;
    checksFailure?: string;
    workflow?: WorkflowView;
    gate?: GatePorts;
  } = {},
) {
  return (
    <RunFloor
      workflow={workflow}
      harness={harness}
      harnessOfThisRun={harnessOfThisRun}
      runJoined={runJoined}
      {...(attention ? { attention } : {})}
      {...(onAttention ? { onAttention } : {})}
      gate={gate}
      text={HELLO_TEXT}
      workflowOfThisRun={workflowOfThisRun}
      run={run}
      runId={run ? runId : undefined}
      progress={
        run
          ? runProgress(run, { startedAt: 0 }, () => 65_000, { ended })
          : undefined
      }
      ended={ended}
      checks={checks}
      {...(checksFailure === undefined ? {} : { checksFailure })}
      // The page times each stage it watches, since the contract gives a
      // stage none; the floor is handed what the page saw.
      spans={run ? watchStages({}, run, 5_000) : {}}
      nowMs={12_000}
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
const outputBox = (name: string) =>
  screen.getByRole('region', { name: `Harness output of ${name}` });
const statePill = (name: string) =>
  detail(name).querySelector('.wf-stage-state-pill');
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
      within(screen.getByTestId('run-harness-output')).getByText(
        'No live output is available.',
      ),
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

  it('says a blank recipe has no outcome yet on its card', () => {
    render(
      floor(RUNNING, {
        workflow: { ...HELLO_VIEW, intent: { outcome: BLANK_OUTCOME } },
      }),
    );

    const intent = screen.getByTestId('node-intent').textContent;
    expect(intent).toContain(NO_OUTCOME);
    expect(intent).not.toContain(BLANK_OUTCOME);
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

  it('opens the Agent view of the stage at work, with its streamed output', () => {
    renderFloor(RUNNING);

    expect(pickedCard('review')).toBeTruthy();
    expect(
      within(outputBox('review')).getByText('Reading PLAN.md'),
    ).toBeTruthy();
  });

  it('says what the stage is doing now and how long it has been at work', () => {
    renderFloor(RUNNING);
    const agent = screen.getByRole('tabpanel', { name: 'Agent' });

    // The latest line of the stage is the whole of what the run reports it
    // is doing, and the time is the page's own watch of it: 5s to 12s.
    const tiles = [...agent.querySelectorAll('.wf-stage-tile')].map(
      (tile) => tile.textContent,
    );
    expect(tiles).toEqual([
      'Doing nowReading PLAN.md',
      'Time0:07',
      'Harnesskiro-cli',
    ]);
  });

  it('has no console dock along the foot: the panel holds the one source', () => {
    renderFloor(RUNNING);

    expect(screen.queryByTestId('run-console-dock')).toBeNull();
    expect(screen.getAllByTestId('run-harness-output')).toHaveLength(1);
  });

  it('shows the Agent view of a stage that is picked in the drawing', () => {
    renderFloor(RUNNING);
    fireEvent.click(card('draft'));

    expect(pickedCard('draft')).toBeTruthy();
    expect(detail('draft')).toBeTruthy();
    expect(
      within(outputBox('draft')).getByText('Reading the goal'),
    ).toBeTruthy();
  });

  it('shows only the lines of the stage it switches to, in the same box', () => {
    renderFloor(RUNNING);
    const before = outputBox('review');
    fireEvent.click(card('draft'));
    fireEvent.click(card('review'));

    expect(outputBox('review')).toBe(before);
    expect(
      within(outputBox('review')).queryByText('Reading the goal'),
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
    fireEvent.click(stageTab('YAML'));

    rerender(floor(RUNNING));

    expect(pickedCard('review')).toBeTruthy();
    expect(stageTab('YAML').getAttribute('aria-selected')).toBe('true');
    expect(stageTab('Agent').getAttribute('aria-selected')).toBe('false');
  });

  it('offers the Agent, Stages, Output and YAML tabs, and no console tab', () => {
    renderFloor(RUNNING);

    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'Agent',
      'Stages',
      'Output',
      'YAML',
    ]);
  });

  it('keeps the keyboard on a Stages row that picks its stage', () => {
    renderFloor(RUNNING);
    fireEvent.click(stageTab('Stages'));
    const row = screen.getByTestId('stages-row-draft');
    row.focus();
    expect(document.activeElement).toBe(row);

    fireEvent.click(row);

    // The panel is not keyed on the stage, so picking from a row does not
    // destroy the button that was pressed: the keyboard stays on it, and it
    // is now the current row.
    expect(screen.getByTestId('stages-row-draft')).toBe(row);
    expect(document.activeElement).toBe(row);
    expect(row.getAttribute('aria-current')).toBe('true');
  });

  it('lists every stage under Stages, and picks the one whose row is pressed', () => {
    renderFloor(RUNNING);
    fireEvent.click(stageTab('Stages'));

    expect(screen.getByTestId('stages-row-draft').textContent).toContain(
      'Finished.',
    );
    expect(screen.getByTestId('stages-row-review').textContent).toContain(
      'Running',
    );

    fireEvent.click(screen.getByTestId('stages-row-draft'));

    expect(pickedCard('draft')).toBeTruthy();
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

    // The side holds the stages of the recipe, each saying it has not run,
    // where the Agent view goes once there is a run to open one on.
    expect(screen.getByTestId('run-stages-only')).toBeTruthy();
    expect(screen.getByTestId('stages-row-draft').textContent).toBe(
      'draftNo run yetNothing has run yet',
    );
    expect(screen.queryByTestId('run-stage-panel')).toBeNull();
    expect(screen.queryByTestId('run-progress')).toBeNull();
    expect(card('draft')).toBeTruthy();
    // The card keeps the room a run needs, and says it has none yet.
    expect(cardText('draft')).toContain('No run yet');
    expect(screen.getByTestId('run-lines-draft').textContent).toBe(
      'Nothing has run yet',
    );
  });

  // A press before a run only set a pick that nothing read, and the run's own
  // start dropped it again, so the keyboard walked a control per stage for
  // nothing. A long recipe made that thirty of them.
  it('leaves the pre-run rows as items to read, with nothing to press', () => {
    renderFloor(undefined);
    const side = screen.getByTestId('run-stages-only');

    expect(within(side).queryAllByRole('button')).toHaveLength(0);
    expect(
      within(side).getByRole('list', { name: 'Stages of this recipe' }),
    ).toBeTruthy();
    expect(
      screen.getByTestId('stages-row-draft').getAttribute('data-quiet'),
    ).toBe('true');
  });

  // With a trust refusal there is no run, so the outlined row sits in the
  // pre-run list. It says the words the notice says, so it opens the same
  // thing, and it is the only row there with anywhere to go.
  it('makes no button of the waiting row when nothing answers it', () => {
    render(
      floor(undefined, { attention: attentionFor('draft', 'trust_required') }),
    );

    expect(
      within(screen.getByTestId('run-stages-only')).queryAllByRole('button'),
    ).toHaveLength(0);
  });

  it('opens what the waiting stage waits for from its pre-run row', () => {
    const onAttention = vi.fn();
    render(
      floor(undefined, {
        attention: attentionFor('draft', 'trust_required'),
        onAttention,
      }),
    );
    const side = screen.getByTestId('run-stages-only');

    fireEvent.click(screen.getByTestId('stages-row-draft'));

    expect(onAttention).toHaveBeenCalledTimes(1);
    expect(within(side).getAllByRole('button')).toHaveLength(1);
    expect(
      screen.getByTestId('stages-row-review').getAttribute('data-quiet'),
    ).toBe('true');
  });

  it('marks a stage that waits for a person, and opens its panel from the notice', () => {
    const waiting = applyRunEvents(startFollowing(['draft', 'review']), [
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
    render(
      floor(waiting, {
        gate: {
          answer: vi.fn(() => Promise.resolve()),
          readRunState: vi.fn(),
          scheduler: { wait: () => Promise.resolve() },
        },
      }),
    );

    expect(screen.getByTestId('attention-notice').textContent).toContain(
      'This run is waiting for a person: open the gate',
    );
    fireEvent.click(card('draft'));
    expect(
      screen.queryByRole('group', { name: /^Stage review, .*, selected$/ }),
    ).toBeNull();
    fireEvent.click(screen.getByTestId('attention-action'));

    expect(pickedCard('review')).toBeTruthy();
  });

  // The floor learns that the form is not available from the state the form keeps, by run, stage and pass.
  it.each([
    ['a refused answer', 1],
    ['its own read', 1],
    ['a refused answer', 2],
    ['its own read', 2],
  ] as const)(
    'asks for no answer in its notice once the form learns the gate is not available by %s, on pass %s',
    async (how, pass) => {
      const waiting = applyRunEvents(startFollowing(['draft', 'review']), [
        { seq: 1, type: 'stage_state', stage: 'draft', status: 'passed' },
        {
          seq: 2,
          type: 'stage_state',
          stage: 'review',
          status: 'running',
          waiting: true,
          wait_ends_at: '2026-10-24T05:12:05Z',
          ...(pass > 1 ? { iteration: pass } : {}),
        },
      ]);
      const gateFields = {
        kind: 'human_review',
        answerOpen: true,
        instruction: 'Look.',
      };
      const run = {
        ...waiting,
        stages: waiting.stages.map((stage) =>
          stage.name === 'review' && how === 'a refused answer'
            ? { ...stage, ...gateFields }
            : stage,
        ),
      };
      const readRunState = vi.fn(() =>
        Promise.resolve({
          ok: true,
          state: {
            stages: {
              review: {
                kind: 'unknown',
                waiting: true,
                waitEndsAt: Date.parse('2026-10-24T05:12:05Z'),
                answerOpen: false,
                ...(pass > 1 ? { iteration: pass } : {}),
              },
            },
          },
        } as never),
      );
      render(
        floor(run, {
          gate: {
            answer: vi.fn(() =>
              Promise.reject(
                new ApiError('Not checked.', 409, 'gate_unverified'),
              ),
            ),
            readRunState,
            scheduler: { wait: () => new Promise(() => undefined) },
          },
        }),
      );
      expect(screen.getByTestId('attention-notice').textContent).toContain(
        'open the gate',
      );

      if (how === 'a refused answer') {
        fireEvent.click(screen.getByTestId('run-gate-approve'));
      }

      await waitFor(() =>
        expect(screen.getByTestId('attention-notice').textContent).toContain(
          'this page has no form for it',
        ),
      );
      expect(screen.getByTestId('attention-notice').textContent).not.toContain(
        'open the gate',
      );
    },
  );

  it('asks for an answer again once the form reads a gate that a stage the run gave as unknown has after all', async () => {
    const waiting = applyRunEvents(startFollowing(['draft', 'review']), [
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
    const run = {
      ...waiting,
      stages: waiting.stages.map((stage) =>
        stage.name === 'review' ? { ...stage, kind: 'unknown' } : stage,
      ),
    };
    const readRunState = vi.fn(() =>
      Promise.resolve({
        ok: true,
        state: {
          stages: {
            review: {
              kind: 'human_review',
              waiting: true,
              waitEndsAt: Date.parse('2026-10-24T05:12:05Z'),
              answerOpen: true,
              instruction: 'Look.',
            },
          },
        },
      } as never),
    );
    render(
      floor(run, {
        gate: {
          answer: vi.fn(() => Promise.resolve()),
          readRunState,
          scheduler: { wait: () => new Promise(() => undefined) },
        },
      }),
    );
    expect(screen.getByTestId('attention-notice').textContent).toContain(
      'this page has no form for it',
    );

    await waitFor(() =>
      expect(screen.getByTestId('attention-notice').textContent).toContain(
        'open the gate',
      ),
    );
    expect(screen.getByTestId('run-gate-approve')).toBeTruthy();
  });

  it('keeps what was typed at a gate while another stage is open', () => {
    const waiting = applyRunEvents(startFollowing(['draft', 'review']), [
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
      ...waiting,
      stages: waiting.stages.map((stage) =>
        stage.name === 'review'
          ? {
              ...stage,
              kind: 'human_review',
              answerOpen: true,
              instruction: 'Look.',
              notePath: 'NOTE.md',
            }
          : stage,
      ),
    };
    render(
      floor(withFields, {
        gate: {
          answer: vi.fn(() => Promise.resolve()),
          readRunState: vi.fn(),
          scheduler: { wait: () => Promise.resolve() },
        },
      }),
    );
    fireEvent.change(screen.getByLabelText('Note'), {
      target: { value: 'Kept.' },
    });

    fireEvent.click(card('draft'));
    expect(screen.queryByTestId('run-gate-form')).toBeNull();
    fireEvent.click(card('review'));

    expect((screen.getByLabelText('Note') as HTMLTextAreaElement).value).toBe(
      'Kept.',
    );
  });

  it('asks for no answer in its notice when a run read gives a gate as unknown after a note was typed, with another stage open', () => {
    const waiting = applyRunEvents(startFollowing(['draft', 'review']), [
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
    const asKind = (kind: string) => ({
      ...waiting,
      stages: waiting.stages.map((stage) =>
        stage.name === 'review'
          ? {
              ...stage,
              kind,
              answerOpen: kind !== 'unknown',
              ...(kind === 'unknown'
                ? {}
                : { instruction: 'Look.', notePath: 'NOTE.md' }),
            }
          : stage,
      ),
    });
    const gate = {
      answer: vi.fn(() => Promise.resolve()),
      readRunState: vi.fn(() => new Promise<never>(() => undefined)),
      scheduler: { wait: () => new Promise<void>(() => undefined) },
    };
    const { rerender } = render(floor(asKind('human_review'), { gate }));
    fireEvent.change(screen.getByLabelText('Note'), {
      target: { value: 'Kept.' },
    });
    fireEvent.click(card('draft'));
    expect(screen.queryByTestId('run-gate-form')).toBeNull();

    rerender(floor(asKind('unknown'), { gate }));

    expect(screen.getByTestId('attention-notice').textContent).toContain(
      'this page has no form for it',
    );
  });

  it('leaves the past runs to the Runs place', () => {
    renderFloor(RUNNING);

    expect(screen.queryByRole('heading', { name: 'Past runs' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Past runs' })).toBeNull();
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
    expect(
      within(screen.getByTestId('floor-bar')).getByTestId('run-end-line')
        .textContent,
    ).toBe('The stage ran out of time.');
  });

  it('says in the floor bar how a passed run ended, with the paths reported', () => {
    const done = runWith([
      {
        seq: 1,
        type: 'stage_state',
        stage: 'draft',
        status: 'passed',
        outputs: ['README.md'],
      },
      { seq: 2, type: 'stage_state', stage: 'review', status: 'passed' },
      {
        seq: 3,
        type: 'run_finished',
        at: '2026-10-24T04:13:05Z',
        status: 'passed',
        exit_code: 0,
      },
    ]);
    render(floor(done));

    expect(screen.getByTestId('run-end-line').textContent).toBe(
      'Paths reported: README.md.',
    );
  });

  it('has no end line while the run goes on', () => {
    renderFloor(RUNNING);

    expect(screen.queryByTestId('run-end-line')).toBeNull();
  });

  it('names the declared files in the end line only for the run own file', () => {
    const workflow: WorkflowView = {
      ...HELLO_VIEW,
      stages: HELLO_VIEW.stages.map((one) =>
        one.name === 'draft'
          ? { ...one, outputs: { greeting: 'GREETING.md' } }
          : one,
      ),
    };
    const halted = runWith([
      {
        seq: 1,
        type: 'stage_state',
        stage: 'draft',
        status: 'blocked',
        reason: 'OUTPUT_MISSING',
      },
      {
        seq: 2,
        type: 'run_finished',
        at: '2026-10-24T04:13:05Z',
        status: 'halted',
        exit_code: 1,
      },
    ]);
    const endLine = () => screen.getByTestId('run-end-line').textContent;

    const { rerender } = render(floor(halted, { workflow }));
    expect(endLine()).toBe('A file is missing. The file is GREETING.md.');

    rerender(floor(halted, { workflow, workflowOfThisRun: false }));
    expect(endLine()).toBe('A file is missing.');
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
    // The floor bar carries how far the run has got, so the count and the
    // drawing it counts are read in one place.
    expect(within(bar).getByTestId('run-progress')).toBeTruthy();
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
    expect(note).toContain('the recipe as it is saved now');
    expect(note).toContain('The page could not get the file this run used');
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
    expect(statePill('draft')?.textContent).toBe('Passed');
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
    expect(statePill('review')).toBeNull();
    expect(
      within(detail('review')).getByText(
        /This run reported nothing for this stage/,
      ),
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
    expect(statePill('draft')?.textContent).toBe('Passed');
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

  it('says the time it shows is counted from when the page began watching', () => {
    // The note sits beside a time, so the open stage is one the page watched.
    render(
      floor(RUNNING, {
        workflowOfThisRun: false,
        harness: 'claude-code',
        runJoined: true,
      }),
    );
    const agent = screen.getByRole('tabpanel', { name: 'Agent' });

    expect(
      within(agent).getByText(/counted from when this page began watching/),
    ).toBeTruthy();
  });

  // An unread harness says nothing about the clock, so the two notes are no
  // longer tied: a run this page started is timed from its own start.
  it('says nothing about the time when only the harness is unread', () => {
    drawElsewhere({ harnessOfThisRun: false });
    const agent = screen.getByRole('tabpanel', { name: 'Agent' });

    expect(
      within(agent).queryByText(/counted from when this page began watching/),
    ).toBeNull();
  });

  it('shows no time for a stage it never saw start', () => {
    drawElsewhere();
    const agent = screen.getByRole('tabpanel', { name: 'Agent' });

    // The run had passed `draft` before the page read any event of it, so
    // the page watched none of its work and claims no figure for it.
    expect(within(agent).getByText('Not watched')).toBeTruthy();
  });
});

describe('RunFloor, the checks on the floor bar', () => {
  const READY: CheckRow = {
    id: 'readme-exists',
    state: 'verified',
    verified: true,
    stages: ['review'],
  };
  const WAITING: CheckRow = {
    id: 'tests-pass',
    state: 'deferred',
    verified: false,
    stages: [],
  };

  it('counts the checks the run has verified, out of all the recipe declares', () => {
    render(floor(RUNNING, { checks: [READY, WAITING] }));
    const bar = screen.getByTestId('floor-bar');

    expect(within(bar).getByTestId('run-checks-count').textContent).toBe(
      'Checks 1/2',
    );
  });

  it('opens the list of them, with the stages that wait for each', () => {
    render(floor(RUNNING, { checks: [READY, WAITING] }));
    fireEvent.click(screen.getByTestId('run-checks-count'));
    const list = document.querySelector('.wf-checks-list');
    if (!(list instanceof HTMLElement)) throw new Error('no checks list');

    expect(within(list).getByText('readme-exists')).toBeTruthy();
    expect(within(list).getByText('Stage review')).toBeTruthy();
    expect(within(list).getByText('No stage waits for it.')).toBeTruthy();
    expect(
      within(list).getByTestId('check-state-readme-exists').textContent,
    ).toBe('Verified');
  });

  it('says in that list that Deferred means not passed', () => {
    render(floor(RUNNING, { checks: [READY, WAITING] }));
    fireEvent.click(screen.getByTestId('run-checks-count'));

    expect(screen.getByTestId('run-checks-panel').textContent).toContain(
      'Verified means the check ran and passed. Deferred means it has not passed: it has not run yet, or it failed and blocked the stage that waits for it.',
    );
  });

  it('warns in that list when the states could not be read', () => {
    render(
      floor(RUNNING, {
        checks: [READY],
        checksFailure: 'The check states could not be read.',
      }),
    );
    fireEvent.click(screen.getByTestId('run-checks-count'));

    expect(screen.getByTestId('run-checks-error').textContent).toContain(
      'could not be read',
    );
  });

  it('shows no count for a recipe that declares no check', () => {
    renderFloor(RUNNING);

    expect(screen.queryByTestId('run-checks-count')).toBeNull();
  });
});
