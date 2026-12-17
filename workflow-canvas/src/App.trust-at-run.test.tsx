// SPDX-License-Identifier: Apache-2.0
import createWrapper from '@cloudscape-design/components/test-utils/dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { TrustHint, WorkflowDocument } from './api/types';
import { RunNeedsTrust } from './execution/core';
import { acceptingEdits } from './test-support/fake-edits';
import { HELLO_DOCUMENT, HELLO_TEXT, loaded } from './test-support/fixtures';
import { fakeNextPorts } from './test-support/next-ports';

const RUN_ID = '20261024-0412-a7b3c';
const FIX =
  'Run `konductor flow trust hello` in a terminal in the project folder, then press Run again.';

const hintFor = (
  document: WorkflowDocument,
  over: Partial<TrustHint> = {},
): TrustHint => ({
  trusted: false,
  canAsk: true,
  hash: document.hash,
  ...over,
});

// A start the server holds while the terminal of `flow view` asks, which the
// test answers.
function heldStart() {
  let resolve: (runId: string) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<string>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  const startRun = vi.fn(() => promise);
  return { startRun, resolve, reject };
}

async function openRun(document: WorkflowDocument) {
  const edits = acceptingEdits();
  const call = heldStart();
  const next = fakeNextPorts({ startRun: call.startRun });
  render(
    <App
      load={Promise.resolve(loaded(document, edits))}
      nextPortsFor={() => next}
    />,
  );
  await screen.findByTestId('node-stage-draft');
  return { call, edits };
}

function pressRun() {
  fireEvent.click(screen.getByRole('tab', { name: 'Run' }));
  fireEvent.click(screen.getByTestId('run-open-goal'));
  fireEvent.click(screen.getByTestId('run-start'));
}

const dialogOpen = () =>
  createWrapper(document.body).findModal()?.isVisible() ?? false;

describe('App, Run pressed on a recipe the server says is not trusted', () => {
  it('opens the trust dialog at once and sends the start all the same', async () => {
    const { call } = await openRun({
      ...HELLO_DOCUMENT,
      trust: hintFor(HELLO_DOCUMENT),
    });

    pressRun();

    expect(call.startRun).toHaveBeenCalledTimes(1);
    expect(dialogOpen()).toBe(true);
    expect(screen.getByTestId('trust-waiting').textContent).toContain(
      'It waits about 12 seconds.',
    );
  });

  it('closes the dialog and follows the run when the start answers 202', async () => {
    const { call } = await openRun({
      ...HELLO_DOCUMENT,
      trust: hintFor(HELLO_DOCUMENT),
    });
    pressRun();

    await act(async () => call.resolve(RUN_ID));

    expect(dialogOpen()).toBe(false);
    expect(await screen.findByTestId('run-stage-panel')).toBeTruthy();
  });

  it('turns the dialog into the text of the refusal when the question ended unanswered', async () => {
    const { call } = await openRun({
      ...HELLO_DOCUMENT,
      trust: hintFor(HELLO_DOCUMENT),
    });
    pressRun();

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

    expect(dialogOpen()).toBe(true);
    expect(screen.queryByTestId('trust-waiting')).toBeNull();
    expect(screen.getByTestId('trust-command').textContent).toBe(
      'konductor flow trust hello',
    );
  });

  // The waiting dialog and the refused one are one modal, so a screen reader
  // is not told of the change by the dialog. The page's one attention region
  // says it, and the dialog has no live region of its own.
  it('announces the waiting dialog turning into the refused one in the one attention region', async () => {
    const { call } = await openRun({
      ...HELLO_DOCUMENT,
      trust: hintFor(HELLO_DOCUMENT),
    });
    pressRun();
    expect(screen.getByTestId('trust-waiting')).toBeTruthy();
    expect(screen.getAllByTestId('run-live-alert')).toHaveLength(1);
    expect(screen.getByTestId('run-live-alert').textContent).toBe('');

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

    expect(screen.queryByTestId('trust-waiting')).toBeNull();
    expect(screen.getAllByTestId('run-live-alert')).toHaveLength(1);
    expect(screen.getByTestId('run-live-alert').textContent).toBe(
      'This recipe is waiting for you: trust it to run',
    );
    expect(
      screen
        .getByTestId('trust-dialog')
        .querySelector('[aria-live], [role="status"], [role="alert"]'),
    ).toBeNull();
  });

  it('shows no dialog for a recipe the server says is trusted', async () => {
    const { call } = await openRun({
      ...HELLO_DOCUMENT,
      trust: hintFor(HELLO_DOCUMENT, { trusted: true }),
    });

    pressRun();

    expect(call.startRun).toHaveBeenCalledTimes(1);
    expect(dialogOpen()).toBe(false);
  });

  it('shows no dialog when the terminal cannot ask', async () => {
    const { call } = await openRun({
      ...HELLO_DOCUMENT,
      trust: hintFor(HELLO_DOCUMENT, { canAsk: false }),
    });

    pressRun();

    expect(call.startRun).toHaveBeenCalledTimes(1);
    expect(dialogOpen()).toBe(false);
  });

  // A server before contract 1.39.0 sends neither field.
  it('shows no dialog from a server that says nothing of trust', async () => {
    const { call } = await openRun(HELLO_DOCUMENT);

    pressRun();

    expect(call.startRun).toHaveBeenCalledTimes(1);
    expect(dialogOpen()).toBe(false);
  });

  it('shows no dialog once a save has changed the bytes, whatever the server said before', async () => {
    const { call, edits } = await openRun({
      ...HELLO_DOCUMENT,
      trust: hintFor(HELLO_DOCUMENT),
    });
    fireEvent.change(screen.getByTestId('yaml-text'), {
      target: { value: HELLO_TEXT.replace('k-developer', 'k-architect') },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(edits.save).toHaveBeenCalledTimes(1));
    // The answer of the save lands, so the page holds the new hash.
    await act(async () => {});

    pressRun();

    expect(call.startRun).toHaveBeenCalledTimes(1);
    expect(dialogOpen()).toBe(false);
  });
});
