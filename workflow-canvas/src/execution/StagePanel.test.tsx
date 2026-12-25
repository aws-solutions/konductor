// SPDX-License-Identifier: Apache-2.0
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useState, type ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { WorkflowView } from '../api/types';
import { HELLO_TEXT, HELLO_VIEW } from '../test-support/fixtures';
import { StagePanel, STAGE_PANEL_FIRST_TAB } from './StagePanel';
import { GATE_UNVERIFIED } from './core/gate-form';
import type { CheckRow } from './core/run-checks';
import type { FollowedStage } from './core/run-follow';
import type { StageSpans } from './core/stage-clock';
import { stageRows } from './core/stage-rows';
import type { GatePanelPorts } from './use-gate-answer';

const SENTENCES: Record<string, string> = {
  TIMEOUT: 'The stage ran out of time.',
  OUTPUT_MISSING: 'A file is missing.',
};
const reasonSentence = (code: string) => SENTENCES[code];

/** The panel with the chosen tab held above it, as the run floor holds it. */
function Panel(
  props: Omit<ComponentProps<typeof StagePanel>, 'tab' | 'onTab'>,
) {
  const [tab, setTab] = useState(STAGE_PANEL_FIRST_TAB);
  return <StagePanel {...props} tab={tab} onTab={setTab} />;
}

function stageOf(change: Partial<FollowedStage> = {}): FollowedStage {
  return {
    name: 'draft',
    status: 'running',
    console: [{ n: 1, text: 'Reading the goal' }],
    dropped: false,
    ...change,
  };
}

function renderPanel({
  stage = stageOf(),
  workflow = HELLO_VIEW,
  text = HELLO_TEXT,
  runFinished = false,
  checks = [],
  harnessOfThisRun = true,
  runJoined = false,
  spans = { draft: { startedAt: 2_000 } },
  nowMs = 9_000,
  outputReason,
  ofThisRun = true,
  gate,
  readStageOutput,
  stageInput,
}: {
  stageInput?: ComponentProps<typeof StagePanel>['stageInput'];
  gate?: GatePanelPorts;
  readStageOutput?: ComponentProps<typeof StagePanel>['readStageOutput'];
  stage?: FollowedStage;
  workflow?: WorkflowView;
  text?: string;
  runFinished?: boolean;
  checks?: readonly CheckRow[];
  harnessOfThisRun?: boolean;
  runJoined?: boolean;
  spans?: StageSpans;
  nowMs?: number;
  outputReason?: string;
  ofThisRun?: boolean;
} = {}) {
  return render(
    <Panel
      stage={stage}
      workflow={workflow}
      harness="kiro-cli"
      harnessOfThisRun={harnessOfThisRun}
      runJoined={runJoined}
      text={text}
      ofThisRun={ofThisRun}
      runId="20261024-0412-a7b3c"
      runFinished={runFinished}
      outputReason={outputReason}
      checks={checks}
      reasonSentence={reasonSentence}
      spans={spans}
      nowMs={nowMs}
      gate={gate}
      stageInput={stageInput}
      readStageOutput={readStageOutput}
      rows={stageRows(
        [
          { name: 'draft', agent: 'k-developer' },
          { name: 'review', agent: 'k-quality-assurance' },
        ],
        { stages: [stage], reported: [stage.name], next: 0, consoleOrder: [] },
        { spans, nowMs },
      )}
      onPick={() => undefined}
    />,
  );
}

/** The label and value of each tile of the Agent tab, in the order shown. */
function tiles(): string[] {
  return [...panel('Agent').querySelectorAll('.wf-stage-tile')].map(
    (tile) => tile.textContent ?? '',
  );
}

const HARNESS_IS_CURRENT =
  'The harness this run used could not be read, so the one above is the current setting.';

const TIME_FROM_WATCHING =
  'The server sent no start time for this stage, so the time above is counted from when this page began watching the run, not from when the stage began.';

const tab = (name: string) => screen.getByRole('tab', { name });
const panel = (name: string) => screen.getByRole('tabpanel', { name });

describe('StagePanel', () => {
  it('shows the form of a gate that waits in place of the typed-message box', () => {
    const gate: GatePanelPorts = {
      answer: vi.fn(() => Promise.resolve()),
      readRunState: vi.fn(),
      scheduler: { wait: () => Promise.resolve() },
      held: {},
      hold: () => undefined,
      onLeave: () => undefined,
    };
    const typed: WorkflowView = {
      ...HELLO_VIEW,
      stages: HELLO_VIEW.stages.map((stage) =>
        stage.name === 'draft' ? { ...stage, typed_input: true } : stage,
      ),
    };
    const stageInput = {
      send: vi.fn(() => Promise.resolve(0)),
      readRunState: vi.fn(),
      scheduler: { wait: () => Promise.resolve() },
    };
    const waiting = stageOf({
      waiting: true,
      kind: 'human_review',
      answerOpen: true,
      instruction: 'Look at it.',
      waitEndsAt: 100_000,
    });
    // The same stage and recipe show the box when no gate waits for the person.
    const { unmount } = renderPanel({
      stage: stageOf(),
      workflow: typed,
      stageInput,
    });
    expect(screen.getByTestId('run-stage-input')).toBeTruthy();
    unmount();

    renderPanel({ stage: waiting, workflow: typed, stageInput, gate });

    expect(screen.getByTestId('run-gate-form')).toBeTruthy();
    expect(screen.getByTestId('run-gate-approve')).toBeTruthy();
    expect(screen.queryByTestId('run-stage-input')).toBeNull();
  });

  it('says the form is not available for a stage that waits and whose workflow the server could not check, reads on, and draws the form when a read gives the gate', async () => {
    const stage = stageOf({
      waiting: true,
      kind: 'unknown',
      answerOpen: false,
      waitEndsAt: 100_000,
    });
    const readRunState = vi.fn(() =>
      Promise.resolve({
        ok: true,
        state: {
          stages: {
            [stage.name]: {
              kind: 'human_review',
              waiting: true,
              waitEndsAt: 100_000,
              answerOpen: true,
              instruction: 'Look at it.',
            },
          },
        },
      } as never),
    );
    const gate: GatePanelPorts = {
      answer: vi.fn(),
      readRunState,
      scheduler: { wait: () => Promise.resolve() },
      onLeave: () => undefined,
      held: {},
      hold: () => undefined,
    };
    renderPanel({ stage, gate });

    expect(screen.getByTestId('run-gate-unverified').textContent).toBe(
      GATE_UNVERIFIED,
    );
    expect(screen.getByText('waiting for a person')).toBeTruthy();
    expect(screen.queryByTestId('run-gate-approve')).toBeNull();
    await waitFor(() =>
      expect(screen.getByTestId('run-gate-approve')).toBeTruthy(),
    );
    expect(readRunState).toHaveBeenCalled();
    expect(screen.queryByTestId('run-gate-unverified')).toBeNull();
  });

  it('says the page is not following the run, and no time left, for a wait of an unchecked workflow it cannot answer', () => {
    renderPanel({
      stage: stageOf({
        waiting: true,
        kind: 'unknown',
        answerOpen: false,
        waitEndsAt: 100_000,
      }),
    });

    expect(screen.getByTestId('run-gate-not-answerable')).toBeTruthy();
    expect(screen.queryByTestId('run-gate-unverified')).toBeNull();
    expect(screen.queryByTestId('run-gate-time')).toBeNull();
  });

  it('reads no output and draws no output box or pass choice for a gate the recipe declares', () => {
    const readStageOutput = vi.fn();
    const gateView: WorkflowView = {
      ...HELLO_VIEW,
      stages: HELLO_VIEW.stages.map((stage) =>
        stage.name === 'draft' ? { ...stage, kind: 'human_review' } : stage,
      ),
    };
    const agentRender = renderPanel({
      stage: stageOf({ status: 'passed' }),
      readStageOutput,
    });
    expect(readStageOutput).toHaveBeenCalled();
    expect(screen.queryByTestId('run-harness-output')).toBeTruthy();
    agentRender.unmount();
    readStageOutput.mockClear();

    renderPanel({
      stage: stageOf({ status: 'passed' }),
      workflow: gateView,
      readStageOutput,
    });

    expect(readStageOutput).not.toHaveBeenCalled();
    expect(screen.queryByTestId('run-harness-output')).toBeNull();
  });

  it('keeps the harness for a stage that the saved file declares a gate, when the run is not of that file', () => {
    const gateView: WorkflowView = {
      ...HELLO_VIEW,
      stages: HELLO_VIEW.stages.map((stage) =>
        stage.name === 'draft' ? { ...stage, kind: 'human_review' } : stage,
      ),
    };

    renderPanel({
      stage: stageOf({ status: 'passed' }),
      workflow: gateView,
      ofThisRun: false,
    });

    expect(tiles().join(' ')).toContain('Harness');
  });

  // A gate that waits, by what the page can do with it: the form where it follows the run and has the answer call, a
  // line that says it is not following where it does not, and nothing of the gate once the run has ended.
  it.each([
    ['followed, with the answer call', true, false, 'form'],
    ['not followed or no answer call', false, false, 'line'],
    ['followed, but the run has ended', true, true, 'nothing'],
    ['not followed, and the run has ended', false, true, 'nothing'],
  ] as const)('shows a waiting gate that is %s', (_, offered, ended, shows) => {
    const gate: GatePanelPorts = {
      answer: vi.fn(() => Promise.resolve()),
      readRunState: vi.fn(),
      scheduler: { wait: () => new Promise<void>(() => undefined) },
      held: {},
      hold: () => undefined,
      onLeave: () => undefined,
    };
    renderPanel({
      stage: stageOf({
        waiting: true,
        kind: 'human_review',
        answerOpen: true,
        instruction: 'Look at it.',
        waitEndsAt: 100_000,
      }),
      runFinished: ended,
      ...(offered ? { gate } : {}),
    });

    expect(screen.queryByTestId('run-gate-form') !== null).toBe(
      shows === 'form',
    );
    expect(screen.queryByTestId('run-gate-not-answerable') !== null).toBe(
      shows === 'line',
    );
    expect(screen.queryByTestId('run-harness-output')).toBeNull();
  });

  it('shows no agent or harness line for a gate, which has no agent', () => {
    const gateView: WorkflowView = {
      ...HELLO_VIEW,
      stages: HELLO_VIEW.stages.map((stage) =>
        stage.name === 'draft'
          ? { ...stage, agent: '', kind: 'human_review' }
          : stage,
      ),
    };

    const { container } = renderPanel({ workflow: gateView });

    expect(container.querySelector('.wf-stage-agent-line')).toBeNull();
  });

  it('draws no harness for a waiting gate when the page has no way to answer it', () => {
    renderPanel({ stage: stageOf({ waiting: true, waitEndsAt: 100_000 }) });

    expect(screen.queryByTestId('run-gate-form')).toBeNull();
    expect(screen.getByTestId('run-gate-not-answerable')).toBeTruthy();
    expect(screen.queryByTestId('run-harness-output')).toBeNull();
  });

  it('draws no harness for a gate the recipe declares, whatever its state', () => {
    const gateView: WorkflowView = {
      ...HELLO_VIEW,
      stages: HELLO_VIEW.stages.map((stage) =>
        stage.name === 'draft' ? { ...stage, kind: 'human_review' } : stage,
      ),
    };

    renderPanel({
      stage: stageOf({ status: 'passed' }),
      workflow: gateView,
    });

    expect(tiles().join(' ')).not.toContain('Harness');
  });

  it('shows no form for a stage that does not wait', () => {
    const gate: GatePanelPorts = {
      answer: vi.fn(),
      readRunState: vi.fn(),
      scheduler: { wait: () => Promise.resolve() },
      held: {},
      hold: () => undefined,
      onLeave: () => undefined,
    };
    renderPanel({ gate });

    expect(screen.queryByTestId('run-gate-form')).toBeNull();
  });

  it('says it is the Agent view, with the agent and harness of the stage', () => {
    renderPanel();

    expect(screen.getByText('Agent view')).toBeTruthy();
    expect(screen.getByText('k-developer · kiro-cli')).toBeTruthy();
  });

  it('opens on the Agent tab: what the stage is doing, its time and harness', () => {
    renderPanel();

    expect(tab('Agent').getAttribute('aria-selected')).toBe('true');
    expect(tiles()).toEqual([
      'Doing nowReading the goal',
      'Time0:07',
      'Harnesskiro-cli',
    ]);
  });

  it('says where a stage that has printed nothing is, in place of a line', () => {
    renderPanel({ stage: stageOf({ status: 'pending', console: [] }) });

    expect(tiles()[0]).toBe('Doing nowWaiting its turn.');
  });

  it('shows no time for a stage the page never saw start', () => {
    renderPanel({ spans: {} });

    expect(tiles()[1]).toBe('TimeNot watched');
  });

  it('stops the clock of a stage at the moment it saw it finish', () => {
    renderPanel({
      stage: stageOf({ status: 'passed' }),
      spans: { draft: { startedAt: 2_000, endedAt: 5_000 } },
      nowMs: 900_000,
    });

    expect(tiles()[1]).toBe('Time0:03');
  });

  it('streams the harness output of the stage under the Agent tab', () => {
    renderPanel();

    expect(
      within(panel('Agent')).getByRole('region', {
        name: 'Harness output of draft',
      }),
    ).toBeTruthy();
    expect(screen.getByTestId('run-harness-output').textContent).toContain(
      'Live only, not saved.',
    );
  });

  it('says why there is no output on a server that reports none', () => {
    renderPanel({
      stage: stageOf({ console: [] }),
      outputReason: 'This version reports no output.',
    });
    const box = screen.getByTestId('run-harness-output').textContent;

    expect(box).toContain('This version reports no output.');
    expect(box).not.toContain('Live only, not saved.');
    expect(box).not.toContain('No output yet');
  });

  it('says nothing about the harness when it is the one the run used', () => {
    renderPanel();

    expect(within(panel('Agent')).queryByText(HARNESS_IS_CURRENT)).toBeNull();
  });

  it('says the harness is the current setting when it is not the run own', () => {
    renderPanel({ harnessOfThisRun: false });
    const shown = panel('Agent');

    expect(within(shown).getByText('kiro-cli')).toBeTruthy();
    expect(within(shown).getByText(HARNESS_IS_CURRENT)).toBeTruthy();
  });

  // The two notes answer different questions, so an unread harness must not
  // make a claim about where the time came from.
  it('says nothing about where the time came from for a run it started', () => {
    renderPanel({ harnessOfThisRun: false });

    expect(within(panel('Agent')).queryByText(TIME_FROM_WATCHING)).toBeNull();
  });

  it('says the time is counted from the join for a run it joined', () => {
    renderPanel({
      runJoined: true,
      spans: { draft: { startedAt: 2_000, watched: true } },
    });
    const shown = panel('Agent');

    expect(within(shown).getByText(TIME_FROM_WATCHING)).toBeTruthy();
    expect(within(shown).queryByText(HARNESS_IS_CURRENT)).toBeNull();
  });

  it('says nothing about where the time came from when the events gave it', () => {
    renderPanel({ runJoined: true, spans: { draft: { startedAt: 2_000 } } });

    expect(tiles()[1]).not.toBe('TimeNot watched');
    expect(within(panel('Agent')).queryByText(TIME_FROM_WATCHING)).toBeNull();
  });

  // A stage of a joined run that ended before the join has no time, so the
  // note would contradict the Not watched above it.
  it('says nothing about the time beside Not watched', () => {
    renderPanel({ runJoined: true, spans: {} });
    const shown = panel('Agent');

    expect(tiles()[1]).toBe('TimeNot watched');
    expect(within(shown).queryByText(TIME_FROM_WATCHING)).toBeNull();
  });

  it('keeps the name, the state and the blocked reason above the tabs', () => {
    renderPanel({
      stage: stageOf({ status: 'blocked', reason: 'TIMEOUT' }),
      runFinished: true,
    });
    const head = screen.getByRole('region', { name: 'draft' });

    expect(head.querySelector('.wf-stage-state-pill')?.textContent).toBe(
      'Blocked',
    );
    expect(within(head).getByText('The stage ran out of time.')).toBeTruthy();
  });

  const WITH_OUTPUT: WorkflowView = {
    ...HELLO_VIEW,
    stages: HELLO_VIEW.stages.map((one) =>
      one.name === 'draft'
        ? { ...one, outputs: { greeting: 'GREETING.md', notes: 'NOTES.md' } }
        : one,
    ),
  };

  it('names the outputs the run file declares in why the stage stopped', () => {
    renderPanel({
      stage: stageOf({ status: 'blocked', reason: 'OUTPUT_MISSING' }),
      workflow: WITH_OUTPUT,
      runFinished: true,
    });

    expect(
      screen.getByText(
        'A file is missing. The file is one of these: GREETING.md, NOTES.md.',
      ),
    ).toBeTruthy();
  });

  it('names no output from a file that is not the run file', () => {
    renderPanel({
      stage: stageOf({ status: 'blocked', reason: 'OUTPUT_MISSING' }),
      workflow: WITH_OUTPUT,
      runFinished: true,
      ofThisRun: false,
    });

    expect(screen.getByText('A file is missing.')).toBeTruthy();
  });

  it('shows the checks the stage waits for above the tabs', () => {
    renderPanel({
      checks: [
        {
          id: 'readme-exists',
          state: 'verified',
          verified: true,
          stages: ['draft'],
        },
      ],
    });

    expect(screen.getByTestId('stage-check-readme-exists').textContent).toBe(
      'readme-exists: Verified',
    );
  });

  it('says no more output can come once the run has ended', () => {
    renderPanel({
      stage: stageOf({ status: 'passed', console: [] }),
      runFinished: true,
    });

    expect(
      within(panel('Agent')).getByText('No live output is available.'),
    ).toBeTruthy();
  });

  it('offers Agent, Stages, Output and YAML, and no console tab of its own', () => {
    renderPanel();

    expect(screen.getAllByRole('tab').map((each) => each.textContent)).toEqual([
      'Agent',
      'Stages',
      'Output',
      'YAML',
    ]);
  });

  it('lists the rows it is given under Stages, with the open stage current', () => {
    renderPanel();

    fireEvent.click(tab('Stages'));

    const row = screen.getByTestId('stages-row-draft');
    expect(row.getAttribute('aria-current')).toBe('true');
    expect(row.textContent).toContain('Reading the goal');
  });

  it('lists the outputs the stage declares, and says the run reports none', () => {
    const workflow: WorkflowView = {
      ...HELLO_VIEW,
      stages: [
        { ...HELLO_VIEW.stages[0]!, outputs: { plan: 'PLAN.md' } },
        ...HELLO_VIEW.stages.slice(1),
      ],
    };
    renderPanel({ workflow });

    fireEvent.click(tab('Output'));
    const shown = panel('Output');

    expect(within(shown).getByText('plan')).toBeTruthy();
    expect(within(shown).getByText('PLAN.md')).toBeTruthy();
    expect(
      within(shown).getByText(
        'The run does not report which of these the stage left behind.',
      ),
    ).toBeTruthy();
  });

  describe('the paths a stage reported', () => {
    const declaring: WorkflowView = {
      ...HELLO_VIEW,
      stages: [
        { ...HELLO_VIEW.stages[0]!, outputs: { plan: 'PLAN.md' } },
        ...HELLO_VIEW.stages.slice(1),
      ],
    };
    const NOT_REPORTED =
      'The run does not report which of these the stage left behind.';
    const NONE_REPORTED = 'The run reported no paths for this stage.';

    function outputTab(stage: FollowedStage, workflow = declaring) {
      renderPanel({ stage, workflow, runFinished: true });
      fireEvent.click(tab('Output'));
      return panel('Output');
    }

    it('keeps the note for a passed stage on a server that reports no paths', () => {
      const shown = outputTab(stageOf({ status: 'passed' }));

      expect(within(shown).getByText('PLAN.md')).toBeTruthy();
      expect(within(shown).getByText(NOT_REPORTED)).toBeTruthy();
      expect(within(shown).queryByRole('list')).toBeNull();
    });

    it('lists each path a passed stage reported, in the order it reported them', () => {
      const shown = outputTab(
        stageOf({ status: 'passed', outputs: ['PLAN.md', 'notes/extra.md'] }),
      );

      const list = within(shown).getByRole('list', {
        name: 'Reported when it passed',
      });
      expect(
        within(list)
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual(['PLAN.md', 'notes/extra.md']);
      expect(within(shown).getByText('plan')).toBeTruthy();
      expect(within(shown).queryByText(NOT_REPORTED)).toBeNull();
      expect(within(shown).queryByText(NONE_REPORTED)).toBeNull();
    });

    it('says the run reported no paths for a passed stage with an empty list', () => {
      const shown = outputTab(stageOf({ status: 'passed', outputs: [] }));

      expect(within(shown).getByText(NONE_REPORTED)).toBeTruthy();
      expect(within(shown).queryByText(NOT_REPORTED)).toBeNull();
      expect(within(shown).queryByRole('list')).toBeNull();
    });

    it('lists no paths for a stage that has not passed', () => {
      const shown = outputTab(
        stageOf({ status: 'blocked', reason: 'TIMEOUT', outputs: ['PLAN.md'] }),
      );

      expect(within(shown).queryByRole('list')).toBeNull();
      expect(within(shown).getByText(NOT_REPORTED)).toBeTruthy();
    });

    it('lists the paths of a passed stage that declares no output', () => {
      const shown = outputTab(
        stageOf({ status: 'passed', outputs: ['README.md'] }),
        HELLO_VIEW,
      );

      expect(
        within(shown).getByText('This stage declares no output.'),
      ).toBeTruthy();
      expect(
        within(shown).getByRole('list', { name: 'Reported when it passed' })
          .textContent,
      ).toBe('README.md');
    });
  });

  it('adds no note to a passed stage that declares no output on an older server', () => {
    renderPanel({ stage: stageOf({ status: 'passed' }), runFinished: true });

    fireEvent.click(tab('Output'));

    expect(
      within(panel('Output')).queryByText(
        'The run does not report which of these the stage left behind.',
      ),
    ).toBeNull();
  });

  it('says so for a stage that declares no output', () => {
    renderPanel();

    fireEvent.click(tab('Output'));

    expect(
      within(panel('Output')).getByText('This stage declares no output.'),
    ).toBeTruthy();
  });

  it('shows the lines of the stage under YAML, read-only and numbered', () => {
    renderPanel();

    fireEvent.click(tab('YAML'));
    const lines = within(panel('YAML')).getByRole('region', {
      name: 'Lines of stage draft',
    });

    // getByText normalizes the text of a node but not the text looked for,
    // so these are the lines with their indent collapsed away.
    expect(within(lines).getByText('- name: draft')).toBeTruthy();
    expect(
      within(lines).getByText('prompt: Write the greeting to README.md.'),
    ).toBeTruthy();
    expect(within(lines).queryByText('- name: review')).toBeNull();
    expect(within(panel('YAML')).getByText('Read-only.')).toBeTruthy();
    expect(within(panel('YAML')).queryByRole('textbox')).toBeNull();
  });

  it('says the file does not place a stage that has no lines', () => {
    const workflow: WorkflowView = {
      ...HELLO_VIEW,
      stages: [
        { ...HELLO_VIEW.stages[0]!, range: { line: 0, end_line: 0 } },
        ...HELLO_VIEW.stages.slice(1),
      ],
    };
    renderPanel({ workflow });

    fireEvent.click(tab('YAML'));

    expect(
      within(panel('YAML')).getByText(
        'The file does not say where this stage is.',
      ),
    ).toBeTruthy();
  });

  it('says the keys are not shown for a stage the saved file dropped', () => {
    renderPanel({ stage: stageOf({ name: 'gone' }) });

    expect(
      screen.getByText(
        'The saved file no longer has this stage, so its keys are not shown.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('says when its keys are the file now and not the one the run used', () => {
    render(
      <Panel
        stage={stageOf()}
        workflow={HELLO_VIEW}
        harness="kiro-cli"
        text={HELLO_TEXT}
        ofThisRun={false}
        runId="20261024-0412-a7b3c"
        runFinished={false}
        checks={[]}
        reasonSentence={reasonSentence}
        spans={{}}
        nowMs={0}
        rows={[]}
        onPick={() => undefined}
      />,
    );

    expect(screen.getByText(/This run was started elsewhere/)).toBeTruthy();
  });

  it('claims nothing about the file when it is the one the run used', () => {
    renderPanel();

    expect(screen.queryByText(/started elsewhere/)).toBeNull();
  });

  it('adds no live region of its own', () => {
    const { container } = renderPanel();

    expect(
      container.querySelector('[aria-live], [role="status"], [role="alert"]'),
    ).toBeNull();
  });
});
