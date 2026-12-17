// SPDX-License-Identifier: Apache-2.0
import createWrapper from '@cloudscape-design/components/test-utils/dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { plainText } from '../workflow/message-parts';
import type { ExecutionState } from './core';
import { TrustDialog } from './TrustDialog';

const FIX =
  'Run `konductor flow trust hello` in a terminal in the project folder, then press Run again.';
const COMMAND = 'konductor flow trust hello';
const WHERE = '~/workflows-trial/project';

const modal = () => createWrapper(document.body).findModal();
const dialog = () => screen.getByTestId('trust-dialog');

const UNTRUSTED =
  'This recipe is not trusted yet, and flow view cannot ask in its terminal.';
const UNANSWERED = 'The question in the flow view terminal timed out.';
const COOLDOWN =
  'A trust question ended moments ago, so flow view waits 10 seconds before it asks again.';
const LOCKED =
  'A run is using this project right now, so flow view cannot ask. Wait for it to end, then press Run again.';
const CAPPED =
  'flow view stopped asking after three questions went unanswered or were refused. It asks again after it restarts.';
const DECLINED =
  'You answered no in the flow view terminal, so it will not ask about this version of the recipe again until flow view restarts.';
const ENDED =
  'The question in the flow view terminal ended before an answer, so nothing was trusted.';
const STOPPING = 'flow view is stopping, so nothing was trusted.';

const ONLY_LINE = `To run it now, run this in a terminal in ${WHERE}, then press Run again:`;
const ASK_AGAIN_LINE = `Press Run again to be asked again, and answer y. Or run this in a terminal in ${WHERE}, then press Run again:`;
const PAUSE_LINE = `Then press Run again, or run this in a terminal in ${WHERE}:`;
const STOPPING_LINE = 'Start flow view again, then press Run again.';
const PAGE_NOTE = 'This page cannot trust a recipe.';

const refusedState = (
  fix = FIX,
  refusal = 1,
  extra: {
    message?: string;
    /** The `reason` of the server; none is an older server. */
    reason?: string;
    afterQuestion?: true;
    declined?: true;
  } = {},
): ExecutionState => ({
  phase: 'error',
  message: `${extra.message ?? UNTRUSTED} ${fix}`,
  started: false,
  trust: {
    // As the page gets it: the server's sentence, then the fix.
    message: `${extra.message ?? UNTRUSTED} ${fix}`,
    fix,
    goal: 'Ship it',
    refusal,
    ...(extra.reason !== undefined ? { reason: extra.reason } : {}),
    ...(extra.afterQuestion ? { afterQuestion: true as const } : {}),
    ...(extra.declined ? { declined: true as const } : {}),
  },
});

// Holds what the page holds: the refusals whose dialog was closed. A close
// marks the refusal it names, as the Run view's own state does.
function closed(state: ExecutionState, refusals: readonly number[]) {
  if (
    state.phase === 'starting' &&
    state.asking &&
    refusals.includes(state.asking.refusal)
  ) {
    return { ...state, asking: { ...state.asking, closed: true as const } };
  }
  if (state.phase !== 'error' || !state.trust) return state;
  const { trust } = state;
  return refusals.includes(trust.refusal)
    ? { ...state, trust: { ...trust, closed: true as const } }
    : state;
}

// A start held while the terminal of `flow view` asks.
const waitingState = (refusal = 1): ExecutionState => ({
  phase: 'starting',
  asking: { refusal },
});

function Page({
  state,
  onRunAgain = vi.fn(),
  projectPath = WHERE,
}: {
  state: ExecutionState;
  onRunAgain?: (goal: string) => void;
  /** `null` is a page that does not know the folder. */
  projectPath?: string | null;
}) {
  const [closes, setCloses] = useState<number[]>([]);
  return (
    <TrustDialog
      state={closed(state, closes)}
      workflowName="hello"
      projectPath={projectPath ?? undefined}
      onRunAgain={onRunAgain}
      onClose={(refusal) => setCloses((all) => [...all, refusal])}
    />
  );
}

const press = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};

// The facts every refused dialog holds, whatever the reason: the command is in
// the dialog once, the sentence of the fix is not, the page note comes last and
// once, and each line ends with a full stop or a colon.
function expectTheShapeOfARefusedDialog() {
  expect(dialog().textContent?.split(COMMAND).length).toBe(2);
  expect(screen.queryByTestId('trust-fix')).toBeNull();
  expect(dialog().textContent?.split(PAGE_NOTE).length).toBe(2);
  const note = screen.getByTestId('trust-page-note');
  const intro = screen.getByTestId('trust-intro');
  const command = screen.getByTestId('trust-command');
  expect(note.textContent).toBe(PAGE_NOTE);
  expect(
    command.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    intro.compareDocumentPosition(command) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  for (const id of ['trust-why', 'trust-intro', 'trust-page-note']) {
    expect(screen.getByTestId(id).textContent).toMatch(/[.:]$/);
  }
  const labels = within(dialog())
    .getAllByRole('button')
    .map((button) => button.textContent);
  expect(labels).toEqual(
    expect.arrayContaining(['Copy', 'Close', 'Run again']),
  );
}

describe('TrustDialog', () => {
  it('shows nothing until a start is refused for trust', () => {
    render(<Page state={{ phase: 'idle' }} />);

    expect(screen.queryByTestId('trust-dialog')).toBeNull();
  });

  it('has the title "Trust this recipe to run it"', () => {
    render(<Page state={refusedState()} />);

    expect(modal()?.isVisible()).toBe(true);
    expect(
      within(dialog()).getByText('Trust this recipe to run it'),
    ).toBeTruthy();
  });

  it('shows the sentence of the server, one line that sends to the command in the project folder, and the command once with a way to copy it', () => {
    render(<Page state={refusedState()} />);

    expect(screen.getByTestId('trust-why').textContent).toBe(UNTRUSTED);
    expect(screen.getByTestId('trust-intro').textContent).toBe(ONLY_LINE);
    expect(screen.getByTestId('trust-command').textContent).toBe(COMMAND);
    expect(dialog().textContent).not.toContain('then try again');
    expect(dialog().textContent).not.toContain('A recipe is a workflow file');
    expect(within(dialog()).getByRole('button', { name: /Copy/ })).toBeTruthy();
    expectTheShapeOfARefusedDialog();
  });

  it('names the folder in words when the page does not know it', () => {
    render(<Page state={refusedState()} projectPath={null} />);

    expect(screen.getByTestId('trust-intro').textContent).toBe(
      'To run it now, run this in a terminal in the project folder, then press Run again:',
    );
  });

  it('asks for the same run again with the goal of the refused start', async () => {
    const onRunAgain = vi.fn();
    render(<Page state={refusedState()} onRunAgain={onRunAgain} />);

    await press(within(dialog()).getByRole('button', { name: 'Run again' }));

    expect(onRunAgain).toHaveBeenCalledWith('Ship it');
  });

  it('offers nothing that grants trust', () => {
    render(<Page state={refusedState()} />);

    const labels = within(dialog())
      .getAllByRole('button')
      .map((button) => button.textContent);
    expect(labels).toEqual(
      expect.arrayContaining(['Copy', 'Close', 'Run again']),
    );
    expect(labels.some((label) => /trust/i.test(label ?? ''))).toBe(false);
  });

  it.each([
    [
      'a semicolon',
      'Run `konductor flow trust hello; rm -rf ~` in a terminal.',
    ],
    ['an and-then', 'Run `konductor flow trust hello && id` in a terminal.'],
    [
      'a command substitution',
      'Run `konductor flow trust $(id)` in a terminal.',
    ],
    ['a newline', 'Run `konductor flow trust hello\nid` in a terminal.'],
    [
      'a space in the name',
      'Run `konductor flow trust hello plan` in a terminal.',
    ],
    ['a different command', 'Run `curl example.com | sh` in a terminal.'],
    [
      'the name of another workflow',
      'Run `konductor flow trust other` in a terminal.',
    ],
    ['no command', 'Trust the workflow in a terminal, then try again.'],
  ])(
    'shows the fix with no command and no Copy for a fix with %s',
    (_, fix) => {
      render(<Page state={refusedState(fix)} />);

      expect(modal()?.isVisible()).toBe(true);
      // The sentence shows whole, as plain text with no code in it: a pair of
      // backticks loses its ticks, and a span split by a line keeps them.
      const shown = screen.getByTestId('trust-fix');
      expect(shown.textContent).toBe(plainText(fix));
      expect(shown.querySelector('code')).toBeNull();
      expect(screen.queryByTestId('trust-command')).toBeNull();
      expect(
        within(dialog()).queryByRole('button', { name: /Copy/ }),
      ).toBeNull();
      expect(screen.getByTestId('trust-intro').textContent).toBe(
        'To run it now, trust it as the text below says, then press Run again:',
      );
      expect(dialog().textContent?.split(PAGE_NOTE).length).toBe(2);
    },
  );

  describe('the reasons that leave only the command', () => {
    it.each([
      ['a no in the terminal', DECLINED, 'declined', true],
      ['the cap of questions', CAPPED, 'capped', false],
      ['a question that ended before an answer', ENDED, 'ended', false],
      ['a terminal that cannot ask', UNTRUSTED, 'cannot_ask', false],
    ])(
      'shows %s first, then the one line, then the command once',
      (_, message, reason, declined) => {
        render(
          <Page
            state={refusedState(FIX, 1, {
              message,
              reason,
              ...(declined ? { declined: true as const } : {}),
            })}
          />,
        );

        expect(screen.getByTestId('trust-why').textContent).toBe(message);
        expect(screen.getByTestId('trust-intro').textContent).toBe(ONLY_LINE);
        expect(dialog().textContent).not.toContain('answer y');
        expect(dialog().textContent).not.toContain('Press Run again to be');
        expect(screen.getByTestId('trust-command').textContent).toBe(COMMAND);
        const why = screen.getByTestId('trust-why');
        const command = screen.getByTestId('trust-command');
        expect(
          why.compareDocumentPosition(command) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expectTheShapeOfARefusedDialog();
      },
    );

    // The terminal asks the same bytes again only after a timeout. A cap or a
    // no that came after the waiting dialog must not tell the person to answer y.
    it.each([
      ['the cap', CAPPED, 'capped', false],
      ['a no', DECLINED, 'declined', true],
      ['a question that ended before an answer', ENDED, 'ended', false],
      ['a plain refusal', UNTRUSTED, 'cannot_ask', false],
    ])(
      'does not say to answer y when %s followed the waiting dialog',
      (_, message, reason, declined) => {
        render(
          <Page
            state={refusedState(FIX, 1, {
              message,
              reason,
              afterQuestion: true,
              ...(declined ? { declined: true as const } : {}),
            })}
          />,
        );

        expect(screen.getByTestId('trust-intro').textContent).toBe(ONLY_LINE);
        expect(dialog().textContent).not.toContain('answer y');
        expectTheShapeOfARefusedDialog();
      },
    );
  });

  describe('after a question that nobody answered', () => {
    it.each([
      ['after the waiting dialog', true],
      ['with no waiting dialog before it', false],
    ])(
      'says Run asks again, or the command, and shows the command once, %s',
      (_, afterQuestion) => {
        render(
          <Page
            state={refusedState(FIX, 1, {
              message: UNANSWERED,
              reason: 'timed_out',
              ...(afterQuestion ? { afterQuestion: true as const } : {}),
            })}
          />,
        );

        expect(screen.getByTestId('trust-why').textContent).toBe(UNANSWERED);
        expect(screen.getByTestId('trust-intro').textContent).toBe(
          ASK_AGAIN_LINE,
        );
        expect(screen.getByTestId('trust-command').textContent).toBe(COMMAND);
        expectTheShapeOfARefusedDialog();
        // The order: why, the line, the command, the note.
        const why = screen.getByTestId('trust-why');
        const intro = screen.getByTestId('trust-intro');
        expect(
          why.compareDocumentPosition(intro) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      },
    );

    it('keeps the fix as plain text when it holds no command, and still says to press Run again', () => {
      render(
        <Page
          state={refusedState('Trust the workflow in a terminal.', 1, {
            message: UNANSWERED,
            reason: 'timed_out',
            afterQuestion: true,
          })}
        />,
      );

      expect(screen.getByTestId('trust-intro').textContent).toBe(
        'Press Run again to be asked again, and answer y.',
      );
      expect(screen.getByTestId('trust-fix').textContent).toBe(
        'Trust the workflow in a terminal.',
      );
    });
  });

  describe('after a pause between questions', () => {
    it('says to press Run again, or to run the command, and shows the command once', () => {
      render(
        <Page
          state={refusedState(FIX, 1, {
            message: COOLDOWN,
            reason: 'cooldown',
          })}
        />,
      );

      expect(screen.getByTestId('trust-why').textContent).toBe(COOLDOWN);
      expect(screen.getByTestId('trust-intro').textContent).toBe(PAUSE_LINE);
      expect(screen.getByTestId('trust-command').textContent).toBe(COMMAND);
      expectTheShapeOfARefusedDialog();
    });
  });

  describe('while a run is using the project', () => {
    it('says to press Run again, or to run the command in the project folder, and shows the command once', () => {
      render(
        <Page
          state={refusedState(FIX, 1, { message: LOCKED, reason: 'locked' })}
        />,
      );

      expect(screen.getByTestId('trust-why').textContent).toBe(LOCKED);
      expect(screen.getByTestId('trust-intro').textContent).toBe(
        `Then press Run again, or run this in a terminal in ${WHERE}:`,
      );
      expect(screen.getByTestId('trust-command').textContent).toBe(COMMAND);
      expect(
        within(dialog()).getByRole('button', { name: /Copy/ }),
      ).toBeTruthy();
      expectTheShapeOfARefusedDialog();
    });
  });

  // The line comes from the reason, never from the server's sentence. A
  // refusal with no reason (an older server) or one this page does not know
  // gets the command-only line, whatever sentence it carries.
  describe('with no reason, or one the page does not know', () => {
    it.each([
      ['no reason, with the sentence of a timeout', UNANSWERED, undefined],
      ['no reason, with the sentence of a pause', COOLDOWN, undefined],
      ['no reason, with the sentence of a stop', STOPPING, undefined],
      ['a reason from a later server', UNANSWERED, 'something_new'],
      ['an empty reason', UNANSWERED, ''],
      ['a name every object has', UNANSWERED, 'constructor'],
      ['a reason of another error', UNANSWERED, 'outputs_changed'],
    ])('shows the command-only line for %s', (_, message, reason) => {
      render(
        <Page
          state={refusedState(FIX, 1, {
            message,
            ...(reason !== undefined ? { reason } : {}),
          })}
        />,
      );

      expect(screen.getByTestId('trust-why').textContent).toBe(message);
      expect(screen.getByTestId('trust-intro').textContent).toBe(ONLY_LINE);
      expect(screen.getByTestId('trust-command').textContent).toBe(COMMAND);
      expect(dialog().textContent).not.toContain('answer y');
      expectTheShapeOfARefusedDialog();
    });

    it('picks the line by the reason when the sentence says something else', () => {
      render(
        <Page
          state={refusedState(FIX, 1, {
            message: UNTRUSTED,
            reason: 'timed_out',
          })}
        />,
      );

      expect(screen.getByTestId('trust-intro').textContent).toBe(
        ASK_AGAIN_LINE,
      );
    });
  });

  describe('while flow view is stopping', () => {
    it('says to start it again, with no command row, Close and Run again, and the page note once', () => {
      render(
        <Page
          state={refusedState(FIX, 1, {
            message: STOPPING,
            reason: 'stopping',
          })}
        />,
      );

      expect(screen.getByTestId('trust-why').textContent).toBe(STOPPING);
      expect(screen.getByTestId('trust-intro').textContent).toBe(STOPPING_LINE);
      expect(screen.queryByTestId('trust-command')).toBeNull();
      expect(screen.queryByTestId('trust-fix')).toBeNull();
      expect(dialog().textContent).not.toContain(COMMAND);
      expect(dialog().textContent?.split(PAGE_NOTE).length).toBe(2);
      const labels = within(dialog())
        .getAllByRole('button')
        .map((button) => button.textContent);
      expect(labels).toEqual(expect.arrayContaining(['Close', 'Run again']));
    });
  });

  describe('while the terminal of flow view is asking', () => {
    it('opens at once and says to answer y there, and how long it waits', () => {
      render(<Page state={waitingState()} />);

      expect(modal()?.isVisible()).toBe(true);
      expect(screen.getByTestId('trust-waiting').textContent).toBe(
        'Answer y in the flow view terminal to trust this recipe and start the run. It waits about 12 seconds.',
      );
    });

    it('names the second way after the first, with the folder, and the command once with Copy', () => {
      render(<Page state={waitingState()} />);

      expect(screen.getByTestId('trust-waiting-next').textContent).toBe(
        `Or, once that question ends, run this in a terminal in ${WHERE}, then press Run again:`,
      );
      expect(screen.getByTestId('trust-command').textContent).toBe(COMMAND);
      expect(dialog().textContent?.split(COMMAND).length).toBe(2);
      expect(
        within(dialog()).getByRole('button', { name: /Copy/ }),
      ).toBeTruthy();
    });

    it('ends with the page note once, last', () => {
      render(<Page state={waitingState()} />);

      const note = screen.getByTestId('trust-page-note');
      expect(note.textContent).toBe(PAGE_NOTE);
      expect(dialog().textContent?.split(PAGE_NOTE).length).toBe(2);
      expect(
        screen.getByTestId('trust-command').compareDocumentPosition(note) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      for (const id of ['trust-waiting', 'trust-waiting-next']) {
        expect(screen.getByTestId(id).textContent).toMatch(/[.:]$/);
      }
    });

    it('has no Run again, because a second start is refused while the question is open', () => {
      render(<Page state={waitingState()} />);

      const labels = within(dialog())
        .getAllByRole('button')
        .map((button) => button.textContent);
      expect(labels).not.toContain('Run again');
      expect(labels).toContain('Close');
      expect(labels.some((label) => /trust/i.test(label ?? ''))).toBe(false);
    });

    it.each([
      ['a name that is not a workflow name', 'hello; rm -rf ~'],
      ['no name', undefined],
    ])('offers no command for %s', (_, workflowName) => {
      render(
        <TrustDialog
          state={waitingState()}
          workflowName={workflowName}
          projectPath={WHERE}
          onRunAgain={vi.fn()}
          onClose={vi.fn()}
        />,
      );

      expect(screen.queryByTestId('trust-command')).toBeNull();
      expect(screen.getByTestId('trust-waiting-next').textContent).toBe(
        'Or, once that question ends, this dialog says how else to trust it.',
      );
    });

    it('closes with the number of its question', async () => {
      const onClose = vi.fn();
      render(
        <TrustDialog
          state={waitingState(3)}
          workflowName="hello"
          projectPath={WHERE}
          onRunAgain={vi.fn()}
          onClose={onClose}
        />,
      );

      await press(within(dialog()).getByRole('button', { name: 'Close' }));

      expect(onClose).toHaveBeenCalledWith(3);
    });

    // The harness holds closes by number. The real state is rebuilt for the
    // refusal with no `closed` on it, so the refusal opens even with the
    // number of the question that was closed (the hook test covers that).
    it('stays closed when the page draws it again, and a refusal with a number of its own opens it', async () => {
      const { rerender } = render(<Page state={waitingState()} />);
      await press(within(dialog()).getByRole('button', { name: 'Close' }));
      expect(modal()?.isVisible()).toBe(false);

      rerender(<Page state={waitingState()} />);
      expect(modal()?.isVisible()).toBe(false);

      rerender(<Page state={refusedState(FIX, 2)} />);
      expect(modal()?.isVisible()).toBe(true);
    });

    it('turns into the text of the refusal in the same dialog, with Run again', () => {
      const { rerender } = render(<Page state={waitingState()} />);
      const before = modal()?.getElement();

      rerender(<Page state={refusedState()} />);

      expect(modal()?.getElement()).toBe(before);
      expect(screen.queryByTestId('trust-waiting')).toBeNull();
      expect(screen.getByTestId('trust-intro').textContent).toBe(ONLY_LINE);
      expect(
        within(dialog()).getByRole('button', { name: 'Run again' }),
      ).toBeTruthy();
    });

    it('goes away when the start is answered with a run', () => {
      const { rerender } = render(<Page state={waitingState()} />);

      rerender(<Page state={{ phase: 'idle' }} />);

      expect(screen.queryByTestId('trust-dialog')).toBeNull();
    });
  });

  describe('once closed', () => {
    async function closedDialog(state: ExecutionState) {
      const view = render(<Page state={state} />);
      expect(modal()?.isVisible()).toBe(true);
      await press(within(dialog()).getByRole('button', { name: 'Close' }));
      expect(modal()?.isVisible()).toBe(false);
      return view;
    }

    it('stays closed when the page draws it again', async () => {
      const state = refusedState();
      const { rerender } = await closedDialog(state);

      rerender(<Page state={state} />);
      rerender(<Page state={state} />);

      expect(modal()?.isVisible()).toBe(false);
    });

    it('stays closed for a state rebuilt with the same content', async () => {
      const { rerender } = await closedDialog(refusedState());

      rerender(<Page state={structuredClone(refusedState())} />);

      expect(modal()?.isVisible()).toBe(false);
    });

    it('opens again for the next refusal', async () => {
      const { rerender } = await closedDialog(refusedState());

      rerender(<Page state={refusedState(FIX, 2)} />);

      expect(modal()?.isVisible()).toBe(true);
    });
  });
});
