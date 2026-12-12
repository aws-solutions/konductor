// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/api';
import type { LocalRecipe, WorkflowDocument } from '../api/types';
import { ROOT_UNCERTAIN_CODE } from '../next-ui/next-http';
import { HELLO_DOCUMENT } from '../test-support/fixtures';
import { StartScreen } from './StartScreen';
import { ROOT_MOVING, type YoursPorts } from './YourRecipes';

const RECIPES: LocalRecipe[] = [
  {
    name: 'hello',
    scope: 'project',
    path: '~/work/app/.konductor/workflows/hello.yml',
  },
  {
    name: 'notes',
    scope: 'project',
    path: '~/work/app/.konductor/workflows/notes.yml',
  },
  { name: 'mine', scope: 'user', path: '~/.konductor/workflows/mine.yml' },
];

const MINE: WorkflowDocument = { ...HELLO_DOCUMENT, name: 'mine' };

function subject(over: Partial<YoursPorts> = {}, withYours = true) {
  const yours: YoursPorts = {
    list: vi.fn(() => Promise.resolve(RECIPES)),
    open: vi.fn(() => Promise.resolve(MINE)),
    beforeOpen: vi.fn(() => true),
    onMoving: vi.fn(),
    onOpened: vi.fn(),
    ...over,
  };
  const onRootUncertain = vi.fn();
  render(
    <StartScreen
      root="hello"
      agents={['k-developer']}
      createWorkflow={vi.fn()}
      onCreated={vi.fn()}
      onRootUncertain={onRootUncertain}
      onLibrary={vi.fn()}
      onKeep={vi.fn()}
      {...(withYours ? { yours } : {})}
    />,
  );
  return { yours, onRootUncertain };
}

describe('Open yours', () => {
  it('keeps the opened recipe only, as before, for a server that does not list them', () => {
    subject({}, false);
    expect(
      screen.getByText(
        'Keep working on hello, the recipe this page opened on.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Your recipes' })).toBeNull();
  });

  it('lists the other recipes with where each lives', async () => {
    subject();
    const list = await screen.findByRole('list', { name: 'Your recipes' });
    const rows = [...list.querySelectorAll('li')].map((li) => li.textContent);
    expect(rows).toEqual([
      'notes this project, ~/work/app/.konductor/workflows/notes.yml',
      'mine all projects, ~/.konductor/workflows/mine.yml',
    ]);
    expect(
      screen.getByRole('button', { name: 'Keep editing hello' }),
    ).toBeTruthy();
  });

  it('opens one and hands the new root over', async () => {
    const { yours } = subject();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open mine, all projects' }),
    );
    expect(yours.beforeOpen).toHaveBeenCalledWith('mine');
    expect(yours.open).toHaveBeenCalledWith('mine');
    await waitFor(() => expect(yours.onOpened).toHaveBeenCalledWith(MINE));
  });

  it('opens no other recipe while one open is going on', async () => {
    const { yours } = subject({
      open: vi.fn(() => new Promise<WorkflowDocument>(() => {})),
    });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open mine, all projects' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Open notes, this project' }),
    );
    expect(yours.open).toHaveBeenCalledTimes(1);
    expect(yours.open).toHaveBeenCalledWith('mine');
  });

  it('says an open is moving the root until the server answers', async () => {
    const { yours } = subject({
      open: vi.fn(() => Promise.reject(new ApiError('Refused.', 409))),
    });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open mine, all projects' }),
    );
    expect(yours.onMoving).toHaveBeenLastCalledWith(true);
    await screen.findByRole('alert');
    expect(yours.onMoving).toHaveBeenLastCalledWith(false);
  });

  it('holds the other recipes, with the reason, while one opens', async () => {
    subject({ open: vi.fn(() => new Promise<never>(() => undefined)) });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open mine, all projects' }),
    );
    const notes = screen.getByRole('button', {
      name: 'Open notes, this project',
    });
    expect(notes.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText(ROOT_MOVING)).toBeTruthy();
  });

  it('opens nothing when the person keeps the unsaved changes', async () => {
    const { yours } = subject({ beforeOpen: vi.fn(() => false) });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open mine, all projects' }),
    );
    expect(yours.open).not.toHaveBeenCalled();
  });

  it('says why the server refused, and stays on the start screen', async () => {
    const { yours } = subject({
      open: vi.fn(() =>
        Promise.reject(
          new ApiError('A run is already active in this workspace.', 409),
        ),
      ),
    });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open mine, all projects' }),
    );
    expect((await screen.findByRole('alert')).textContent).toBe(
      'A run is already active in this workspace.',
    );
    expect(yours.onOpened).not.toHaveBeenCalled();
  });

  it('hands an open whose root cannot be confirmed to the page', async () => {
    const { onRootUncertain } = subject({
      open: vi.fn(() =>
        Promise.reject(new ApiError('Reload.', 200, ROOT_UNCERTAIN_CODE)),
      ),
    });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open mine, all projects' }),
    );
    await waitFor(() =>
      expect(onRootUncertain).toHaveBeenCalledWith('Reload.'),
    );
  });

  it('greys each recipe with the reason while a run is active', async () => {
    subject({ openRefusal: 'A run is already active in this workspace.' });
    const button = await screen.findByRole('button', {
      name: 'Open mine, all projects',
    });
    expect(button.getAttribute('aria-disabled')).toBe('true');
  });

  it('shows the command that opens each one when the server cannot open it', async () => {
    const yours: YoursPorts = {
      list: vi.fn(() => Promise.resolve(RECIPES)),
      beforeOpen: vi.fn(() => true),
      onMoving: vi.fn(),
      onOpened: vi.fn(),
    };
    render(
      <StartScreen
        root="hello"
        agents={['k-developer']}
        createWorkflow={vi.fn()}
        onCreated={vi.fn()}
        onRootUncertain={vi.fn()}
        onLibrary={vi.fn()}
        onKeep={vi.fn()}
        yours={yours}
      />,
    );
    expect(await screen.findByText('konductor flow view mine')).toBeTruthy();
    expect(screen.getByText('konductor flow view notes')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Open mine, all projects' }),
    ).toBeNull();
  });

  it('says so when there is no other recipe', async () => {
    subject({ list: vi.fn(() => Promise.resolve(RECIPES.slice(0, 1))) });
    expect(
      await screen.findByText(
        'No other recipes in this project or in your own folder.',
      ),
    ).toBeTruthy();
  });

  it('says why the list failed, and Keep editing still works', async () => {
    subject({
      list: vi.fn(() =>
        Promise.reject(new ApiError('The server did not answer.', 0)),
      ),
    });
    expect(await screen.findByText('The server did not answer.')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Keep editing hello' }),
    ).toBeTruthy();
  });
});
