// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/api';
import type { WorkflowDocument } from '../api/types';
import { BLANK_OUTCOME } from '../designer/core/outcome-text';
import { starterOf, starterText } from '../designer/core/starters';
import { NO_AGENTS, NO_AGENTS_FIX } from '../library-view/NewWorkflowDialog';
import { ROOT_UNCERTAIN_CODE } from '../next-ui/next-http';
import { HELLO_DOCUMENT } from '../test-support/fixtures';
import { StartScreen } from './StartScreen';

const CREATED: WorkflowDocument = { ...HELLO_DOCUMENT, name: 'my-recipe' };

function subject(
  options: {
    agents?: readonly string[];
    createWorkflow?: () => Promise<WorkflowDocument>;
    createRefusal?: string;
    libraryRefusal?: string;
  } = {},
) {
  const props = {
    createWorkflow: vi.fn(
      options.createWorkflow ?? (() => Promise.resolve(CREATED)),
    ),
    onCreated: vi.fn(),
    onRootUncertain: vi.fn(),
    onLibrary: vi.fn(),
    onKeep: vi.fn(),
  };
  render(
    <StartScreen
      root="hello"
      agents={options.agents ?? ['k-developer']}
      {...(options.createRefusal === undefined
        ? {}
        : { createRefusal: options.createRefusal })}
      {...(options.libraryRefusal === undefined
        ? {}
        : { libraryRefusal: options.libraryRefusal })}
      {...props}
    />,
  );
  return props;
}

function nameBlank(name: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
  const dialog = screen.getByRole('dialog');
  fireEvent.change(dialog.querySelector('input')!, {
    target: { value: name },
  });
  return dialog;
}

const createButton = () => screen.getByRole('button', { name: 'Create' });

describe('StartScreen', () => {
  it('offers the four ways to start, naming the recipe the page opened on', () => {
    subject();
    for (const title of [
      'Blank',
      'Copy from Library',
      'Start from Library',
      'Open yours',
    ]) {
      expect(screen.getByRole('heading', { name: title })).toBeTruthy();
    }
    expect(
      screen.getByRole('button', { name: 'Keep editing hello' }),
    ).toBeTruthy();
  });

  it('creates a blank recipe from its name alone and hands it over', async () => {
    const props = subject();
    nameBlank('my-recipe');
    fireEvent.click(createButton());

    expect(props.createWorkflow).toHaveBeenCalledWith(
      'my-recipe',
      starterText(starterOf('blank'), {
        name: 'my-recipe',
        outcome: BLANK_OUTCOME,
        agents: ['k-developer'],
      }),
    );
    await waitFor(() => expect(props.onCreated).toHaveBeenCalledWith(CREATED));
  });

  it('holds Create until the name fits the rule', () => {
    const props = subject();
    nameBlank('Not A Name');
    expect(createButton().hasAttribute('disabled')).toBe(true);
    fireEvent.click(createButton());
    expect(props.createWorkflow).not.toHaveBeenCalled();
  });

  it('keeps a refusal in the dialog and drops it once the name changes', async () => {
    subject({
      createWorkflow: () => Promise.reject(new Error('The name is taken.')),
    });
    const dialog = nameBlank('my-recipe');
    fireEvent.click(createButton());

    expect(await screen.findByText('The name is taken.')).toBeTruthy();
    fireEvent.change(dialog.querySelector('input')!, {
      target: { value: 'my-recipe-2' },
    });
    expect(screen.queryByText('The name is taken.')).toBeNull();
  });

  it('tells the parent when the server cannot say where the root is', async () => {
    const uncertain = new ApiError(
      'Reload the page.',
      500,
      ROOT_UNCERTAIN_CODE,
    );
    const props = subject({ createWorkflow: () => Promise.reject(uncertain) });
    nameBlank('my-recipe');
    fireEvent.click(createButton());

    await waitFor(() =>
      expect(props.onRootUncertain).toHaveBeenCalledWith('Reload the page.'),
    );
    expect(props.onCreated).not.toHaveBeenCalled();
  });

  it('greys Start blank with the reason a recipe cannot be created', () => {
    const props = subject({ createRefusal: 'A run is already active.' });
    const button = screen.getByRole('button', { name: 'Start blank' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button);
    expect(props.createWorkflow).not.toHaveBeenCalled();
  });

  it('refuses to create a blank recipe when the server lists no agent', () => {
    const props = subject({ agents: [] });
    const button = screen.getByRole('button', { name: 'Start blank' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button);
    expect(props.createWorkflow).not.toHaveBeenCalled();
    expect(
      screen.getAllByText(`${NO_AGENTS} ${NO_AGENTS_FIX}`).length,
    ).toBeGreaterThan(0);
  });

  it('hands a copy over to the Library to land on Design', () => {
    const props = subject();
    fireEvent.click(screen.getByRole('button', { name: 'Copy from Library' }));
    expect(props.onLibrary).toHaveBeenCalledWith('designer');
  });

  it('hands a start over to the Library to land on Run', () => {
    const props = subject();
    fireEvent.click(screen.getByRole('button', { name: 'Start from Library' }));
    expect(props.onLibrary).toHaveBeenCalledWith('execution');
  });

  it('greys both Library choices with the reason the Library cannot copy', () => {
    const props = subject({ libraryRefusal: 'No Library here.' });
    for (const name of ['Copy from Library', 'Start from Library']) {
      const button = screen.getByRole('button', { name });
      expect(button.getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(button);
    }
    expect(props.onLibrary).not.toHaveBeenCalled();
  });

  it('opens Blank on its name field, with no error until it is typed in', () => {
    subject();
    fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
    const dialog = screen.getByRole('dialog');
    const field = dialog.querySelector('input')!;

    expect(document.activeElement).toBe(field);
    expect(screen.queryByText('Enter a recipe name.')).toBeNull();

    fireEvent.change(field, { target: { value: 'x' } });
    fireEvent.change(field, { target: { value: '' } });
    expect(screen.getByText('Enter a recipe name.')).toBeTruthy();
  });

  it('names the lowercase name to use for one typed with capitals', () => {
    subject();
    nameBlank('Test-Run');
    expect(screen.getByText('Use lowercase: test-run')).toBeTruthy();
    expect((createButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it('hides the error again when Blank is closed and opened anew', () => {
    subject();
    nameBlank('Test-Run');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start blank' }));
    expect(screen.queryByText('Use lowercase: test-run')).toBeNull();
  });

  it('says only that no recipe is open when none is and the server lists none to open', () => {
    render(
      <StartScreen
        agents={['k-developer']}
        createWorkflow={vi.fn(() => Promise.resolve(CREATED))}
        onCreated={vi.fn()}
        onRootUncertain={vi.fn()}
        onLibrary={vi.fn()}
        onKeep={vi.fn()}
      />,
    );
    expect(screen.getByText('No recipe is open yet.')).toBeTruthy();
    expect(screen.queryByText(/Open one of yours/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Keep editing/ })).toBeNull();
  });

  it('keeps the recipe the page opened on', () => {
    const props = subject();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing hello' }));
    expect(props.onKeep).toHaveBeenCalledTimes(1);
  });
});
