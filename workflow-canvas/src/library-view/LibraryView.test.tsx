// SPDX-License-Identifier: Apache-2.0
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { HELLO_DOCUMENT, loaded } from '../test-support/fixtures';
import { ApiError } from '../api/api';
import {
  CREATE_UNAVAILABLE,
  LIBRARY_UNAVAILABLE,
  type LibraryReasons,
} from '../api/capabilities';
import { ROOT_UNCERTAIN_CODE, type NextPorts } from '../next-ui/next-http';
import { FAKE_EXTRAS, fakeNextPorts } from '../test-support/next-ports';
import type { LocalRecipe } from '../api/types';
import { ROOT_MOVING, type YoursPorts } from '../start-view/YourRecipes';
import { COPY_AND_RUN, LibraryView } from './LibraryView';
import { NewWorkflowDialog } from './NewWorkflowDialog';

const READY = {
  name: 'library/k-adversarial-pull-request-review',
  title: 'Adversarial pull request review',
  summary: 'Review a pull request.',
  status: 'ready' as const,
};
const PLANNED = {
  name: 'library/k-design-doc-creation',
  title: 'Design document creation',
  summary: 'Create a design document.',
  status: 'planned' as const,
  waits: 'The recipe needs multi-turn human input.',
};
const LIBRARY_DOCUMENT = {
  ...HELLO_DOCUMENT,
  name: READY.name,
  readOnly: true,
  extras: FAKE_EXTRAS,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function subject(
  over = {},
  options: {
    activeRunReason?: string;
    beforeRootMove?: (what: string) => boolean;
    library?: LibraryReasons;
    createReason?: string;
    yours?: YoursPorts;
    moving?: boolean;
    copyAction?: string;
  } = {},
) {
  const ports = fakeNextPorts({
    listLibrary: vi.fn(() => Promise.resolve([READY, PLANNED])),
    getLibrary: vi.fn(() => Promise.resolve(LIBRARY_DOCUMENT)),
    copyLibrary: vi.fn(() =>
      Promise.resolve({
        ...HELLO_DOCUMENT,
        name: 'adversarial-review',
        view: HELLO_DOCUMENT.view && {
          ...HELLO_DOCUMENT.view,
          name: 'adversarial-review',
        },
      }),
    ),
    ...over,
  });
  const onRootMoved = vi.fn();
  const onRootUncertain = vi.fn();
  const onAnnounce = vi.fn();
  const load = loaded(HELLO_DOCUMENT);
  if (!load.ok) throw new Error('The fixture did not load.');
  const rendered = render(
    <LibraryView
      ports={ports}
      workflow={load.workflow}
      agents={[{ id: 'k-developer', summary: 'Code' }]}
      onRootMoved={onRootMoved}
      onRootUncertain={onRootUncertain}
      onAnnounce={onAnnounce}
      {...options}
    />,
  );
  return {
    ports,
    workflow: load.workflow,
    onRootMoved,
    onRootUncertain,
    onAnnounce,
    ...rendered,
  };
}

function switchPorts(
  view: ReturnType<typeof subject>,
  ports: NextPorts,
  options: {
    activeRunReason?: string;
    beforeRootMove?: (what: string) => boolean;
    library?: LibraryReasons;
    createReason?: string;
  } = {},
) {
  view.rerender(
    <LibraryView
      ports={ports}
      workflow={view.workflow}
      agents={[{ id: 'k-developer', summary: 'Code' }]}
      onRootMoved={view.onRootMoved}
      onRootUncertain={view.onRootUncertain}
      onAnnounce={view.onAnnounce}
      {...options}
    />,
  );
}

describe('LibraryView', () => {
  it('lists ready entries first in the server order, then Upcoming', async () => {
    const later = {
      ...READY,
      name: 'library/k-verify',
      title: 'Verification with evidence',
    };
    const alsoPlanned = {
      ...PLANNED,
      name: 'library/k-code-cleanup',
      title: 'Code cleanup',
    };
    subject({
      listLibrary: vi.fn(() =>
        Promise.resolve([PLANNED, later, alsoPlanned, READY]),
      ),
    });
    await screen.findByText(READY.title);

    // The hidden copy dialog adds its own heading after the list.
    expect(
      screen
        .getAllByRole('heading')
        .map((heading) => heading.textContent)
        .slice(0, 6),
    ).toEqual([
      'Recipe Library',
      later.title,
      READY.title,
      'Upcoming',
      PLANNED.title,
      alsoPlanned.title,
    ]);
  });

  it('gives an upcoming entry its reason and badge, and no buttons', async () => {
    subject();
    await screen.findByText(READY.title);

    expect(screen.getByText(PLANNED.summary)).toBeTruthy();
    expect(screen.getByText(PLANNED.waits)).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: `Open ${PLANNED.title}` }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: `Copy and edit ${PLANNED.title}` }),
    ).toBeNull();
    // One for the section heading and one for the badge of the entry.
    expect(screen.getAllByText('Upcoming')).toHaveLength(2);
    expect(screen.queryByText('Planned')).toBeNull();
    expect(screen.getAllByText('Ready')).toHaveLength(1);
    expect(
      (
        screen.getByRole('button', {
          name: `Open ${READY.title}`,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it('draws no Upcoming section when nothing is planned', async () => {
    subject({ listLibrary: vi.fn(() => Promise.resolve([READY])) });
    await screen.findByText(READY.title);

    expect(screen.queryByText('Upcoming')).toBeNull();
  });

  it('still shows Upcoming when nothing is ready', async () => {
    subject({ listLibrary: vi.fn(() => Promise.resolve([PLANNED])) });

    expect(
      await screen.findByRole('heading', { name: 'Upcoming' }),
    ).toBeTruthy();
    expect(screen.getByText(PLANNED.title)).toBeTruthy();
    expect(screen.queryByText('No shipped recipes are available.')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Open / })).toBeNull();
  });

  it('keeps Copy and edit focusable but unavailable during an active run', async () => {
    const reason = 'A run is already active in this workspace.';
    subject({}, { activeRunReason: reason });
    await screen.findByText(READY.title);

    const listStart = screen.getByRole('button', {
      name: `Copy and edit ${READY.title}`,
    });
    expect(listStart.getAttribute('aria-disabled')).toBe('true');
    expect((listStart as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(
      screen.getByRole('button', { name: `Open ${READY.title}` }),
    );
    const previewStart = screen.getByRole('button', {
      name: 'Copy and edit',
    });
    expect(previewStart.getAttribute('aria-disabled')).toBe('true');
    expect((previewStart as HTMLButtonElement).disabled).toBe(false);
  });

  it('says the library is not in this version and asks for no list', async () => {
    const view = subject(
      {},
      {
        library: {
          list: LIBRARY_UNAVAILABLE,
          open: LIBRARY_UNAVAILABLE,
          copy: LIBRARY_UNAVAILABLE,
        },
      },
    );

    expect((await screen.findByTestId('library-unavailable')).textContent).toBe(
      LIBRARY_UNAVAILABLE,
    );
    expect(view.ports.listLibrary).not.toHaveBeenCalled();
  });

  it('greys Open and Copy and edit with the reason of the server', async () => {
    subject(
      {},
      { library: { open: LIBRARY_UNAVAILABLE, copy: LIBRARY_UNAVAILABLE } },
    );
    await screen.findByText(READY.title);

    for (const name of [
      `Open ${READY.title}`,
      `Copy and edit ${READY.title}`,
    ]) {
      const button = screen.getByRole('button', { name });
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect((button as HTMLButtonElement).disabled).toBe(false);
    }
    expect(screen.getAllByText(LIBRARY_UNAVAILABLE).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('library-unavailable')).toBeNull();
  });

  it('asks for no recipe when the server cannot open one', async () => {
    const view = subject({}, { library: { open: LIBRARY_UNAVAILABLE } });
    await screen.findByText(READY.title);

    fireEvent.click(
      screen.getByRole('button', { name: `Open ${READY.title}` }),
    );

    expect(view.ports.getLibrary).not.toHaveBeenCalled();
  });

  it('opens no copy dialog when the server cannot copy', async () => {
    subject({}, { library: { copy: LIBRARY_UNAVAILABLE } });
    await screen.findByText(READY.title);

    fireEvent.click(
      screen.getByRole('button', { name: `Copy and edit ${READY.title}` }),
    );

    // Copy and edit fills the name of the copy when it opens the dialog, so an
    // empty box is the dialog never having been offered.
    expect(
      (screen.getByLabelText('Recipe name') as HTMLInputElement).value,
    ).toBe('');
  });

  it('greys New recipe when the server cannot create one', async () => {
    const view = subject({}, { createReason: CREATE_UNAVAILABLE });
    await screen.findByText(READY.title);

    const button = screen.getByRole('button', { name: 'New recipe' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(button);
    expect(
      screen.queryByRole('dialog', { name: /New recipe: Step/ }),
    ).toBeNull();
    expect(view.ports.createWorkflow).not.toHaveBeenCalled();
  });

  it('blocks a copy when a run starts after its dialog opens', async () => {
    const reason = 'A run is already active in this workspace.';
    const view = subject();
    await screen.findByText(READY.title);
    fireEvent.click(
      screen.getByRole('button', { name: `Copy and edit ${READY.title}` }),
    );

    switchPorts(view, view.ports, { activeRunReason: reason });
    const create = screen.getByRole('button', { name: 'Create copy' });
    expect(create.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(create);
    expect(view.ports.copyLibrary).not.toHaveBeenCalled();
  });

  it('clears a successful list when ports change', async () => {
    const view = subject();
    await screen.findByText(READY.title);
    const next = fakeNextPorts({
      listLibrary: vi.fn(() => Promise.resolve([PLANNED])),
    });

    switchPorts(view, next);

    expect(screen.queryByText(READY.title)).toBeNull();
    expect(screen.getByText('Loading Library')).toBeTruthy();
    expect(await screen.findByText(PLANNED.title)).toBeTruthy();
  });

  it('clears a list failure when ports change', async () => {
    const view = subject({
      listLibrary: vi.fn(() => Promise.reject(new Error('Library failed.'))),
    });
    await screen.findByText('Library failed.');
    const next = fakeNextPorts({
      listLibrary: vi.fn(() => Promise.resolve([READY])),
    });

    switchPorts(view, next);

    expect(screen.queryByText('Library failed.')).toBeNull();
    expect(screen.getByText('Loading Library')).toBeTruthy();
    expect(await screen.findByText(READY.title)).toBeTruthy();
  });

  it('shows an explicit empty state', async () => {
    subject({ listLibrary: vi.fn(() => Promise.resolve([])) });

    expect(
      await screen.findByText('No shipped recipes are available.'),
    ).toBeTruthy();
  });

  it('shows the Library description of an entry above its drawing', async () => {
    subject();
    await screen.findByText(READY.title);
    fireEvent.click(
      screen.getByRole('button', { name: `Open ${READY.title}` }),
    );
    await screen.findByTestId('read-only-note');

    const summary = screen.getByText(READY.summary);
    const drawing = screen.getByRole('region', { name: 'Drawing' });
    expect(
      summary.compareDocumentPosition(drawing) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('opens a ready entry read-only with its drawing and YAML', async () => {
    const { onAnnounce } = subject();
    await screen.findByText(READY.title);

    const open = screen.getByRole('button', { name: `Open ${READY.title}` });
    open.focus();
    fireEvent.click(open);

    expect(await screen.findByTestId('read-only-note')).toBeTruthy();
    expect(screen.getByTestId('node-stage-draft')).toBeTruthy();
    expect(screen.getByTestId('yaml-text').hasAttribute('readonly')).toBe(true);
    expect(screen.queryByTestId('library-live')).toBeNull();
    expect(onAnnounce).toHaveBeenCalledWith(`${READY.title} opened read-only.`);
    for (const name of ['Save', /^Add agent-/, 'Undo', 'Redo']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.queryByTestId('components-tray')).toBeNull();
    const back = screen.getByRole('button', { name: 'Back to Library' });
    expect(document.activeElement).toBe(back);
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    const properties = screen.getByRole('tabpanel', { name: 'Properties' });
    expect(
      within(properties)
        .getByLabelText('name', { exact: true })
        .hasAttribute('readonly'),
    ).toBe(true);
    expect(
      (
        within(properties).getByLabelText('agent', {
          exact: true,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    for (const name of ['Delete stage', 'Move up', 'Move down']) {
      expect(within(properties).queryByRole('button', { name })).toBeNull();
    }

    fireEvent.click(back);
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: `Open ${READY.title}` }),
    );
  });

  it('shows a gate of a ready entry with the rules the server gives its kind', async () => {
    const text = `${HELLO_DOCUMENT.text}  - name: approve\n    human_review: Look at the draft.\n`;
    const view = HELLO_DOCUMENT.view!;
    const gated = {
      ...LIBRARY_DOCUMENT,
      text,
      view: {
        ...view,
        stages: [
          ...view.stages,
          {
            name: 'approve',
            kind: 'human_review',
            agent: '',
            human_review: 'Look at the draft.',
            range: { line: 9, end_line: 10 },
          },
        ],
      },
      stageFields: {
        ...HELLO_DOCUMENT.stageFields,
        human_review: [
          { key: 'name', type: 'name' as const, required: true },
          { key: 'human_review', type: 'text' as const, required: true },
        ],
      },
    };
    subject({
      getLibrary: vi.fn(() => Promise.resolve(gated)),
      validate: vi.fn(() =>
        Promise.resolve({
          errors: 0,
          warnings: 0,
          infos: 0,
          view: gated.view,
          diagnostics: [],
        }),
      ),
    });
    fireEvent.click(
      await screen.findByRole('button', { name: `Open ${READY.title}` }),
    );
    fireEvent.click(
      (await screen.findByTestId('node-stage-approve')).parentElement!,
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    const properties = screen.getByRole('tabpanel', { name: 'Properties' });
    expect(
      (
        within(properties).getByRole('textbox', {
          name: 'human_review',
        }) as HTMLTextAreaElement
      ).value,
    ).toBe('Look at the draft.');
  });

  it('validates the copy name, copies, and opens the editable result', async () => {
    const { ports, onRootMoved } = subject();
    await screen.findByText(READY.title);
    fireEvent.click(
      screen.getByRole('button', { name: `Copy and edit ${READY.title}` }),
    );
    const dialog = screen.getByRole('dialog');
    const input = within(dialog).getByLabelText('Recipe name');

    fireEvent.change(input, { target: { value: 'Bad Name' } });
    expect(
      (
        within(dialog).getByRole('button', {
          name: 'Create copy',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    fireEvent.change(input, { target: { value: 'adversarial-review' } });
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Create copy' }),
    );

    expect(ports.copyLibrary).toHaveBeenCalledWith(
      READY.name,
      'adversarial-review',
    );
    await waitFor(() =>
      expect(onRootMoved).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'adversarial-review',
          readOnly: false,
        }),
        'copy',
      ),
    );
  });

  it('blocks through the parent when copy outcome is uncertain', async () => {
    const uncertain = new ApiError(
      'Reload the page before editing or running anything.',
      200,
      ROOT_UNCERTAIN_CODE,
    );
    const { onRootUncertain } = subject({
      copyLibrary: vi.fn(() => Promise.reject(uncertain)),
    });
    await screen.findByText(READY.title);
    fireEvent.click(
      screen.getByRole('button', { name: `Copy and edit ${READY.title}` }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));

    await waitFor(() =>
      expect(onRootUncertain).toHaveBeenCalledWith(uncertain.message),
    );
  });

  it('submits a copy only once while the first request is pending', async () => {
    const pending = deferred<typeof HELLO_DOCUMENT>();
    const copyLibrary = vi.fn(() => pending.promise);
    const { onRootMoved } = subject({ copyLibrary });
    await screen.findByText(READY.title);
    fireEvent.click(
      screen.getByRole('button', { name: `Copy and edit ${READY.title}` }),
    );
    const create = screen.getByRole('button', { name: 'Create copy' });

    fireEvent.click(create);
    fireEvent.click(create);

    expect(copyLibrary).toHaveBeenCalledTimes(1);
    pending.resolve(HELLO_DOCUMENT);
    await waitFor(() => expect(onRootMoved).toHaveBeenCalledTimes(1));
  });

  it('aborts a detail request when the view unmounts', async () => {
    const pending = deferred<typeof LIBRARY_DOCUMENT>();
    let signal: AbortSignal | undefined;
    const { unmount } = subject({
      getLibrary: vi.fn((_name, requestSignal) => {
        signal = requestSignal;
        return pending.promise;
      }),
    });
    await screen.findByText(READY.title);
    fireEvent.click(
      screen.getByRole('button', { name: `Open ${READY.title}` }),
    );

    unmount();

    expect(signal?.aborted).toBe(true);
  });

  it('aborts the prior detail request when Open is repeated', async () => {
    const signals: AbortSignal[] = [];
    subject({
      getLibrary: vi.fn((_name, signal) => {
        signals.push(signal);
        return new Promise<typeof LIBRARY_DOCUMENT>(() => undefined);
      }),
    });
    await screen.findByText(READY.title);
    const open = screen.getByRole('button', { name: `Open ${READY.title}` });

    fireEvent.click(open);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Library' }));
    fireEvent.click(
      screen.getByRole('button', { name: `Open ${READY.title}` }),
    );

    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
  });

  it('shows the server refusal when a run starts before copying', async () => {
    const refusal = 'A run is already active in this workspace.';
    subject({
      copyLibrary: vi.fn(() =>
        Promise.reject(
          new ApiError(refusal, 409, 'already_running', '20261024-0412-a7b3c'),
        ),
      ),
    });
    await screen.findByText(READY.title);
    fireEvent.click(
      screen.getByRole('button', { name: `Copy and edit ${READY.title}` }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));

    expect(await screen.findByText(refusal)).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('keeps a name clash in the dialog', async () => {
    subject({
      copyLibrary: vi.fn(() =>
        Promise.reject(new Error('A workflow with this name already exists.')),
      ),
    });
    await screen.findByText(READY.title);
    fireEvent.click(
      screen.getByRole('button', { name: `Copy and edit ${READY.title}` }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }));

    expect(
      await screen.findByText('A workflow with this name already exists.'),
    ).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
  async function openWizard(over = {}, options = {}) {
    const view = subject(over, options);
    await screen.findByText(READY.title);
    fireEvent.click(screen.getByRole('button', { name: 'New recipe' }));
    return view;
  }

  // The copy dialog stays in the page while it is hidden, so the wizard is
  // found by its own name and never by the role alone.
  const wizard = () => screen.getByRole('dialog', { name: /New recipe: Step/ });

  const fill = (label: string, value: string) =>
    fireEvent.change(within(wizard()).getByLabelText(label), {
      target: { value },
    });

  const press = (name: string) =>
    fireEvent.click(within(wizard()).getByRole('button', { name }));

  it('creates the workflow it showed and opens it', async () => {
    const created = {
      ...HELLO_DOCUMENT,
      name: 'my-workflow',
      view: HELLO_DOCUMENT.view && {
        ...HELLO_DOCUMENT.view,
        name: 'my-workflow',
      },
    };
    const createWorkflow = vi.fn(() => Promise.resolve(created));
    const { onRootMoved, onAnnounce } = await openWizard({ createWorkflow });
    fill('Recipe name', 'my-workflow');
    fill('Outcome', 'Ship the change');
    press('Next');
    const shown = (
      within(wizard()).getByTestId('new-workflow-yaml') as HTMLTextAreaElement
    ).value;
    press('Create');

    expect(createWorkflow).toHaveBeenCalledWith('my-workflow', shown);
    await waitFor(() =>
      expect(onRootMoved).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'my-workflow', readOnly: false }),
        'create',
      ),
    );
    expect(onAnnounce).toHaveBeenCalledWith('my-workflow created and opened.');
  });

  it('keeps a refusal on the review step, and drops it once the name changes', async () => {
    const refusal = 'A workflow with this name already exists.';
    await openWizard({
      createWorkflow: vi.fn(() => Promise.reject(new Error(refusal))),
    });
    fill('Recipe name', 'hello');
    fill('Outcome', 'Ship the change');
    press('Next');
    press('Create');

    expect(await screen.findByText(refusal)).toBeTruthy();
    expect(within(wizard()).getByTestId('new-workflow-yaml')).toBeTruthy();

    // The refusal was about `hello`, so it must not survive another name.
    press('Previous');
    fill('Recipe name', 'free-name');
    press('Next');

    expect(within(wizard()).queryByText(refusal)).toBeNull();
    expect(within(wizard()).getByText('free-name.yml')).toBeTruthy();
  });

  it('blocks through the parent when the create outcome is uncertain', async () => {
    const uncertain = new ApiError(
      'Reload the page before editing or running anything.',
      200,
      ROOT_UNCERTAIN_CODE,
    );
    const { onRootUncertain } = await openWizard({
      createWorkflow: vi.fn(() => Promise.reject(uncertain)),
    });
    fill('Recipe name', 'my-workflow');
    fill('Outcome', 'Ship the change');
    press('Next');
    press('Create');

    await waitFor(() =>
      expect(onRootUncertain).toHaveBeenCalledWith(uncertain.message),
    );
  });

  it('creates only once while the first request is pending', async () => {
    const pending = deferred<typeof HELLO_DOCUMENT>();
    const createWorkflow = vi.fn(() => pending.promise);
    await openWizard({ createWorkflow });
    fill('Recipe name', 'my-workflow');
    fill('Outcome', 'Ship the change');
    press('Next');
    press('Create');
    press('Create');

    expect(createWorkflow).toHaveBeenCalledTimes(1);
    pending.resolve(HELLO_DOCUMENT);
  });

  it('asks the parent before dropping unsaved changes, naming the recipe', async () => {
    const createWorkflow = vi.fn(() => Promise.resolve(HELLO_DOCUMENT));
    const beforeRootMove = vi.fn(() => false);
    await openWizard({ createWorkflow }, { beforeRootMove });
    fill('Recipe name', 'my-workflow');
    fill('Outcome', 'Ship the change');
    press('Next');
    press('Create');

    expect(beforeRootMove).toHaveBeenCalledWith('the new recipe');
    expect(createWorkflow).not.toHaveBeenCalled();
  });

  it('keeps New recipe focusable but unavailable during an active run', async () => {
    const reason = 'A run is already active in this workspace.';
    subject({}, { activeRunReason: reason });
    await screen.findByText(READY.title);

    const button = screen.getByRole('button', { name: 'New recipe' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it('returns focus to New recipe when the wizard is cancelled', async () => {
    await openWizard();
    press('Cancel');

    expect(
      screen.queryByRole('dialog', { name: /New recipe: Step/ }),
    ).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'New recipe' }),
    );
  });
});

/*
 * The wizard on its own: its two steps, the rules that hold step 1 and the
 * text step 2 shows need no Library around them. These cases render the
 * dialog directly, which keeps them off the list and its read, and they live
 * in this file because each test file pays for a jsdom of its own.
 */
const WIZARD_AGENTS = ['k-developer', 'k-quality-assurance'];

function wizardOnly(
  over: Partial<Parameters<typeof NewWorkflowDialog>[0]> = {},
) {
  const onCreate = vi.fn();
  const onDismiss = vi.fn();
  const onCandidateEdited = vi.fn();
  render(
    <NewWorkflowDialog
      agents={WIZARD_AGENTS}
      saving={false}
      onDismiss={onDismiss}
      onCreate={onCreate}
      onCandidateEdited={onCandidateEdited}
      {...over}
    />,
  );
  return { onCreate, onDismiss, onCandidateEdited };
}

const only = () => screen.getByRole('dialog', { name: /New recipe: Step/ });
const onlyField = (label: string) => within(only()).getByLabelText(label);
const onlyFill = (label: string, value: string) =>
  fireEvent.change(onlyField(label), { target: { value } });
const onlyPress = (name: string) =>
  fireEvent.click(within(only()).getByRole('button', { name }));
const onlyDetails = (name = 'my-workflow', outcome = 'Ship the change') => {
  onlyFill('Recipe name', name);
  onlyFill('Outcome', outcome);
};
const onlyYaml = () =>
  within(only()).getByTestId('new-workflow-yaml') as HTMLTextAreaElement;

describe('the New recipe wizard on its own', () => {
  it('opens on the name field, with no error until a field is typed in', () => {
    wizardOnly();

    expect(document.activeElement).toBe(onlyField('Recipe name'));
    expect(within(only()).queryByText('Enter a recipe name.')).toBeNull();
    expect(
      within(only()).queryByText('Say what the run must achieve.'),
    ).toBeNull();

    onlyFill('Outcome', ' ');
    expect(
      within(only()).getByText('Say what the run must achieve.'),
    ).toBeTruthy();
    expect(within(only()).queryByText('Enter a recipe name.')).toBeNull();
  });

  it('opens on its details step and holds it until the details are right', () => {
    wizardOnly();

    expect(within(only()).getByText('New recipe: Step 1')).toBeTruthy();
    expect(onlyField('Recipe name')).toBeTruthy();
    expect(onlyField('Outcome')).toBeTruthy();
    expect(within(only()).getByRole('radio', { name: /Blank/ })).toBeTruthy();
    expect(
      within(only()).queryByRole('button', { name: 'Previous' }),
    ).toBeNull();

    const next = () =>
      within(only()).getByRole('button', {
        name: 'Next',
      }) as HTMLButtonElement;
    // An empty name is refused once a typed one is cleared: an untouched
    // field shows no error.
    const refused: [name: string, outcome: string, message: string][] = [
      [
        'Bad Name',
        'Ship the change',
        'Use 1 to 64 lowercase letters, numbers, or hyphens, starting with a letter or number.',
      ],
      ['', 'Ship the change', 'Enter a recipe name.'],
      ['my-workflow', '   ', 'Say what the run must achieve.'],
      ['my-workflow', 'a'.repeat(301), 'Use at most 300 characters.'],
    ];

    for (const [name, outcome, message] of refused) {
      onlyDetails(name, outcome);
      expect(within(only()).getByText(message), message).toBeTruthy();
      expect(next().disabled, message).toBe(true);
    }

    onlyDetails();
    expect(next().disabled).toBe(false);
  });

  it('reviews the file it will write, and goes back with what was typed', () => {
    wizardOnly();
    onlyDetails();
    onlyPress('Next');

    expect(within(only()).getByText('New recipe: Step 2')).toBeTruthy();
    expect(within(only()).getByText('my-workflow.yml')).toBeTruthy();
    expect(onlyYaml().hasAttribute('readonly')).toBe(true);
    expect(onlyYaml().value).toContain('outcome: Ship the change');
    expect(
      within(only()).getByText('konductor flow trust my-workflow'),
    ).toBeTruthy();
    // Both ways to trust it, in the same words as the trust dialog uses.
    expect(
      within(only()).getByText(
        (_, element) =>
          element?.tagName === 'SPAN' &&
          element.textContent ===
            'A new recipe starts untrusted. To run it, press Run and answer y in the flow view terminal, or run konductor flow trust my-workflow in a terminal in the project folder.',
      ),
    ).toBeTruthy();
    expect(
      within(only()).getByRole('button', { name: 'Copy command' }),
    ).toBeTruthy();
    // The command says "flow" and the step says "recipe", so the step is
    // where the two words are joined up.
    expect(
      within(only()).getByText(/A recipe is a workflow file/),
    ).toBeTruthy();

    onlyPress('Previous');

    expect((onlyField('Recipe name') as HTMLInputElement).value).toBe(
      'my-workflow',
    );
    expect((onlyField('Outcome') as HTMLInputElement).value).toBe(
      'Ship the change',
    );
  });

  it('writes the stages of the starter, with agents the server listed', () => {
    wizardOnly({ agents: ['k-media-analyzer'] });
    onlyDetails();
    fireEvent.click(
      within(only()).getByRole('radio', { name: /Build, test and fix/ }),
    );
    onlyPress('Next');

    expect(onlyYaml().value).toContain('  - name: build\n');
    expect(onlyYaml().value).toContain('{test.report}');
    expect(onlyYaml().value).toContain('agent: k-media-analyzer');
    expect(onlyYaml().value).not.toContain('agent: k-developer');
  });

  it('creates exactly the text it showed', () => {
    const { onCreate } = wizardOnly();
    onlyDetails();
    onlyPress('Next');
    const shown = onlyYaml().value;

    onlyPress('Create');

    expect(onCreate).toHaveBeenCalledWith('my-workflow', shown);
  });

  it('refuses to create when the server lists no agent', () => {
    const { onCreate } = wizardOnly({ agents: [] });

    // The sentence is in the alert and again in the hidden text the disabled
    // Create button points at, so both steps are asked for all of them.
    const reason = 'There is no agent for the first stage of a new recipe.';
    expect(within(only()).getAllByText(reason).length).toBeGreaterThan(0);
    expect(
      within(only()).getByText(
        'Install the agents with `konductor install`, then try again.',
      ),
    ).toBeTruthy();

    onlyDetails();
    onlyPress('Next');

    expect(within(only()).getAllByText(reason).length).toBeGreaterThan(0);
    const create = within(only()).getByRole('button', { name: 'Create' });
    expect(create.getAttribute('aria-disabled')).toBe('true');
    onlyPress('Create');
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('shows the refusal it is given, and says when a detail changes', () => {
    const { onCandidateEdited } = wizardOnly({
      failure: 'A workflow with this name already exists.',
    });

    onlyFill('Recipe name', 'hello');
    expect(onCandidateEdited).toHaveBeenCalledTimes(1);
    onlyFill('Outcome', 'Ship the change');
    expect(onCandidateEdited).toHaveBeenCalledTimes(2);
    onlyPress('Next');
    expect(
      within(only()).getByText('A workflow with this name already exists.'),
    ).toBeTruthy();

    // Previous and the starter are the other two ways to change the candidate.
    onlyPress('Previous');
    fireEvent.click(
      within(only()).getByRole('radio', { name: /Draft then review/ }),
    );
    expect(onCandidateEdited).toHaveBeenCalledTimes(4);
  });
});

const YOURS: LocalRecipe[] = [
  {
    name: 'hello',
    scope: 'project',
    path: '~/work/app/.konductor/workflows/hello.yml',
  },
  { name: 'mine', scope: 'user', path: '~/.konductor/workflows/mine.yml' },
];

function yoursPorts(over: Partial<YoursPorts> = {}): YoursPorts {
  return {
    list: vi.fn(() => Promise.resolve(YOURS)),
    open: vi.fn(() => Promise.resolve({ ...HELLO_DOCUMENT, name: 'mine' })),
    beforeOpen: vi.fn(() => true),
    onMoving: vi.fn(),
    onOpened: vi.fn(),
    ...over,
  };
}

describe('Yours in the Library', () => {
  it('draws no Yours section for a server that does not list your recipes', async () => {
    subject();
    await screen.findByText(READY.title);
    expect(screen.queryByRole('heading', { name: 'Yours' })).toBeNull();
  });

  it('lists your other recipes and opens one as the start screen does', async () => {
    const yours = yoursPorts();
    subject({}, { yours });

    expect(await screen.findByRole('heading', { name: 'Yours' })).toBeTruthy();
    const list = await screen.findByRole('list', { name: 'Your recipes' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(
      within(list).getByRole('button', { name: 'Open mine, all projects' }),
    );

    expect(yours.beforeOpen).toHaveBeenCalledWith('mine');
    expect(yours.open).toHaveBeenCalledWith('mine');
    await waitFor(() =>
      expect(yours.onOpened).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'mine' }),
      ),
    );
  });

  it('greys every Library action while one of yours opens', async () => {
    subject({}, { yours: yoursPorts(), moving: true });
    await screen.findByText(READY.title);

    for (const name of [
      `Open ${READY.title}`,
      `Copy and edit ${READY.title}`,
      'New recipe',
    ]) {
      const button = screen.getByRole('button', { name });
      expect(button.getAttribute('aria-disabled'), name).toBe('true');
    }
    expect(screen.getAllByText(ROOT_MOVING).length).toBeGreaterThan(0);
  });
});

describe('the copy dialog', () => {
  it('opens on the name field and shows an error only once it is typed in', async () => {
    subject();
    await screen.findByText(READY.title);
    fireEvent.click(
      screen.getByRole('button', { name: `Copy and edit ${READY.title}` }),
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Copy and edit this recipe',
    });
    const input = within(dialog).getByLabelText('Recipe name');

    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'Adversarial-Copy' } });
    expect(
      within(dialog).getByText('Use lowercase: adversarial-copy'),
    ).toBeTruthy();
  });
});

describe('Yours in the Library, when an open goes wrong', () => {
  it('blocks through the parent when an open of yours is uncertain', async () => {
    const uncertain = new ApiError(
      'Reload the page before editing or running anything.',
      200,
      ROOT_UNCERTAIN_CODE,
    );
    const { onRootUncertain } = subject(
      {},
      { yours: yoursPorts({ open: vi.fn(() => Promise.reject(uncertain)) }) },
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open mine, all projects' }),
    );

    await waitFor(() =>
      expect(onRootUncertain).toHaveBeenCalledWith(uncertain.message),
    );
  });
});

describe('the read-only note of a Library entry', () => {
  it('says Copy and run after Start from Library', async () => {
    subject({}, { copyAction: COPY_AND_RUN });
    await screen.findByText(READY.title);
    fireEvent.click(
      screen.getByRole('button', { name: `Open ${READY.title}` }),
    );

    expect((await screen.findByTestId('read-only-note')).textContent).toContain(
      'Copy and run this recipe to run it.',
    );
    expect(screen.getByRole('button', { name: 'Copy and run' })).toBeTruthy();
  });

  it('says Copy and edit on the way to Design', async () => {
    subject();
    await screen.findByText(READY.title);
    fireEvent.click(
      screen.getByRole('button', { name: `Open ${READY.title}` }),
    );

    expect((await screen.findByTestId('read-only-note')).textContent).toContain(
      'Copy and edit this recipe to change it.',
    );
  });
});
