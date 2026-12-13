// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { WorkflowDocument } from './api/types';
import { RunNeedsTrust } from './execution/core';
import type { NextPorts } from './next-ui/next-http';
import { HELLO_DOCUMENT, HELLO_VIEW, loaded } from './test-support/fixtures';
import { FAKE_EXTRAS, fakeNextPorts } from './test-support/next-ports';

const LIBRARY_NAME = 'library/k-adversarial-pull-request-review';
const RUN_LABEL = 'Run Adversarial pull request review as it is';

const LIBRARY_DOCUMENT: WorkflowDocument = {
  ...HELLO_DOCUMENT,
  name: LIBRARY_NAME,
  readOnly: true,
  view: {
    ...HELLO_VIEW,
    intent: { ...HELLO_VIEW.intent, outcome: 'Review a pull request' },
  },
};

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
    getLibrary: async () => LIBRARY_DOCUMENT,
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
    await vi.waitFor(() =>
      expect(next.loadLibraryExtras).toHaveBeenCalledWith(
        LIBRARY_NAME,
        expect.anything(),
      ),
    );
    startRunFromHeader();

    await vi.waitFor(() =>
      expect(next.startRun).toHaveBeenCalledWith(
        LIBRARY_NAME,
        { goal: FAKE_EXTRAS.goalDefault },
        expect.anything(),
      ),
    );
    expect(next.copyLibrary).not.toHaveBeenCalled();
    expect(next.openWorkflow).not.toHaveBeenCalled();
  });

  it('asks for the params the Library recipe declares, not the ones of the open recipe', async () => {
    const next = libraryPorts({
      loadLibraryExtras: vi.fn(async () => ({
        ...FAKE_EXTRAS,
        params: [{ name: 'pr-number', required: true }],
      })),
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
          new RunNeedsTrust('The workflow is not trusted yet.', fix),
        ),
      ),
    });
    renderApp(next, [...LIBRARY_CAPABILITIES, 'startLibraryRun']);
    await openLibraryEntry();
    fireEvent.click(await screen.findByRole('button', { name: RUN_LABEL }));
    await vi.waitFor(() =>
      expect(screen.getByTestId('run-open-goal')).toBeTruthy(),
    );
    await vi.waitFor(() => expect(next.loadLibraryExtras).toHaveBeenCalled());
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
    expect(next.loadLibraryExtras).not.toHaveBeenCalled();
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
});
