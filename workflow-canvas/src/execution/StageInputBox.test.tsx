// SPDX-License-Identifier: Apache-2.0
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { useState, type ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/api';
import type { WorkflowView } from '../api/types';
import type { RunStateReply } from '../run-client/poll-run';
import { HELLO_TEXT, HELLO_VIEW } from '../test-support/fixtures';
import { StagePanel, STAGE_PANEL_FIRST_TAB } from './StagePanel';
import type { FollowedStage } from './core/run-follow';
import type { RunStageState } from './core/run-state';
import {
  INPUT_COMMAND,
  INPUT_HARNESS_OFF,
  INPUT_MAYBE_SENT,
  INPUT_NOT_RUNNING,
  INPUT_RECIPE_OFF,
  INPUT_CLOSED,
  INPUT_SENT,
} from './core/stage-input';
import { INPUT_READ_MS, type StageInputPorts } from './use-stage-input';

const RUN_ID = '20261024-0412-a7b3c';

const TYPED: WorkflowView = {
  ...HELLO_VIEW,
  stages: HELLO_VIEW.stages.map((stage) =>
    stage.name === 'draft' ? { ...stage, typed_input: true } : stage,
  ),
};

const OPEN_DRAFT: RunStageState = {
  status: 'running',
  inputOpen: true,
  inputEndsAt: 300_000,
};

function replyOf(draft: RunStageState): RunStateReply {
  return {
    ok: true,
    state: {
      status: 'running',
      order: ['draft', 'review'],
      stages: { draft, review: { status: 'pending' } },
      exitCode: null,
    },
  };
}

/** Ports whose reads answer `draft` and whose waits end only when told. */
function portsOf({
  draft = OPEN_DRAFT,
  send = vi.fn(() => Promise.resolve(0)),
}: {
  draft?: RunStageState;
  send?: StageInputPorts['send'];
} = {}) {
  const waits: (() => void)[] = [];
  const readRunState = vi.fn(() => Promise.resolve(replyOf(draft)));
  const ports: StageInputPorts = {
    send,
    readRunState,
    scheduler: {
      wait: (_ms, signal) =>
        new Promise<void>((resolve) => {
          waits.push(resolve);
          signal.addEventListener('abort', () => resolve());
        }),
    },
  };
  return { ports, readRunState, send, waits };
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

function Panel(
  props: Omit<ComponentProps<typeof StagePanel>, 'tab' | 'onTab'>,
) {
  const [tab, setTab] = useState(STAGE_PANEL_FIRST_TAB);
  return <StagePanel {...props} tab={tab} onTab={setTab} />;
}

function renderPanel({
  ports,
  stage = stageOf(),
  workflow = TYPED,
  runFinished = false,
  harness = 'claude',
}: {
  ports: StageInputPorts | undefined;
  stage?: FollowedStage;
  workflow?: WorkflowView;
  runFinished?: boolean;
  harness?: string;
}) {
  const props = {
    stage,
    workflow,
    harness,
    text: HELLO_TEXT,
    runId: RUN_ID,
    runFinished,
    checks: [],
    reasonSentence: () => undefined,
    spans: {},
    nowMs: 1_000,
    rows: [],
    onPick: () => undefined,
    stageInput: ports,
  };
  const view = render(<Panel {...props} />);
  return {
    ...view,
    redraw: (change: Partial<typeof props>) =>
      view.rerender(<Panel {...props} {...change} />),
  };
}

const box = () =>
  screen.getByRole('textbox', { name: 'Message to the agent of draft' });
const sendButton = () => screen.getByTestId('run-stage-input-send');
const statusLine = () => screen.getByTestId('run-stage-input-status');
const note = () =>
  document.getElementById(box().getAttribute('aria-describedby') ?? '');

async function opened(ports: StageInputPorts) {
  renderPanel({ ports });
  await waitFor(() => expect(box()).toHaveProperty('readOnly', false));
}

function type(text: string) {
  fireEvent.change(box(), { target: { value: text } });
}

function pressEnter(shiftKey = false) {
  fireEvent.keyDown(box(), { key: 'Enter', keyCode: 13, shiftKey });
}

describe('the typed-message box of the Agent tab', () => {
  it('is not there on a server that does not list sendStageInput', () => {
    renderPanel({ ports: undefined });

    expect(screen.queryByTestId('run-stage-input')).toBeNull();
  });

  it('is not there for a recipe with no stage that turns typing on', () => {
    renderPanel({ ports: portsOf().ports, workflow: HELLO_VIEW });

    expect(screen.queryByTestId('run-stage-input')).toBeNull();
  });

  it('is not there once the run has ended', () => {
    renderPanel({ ports: portsOf().ports, runFinished: true });

    expect(screen.queryByTestId('run-stage-input')).toBeNull();
  });

  it('is on while the server says input is open, with the time left', async () => {
    await opened(portsOf().ports);

    expect(note()?.textContent).toBe('Time left 4:59');
  });

  it('is off with a reason for a stage that is not running, and reads nothing', () => {
    const { ports, readRunState } = portsOf();
    renderPanel({ ports, stage: stageOf({ status: 'pending' }) });

    expect(box()).toHaveProperty('readOnly', true);
    expect(note()?.textContent).toBe(INPUT_NOT_RUNNING);
    expect(readRunState).not.toHaveBeenCalled();
  });

  it('is off with a reason for a stage the recipe leaves off', () => {
    const { ports } = portsOf();
    renderPanel({ ports, stage: stageOf({ name: 'review' }) });

    expect(
      screen.getByRole('textbox', { name: 'Message to the agent of review' }),
    ).toHaveProperty('readOnly', true);
    expect(screen.getByText(INPUT_RECIPE_OFF)).toBeTruthy();
  });

  it('is off with the harness named when the server opens no input', async () => {
    const { ports } = portsOf({ draft: { status: 'running' } });
    renderPanel({ ports, harness: 'kiro-cli' });

    await waitFor(() => expect(note()?.textContent).toBe(INPUT_HARNESS_OFF));
    expect(box()).toHaveProperty('readOnly', true);
  });

  it('reads the run again on a timer, and turns on when input opens', async () => {
    let draft: RunStageState = { status: 'running' };
    const { ports, readRunState, waits } = portsOf();
    readRunState.mockImplementation(() => Promise.resolve(replyOf(draft)));
    renderPanel({ ports });
    await waitFor(() => expect(readRunState).toHaveBeenCalledTimes(1));
    expect(box()).toHaveProperty('readOnly', true);

    draft = OPEN_DRAFT;
    await act(async () => waits.shift()?.());

    await waitFor(() => expect(box()).toHaveProperty('readOnly', false));
    expect(readRunState).toHaveBeenCalledTimes(2);
    expect(INPUT_READ_MS).toBe(5000);
  });

  it('sends on Enter, clears the box, keeps the focus and says it was sent', async () => {
    const { ports, send } = portsOf();
    await opened(ports);
    box().focus();
    type('Also cover the error path.');
    pressEnter();

    await waitFor(() => expect(statusLine().textContent).toBe(INPUT_SENT));
    expect(send).toHaveBeenCalledWith(
      RUN_ID,
      'draft',
      'Also cover the error path.',
      expect.any(AbortSignal),
    );
    expect(box()).toHaveProperty('value', '');
    expect(document.activeElement).toBe(box());
    expect(statusLine().getAttribute('aria-live')).toBe('polite');
  });

  it('adds a line on Shift+Enter and sends nothing', async () => {
    const { ports, send } = portsOf();
    await opened(ports);
    type('one');
    pressEnter(true);

    expect(send).not.toHaveBeenCalled();
  });

  it('sends with the Send button, and takes the focus back to the box', async () => {
    const { ports, send } = portsOf();
    await opened(ports);
    type('hello');
    sendButton().focus();
    fireEvent.click(sendButton());

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(document.activeElement).toBe(box());
  });

  it('sends nothing empty', async () => {
    const { ports, send } = portsOf();
    await opened(ports);
    type('   ');
    pressEnter();

    expect(send).not.toHaveBeenCalled();
    expect(sendButton()).toHaveProperty('disabled', true);
  });

  it('says how many wait ahead when the server queued it', async () => {
    const { ports } = portsOf({ send: vi.fn(() => Promise.resolve(2)) });
    await opened(ports);
    type('more');
    pressEnter();

    await waitFor(() =>
      expect(statusLine().textContent).toMatch(/^Queued behind 2 messages\./),
    );
  });

  it.each(['/compact', '  @prompt'])(
    'refuses %j on the page with the server sentence, and keeps the text',
    async (text) => {
      const { ports, send } = portsOf();
      await opened(ports);
      type(text);
      pressEnter();

      expect(statusLine().textContent).toBe(INPUT_COMMAND);
      expect(send).not.toHaveBeenCalled();
      expect(box()).toHaveProperty('value', text);
    },
  );

  it('shows the sentence of a refusal and keeps the text', async () => {
    const refusal = new ApiError(
      'This server did not start the run, so it cannot send a message to it.',
      403,
      'not_this_server',
    );
    const { ports } = portsOf({ send: vi.fn(() => Promise.reject(refusal)) });
    await opened(ports);
    type('hello');
    pressEnter();

    await waitFor(() => expect(statusLine().textContent).toBe(refusal.message));
    expect(box()).toHaveProperty('value', 'hello');
    expect(box()).toHaveProperty('readOnly', false);
  });

  it.each([
    ['stage_ending', 'The stage is ending, so the message was not sent.'],
    [
      'input_limit',
      'The stage takes no more typed messages: it has had 20 typed turns, or 20 messages wait for the next one.',
    ],
  ])(
    'turns off after %s, saying it once in the live status line',
    async (code, message) => {
      const refusal = new ApiError(message, 409, code);
      const { ports } = portsOf({ send: vi.fn(() => Promise.reject(refusal)) });
      await opened(ports);
      type('hello');
      pressEnter();

      await waitFor(() => expect(box()).toHaveProperty('readOnly', true));
      expect(note()?.textContent).toBe('');
      expect(statusLine().textContent).toBe(message);
    },
  );

  it('reads the run again at once after a not_running refusal', async () => {
    const refusal = new ApiError(
      'The stage is not running, so it takes no message.',
      409,
      'not_running',
    );
    const { ports, readRunState } = portsOf({
      send: vi.fn(() => Promise.reject(refusal)),
    });
    await opened(ports);
    type('hello');
    pressEnter();

    await waitFor(() => expect(readRunState).toHaveBeenCalledTimes(2));
  });

  it('drops the state of one stage when another is shown', async () => {
    const { ports } = portsOf();
    const view = renderPanel({ ports });
    await waitFor(() => expect(box()).toHaveProperty('readOnly', false));
    type('/x');
    pressEnter();
    expect(statusLine().textContent).toBe(INPUT_COMMAND);

    view.redraw({ stage: stageOf({ name: 'review' }) });

    expect(statusLine().textContent).toBe('');
  });

  it('ends a send that was in flight across a stage switch as sent', async () => {
    let land: (queued: number) => void = () => undefined;
    const send = vi.fn(
      () =>
        new Promise<number>((resolve) => {
          land = resolve;
        }),
    );
    const { ports } = portsOf({ send });
    const view = renderPanel({ ports });
    await waitFor(() => expect(box()).toHaveProperty('readOnly', false));
    type('hello');
    pressEnter();
    expect(statusLine().textContent).toBe('Sending.');
    view.redraw({ stage: stageOf({ name: 'review', status: 'pending' }) });
    view.redraw({ stage: stageOf() });
    await act(async () => land(0));

    await waitFor(() => expect(statusLine().textContent).toBe(INPUT_SENT));
  });

  it.each([
    ['drops only the sent part of', 'one more thought', ' more thought'],
    ['keeps all of', 'another thought', 'another thought'],
  ])(
    '%s text typed while a message is in flight when it lands',
    async (_, typed, left) => {
      let land: (queued: number) => void = () => undefined;
      const send = vi.fn(
        () =>
          new Promise<number>((resolve) => {
            land = resolve;
          }),
      );
      const { ports } = portsOf({ send });
      await opened(ports);
      type('one');
      pressEnter();
      type(typed);
      await act(async () => land(0));

      await waitFor(() => expect(statusLine().textContent).toBe(INPUT_SENT));
      expect(box()).toHaveProperty('value', left);
    },
  );

  it.each([
    ['a dropped connection', new TypeError('Failed to fetch')],
    ['a 202 whose body does not read', new ApiError('Bad reply.', 200)],
  ])(
    'says %s may have sent the message, and keeps the text',
    async (_, error) => {
      const { ports } = portsOf({ send: vi.fn(() => Promise.reject(error)) });
      await opened(ports);
      type('hello');
      pressEnter();

      await waitFor(() =>
        expect(statusLine().textContent).toBe(INPUT_MAYBE_SENT),
      );
      expect(box()).toHaveProperty('value', 'hello');
    },
  );

  it('says a stage whose input closed after it was open is ending', async () => {
    let draft: RunStageState = OPEN_DRAFT;
    const { ports, readRunState, waits } = portsOf();
    readRunState.mockImplementation(() => Promise.resolve(replyOf(draft)));
    renderPanel({ ports });
    await waitFor(() => expect(box()).toHaveProperty('readOnly', false));

    draft = { status: 'running' };
    await act(async () => waits.shift()?.());

    await waitFor(() => expect(box()).toHaveProperty('readOnly', true));
    expect(note()?.textContent).toBe(INPUT_CLOSED);
  });

  it('keeps the keyboard in the box when a refusal turns it off', async () => {
    const refusal = new ApiError(
      'The stage is ending, so the message was not sent.',
      409,
      'stage_ending',
    );
    const { ports } = portsOf({ send: vi.fn(() => Promise.reject(refusal)) });
    await opened(ports);
    box().focus();
    type('hello');
    pressEnter();

    await waitFor(() => expect(box()).toHaveProperty('readOnly', true));
    expect(document.activeElement).toBe(box());
  });

  it.each([
    ['isComposing', { isComposing: true }],
    ['keyCode 229, as Safari sends it', { keyCode: 229 }],
  ])(
    'sends nothing on an Enter that ends an IME composition, by %s',
    async (_, detail) => {
      const { ports, send } = portsOf();
      await opened(ports);
      type('かな');
      fireEvent.keyDown(box(), { key: 'Enter', keyCode: 13, ...detail });

      expect(send).not.toHaveBeenCalled();
    },
  );

  it('stops reading the run once the box is gone', async () => {
    const { ports, readRunState, waits } = portsOf();
    const view = renderPanel({ ports });
    await waitFor(() => expect(readRunState).toHaveBeenCalledTimes(1));
    view.unmount();
    await act(async () => waits.shift()?.());

    expect(readRunState).toHaveBeenCalledTimes(1);
  });

  it('stops reading the run once the stage has ended', async () => {
    const { ports, readRunState, waits } = portsOf();
    const view = renderPanel({ ports });
    await waitFor(() => expect(readRunState).toHaveBeenCalledTimes(1));
    view.redraw({ stage: stageOf({ status: 'passed' }) });
    await act(async () => waits.shift()?.());

    expect(readRunState).toHaveBeenCalledTimes(1);
  });
});

const BOTH_TYPED: WorkflowView = {
  ...HELLO_VIEW,
  stages: HELLO_VIEW.stages.map((stage) => ({ ...stage, typed_input: true })),
};

function movedOn(review: RunStageState): RunStateReply {
  return {
    ok: true,
    state: {
      status: 'running',
      order: ['draft', 'review'],
      stages: { draft: { status: 'passed' }, review },
      exitCode: null,
    },
  };
}

const reviewBox = () =>
  screen.getByRole('textbox', { name: 'Message to the agent of review' });

describe('the typed-message box across stages and while off', () => {
  it('sends to the next stage while a send to the last one is in flight', async () => {
    const send = vi.fn((_run: string, stage: string) =>
      stage === 'draft'
        ? new Promise<number>(() => undefined)
        : Promise.resolve(0),
    );
    const { ports, readRunState, waits } = portsOf({ send });
    const view = renderPanel({ ports, workflow: BOTH_TYPED });
    await waitFor(() => expect(box()).toHaveProperty('readOnly', false));
    type('to draft');
    pressEnter();
    expect(statusLine().textContent).toBe('Sending.');

    readRunState.mockImplementation(() =>
      Promise.resolve(movedOn({ status: 'running', inputOpen: true })),
    );
    view.redraw({ stage: stageOf({ name: 'review' }) });
    await act(async () => waits.shift()?.());
    await waitFor(() => expect(reviewBox()).toHaveProperty('readOnly', false));
    fireEvent.change(reviewBox(), { target: { value: 'to review' } });
    fireEvent.keyDown(reviewBox(), { key: 'Enter', keyCode: 13 });

    await waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        RUN_ID,
        'review',
        'to review',
        expect.anything(),
      ),
    );
  });

  it('shows an empty box for another stage, so a draft cannot go to it', async () => {
    const { ports, readRunState, send, waits } = portsOf();
    const view = renderPanel({ ports, workflow: BOTH_TYPED });
    await waitFor(() => expect(box()).toHaveProperty('readOnly', false));
    type('for draft');

    readRunState.mockImplementation(() =>
      Promise.resolve(movedOn({ status: 'running', inputOpen: true })),
    );
    view.redraw({ stage: stageOf({ name: 'review' }) });
    await act(async () => waits.shift()?.());
    await waitFor(() => expect(reviewBox()).toHaveProperty('readOnly', false));

    expect(reviewBox()).toHaveProperty('value', '');
    fireEvent.keyDown(reviewBox(), { key: 'Enter', keyCode: 13 });
    expect(send).not.toHaveBeenCalled();
  });

  it('sends nothing on Enter or Send once a refusal turned the box off', async () => {
    const refusal = new ApiError(
      'The stage is ending, so the message was not sent.',
      409,
      'stage_ending',
    );
    const send = vi.fn(() => Promise.reject(refusal));
    const { ports } = portsOf({ send });
    await opened(ports);
    type('late');
    pressEnter();
    await waitFor(() => expect(box()).toHaveProperty('readOnly', true));

    pressEnter();
    expect(sendButton()).toHaveProperty('disabled', true);
    fireEvent.click(sendButton());

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not call a stage ending because another stage was seen open', async () => {
    const { ports, readRunState, waits } = portsOf();
    const view = renderPanel({ ports, workflow: BOTH_TYPED });
    await waitFor(() => expect(box()).toHaveProperty('readOnly', false));

    readRunState.mockImplementation(() =>
      Promise.resolve(movedOn({ status: 'running' })),
    );
    view.redraw({ stage: stageOf({ name: 'review' }) });
    await act(async () => waits.shift()?.());

    await waitFor(() => expect(reviewBox()).toHaveProperty('readOnly', true));
    expect(
      document.getElementById(
        reviewBox().getAttribute('aria-describedby') ?? '',
      )?.textContent,
    ).toBe(
      'This stage takes no typed messages in this run, as when the run was started in a terminal.',
    );
  });

  it('shows no typing hint while the box is off', () => {
    renderPanel({
      ports: portsOf().ports,
      stage: stageOf({ status: 'pending' }),
    });
    expect(box().getAttribute('placeholder') ?? '').toBe('');
  });
});
