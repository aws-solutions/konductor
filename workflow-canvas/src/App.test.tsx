// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MODE_STORAGE_KEY } from './theme/mode';
import { App, placeTitle } from './App';
import {
  HELLO_DOCUMENT,
  HELLO_TEXT,
  failed,
  loaded,
} from './test-support/fixtures';
import { acceptingEdits } from './test-support/fake-edits';
import { createSwapRisk } from './launch/swap-guard';
import { ApiError } from './api/api';
import { RunAlreadyActive } from './execution/core';
import { ROOT_UNCERTAIN_CODE } from './next-ui/next-http';
import {
  EventWaits,
  HeldEvents,
  blocked,
  eventsAnswer,
  finished,
  passed,
  runStateOf,
  running,
} from './test-support/held-events';
import type { NextPorts } from './next-ui/next-http';
import { FAKE_EXTRAS, fakeNextPorts } from './test-support/next-ports';
import { STOP_ASKING, STOP_REQUESTED } from './run-view/run-stop';
import { notFollowedSentence, type Resumed } from './runs-view/run-resume';
import type { LoadResult } from './workflow/load-workflow';

const settled = (result: LoadResult) => Promise.resolve(result);

const ports = () => fakeNextPorts();

const themeButton = (mode: 'light' | 'dark') =>
  screen.getByRole('button', { name: new RegExp(`^Theme: ${mode}`) });

afterEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
  document.documentElement.style.colorScheme = '';
});

// The agent the sample gives the first stage, and the one a save changes it
// to while a run is still going.
const RUN_AGENT = 'k-developer';
const SAVED_AGENT = 'k-architect';

describe('App, the workflow a run is read against', () => {
  async function startARunThenSave() {
    const edits = acceptingEdits();
    const next = fakeNextPorts();
    render(
      <App
        load={settled(loaded(HELLO_DOCUMENT, edits))}
        nextPortsFor={() => next}
      />,
    );
    await screen.findByTestId('node-stage-draft');

    // Start a run, which the page then follows.
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    startRunFromHeader();
    await screen.findByTestId('run-stage-panel');

    // Change the agent of that same stage and save, while the run goes on.
    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));
    fireEvent.change(screen.getByTestId('yaml-text'), {
      target: { value: HELLO_TEXT.replace(RUN_AGENT, SAVED_AGENT) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByTestId('node-stage-draft');
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    return { edits };
  }

  it('keeps the run on the file it started from when a save changes a stage', async () => {
    const { edits } = await startARunThenSave();

    expect(edits.save).toHaveBeenCalled();
    const panel = screen.getByTestId('run-stage-panel');
    expect(panel.textContent).toContain(RUN_AGENT);
    expect(panel.textContent).not.toContain(SAVED_AGENT);
  });

  it('counts the run against the file it started from when a save renames a stage', async () => {
    const edits = acceptingEdits();
    const events = new HeldEvents();
    const next = fakeNextPorts({
      readEvents: events.readEvents as NextPorts['readEvents'],
    });
    render(
      <App
        load={settled(loaded(HELLO_DOCUMENT, edits))}
        nextPortsFor={() => next}
      />,
    );
    await screen.findByTestId('node-stage-draft');
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    startRunFromHeader();
    await screen.findByTestId('run-stage-panel');
    await act(async () =>
      events.answer(eventsAnswer([passed(1, 'draft'), running(2, 'review')])),
    );

    // Rename the stage the run has already passed, and save while it runs.
    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));
    fireEvent.change(screen.getByTestId('yaml-text'), {
      target: { value: HELLO_TEXT.replace('name: draft', 'name: plan') },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByTestId('node-stage-plan');
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));

    expect(screen.getByTestId('node-stage-draft').textContent).toContain(
      'Passed',
    );
    expect(screen.queryByTestId('node-stage-plan')).toBeNull();
    expect(screen.getByTestId('run-progress').textContent).toContain('1 of 2');
  });

  it('keeps the file the start was asked for, not one saved while it waited', async () => {
    const edits = acceptingEdits();
    let answerStart: (runId: string) => void = () => undefined;
    const next = fakeNextPorts({
      startRun: vi.fn(
        () =>
          new Promise<string>((resolve) => {
            answerStart = resolve;
          }),
      ),
    });
    render(
      <App
        load={settled(loaded(HELLO_DOCUMENT, edits))}
        nextPortsFor={() => next}
      />,
    );
    await screen.findByTestId('node-stage-draft');

    // Ask for a run and leave the start in flight: Save is still there, and
    // the server reads the file as it is now, not as it will be.
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    startRunFromHeader();
    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));
    fireEvent.change(screen.getByTestId('yaml-text'), {
      target: { value: HELLO_TEXT.replace(RUN_AGENT, SAVED_AGENT) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByTestId('node-stage-draft');

    await act(async () => answerStart('20261024-0412-a7b3c'));

    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    const panel = await screen.findByTestId('run-stage-panel');
    expect(panel.textContent).toContain(RUN_AGENT);
    expect(panel.textContent).not.toContain(SAVED_AGENT);
    fireEvent.click(screen.getByRole('tab', { name: 'YAML' }));
    const yaml = screen.getByRole('tabpanel', { name: 'YAML' });
    expect(yaml.textContent).toContain(RUN_AGENT);
    expect(yaml.textContent).not.toContain(SAVED_AGENT);
  });

  const HARNESS_IS_CURRENT = /The harness this run used could not be read/;
  const OTHER_RUN = '20261024-0412-a7b3c';

  // A run the server already had, which this page joins through a 409. The
  // list names it only once a start is asked for, or the page would show it
  // as the newest run of the list before Run is pressed.
  function joinedPorts(runId = OTHER_RUN) {
    let asked = false;
    return fakeNextPorts({
      listRuns: vi.fn(() =>
        Promise.resolve(
          asked
            ? [
                {
                  run_id: runId,
                  started_at: '2026-10-24T04:12:05Z',
                  status: 'running' as const,
                  goal: 'Started elsewhere',
                  goal_truncated: false,
                },
              ]
            : [],
        ),
      ),
      startRun: vi.fn(() => {
        asked = true;
        return Promise.reject(new RunAlreadyActive('A run is going.', runId));
      }),
    });
  }

  // The run this page kept across a reload, which it takes up again.
  const recalling = () => ({
    recall: () => OTHER_RUN,
    remember: () => undefined,
    forget: () => undefined,
  });

  async function agentTabOf(panel: HTMLElement) {
    fireEvent.click(within(panel).getByRole('tab', { name: 'Agent' }));
    return within(panel).getByRole('tabpanel', { name: 'Agent' });
  }

  it('says the harness of a run it joined is the current setting', async () => {
    const next = joinedPorts();
    render(
      <App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={() => next} />,
    );
    await screen.findByTestId('node-stage-draft');

    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    startRunFromHeader();
    const panel = await screen.findByTestId('run-stage-panel');

    const agent = await agentTabOf(panel);
    expect(within(agent).getByText('kiro-cli')).toBeTruthy();
    expect(within(agent).getByText(HARNESS_IS_CURRENT)).toBeTruthy();
  });

  it('says the same of a run it took up again after a reload', async () => {
    const next = fakeNextPorts();
    render(
      <App
        load={settled(loaded(HELLO_DOCUMENT))}
        runMemory={recalling()}
        nextPortsFor={() => next}
      />,
    );
    await screen.findByTestId('node-stage-draft');

    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    const panel = await screen.findByTestId('run-stage-panel');

    expect(next.startRun).not.toHaveBeenCalled();
    const agent = await agentTabOf(panel);
    expect(within(agent).getByText(HARNESS_IS_CURRENT)).toBeTruthy();
  });

  it('says nothing of the harness of a run it started itself', async () => {
    const next = fakeNextPorts();
    render(
      <App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={() => next} />,
    );
    await screen.findByTestId('node-stage-draft');

    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    startRunFromHeader();
    const panel = await screen.findByTestId('run-stage-panel');

    const agent = await agentTabOf(panel);
    expect(within(agent).getByText('kiro-cli')).toBeTruthy();
    expect(within(agent).queryByText(HARNESS_IS_CURRENT)).toBeNull();
  });

  it('reads a run it did not start against the file as it is now, and says so', async () => {
    const next = joinedPorts('20261024-0412-a7b3c');
    render(
      <App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={() => next} />,
    );
    await screen.findByTestId('node-stage-draft');

    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    startRunFromHeader();
    const panel = await screen.findByTestId('run-stage-panel');

    expect(panel.textContent).toContain('This run was started elsewhere');
  });
});

/** What a server that can stop a run lists, beside `extra`. */
const STOP_CAPABILITIES = [
  'createSession',
  'getWorkflow',
  'saveWorkflow',
  'checkWorkflow',
  'startRun',
  'getRun',
  'listAgents',
  'getRunEvents',
  'listRuns',
  'stopRun',
];

/** Opens the page on a server that can stop a run, and starts one. */
async function startStoppableRun(
  next: NextPorts,
  extra: readonly string[] = [],
) {
  const base = loaded(HELLO_DOCUMENT);
  const capabilities = [...STOP_CAPABILITIES, ...extra];
  render(
    <App
      load={settled(
        base.ok
          ? { ...base, workflow: { ...base.workflow, capabilities } }
          : base,
      )}
      nextPortsFor={() => next}
    />,
  );
  await screen.findByTestId('node-stage-draft');
  fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
  startRunFromHeader();
  await screen.findByTestId('run-stage-panel');
}

describe('App, the output a stage kept', () => {
  const KEPT = {
    size: 30,
    nextOffset: 30,
    records: [{ kind: 'final', text: 'Wrote DRAFT.md.' }],
    finished: true,
  };

  async function passDraft(extra: readonly string[]) {
    const events = new HeldEvents();
    const next = fakeNextPorts({
      readEvents: events.readEvents as NextPorts['readEvents'],
      readStageOutput: vi.fn(() => Promise.resolve(KEPT)),
    });
    await startStoppableRun(next, extra);
    await act(async () =>
      events.answer(eventsAnswer([passed(1, 'draft'), running(2, 'review')])),
    );
    fireEvent.click(screen.getByTestId('node-stage-draft'));
    return next;
  }

  it('reads it on a server that lists getStageOutput', async () => {
    const next = await passDraft(['getStageOutput']);

    expect(
      (await screen.findByTestId('run-kept-output')).textContent,
    ).toContain('Wrote DRAFT.md.');
    expect(next.readStageOutput).toHaveBeenCalledWith(
      expect.any(String),
      'draft',
      0,
      expect.anything(),
    );
  });

  it('asks nothing of a server that does not list it', async () => {
    const next = await passDraft([]);

    expect(screen.getByTestId('run-stage-panel').textContent).toContain(
      'draft',
    );
    expect(next.readStageOutput).not.toHaveBeenCalled();
    expect(screen.queryByTestId('run-kept-output')).toBeNull();
  });
});

async function pressStop() {
  await act(async () => {
    fireEvent.click(screen.getByTestId('run-stop'));
  });
}

const liveStatus = () => screen.getByTestId('run-live-status').textContent;

/**
 * Starts a run the way the page offers it: Run in the page header opens the
 * goal panel, and the Run inside that panel starts the run.
 */
function startRunFromHeader() {
  fireEvent.click(screen.getByTestId('run-open-goal'));
  fireEvent.click(screen.getByTestId('run-start'));
}

describe('placeTitle', () => {
  it('names the recipe in the title of the Runs place only', () => {
    expect(placeTitle('runs', 'hello')).toBe('Runs of hello');
    expect(placeTitle('runs', undefined)).toBe('Runs');
    expect(placeTitle('library', 'hello')).toBe('Library');
  });
});

describe('App', () => {
  it('shows "Workflow canvas" as the title until a workflow loads', () => {
    render(
      <App load={new Promise<LoadResult>(() => {})} nextPortsFor={ports} />,
    );

    const main = screen.getByRole('main');
    expect(
      within(main).getByRole('heading', {
        level: 1,
        name: 'Workflow canvas',
      }),
    ).toBeTruthy();
  });

  it('titles the page with the outcome of the recipe and its file name', async () => {
    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);

    const main = screen.getByRole('main');
    const title = await within(main).findByRole('heading', {
      level: 1,
      name: /Add a greeting to the README/,
    });

    expect(title.querySelector('.wf-title-file')?.textContent).toBe('hello');
  });

  it('titles the page with the outcome typed into the intent, and not with it once another recipe opens', async () => {
    const broken = {
      ...HELLO_DOCUMENT,
      name: 'broken-copy',
      text: 'format: konductor/1\nname: broken-copy\n',
      view: null,
    };
    const next = fakeNextPorts({
      listLibrary: async () => [
        {
          name: 'library/k-adversarial-pull-request-review',
          title: 'Adversarial pull request review',
          summary: 'Review a pull request.',
          status: 'ready',
        },
      ],
      copyLibrary: async () => broken,
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(
      <App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={() => next} />,
    );
    const main = screen.getByRole('main');
    await within(main).findByRole('heading', {
      level: 1,
      name: /Add a greeting to the README/,
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('node-intent'));
    });
    const outcome = within(
      screen.getByRole('tabpanel', { name: 'Properties' }),
    ).getByRole('textbox', { name: 'outcome' });
    await act(async () => {
      fireEvent.change(outcome, {
        target: { value: 'Say hello in the README' },
      });
    });
    expect(
      within(main).getByRole('heading', { level: 1 }).textContent,
    ).toContain('Say hello in the README');

    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Copy and edit Adversarial pull request review',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));
    // The copy's file does not parse, so the title falls back to its default
    // rather than keep the outcome typed into the recipe before it.
    const title = await within(main).findByRole('heading', {
      level: 1,
      name: /Workflow canvas/,
    });

    expect(title.textContent).not.toContain('Say hello in the README');
    confirm.mockRestore();
  });

  it('keeps "Workflow canvas" as the title when the load failed', async () => {
    render(
      <App
        load={settled(failed('The launch code is not valid.'))}
        nextPortsFor={ports}
      />,
    );

    await screen.findByText('The launch code is not valid.');
    expect(
      screen.getByRole('heading', { level: 1, name: 'Workflow canvas' }),
    ).toBeTruthy();
  });

  it('moves between Design and Run with the arrow keys, Home and End', () => {
    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);
    const designer = screen.getByRole('tab', { name: 'Design' });
    const execution = screen.getByRole('tab', { name: 'Run' });
    designer.focus();

    fireEvent.keyDown(designer, { key: 'ArrowRight' });
    expect(execution.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(execution);
    expect(screen.getByRole('tabpanel', { name: 'Run' })).toBeTruthy();

    fireEvent.keyDown(execution, { key: 'ArrowRight' });
    expect(designer.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(designer);

    fireEvent.keyDown(designer, { key: 'End' });
    expect(execution.getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(execution, { key: 'Home' });
    expect(designer.getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(designer, { key: 'ArrowLeft' });
    expect(execution.getAttribute('aria-selected')).toBe('true');
  });

  it('announces nothing while the workflow is loading', () => {
    render(
      <App load={new Promise<LoadResult>(() => {})} nextPortsFor={ports} />,
    );

    expect(screen.getByTestId('run-live-status').textContent).toBe('');
  });

  it('announces nothing to run when the load failed', async () => {
    render(
      <App
        load={settled(failed('The launch code is not valid.'))}
        nextPortsFor={ports}
      />,
    );

    await screen.findByText('The launch code is not valid.');
    expect(screen.getByTestId('run-live-status').textContent).toBe('');
  });

  it('announces the answer to an ask to stop in the one live region', async () => {
    const next = fakeNextPorts();
    await startStoppableRun(next);

    const regions = () =>
      document.querySelectorAll('[aria-live], [role="status"], [role="alert"]')
        .length;
    const before = regions();
    await pressStop();

    expect(next.stopRun).toHaveBeenCalledTimes(1);
    expect(liveStatus()).toBe(STOP_REQUESTED);
    expect(regions()).toBe(before);
  });

  it('announces the second ask to stop, not an older sentence', async () => {
    const next = fakeNextPorts({
      stopRun: vi
        .fn<NextPorts['stopRun']>()
        .mockResolvedValueOnce('requested')
        .mockReturnValueOnce(new Promise(() => undefined)),
    });
    await startStoppableRun(next);
    await pressStop();
    expect(liveStatus()).toBe(STOP_REQUESTED);

    await pressStop();

    expect(next.stopRun).toHaveBeenCalledTimes(2);
    expect(liveStatus()).toBe(STOP_ASKING);
  });

  it('lets a later Library sentence through once the stopped run has ended', async () => {
    const events = new HeldEvents();
    const next = fakeNextPorts({
      readEvents: events.readEvents as NextPorts['readEvents'],
      listLibrary: async () => [
        {
          name: 'library/k-adversarial-pull-request-review',
          title: 'Adversarial pull request review',
          summary: 'Review a pull request.',
          status: 'ready',
        },
      ],
      getLibrary: async () => ({ ...HELLO_DOCUMENT, extras: FAKE_EXTRAS }),
    });
    await startStoppableRun(next, [
      'listLibrary',
      'getLibraryWorkflow',
      'copyLibraryWorkflow',
    ]);
    await pressStop();
    await act(async () =>
      events.answer(eventsAnswer([passed(1, 'draft'), finished(2, 'passed')])),
    );
    await screen.findByTestId('run-open-goal');

    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Open Adversarial pull request review',
      }),
    );

    await vi.waitFor(() =>
      expect(liveStatus()).toBe(
        'Adversarial pull request review opened read-only.',
      ),
    );
  });

  it('announces nothing before a run is started', async () => {
    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);
    await screen.findByTestId('node-stage-draft');

    expect(screen.getByTestId('run-live-status').textContent).toBe('');
  });

  it.each([
    {
      when: 'the workflow file is missing',
      document: { ...HELLO_DOCUMENT, text: null, hash: null, view: null },
      shown: 'The recipe has no file yet.',
    },
    {
      when: 'the workflow file is not valid',
      document: {
        ...HELLO_DOCUMENT,
        text: 'format: nope\n',
        view: null,
        diagnostics: [
          {
            message: 'The format is not known.',
            line: 1,
            path: 'format',
            severity: 'error' as const,
          },
        ],
      },
      shown: 'The format is not known.',
    },
  ])('announces nothing to run when $when', async ({ document, shown }) => {
    render(<App load={settled(loaded(document))} nextPortsFor={ports} />);

    await screen.findByText(shown, { exact: false });
    expect(screen.getByTestId('run-live-status').textContent).toBe('');
  });

  it.each([
    {
      when: 'the root file is missing',
      document: { ...HELLO_DOCUMENT, text: null, hash: null, view: null },
    },
    {
      when: 'the root file is invalid',
      document: {
        ...HELLO_DOCUMENT,
        text: 'format: nope\n',
        view: null,
        diagnostics: [
          {
            message: 'The format is not known.',
            line: 1,
            path: 'format',
            severity: 'error' as const,
          },
        ],
      },
    },
  ])('opens Library when $when', async ({ document }) => {
    const next = fakeNextPorts({
      listLibrary: async () => [
        {
          name: 'library/k-adversarial-pull-request-review',
          title: 'Adversarial pull request review',
          summary: 'Review a pull request.',
          status: 'ready',
        },
      ],
    });
    render(<App load={settled(loaded(document))} nextPortsFor={() => next} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Library' }));

    expect(
      await screen.findByText('Adversarial pull request review'),
    ).toBeTruthy();
  });

  it('lets Tab reach only the selected view in the switch', () => {
    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);

    expect(
      screen.getByRole('tab', { name: 'Design' }).getAttribute('tabindex'),
    ).toBe('0');
    expect(
      screen.getByRole('tab', { name: 'Run' }).getAttribute('tabindex'),
    ).toBe('-1');
  });

  it('renders the Design and Run views with Design selected', () => {
    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);

    expect(
      screen.getByRole('tab', { name: 'Design' }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(
      screen.getByRole('tab', { name: 'Run' }).getAttribute('aria-selected'),
    ).toBe('false');
  });

  it('shows workflow state and Save in the page header, the flow check on the floor bar', async () => {
    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);
    await screen.findByTestId('node-stage-draft');

    const header = screen.getByTestId('save-status').closest('div')!;
    expect(screen.getByTestId('save-status').textContent).toBe('No changes');
    expect(within(header).queryByTestId('yaml-check-status')).toBeNull();
    expect(
      within(screen.getByTestId('floor-bar')).getByTestId('yaml-check-status')
        .textContent,
    ).toContain('Not checked yet');
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();

    fireEvent.change(screen.getByTestId('yaml-text'), {
      target: { value: `${HELLO_DOCUMENT.text}# changed\n` },
    });
    expect(screen.getByTestId('save-status').textContent).toBe(
      'Unsaved changes',
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('shows that the workflow is loading until the load settles', async () => {
    let finish: (result: LoadResult) => void = () => {};
    const pending = new Promise<LoadResult>((resolve) => {
      finish = resolve;
    });
    render(<App load={pending} nextPortsFor={ports} />);
    expect(screen.getByText('Loading the recipe')).toBeTruthy();

    finish(loaded(HELLO_DOCUMENT));

    expect(await screen.findByTestId('node-stage-draft')).toBeTruthy();
    expect(screen.queryByText('Loading the recipe')).toBeNull();
  });

  it('draws the workflow on the Design view', async () => {
    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);

    expect(await screen.findByTestId('node-stage-draft')).toBeTruthy();
  });

  it('shows the error on the Design view when the load failed', async () => {
    render(
      <App
        load={settled(failed('The launch code is not valid.'))}
        nextPortsFor={ports}
      />,
    );

    expect(
      await screen.findByText('The launch code is not valid.'),
    ).toBeTruthy();
  });

  it('offers Run, with the Goal box behind it, in the page header', async () => {
    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);
    await screen.findByTestId('node-stage-draft');

    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));

    // The goal and the control that starts a run are in the header, not in
    // the view: the view is the floor of the run.
    const panel = screen.getByRole('tabpanel', { name: 'Run' });
    expect(within(panel).queryByLabelText('Goal')).toBeNull();
    fireEvent.click(await screen.findByTestId('run-open-goal'));
    expect(screen.getByLabelText('Goal')).toBeTruthy();
    expect(screen.getByTestId('run-start')).toBeTruthy();
  });

  it('names what is opening in the unsaved-changes question', async () => {
    const next = fakeNextPorts({
      listLibrary: async () => [
        {
          name: 'library/k-adversarial-pull-request-review',
          title: 'Adversarial pull request review',
          summary: 'Review a pull request.',
          status: 'ready',
        },
      ],
    });
    const asked: string[] = [];
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockImplementation((message?: string) => {
        asked.push(String(message));
        return false;
      });
    render(
      <App
        load={settled(loaded(HELLO_DOCUMENT, acceptingEdits()))}
        nextPortsFor={() => next}
      />,
    );
    await screen.findByTestId('node-stage-draft');
    // An unsaved edit, so the page has something to ask about.
    fireEvent.change(screen.getByTestId('yaml-text'), {
      target: { value: `${HELLO_TEXT}# a change of my own\n` },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Copy and edit Adversarial pull request review',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByRole('button', { name: 'New recipe' }));
    const wizard = screen.getByRole('dialog', { name: /New recipe: Step/ });
    fireEvent.change(within(wizard).getByLabelText('Recipe name'), {
      target: { value: 'my-recipe' },
    });
    fireEvent.change(within(wizard).getByLabelText('Outcome'), {
      target: { value: 'Ship the change' },
    });
    fireEvent.click(within(wizard).getByRole('button', { name: 'Next' }));
    fireEvent.click(within(wizard).getByRole('button', { name: 'Create' }));

    expect(asked).toEqual([
      'Opening the copy drops unsaved changes. Continue?',
      'Opening the new recipe drops unsaved changes. Continue?',
    ]);
    confirm.mockRestore();
  });

  it('opens a library copy in Design as an editable workflow', async () => {
    const copy = {
      ...HELLO_DOCUMENT,
      name: 'review-copy',
      text:
        HELLO_DOCUMENT.text?.replace('name: hello', 'name: review-copy') ??
        null,
      view: HELLO_DOCUMENT.view && {
        ...HELLO_DOCUMENT.view,
        name: 'review-copy',
      },
    };
    const next = fakeNextPorts({
      listLibrary: async () => [
        {
          name: 'library/k-adversarial-pull-request-review',
          title: 'Adversarial pull request review',
          summary: 'Review a pull request.',
          status: 'ready',
        },
      ],
      copyLibrary: async () => copy,
    });
    render(
      <App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={() => next} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Library' }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Copy and edit Adversarial pull request review',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: /review-copy/ }),
    ).toBeTruthy();
    const designTab = screen.getByRole('tab', { name: 'Design' });
    expect(designTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(designTab);
    expect(screen.getByTestId('yaml-text').hasAttribute('readonly')).toBe(
      false,
    );
  });

  it('disables Library copies while the current run is active', async () => {
    const next = fakeNextPorts({
      listLibrary: async () => [
        {
          name: 'library/k-adversarial-pull-request-review',
          title: 'Adversarial pull request review',
          summary: 'Review a pull request.',
          status: 'ready',
        },
      ],
    });
    render(
      <App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={() => next} />,
    );
    fireEvent.click(await screen.findByRole('tab', { name: 'Run' }));
    startRunFromHeader();
    await vi.waitFor(() => expect(next.startRun).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    const copyAndEdit = await screen.findByRole('button', {
      name: 'Copy and edit Adversarial pull request review',
    });
    expect(copyAndEdit.getAttribute('aria-disabled')).toBe('true');
    expect((copyAndEdit as HTMLButtonElement).disabled).toBe(false);
  });

  it('drops the old run, history, and check source after copying', async () => {
    let root = 'hello';
    let remembered: string | undefined;
    const runMemory = {
      recall: () => remembered,
      remember: (runId: string) => {
        remembered = runId;
      },
      forget: () => {
        remembered = undefined;
      },
    };
    const validate = vi.fn(async (request: { name?: string; text: string }) => {
      void request;
      return {
        errors: 0,
        warnings: 0,
        infos: 0,
        view: null,
        diagnostics: [],
      };
    });
    const copy = {
      ...HELLO_DOCUMENT,
      name: 'review-copy',
      view: HELLO_DOCUMENT.view && {
        ...HELLO_DOCUMENT.view,
        name: 'review-copy',
      },
    };
    const next = fakeNextPorts({
      validate,
      listLibrary: async () => [
        {
          name: 'library/k-adversarial-pull-request-review',
          title: 'Adversarial pull request review',
          summary: 'Review a pull request.',
          status: 'ready',
        },
      ],
      listRuns: async () =>
        root === 'hello'
          ? [
              {
                run_id: '20261024-0412-a7b3c',
                started_at: '2026-10-24T04:12:05Z',
                status: 'passed',
                goal: 'Old goal',
                goal_truncated: false,
              },
            ]
          : [],
      copyLibrary: async () => {
        root = 'review-copy';
        return copy;
      },
    });
    render(
      <App
        load={settled(loaded(HELLO_DOCUMENT))}
        runMemory={runMemory}
        nextPortsFor={() => next}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Library' }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Copy and edit Adversarial pull request review',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));
    await screen.findByRole('heading', { level: 1, name: /review-copy/ });
    expect(screen.getByTestId('run-live-status').textContent).toBe(
      'k-adversarial-pull-request-review-copy created and opened.',
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));

    expect(await screen.findByTestId('run-stages-only')).toBeTruthy();
    expect(remembered).toBeUndefined();
    expect(validate.mock.calls.map(([request]) => request.name)).toContain(
      'review-copy',
    );
  });

  it('blocks edits and runs when a committed copy cannot be reconciled', async () => {
    const uncertain = new ApiError(
      'Reload the page before editing or running anything.',
      200,
      ROOT_UNCERTAIN_CODE,
    );
    const next = fakeNextPorts({
      listLibrary: async () => [
        {
          name: 'library/k-adversarial-pull-request-review',
          title: 'Adversarial pull request review',
          summary: 'Review a pull request.',
          status: 'ready',
        },
      ],
      copyLibrary: async () => Promise.reject(uncertain),
    });
    render(
      <App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={() => next} />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Library' }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Copy and edit Adversarial pull request review',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));

    expect((await screen.findByText(uncertain.message)).textContent).toBe(
      uncertain.message,
    );
    expect(screen.queryByTestId('yaml-text')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    expect(screen.queryByLabelText('Goal')).toBeNull();
  });

  it('says a run uses the saved recipe when Design has unsaved changes', async () => {
    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);
    await screen.findByTestId('node-stage-draft');
    fireEvent.change(screen.getByTestId('yaml-text'), {
      target: { value: 'name: hello\n' },
    });

    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));

    expect(screen.getByTestId('unsaved-note').textContent).toContain(
      'A run uses the saved recipe',
    );
  });

  it('keeps the loaded workflow when the views are switched back and forth', async () => {
    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);
    await screen.findByTestId('node-stage-draft');

    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));

    expect(screen.getByTestId('node-stage-draft')).toBeTruthy();
    expect(screen.queryByText('Loading the recipe')).toBeNull();
  });

  it('shows the product, places and theme control in the top bar', () => {
    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);

    expect(screen.getByText('Konductor')).toBeTruthy();
    const places = screen.getByRole('navigation', { name: 'Places' });
    expect(
      within(places)
        .getByRole('button', { name: 'Canvas' })
        .getAttribute('aria-current'),
    ).toBe('page');
    expect(
      within(places).getByRole('button', { name: 'Library' }),
    ).toBeTruthy();
    expect(within(places).getByRole('button', { name: 'Runs' })).toBeTruthy();
    expect(themeButton('light').textContent).toBe('Theme: light');
    expect(themeButton('light').getAttribute('aria-label')).toBe(
      'Theme: light. Switch to dark',
    );
  });

  it('opens the goal of a run from Run in Design, once', async () => {
    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);
    await screen.findByTestId('node-stage-draft');

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Run: open the goal of a run in the Run view',
      }),
    );

    expect(
      screen.getByRole('tab', { name: 'Run' }).getAttribute('aria-selected'),
    ).toBe('true');
    const panel = screen.getByTestId('run-goal-panel');
    expect(within(panel).getByRole('textbox', { name: 'Goal' })).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));

    expect(screen.queryByTestId('run-goal-panel')).toBeNull();
  });

  it('opens the Runs place, with its own breadcrumb and no view switch', async () => {
    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);
    await screen.findByTestId('node-stage-draft');

    fireEvent.click(screen.getByRole('button', { name: 'Runs' }));

    expect(
      screen.getByRole('region', { name: 'Past runs of this recipe' }),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Runs of hello',
    );
    expect(screen.queryByRole('tab', { name: 'Design' })).toBeNull();
    const trail = screen.getByRole('navigation', { name: 'Breadcrumbs' });
    expect(within(trail).getByText('Runs')).toBeTruthy();
  });

  it('ends a past run whose events stay quiet once the read of the run says it passed', async () => {
    const events = new HeldEvents();
    const next = fakeNextPorts({
      readEvents: events.readEvents as NextPorts['readEvents'],
      listRuns: vi.fn(() =>
        Promise.resolve([
          {
            run_id: '20261024-0412-a7b3c',
            started_at: '2026-10-24T04:12:05Z',
            status: 'passed' as const,
            goal: 'Add a greeting to the README',
            goal_truncated: false,
          },
        ]),
      ),
      readRunState: vi.fn(() =>
        Promise.resolve({
          ok: true as const,
          state: runStateOf(
            { draft: { status: 'passed' }, review: { status: 'passed' } },
            { status: 'passed', exitCode: 0 },
          ),
        }),
      ),
    });
    render(
      <App
        load={settled(loaded(HELLO_DOCUMENT))}
        nextPortsFor={() => next}
        scheduler={new EventWaits()}
      />,
    );
    await screen.findByTestId('node-stage-draft');
    fireEvent.click(screen.getByRole('button', { name: 'Runs' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Open run / }));

    // Three quiet answers, then the one more read after the run read.
    for (let i = 0; i < 4; i += 1) {
      await vi.waitFor(() => expect(events.waiting).toBe(true));
      await act(async () => events.answer(eventsAnswer([])));
    }

    expect(next.readRunState).toHaveBeenCalled();
    expect(screen.getByTestId('node-stage-review').textContent).toContain(
      'Passed',
    );
  });

  it('comes back to the canvas view it left from', async () => {
    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);
    await screen.findByTestId('node-stage-draft');
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    fireEvent.click(screen.getByRole('button', { name: 'Runs' }));

    fireEvent.click(screen.getByRole('button', { name: 'Canvas' }));

    expect(
      screen.getByRole('tab', { name: 'Run' }).getAttribute('aria-selected'),
    ).toBe('true');
  });

  it('shows the breadcrumb Recipes > the open recipe, with no dead link', async () => {
    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);

    const trail = await screen.findByRole('navigation', {
      name: 'Breadcrumbs',
    });
    expect(within(trail).getByText('Recipes')).toBeTruthy();
    expect(
      (await within(trail).findByText('hello')).closest('[aria-current]'),
    ).toBeTruthy();
    expect(within(trail).queryAllByRole('link')).toEqual([]);
  });

  it('switches to the dark mode, remembers it and switches back', () => {
    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);

    fireEvent.click(themeButton('light'));

    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem(MODE_STORAGE_KEY)).toBe('dark');
    expect(themeButton('dark').textContent).toBe('Theme: dark');

    fireEvent.click(themeButton('dark'));

    expect(document.documentElement.dataset.theme).toBe('light');
    expect(themeButton('light').textContent).toBe('Theme: light');
    expect(window.localStorage.getItem(MODE_STORAGE_KEY)).toBe('light');
  });

  it('starts in the mode that was saved', () => {
    window.localStorage.setItem(MODE_STORAGE_KEY, 'dark');

    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);

    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(themeButton('dark').textContent).toBe('Theme: dark');
  });

  it('does not save a mode that nobody chose', () => {
    render(<App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={ports} />);

    expect(window.localStorage.getItem(MODE_STORAGE_KEY)).toBeNull();
  });
});

describe('App and the risk of opening another workflow', () => {
  it('has nothing at risk before anything is changed or run', async () => {
    const swapRisk = createSwapRisk();
    render(
      <App
        load={settled(loaded(HELLO_DOCUMENT))}
        swapRisk={swapRisk}
        nextPortsFor={ports}
      />,
    );
    await screen.findByTestId('node-stage-draft');

    expect(swapRisk.get()).toEqual({ draft: false, run: false });
  });

  it('reports unsaved changes in the Design view', async () => {
    const swapRisk = createSwapRisk();
    render(
      <App
        load={settled(loaded(HELLO_DOCUMENT))}
        swapRisk={swapRisk}
        nextPortsFor={ports}
      />,
    );
    await screen.findByTestId('node-stage-draft');

    fireEvent.change(screen.getByTestId('yaml-text'), {
      target: { value: 'name: hello\n' },
    });

    expect(swapRisk.get()).toEqual({ draft: true, run: false });
  });
});

describe('App, the start screen of a freshly opened page', () => {
  const READY_ENTRY = {
    name: 'library/k-adversarial-pull-request-review',
    title: 'Adversarial pull request review',
    summary: 'Review a pull request.',
    status: 'ready' as const,
  };

  function renamed(name: string) {
    return {
      ...HELLO_DOCUMENT,
      name,
      view: HELLO_DOCUMENT.view && { ...HELLO_DOCUMENT.view, name },
    };
  }

  function openFresh(next: NextPorts = fakeNextPorts()) {
    render(
      <App
        load={settled(loaded(HELLO_DOCUMENT))}
        startScreen
        nextPortsFor={() => next}
      />,
    );
    return next;
  }

  const startHeading = () =>
    screen.findByRole('heading', {
      level: 1,
      name: 'How do you want to start?',
    });

  async function copyThroughLibrary(choice: string) {
    await startHeading();
    fireEvent.click(screen.getByRole('button', { name: choice }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: `${choice === 'Start from Library' ? 'Copy and run' : 'Copy and edit'} ${READY_ENTRY.title}`,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));
    await screen.findByRole('heading', { level: 1, name: /review-copy/ });
  }

  const libraryPorts = () =>
    fakeNextPorts({
      listLibrary: async () => [READY_ENTRY],
      copyLibrary: async () => renamed('review-copy'),
    });

  it('asks how to start in place of the canvas', async () => {
    openFresh();
    await startHeading();
    expect(screen.queryByRole('tab', { name: 'Design' })).toBeNull();
    expect(screen.queryByTestId('node-stage-draft')).toBeNull();
  });

  it('opens the recipe the page opened on when it is kept', async () => {
    openFresh();
    await startHeading();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing hello' }));

    expect(await screen.findByTestId('node-stage-draft')).toBeTruthy();
    const designTab = screen.getByRole('tab', { name: 'Design' });
    expect(designTab.getAttribute('aria-selected')).toBe('true');
  });

  it('opens a blank recipe on Design once it is named', async () => {
    const next = openFresh(
      fakeNextPorts({
        createWorkflow: vi.fn(async () => renamed('my-recipe')),
      }),
    );
    await startHeading();
    fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
    fireEvent.change(
      within(
        screen.getByRole('dialog', { name: 'Blank recipe' }),
      ).getByLabelText('Recipe name'),
      { target: { value: 'my-recipe' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: /my-recipe/ }),
    ).toBeTruthy();
    expect(next.createWorkflow).toHaveBeenCalledWith(
      'my-recipe',
      expect.stringContaining('name: my-recipe'),
    );
    const designTab = screen.getByRole('tab', { name: 'Design' });
    expect(designTab.getAttribute('aria-selected')).toBe('true');
  });

  it('lands a Library copy on Design', async () => {
    openFresh(libraryPorts());
    await copyThroughLibrary('Copy from Library');

    const designTab = screen.getByRole('tab', { name: 'Design' });
    expect(designTab.getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByText('Trust it before the first run')).toBeNull();
  });

  it('lands a Library start on Run, with the command that trusts the copy', async () => {
    openFresh(libraryPorts());
    await copyThroughLibrary('Start from Library');

    const runTab = screen.getByRole('tab', { name: 'Run' });
    expect(runTab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('Trust it before the first run')).toBeTruthy();
    expect(screen.getByText('konductor flow trust review-copy')).toBeTruthy();
    expect(
      screen.getByText(/press Run and answer y in the flow view terminal/),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy command' })).toBeTruthy();
  });

  it('closes the trust note when it is dismissed', async () => {
    openFresh(libraryPorts());
    await copyThroughLibrary('Start from Library');
    expect(screen.getByText('Trust it before the first run')).toBeTruthy();

    const dismiss = screen.getByRole('button', {
      name: 'Dismiss the trust note',
    });
    dismiss.focus();
    fireEvent.click(dismiss);

    expect(screen.queryByText('Trust it before the first run')).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('tab', { name: 'Run' }),
    );
  });

  it('lands a later Library copy on Design after a Library start', async () => {
    openFresh(libraryPorts());
    await copyThroughLibrary('Start from Library');
    const places = screen.getByRole('navigation', { name: 'Places' });
    fireEvent.click(within(places).getByRole('button', { name: 'Library' }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: `Copy and edit ${READY_ENTRY.title}`,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));

    await vi.waitFor(() =>
      expect(
        screen
          .getByRole('tab', { name: 'Design' })
          .getAttribute('aria-selected'),
      ).toBe('true'),
    );
    expect(screen.queryByText('Trust it before the first run')).toBeNull();
  });

  it('lands a Library copy on Design once the recipe was kept after Start from Library', async () => {
    openFresh(libraryPorts());
    await startHeading();
    fireEvent.click(screen.getByRole('button', { name: 'Start from Library' }));
    await screen.findByRole('button', {
      name: `Copy and run ${READY_ENTRY.title}`,
    });
    const places = screen.getByRole('navigation', { name: 'Places' });
    fireEvent.click(within(places).getByRole('button', { name: 'Canvas' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Keep editing hello' }),
    );
    await screen.findByTestId('node-stage-draft');
    fireEvent.click(within(places).getByRole('button', { name: 'Library' }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: `Copy and edit ${READY_ENTRY.title}`,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));

    await screen.findByRole('heading', { level: 1, name: /review-copy/ });
    expect(
      screen.getByRole('tab', { name: 'Design' }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(screen.queryByText('Trust it before the first run')).toBeNull();
  });

  it('lands a Library copy on Design after leaving the Library that Start from Library opened', async () => {
    openFresh(libraryPorts());
    await startHeading();
    fireEvent.click(screen.getByRole('button', { name: 'Start from Library' }));
    await screen.findByRole('button', {
      name: `Copy and run ${READY_ENTRY.title}`,
    });
    const places = screen.getByRole('navigation', { name: 'Places' });
    fireEvent.click(within(places).getByRole('button', { name: 'Canvas' }));
    await startHeading();
    fireEvent.click(within(places).getByRole('button', { name: 'Library' }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: `Copy and edit ${READY_ENTRY.title}`,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));

    await screen.findByRole('heading', { level: 1, name: /review-copy/ });
    expect(
      screen.getByRole('tab', { name: 'Design' }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(screen.queryByText('Trust it before the first run')).toBeNull();
  });

  it('opens a New recipe on Design even after Start from Library', async () => {
    openFresh(
      fakeNextPorts({
        listLibrary: async () => [READY_ENTRY],
        createWorkflow: async () => renamed('my-recipe'),
      }),
    );
    await startHeading();
    fireEvent.click(screen.getByRole('button', { name: 'Start from Library' }));
    fireEvent.click(await screen.findByRole('button', { name: 'New recipe' }));
    const wizard = screen.getByRole('dialog', { name: /New recipe: Step/ });
    fireEvent.change(within(wizard).getByLabelText('Recipe name'), {
      target: { value: 'my-recipe' },
    });
    fireEvent.change(within(wizard).getByLabelText('Outcome'), {
      target: { value: 'Ship the change' },
    });
    fireEvent.click(within(wizard).getByRole('button', { name: 'Next' }));
    fireEvent.click(within(wizard).getByRole('button', { name: 'Create' }));
    await screen.findByRole('heading', { level: 1, name: /my-recipe/ });

    const designTab = screen.getByRole('tab', { name: 'Design' });
    expect(designTab.getAttribute('aria-selected')).toBe('true');
  });

  it('moves focus to the Design tab when the recipe is kept', async () => {
    openFresh();
    await startHeading();
    const keep = screen.getByRole('button', { name: 'Keep editing hello' });
    keep.focus();
    fireEvent.click(keep);
    await screen.findByTestId('node-stage-draft');

    expect(document.activeElement).toBe(
      screen.getByRole('tab', { name: 'Design' }),
    );
  });

  it('moves focus to the Library place from a Library choice', async () => {
    openFresh(libraryPorts());
    await startHeading();
    const choice = screen.getByRole('button', { name: 'Copy from Library' });
    choice.focus();
    fireEvent.click(choice);
    await screen.findByRole('button', {
      name: `Copy and edit ${READY_ENTRY.title}`,
    });

    const places = screen.getByRole('navigation', { name: 'Places' });
    expect(document.activeElement).toBe(
      within(places).getByRole('button', { name: 'Library' }),
    );
  });

  const GREYED_STARTS = [
    'Start blank',
    'Copy from Library',
    'Start from Library',
  ];

  const keepGreyed = () =>
    screen
      .getByRole('button', { name: 'Keep editing hello' })
      .getAttribute('aria-disabled');

  it('greys every start the server cannot serve, but not Keep editing', async () => {
    const base = loaded(HELLO_DOCUMENT);
    const load = settled(
      base.ok
        ? { ...base, workflow: { ...base.workflow, capabilities: [] } }
        : base,
    );
    render(
      <App load={load} startScreen nextPortsFor={() => fakeNextPorts()} />,
    );
    await startHeading();
    for (const name of GREYED_STARTS) {
      expect(
        screen.getByRole('button', { name }).getAttribute('aria-disabled'),
      ).toBe('true');
    }
    expect(keepGreyed()).toBeNull();
  });

  it('greys both Library starts when the server cannot copy from the Library', async () => {
    const base = loaded(HELLO_DOCUMENT);
    const load = settled(
      base.ok
        ? {
            ...base,
            workflow: {
              ...base.workflow,
              capabilities: [
                'listLibrary',
                'getLibraryWorkflow',
                'createWorkflow',
                'listAgents',
              ],
            },
          }
        : base,
    );
    render(
      <App load={load} startScreen nextPortsFor={() => fakeNextPorts()} />,
    );
    await startHeading();
    for (const name of ['Copy from Library', 'Start from Library']) {
      expect(
        screen.getByRole('button', { name }).getAttribute('aria-disabled'),
      ).toBe('true');
    }
    expect(
      screen
        .getByRole('button', { name: 'Start blank' })
        .getAttribute('aria-disabled'),
    ).toBeNull();
  });

  it('greys every start while a run is active, but not Keep editing', async () => {
    render(
      <App
        load={settled(loaded(HELLO_DOCUMENT))}
        startScreen
        runMemory={{
          recall: () => '20261024-0412-a7b3c',
          remember: () => undefined,
          forget: () => undefined,
        }}
        nextPortsFor={() => fakeNextPorts()}
      />,
    );
    await startHeading();
    await vi.waitFor(() => {
      for (const name of GREYED_STARTS) {
        expect(
          screen.getByRole('button', { name }).getAttribute('aria-disabled'),
        ).toBe('true');
      }
    });
    expect(keepGreyed()).toBeNull();
  });

  it('comes back to the start screen from the Library until a choice is made', async () => {
    openFresh(libraryPorts());
    await startHeading();
    fireEvent.click(screen.getByRole('button', { name: 'Start from Library' }));
    await screen.findByRole('heading', { level: 1, name: 'Library' });
    const places = screen.getByRole('navigation', { name: 'Places' });
    fireEvent.click(within(places).getByRole('button', { name: 'Canvas' }));

    expect(await startHeading()).toBeTruthy();
  });

  const EVERY_OTHER_OPERATION = [
    'getWorkflow',
    'saveWorkflow',
    'checkWorkflow',
    'createWorkflow',
    'startRun',
    'getRun',
    'getRunEvents',
    'listRuns',
    'listAgents',
    'listLibrary',
    'getLibraryWorkflow',
    'copyLibraryWorkflow',
  ];

  const MINE = {
    name: 'mine',
    scope: 'user' as const,
    path: '~/.konductor/workflows/mine.yml',
  };

  function openWith(
    over: { capabilities?: readonly string[]; projectRoot?: string },
    next: NextPorts,
  ) {
    const base = loaded(HELLO_DOCUMENT);
    const load = settled(
      base.ok ? { ...base, workflow: { ...base.workflow, ...over } } : base,
    );
    const { container } = render(
      <App load={load} startScreen nextPortsFor={() => next} />,
    );
    return container;
  }

  it('shows the project folder the session names in the top bar, as text', async () => {
    const container = openWith({ projectRoot: '~/work/app' }, fakeNextPorts());
    await startHeading();
    const line = container.querySelector('.wf-project');
    expect(line?.textContent).toBe('Project: ~/work/app');
    expect(line?.querySelector('input, button, a')).toBeNull();
  });

  it('shows no project line for a session that names none', async () => {
    const container = openWith({}, fakeNextPorts());
    await startHeading();
    expect(container.querySelector('.wf-project')).toBeNull();
  });

  it("keeps today's Open yours on a server that cannot list your recipes", async () => {
    const next = fakeNextPorts({ listWorkflows: vi.fn(async () => [MINE]) });
    openWith({ capabilities: EVERY_OTHER_OPERATION }, next);
    await startHeading();
    expect(
      screen.getByText(
        'Keep working on hello, the recipe this page opened on.',
      ),
    ).toBeTruthy();
    expect(next.listWorkflows).not.toHaveBeenCalled();
    expect(screen.queryByText('mine')).toBeNull();
  });

  it('shows the command for each recipe on a server that lists but cannot open', async () => {
    const next = fakeNextPorts({ listWorkflows: vi.fn(async () => [MINE]) });
    openWith(
      { capabilities: [...EVERY_OTHER_OPERATION, 'listWorkflows'] },
      next,
    );
    expect(await screen.findByText('konductor flow view mine')).toBeTruthy();
    expect(next.openWorkflow).not.toHaveBeenCalled();
  });

  it('opens one of your recipes on Design', async () => {
    const next = fakeNextPorts({
      listWorkflows: vi.fn(async () => [MINE]),
      openWorkflow: vi.fn(async () => renamed('mine')),
    });
    openWith({}, next);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open mine, all projects' }),
    );

    await screen.findByRole('heading', { level: 1, name: /mine/ });
    expect(next.openWorkflow).toHaveBeenCalledWith('mine');
    const designTab = screen.getByRole('tab', { name: 'Design' });
    expect(designTab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('run-live-status').textContent).toBe(
      'mine opened.',
    );
  });

  it('holds every other start choice and the places still while an open is in flight', async () => {
    const next = fakeNextPorts({
      listWorkflows: vi.fn(async () => [MINE]),
      openWorkflow: vi.fn(() => new Promise<never>(() => undefined)),
    });
    openWith({}, next);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open mine, all projects' }),
    );

    for (const name of [
      'Keep editing hello',
      'Start blank',
      'Copy from Library',
      'Start from Library',
    ]) {
      expect(
        screen.getByRole('button', { name }).getAttribute('aria-disabled'),
        name,
      ).toBe('true');
    }
    const places = screen.getByRole('navigation', { name: 'Places' });
    for (const name of ['Library', 'Canvas', 'Runs']) {
      expect(
        within(places).getByRole('button', { name }).hasAttribute('disabled'),
        name,
      ).toBe(true);
    }
  });

  it('opens one of your recipes from the Library once the start screen is gone', async () => {
    const next = fakeNextPorts({
      listWorkflows: vi.fn(async () => [MINE]),
      openWorkflow: vi.fn(async () => renamed('mine')),
    });
    openWith({}, next);
    await startHeading();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing hello' }));
    const places = screen.getByRole('navigation', { name: 'Places' });
    fireEvent.click(within(places).getByRole('button', { name: 'Library' }));

    expect(await screen.findByRole('heading', { name: 'Yours' })).toBeTruthy();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open mine, all projects' }),
    );

    await screen.findByRole('heading', { level: 1, name: /mine/ });
    expect(next.openWorkflow).toHaveBeenCalledWith('mine');
    expect(
      screen.getByRole('tab', { name: 'Design' }).getAttribute('aria-selected'),
    ).toBe('true');
  });

  it('holds the Library actions still while one of yours opens from the Library', async () => {
    const next = fakeNextPorts({
      listWorkflows: vi.fn(async () => [MINE]),
      openWorkflow: vi.fn(() => new Promise<never>(() => undefined)),
    });
    openWith({}, next);
    await startHeading();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing hello' }));
    const places = screen.getByRole('navigation', { name: 'Places' });
    fireEvent.click(within(places).getByRole('button', { name: 'Library' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open mine, all projects' }),
    );

    expect(
      screen
        .getByRole('button', { name: 'New recipe' })
        .getAttribute('aria-disabled'),
    ).toBe('true');
  });

  it('greys your recipes in the Library while a run is active', async () => {
    const next = fakeNextPorts({ listWorkflows: vi.fn(async () => [MINE]) });
    render(
      <App load={settled(loaded(HELLO_DOCUMENT))} nextPortsFor={() => next} />,
    );
    fireEvent.click(await screen.findByRole('tab', { name: 'Run' }));
    startRunFromHeader();
    await vi.waitFor(() => expect(next.startRun).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));

    const mine = await screen.findByRole('button', {
      name: 'Open mine, all projects',
    });
    expect(mine.getAttribute('aria-disabled')).toBe('true');
  });
});

const HALTED_ID = '20261024-0412-a7b3c';
const NEW_ID = '20261024-0501-k3m9q';

const RESUME_CAPABILITIES = [
  'createSession',
  'getWorkflow',
  'saveWorkflow',
  'checkWorkflow',
  'startRun',
  'getRun',
  'listAgents',
  'getRunEvents',
  'listRuns',
  'stopRun',
  'resumeRun',
  'listLibrary',
  'getLibraryWorkflow',
  'copyLibraryWorkflow',
];

describe('App, a resume answered after another recipe opened', () => {
  it('does not follow the old recipe run in the new recipe', async () => {
    let root = 'hello';
    let remembered: string | undefined;
    const runMemory = {
      recall: () => remembered,
      remember: (runId: string) => {
        remembered = runId;
      },
      forget: () => {
        remembered = undefined;
      },
    };
    let answer: (resumed: Resumed) => void = () => {};
    const events = new HeldEvents();
    const copy = {
      ...HELLO_DOCUMENT,
      name: 'review-copy',
      view: HELLO_DOCUMENT.view && {
        ...HELLO_DOCUMENT.view,
        name: 'review-copy',
      },
    };
    const next = fakeNextPorts({
      readEvents: events.readEvents as NextPorts['readEvents'],
      listLibrary: async () => [
        {
          name: 'library/k-adversarial-pull-request-review',
          title: 'Adversarial pull request review',
          summary: 'Review a pull request.',
          status: 'ready',
        },
      ],
      listRuns: async () =>
        root === 'hello'
          ? [
              {
                run_id: HALTED_ID,
                started_at: '2026-10-24T04:12:05Z',
                status: 'halted',
                goal: 'Old goal',
                goal_truncated: false,
              },
            ]
          : [],
      copyLibrary: async () => {
        root = 'review-copy';
        return copy;
      },
      resumeRun: vi.fn(
        () =>
          new Promise<Resumed>((ok) => {
            answer = ok;
          }),
      ),
    });
    const base = loaded(HELLO_DOCUMENT);
    render(
      <App
        load={Promise.resolve(
          base.ok
            ? {
                ...base,
                workflow: {
                  ...base.workflow,
                  capabilities: RESUME_CAPABILITIES,
                },
              }
            : base,
        )}
        runMemory={runMemory}
        nextPortsFor={() => next}
        scheduler={new EventWaits()}
      />,
    );
    await screen.findByTestId('node-stage-draft');
    fireEvent.click(screen.getByRole('button', { name: 'Runs' }));
    fireEvent.click(
      await screen.findByRole('button', { name: `Open run ${HALTED_ID}` }),
    );
    await vi.waitFor(() => expect(events.waiting).toBe(true));
    await act(async () =>
      events.answer(
        eventsAnswer(
          [
            passed(1, 'draft'),
            blocked(2, 'review', 'STOPPED'),
            finished(3, 'halted'),
          ],
          { done: true },
        ),
      ),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    expect(next.resumeRun).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Copy and edit Adversarial pull request review',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));
    await screen.findByRole('heading', { level: 1, name: /review-copy/ });

    await act(async () => answer({ runId: NEW_ID, resumedFrom: HALTED_ID }));
    // Said in the live region, since the Runs place that asked is gone.
    expect(screen.getByTestId('run-live-status').textContent).toBe(
      `Run ${HALTED_ID}: A new run was started. It is run ${NEW_ID}, of the recipe open before. Open that recipe again to find it under Runs.`,
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));

    expect(remembered).toBeUndefined();
    expect(await screen.findByTestId('run-stages-only')).toBeTruthy();
  });
});

describe('App, a resume answered while a start of its own is in flight', () => {
  it('says it does not follow a resumed run while its own start is in flight', async () => {
    let answer: (resumed: Resumed) => void = () => {};
    const events = new HeldEvents();
    const next = fakeNextPorts({
      readEvents: events.readEvents as NextPorts['readEvents'],
      listRuns: async () => [
        {
          run_id: HALTED_ID,
          started_at: '2026-10-24T04:12:05Z',
          status: 'halted',
          goal: 'Old goal',
          goal_truncated: false,
        },
      ],
      startRun: vi.fn(() => new Promise<string>(() => {})),
      resumeRun: vi.fn(
        () =>
          new Promise<Resumed>((ok) => {
            answer = ok;
          }),
      ),
    });
    const base = loaded(HELLO_DOCUMENT);
    render(
      <App
        load={Promise.resolve(
          base.ok
            ? {
                ...base,
                workflow: {
                  ...base.workflow,
                  capabilities: RESUME_CAPABILITIES,
                },
              }
            : base,
        )}
        nextPortsFor={() => next}
        scheduler={new EventWaits()}
      />,
    );
    await screen.findByTestId('node-stage-draft');
    fireEvent.click(screen.getByRole('button', { name: 'Runs' }));
    fireEvent.click(
      await screen.findByRole('button', { name: `Open run ${HALTED_ID}` }),
    );
    await vi.waitFor(() => expect(events.waiting).toBe(true));
    await act(async () =>
      events.answer(
        eventsAnswer(
          [
            passed(1, 'draft'),
            blocked(2, 'review', 'STOPPED'),
            finished(3, 'halted'),
          ],
          { done: true },
        ),
      ),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    fireEvent.click(screen.getByRole('button', { name: 'Canvas' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    startRunFromHeader();
    await vi.waitFor(() => expect(next.startRun).toHaveBeenCalledTimes(1));

    const resumed = { runId: NEW_ID, resumedFrom: HALTED_ID };
    await act(async () => answer(resumed));
    expect(liveStatus()).toBe(notFollowedSentence(resumed));
  });

  it('keeps the Resumed from link when its own start joins the resumed run', async () => {
    let answer: (resumed: Resumed) => void = () => {};
    let refuseStart: (error: unknown) => void = () => {};
    const events = new HeldEvents();
    const halted = {
      run_id: HALTED_ID,
      started_at: '2026-10-24T04:12:05Z',
      status: 'halted' as const,
      goal: 'Old goal',
      goal_truncated: false,
    };
    const next = fakeNextPorts({
      readEvents: events.readEvents as NextPorts['readEvents'],
      listRuns: async () => [
        { ...halted, run_id: NEW_ID, status: 'running' as const },
        halted,
      ],
      startRun: vi.fn(
        () =>
          new Promise<string>((_ok, no) => {
            refuseStart = no;
          }),
      ),
      resumeRun: vi.fn(
        () =>
          new Promise<Resumed>((ok) => {
            answer = ok;
          }),
      ),
    });
    const base = loaded(HELLO_DOCUMENT);
    render(
      <App
        load={Promise.resolve(
          base.ok
            ? {
                ...base,
                workflow: {
                  ...base.workflow,
                  capabilities: RESUME_CAPABILITIES,
                },
              }
            : base,
        )}
        nextPortsFor={() => next}
        scheduler={new EventWaits()}
      />,
    );
    await screen.findByTestId('node-stage-draft');
    fireEvent.click(screen.getByRole('button', { name: 'Runs' }));
    fireEvent.click(
      await screen.findByRole('button', { name: `Open run ${HALTED_ID}` }),
    );
    await vi.waitFor(() => expect(events.waiting).toBe(true));
    await act(async () =>
      events.answer(
        eventsAnswer(
          [
            passed(1, 'draft'),
            blocked(2, 'review', 'STOPPED'),
            finished(3, 'halted'),
          ],
          { done: true },
        ),
      ),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    fireEvent.click(screen.getByRole('button', { name: 'Canvas' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    startRunFromHeader();
    await vi.waitFor(() => expect(next.startRun).toHaveBeenCalledTimes(1));
    await act(async () => answer({ runId: NEW_ID, resumedFrom: HALTED_ID }));
    // The server holds the resumed run, so the page's own start joins it.
    await act(async () =>
      refuseStart(new RunAlreadyActive('A run is going.', NEW_ID)),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Runs' }));
    fireEvent.click(
      await screen.findByRole('button', { name: `Open run ${NEW_ID}` }),
    );
    expect(
      (await screen.findByTestId('runs-resumed-from')).textContent,
    ).toContain(HALTED_ID);
  });
});

describe('App, a server with no recipe open', () => {
  const MINE = {
    name: 'mine',
    scope: 'user' as const,
    path: '~/.konductor/workflows/mine.yml',
  };

  function renamed(name: string) {
    return {
      ...HELLO_DOCUMENT,
      name,
      view: HELLO_DOCUMENT.view && { ...HELLO_DOCUMENT.view, name },
    };
  }

  const NOTHING_OPEN: LoadResult = {
    ok: true,
    nothingOpen: {
      harness: 'kiro-cli',
      projectRoot: '~/work/app',
      withToken: (use) => use('token-1'),
      retarget: (document) => loaded(document).workflow,
    },
    remember: () => undefined,
  };

  const START = {
    level: 1,
    name: 'How do you want to start?',
  } as const;

  function openNothing(next: NextPorts, onWorkflow = vi.fn()) {
    render(
      <App
        load={settled(NOTHING_OPEN)}
        nextPortsFor={(workflow) => {
          onWorkflow(workflow);
          return next;
        }}
        nextPortsForNothingOpen={() => next}
      />,
    );
  }

  it('lands on the start screen, with nothing to keep editing, and lists the recipes of the project', async () => {
    const next = fakeNextPorts({ listWorkflows: vi.fn(async () => [MINE]) });
    openNothing(next);

    await screen.findByRole('heading', START);
    expect(screen.queryByRole('button', { name: /^Keep editing/ })).toBeNull();
    expect(
      await screen.findByRole('button', { name: 'Open mine, all projects' }),
    ).toBeTruthy();
    expect(
      screen.getByText('No recipe is open yet. Open one of yours.'),
    ).toBeTruthy();
    // The recipe line of the page is not a recipe called nothing.
    expect(screen.queryByRole('tab', { name: 'Design' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    // Nothing can start a run on its own: there is no Run control, and no call was made.
    expect(screen.queryByTestId('run-open-goal')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
    expect(next.startRun).not.toHaveBeenCalled();
  });

  it('draws no run control with nothing open, also when the page was given no calls for it', async () => {
    const next = fakeNextPorts();
    render(<App load={settled(NOTHING_OPEN)} nextPortsFor={() => next} />);

    expect(await screen.findByText(/No recipe is open/)).toBeTruthy();
    expect(screen.queryByTestId('run-open-goal')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
    expect(next.startRun).not.toHaveBeenCalled();
  });

  it('shows no error for the fields of a recipe while none is open, and shows it once one is', async () => {
    const next = fakeNextPorts({
      listWorkflows: vi.fn(async () => [MINE]),
      openWorkflow: vi.fn(async () => renamed('mine')),
      loadExtras: vi.fn(() => Promise.reject(new ApiError('No.', 409))),
    });
    openNothing(next);

    await screen.findByRole('heading', START);
    expect(next.loadExtras).toHaveBeenCalled();
    expect(screen.queryByTestId('next-data-error')).toBeNull();

    // A recipe that is open has fields to read, so the same failure is a warning.
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open mine, all projects' }),
    );
    await screen.findByRole('heading', { level: 1, name: /mine/ });
    expect(
      (await screen.findByTestId('next-data-error')).textContent,
    ).toContain('No.');
  });

  it('shows the project folder of the session in the top bar', async () => {
    openNothing(fakeNextPorts());

    await screen.findByRole('heading', START);
    expect(screen.getByText('~/work/app')).toBeTruthy();
  });

  it('greys the Library choices, which need a recipe to open beside, and not Start blank', async () => {
    openNothing(fakeNextPorts());

    await screen.findByRole('heading', START);
    for (const name of ['Copy from Library', 'Start from Library']) {
      expect(
        screen.getByRole('button', { name }).getAttribute('aria-disabled'),
        name,
      ).toBe('true');
    }
    expect(
      screen
        .getByRole('button', { name: 'Start blank' })
        .getAttribute('aria-disabled'),
    ).toBeNull();
  });

  it('opens one of your recipes on Design, with the calls of the session that had nothing open', async () => {
    const next = fakeNextPorts({
      listWorkflows: vi.fn(async () => [MINE]),
      openWorkflow: vi.fn(async () => renamed('mine')),
    });
    const onWorkflow = vi.fn();
    openNothing(next, onWorkflow);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open mine, all projects' }),
    );

    await screen.findByRole('heading', { level: 1, name: /mine/ });
    expect(next.openWorkflow).toHaveBeenCalledWith('mine');
    expect(
      screen.getByRole('tab', { name: 'Design' }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(screen.queryByRole('heading', START)).toBeNull();
    // The workflow was not loaded: it was opened, so its calls are those of the session.
    expect(onWorkflow).not.toHaveBeenCalled();
  });

  it('starts a blank recipe, which then opens on Design', async () => {
    const next = fakeNextPorts({
      createWorkflow: vi.fn(async () => renamed('my-recipe')),
    });
    openNothing(next);
    await screen.findByRole('heading', START);

    fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
    fireEvent.change(
      within(
        screen.getByRole('dialog', { name: 'Blank recipe' }),
      ).getByLabelText('Recipe name'),
      { target: { value: 'my-recipe' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: /my-recipe/ }),
    ).toBeTruthy();
    expect(next.createWorkflow).toHaveBeenCalledWith(
      'my-recipe',
      expect.stringContaining('name: my-recipe'),
    );
  });

  it('says in the Library and Runs places that no recipe is open, and goes back to the start screen', async () => {
    openNothing(fakeNextPorts());
    await screen.findByRole('heading', START);
    const places = screen.getByRole('navigation', { name: 'Places' });

    for (const name of ['Library', 'Runs']) {
      fireEvent.click(within(places).getByRole('button', { name }));
      expect(await screen.findByText('No recipe is open')).toBeTruthy();
    }
    fireEvent.click(within(places).getByRole('button', { name: 'Canvas' }));
    expect(await screen.findByRole('heading', START)).toBeTruthy();
  });
});
