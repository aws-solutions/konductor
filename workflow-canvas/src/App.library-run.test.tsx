// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { WorkflowDocument } from './api/types';
import type { LibraryDocument } from './next-ui/next-http';
import { RunNeedsTrust } from './execution/core';
import type { NextPorts } from './next-ui/next-http';
import {
  HELLO_DOCUMENT,
  HELLO_VIEW,
  loaded,
  stageViewOf,
} from './test-support/fixtures';
import {
  HeldEvents,
  eventsAnswer,
  finished,
  passed,
} from './test-support/held-events';
import { FAKE_EXTRAS, fakeNextPorts } from './test-support/next-ports';

const LIBRARY_NAME = 'library/k-adversarial-pull-request-review';
const RUN_LABEL = 'Run Adversarial pull request review as it is';

const LIBRARY_EXTRAS = { ...FAKE_EXTRAS, goalDefault: 'Review the diff' };

const LIBRARY_DOCUMENT: LibraryDocument = {
  ...HELLO_DOCUMENT,
  name: LIBRARY_NAME,
  readOnly: true,
  view: {
    ...HELLO_VIEW,
    intent: { ...HELLO_VIEW.intent, outcome: 'Review a pull request' },
    stages: [stageViewOf('ingest', 'k-developer')],
  },
  extras: LIBRARY_EXTRAS,
};

/** The Library entry's answer with other inputs, as one read gives both. */
const libraryWith = (extras: LibraryDocument['extras']) => async () => ({
  ...LIBRARY_DOCUMENT,
  extras,
});

const LIBRARY_CAPABILITIES = [
  'getWorkflow',
  'validateWorkflow',
  'startRun',
  'listAgents',
  'getRunEvents',
  'listRuns',
  'listLibrary',
  'getLibraryWorkflow',
  'copyLibraryWorkflow',
];

function libraryPorts(over: Partial<NextPorts> = {}): NextPorts {
  return fakeNextPorts({
    listLibrary: async () => [
      {
        name: LIBRARY_NAME,
        title: 'Adversarial pull request review',
        summary: 'Review a pull request.',
        status: 'ready',
      },
    ],
    getLibrary: vi.fn(async () => LIBRARY_DOCUMENT),
    ...over,
  });
}

function renderApp(next: NextPorts, capabilities: readonly string[]) {
  const base = loaded(HELLO_DOCUMENT);
  render(
    <App
      load={Promise.resolve(
        base.ok
          ? {
              ...base,
              workflow: { ...base.workflow, capabilities: [...capabilities] },
            }
          : base,
      )}
      nextPortsFor={() => next}
    />,
  );
}

async function openLibraryEntry() {
  await screen.findByTestId('node-stage-draft');
  fireEvent.click(screen.getByRole('button', { name: 'Library' }));
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'Open Adversarial pull request review',
    }),
  );
  await screen.findByRole('button', { name: 'Back to Library' });
}

function startRunFromHeader() {
  fireEvent.click(screen.getByTestId('run-open-goal'));
  fireEvent.click(screen.getByTestId('run-start'));
}

const titleFile = () =>
  within(screen.getByRole('main'))
    .getByRole('heading', { level: 1 })
    .querySelector('.wf-title-file')?.textContent;

describe('App, a Library recipe run as it ships', () => {
  it('offers no Run on an opened Library recipe when the server cannot run one', async () => {
    renderApp(libraryPorts(), LIBRARY_CAPABILITIES);
    await openLibraryEntry();
    await screen.findByTestId('read-only-note');

    expect(screen.queryByRole('button', { name: RUN_LABEL })).toBeNull();
  });

  it('takes the recipe to Run, names it there, and starts it by its Library name', async () => {
    const next = libraryPorts();
    renderApp(next, [...LIBRARY_CAPABILITIES, 'startLibraryRun']);
    await openLibraryEntry();
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));

    expect(
      screen.getByRole('tab', { name: 'Run' }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(titleFile()).toBe(LIBRARY_NAME);
    expect(next.getLibrary).toHaveBeenCalledTimes(1);
    startRunFromHeader();

    await vi.waitFor(() =>
      expect(next.startRun).toHaveBeenCalledWith(
        LIBRARY_NAME,
        { goal: LIBRARY_EXTRAS.goalDefault },
        expect.anything(),
      ),
    );
    expect(next.copyLibrary).not.toHaveBeenCalled();
    expect(next.openWorkflow).not.toHaveBeenCalled();
  });

  it('asks for the params the Library recipe declares, not the ones of the open recipe', async () => {
    const next = libraryPorts({
      getLibrary: libraryWith({
        ...FAKE_EXTRAS,
        params: [{ name: 'pr-number', required: true }],
      }),
    });
    renderApp(next, [...LIBRARY_CAPABILITIES, 'startLibraryRun']);
    await openLibraryEntry();
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));
    fireEvent.click(await screen.findByTestId('run-open-goal'));

    expect(await screen.findByLabelText(/pr-number/)).toBeTruthy();
  });

  it('offers the trust command of the Library recipe when its run needs trust', async () => {
    const fix = `Run \`konductor flow trust ${LIBRARY_NAME}\` in a terminal, then try again.`;
    const next = libraryPorts({
      startRun: vi.fn(() =>
        Promise.reject(
          new RunNeedsTrust(
            'This recipe is not trusted yet, and flow view cannot ask in its terminal.',
            fix,
          ),
        ),
      ),
    });
    renderApp(next, [...LIBRARY_CAPABILITIES, 'startLibraryRun']);
    await openLibraryEntry();
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));
    await vi.waitFor(() =>
      expect(screen.getByTestId('run-open-goal')).toBeTruthy(),
    );
    startRunFromHeader();

    expect((await screen.findByTestId('trust-command')).textContent).toBe(
      `konductor flow trust ${LIBRARY_NAME}`,
    );
  });

  it('keeps Run off on the opened recipe while a run is active', async () => {
    const next = libraryPorts();
    renderApp(next, [...LIBRARY_CAPABILITIES, 'startLibraryRun']);
    await screen.findByTestId('node-stage-draft');
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    startRunFromHeader();
    await vi.waitFor(() => expect(next.startRun).toHaveBeenCalledTimes(1));
    await openLibraryEntry();

    const run = await screen.findByRole('button', { name: RUN_LABEL });
    expect(run.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(run);
    expect(
      screen.getByRole('button', { name: 'Back to Library' }),
    ).toBeTruthy();
    expect(titleFile()).toBeUndefined();
  });

  it('leaves the start screen for Run when the Library was reached from it', async () => {
    const base = loaded(HELLO_DOCUMENT);
    render(
      <App
        load={Promise.resolve(
          base.ok
            ? {
                ...base,
                workflow: {
                  ...base.workflow,
                  capabilities: [...LIBRARY_CAPABILITIES, 'startLibraryRun'],
                },
              }
            : base,
        )}
        startScreen
        nextPortsFor={() => libraryPorts()}
      />,
    );
    await screen.findByRole('heading', { name: 'How do you want to start?' });
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Open Adversarial pull request review',
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));

    expect(titleFile()).toBe(LIBRARY_NAME);
    expect(screen.getByTestId('run-open-goal')).toBeTruthy();
  });

  it('goes back to the open recipe on Design while no Library run is going', async () => {
    renderApp(libraryPorts(), [...LIBRARY_CAPABILITIES, 'startLibraryRun']);
    await openLibraryEntry();
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));
    expect(titleFile()).toBe(LIBRARY_NAME);

    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));

    expect(titleFile()).toBe('hello');
  });

  it('goes back to the open recipe after a visit to the Runs place while no Library run is going', async () => {
    renderApp(libraryPorts(), [...LIBRARY_CAPABILITIES, 'startLibraryRun']);
    await openLibraryEntry();
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));
    expect(titleFile()).toBe(LIBRARY_NAME);

    fireEvent.click(screen.getByRole('button', { name: 'Runs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Canvas' }));

    expect(
      screen.getByRole('tab', { name: 'Run' }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(titleFile()).toBe('hello');
  });

  it('names the Library recipe, its outcome and its stages on Run, with its own goal', async () => {
    renderApp(libraryPorts(), [...LIBRARY_CAPABILITIES, 'startLibraryRun']);
    await openLibraryEntry();
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));

    expect(
      within(screen.getByRole('main')).getByRole('heading', { level: 1 })
        .textContent,
    ).toContain('Review a pull request');
    expect(
      within(screen.getByRole('navigation', { name: 'Breadcrumbs' }))
        .getByText(LIBRARY_NAME)
        .closest('[aria-current="page"]'),
    ).toBeTruthy();
    expect(screen.getByTestId('node-stage-ingest')).toBeTruthy();
    expect(screen.queryByTestId('node-stage-draft')).toBeNull();
    fireEvent.click(screen.getByTestId('run-open-goal'));
    await vi.waitFor(() =>
      expect(
        (screen.getByRole('textbox', { name: 'Goal' }) as HTMLTextAreaElement)
          .value,
      ).toBe('Review the diff'),
    );
  });

  it('names the open recipe on Design and keeps following the Library run while it goes', async () => {
    const events = new HeldEvents();
    const next = libraryPorts({
      readEvents: events.readEvents as NextPorts['readEvents'],
    });
    renderApp(next, [...LIBRARY_CAPABILITIES, 'startLibraryRun']);
    await openLibraryEntry();
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));
    startRunFromHeader();
    await screen.findByTestId('run-stage-panel');

    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));
    expect(titleFile()).toBe('hello');
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));

    expect(titleFile()).toBe(LIBRARY_NAME);
    expect(screen.getByTestId('run-stage-panel')).toBeTruthy();
    expect(screen.getByTestId('run-stop')).toBeTruthy();
    expect(next.startRun).toHaveBeenCalledTimes(1);
    await act(async () => undefined);
  });

  it('does not tell a Library run that the open recipe has unsaved changes', async () => {
    renderApp(libraryPorts(), [...LIBRARY_CAPABILITIES, 'startLibraryRun']);
    await screen.findByTestId('node-stage-draft');
    fireEvent.change(screen.getByTestId('yaml-text'), {
      target: { value: 'name: hello\n' },
    });
    await openLibraryEntry();
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));

    expect(titleFile()).toBe(LIBRARY_NAME);
    expect(screen.queryByTestId('unsaved-note')).toBeNull();
  });

  it('runs the copy, not the Library pick, once Copy and edit has opened one', async () => {
    const copy: WorkflowDocument = {
      ...HELLO_DOCUMENT,
      name: 'review-copy',
      view: { ...HELLO_VIEW, name: 'review-copy' },
    };
    renderApp(libraryPorts({ copyLibrary: async () => copy }), [
      ...LIBRARY_CAPABILITIES,
      'startLibraryRun',
    ]);
    await openLibraryEntry();
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Copy and edit Adversarial pull request review',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));
    await screen.findByRole('heading', { level: 1, name: /review-copy/ });

    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));

    expect(titleFile()).toBe('review-copy');
  });

  it('goes back to the open recipe once a Library run ends while Design is on show', async () => {
    const events = new HeldEvents();
    const next = libraryPorts({
      readEvents: events.readEvents as NextPorts['readEvents'],
    });
    renderApp(next, [...LIBRARY_CAPABILITIES, 'startLibraryRun']);
    await openLibraryEntry();
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));
    startRunFromHeader();
    await screen.findByTestId('run-stage-panel');
    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));
    await act(async () =>
      events.answer(eventsAnswer([passed(1, 'ingest'), finished(2, 'passed')])),
    );

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Run: open the goal of a run in the Run view',
      }),
    );
    expect(titleFile()).toBe('hello');
    // Run in Design opens the goal panel, so its Run starts the run.
    fireEvent.click(screen.getByTestId('run-start'));

    await vi.waitFor(() => expect(next.startRun).toHaveBeenCalledTimes(2));
    expect(vi.mocked(next.startRun).mock.calls[1]?.[0]).toBe('hello');
  });

  it('drops the Library pick when the page loads another recipe', async () => {
    const next = libraryPorts();
    const withCapabilities = () => {
      const base = loaded(HELLO_DOCUMENT);
      return Promise.resolve(
        base.ok
          ? {
              ...base,
              workflow: {
                ...base.workflow,
                capabilities: [...LIBRARY_CAPABILITIES, 'startLibraryRun'],
              },
            }
          : base,
      );
    };
    const { rerender } = render(
      <App load={withCapabilities()} nextPortsFor={() => next} />,
    );
    await openLibraryEntry();
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));
    expect(titleFile()).toBe(LIBRARY_NAME);

    rerender(<App load={withCapabilities()} nextPortsFor={() => next} />);

    await vi.waitFor(() => expect(titleFile()).toBe('hello'));
  });

  it('counts the checks the Library recipe declares, not the ones of the open recipe', async () => {
    renderApp(
      libraryPorts({
        getLibrary: libraryWith({
          ...LIBRARY_EXTRAS,
          checks: {
            declared: [{ id: 'report-written', kind: 'file' as const }],
            doneWhen: {},
          },
        }),
      }),
      [...LIBRARY_CAPABILITIES, 'startLibraryRun'],
    );
    await openLibraryEntry();
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));

    expect((await screen.findByTestId('run-checks-count')).textContent).toBe(
      'Checks 0/1',
    );
  });

  it('keeps the Library run on the page when its follow fails while Design is on show', async () => {
    const events = new HeldEvents();
    const next = libraryPorts({
      readEvents: events.readEvents as NextPorts['readEvents'],
    });
    renderApp(next, [...LIBRARY_CAPABILITIES, 'startLibraryRun']);
    await openLibraryEntry();
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));
    startRunFromHeader();
    await screen.findByTestId('run-stage-panel');
    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));
    await vi.waitFor(() => expect(events.waiting).toBe(true));
    await act(async () => events.answer({ error: 'refused' }, 403));
    expect(titleFile()).toBe('hello');

    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));

    expect(titleFile()).toBe(LIBRARY_NAME);
    expect(screen.getByRole('button', { name: 'Follow again' })).toBeTruthy();
    expect(next.startRun).toHaveBeenCalledTimes(1);
  });

  it('goes back to the open recipe once a followed-again Library run ends', async () => {
    const events = new HeldEvents();
    const next = libraryPorts({
      readEvents: events.readEvents as NextPorts['readEvents'],
    });
    renderApp(next, [...LIBRARY_CAPABILITIES, 'startLibraryRun']);
    await openLibraryEntry();
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));
    startRunFromHeader();
    await screen.findByTestId('run-stage-panel');
    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));
    await vi.waitFor(() => expect(events.waiting).toBe(true));
    await act(async () => events.answer({ error: 'refused' }, 403));
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    fireEvent.click(screen.getByRole('button', { name: 'Follow again' }));
    await vi.waitFor(() => expect(events.waiting).toBe(true));
    await act(async () =>
      events.answer(eventsAnswer([passed(1, 'ingest'), finished(2, 'passed')])),
    );
    expect(titleFile()).toBe(LIBRARY_NAME);

    fireEvent.click(screen.getByRole('tab', { name: 'Design' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));

    expect(titleFile()).toBe('hello');
  });

  it('asks for the inputs of the entry as last opened when it is picked again', async () => {
    let goal = 'Review the diff';
    const next = libraryPorts({
      getLibrary: vi.fn(async () => ({
        ...LIBRARY_DOCUMENT,
        extras: { ...LIBRARY_EXTRAS, goalDefault: goal },
      })),
    });
    renderApp(next, [...LIBRARY_CAPABILITIES, 'startLibraryRun']);
    await openLibraryEntry();
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    goal = 'Review the newer diff';
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Open Adversarial pull request review',
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));
    fireEvent.click(screen.getByTestId('run-open-goal'));

    expect(
      (screen.getByRole('textbox', { name: 'Goal' }) as HTMLInputElement).value,
    ).toBe('Review the newer diff');
  });

  it('keeps Run off on the opened recipe while a run whose reads gave up may still be going', async () => {
    const events = new HeldEvents();
    const next = libraryPorts({
      readEvents: events.readEvents as NextPorts['readEvents'],
    });
    renderApp(next, [...LIBRARY_CAPABILITIES, 'startLibraryRun']);
    await screen.findByTestId('node-stage-draft');
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    startRunFromHeader();
    await screen.findByTestId('run-stage-panel');
    await vi.waitFor(() => expect(events.waiting).toBe(true));
    await act(async () => events.answer({ error: 'refused' }, 403));
    expect(screen.getByRole('button', { name: 'Follow again' })).toBeTruthy();
    await openLibraryEntry();

    const run = await screen.findByRole('button', { name: RUN_LABEL });
    expect(run.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(run);
    expect(
      screen.getByRole('button', { name: 'Back to Library' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Canvas' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
    expect(titleFile()).toBe('hello');
    expect(screen.getByRole('button', { name: 'Follow again' })).toBeTruthy();
  });
});
