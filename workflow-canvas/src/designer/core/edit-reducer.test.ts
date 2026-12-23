// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { DiagnosticView, SaveResult } from '../../api/types';
import {
  HELLO_DOCUMENT,
  HELLO_TEXT,
  HELLO_VIEW,
  stageViewOf,
} from '../../test-support/fixtures';
import { stagesOf } from './draft';
import { reduce, reduceSlot } from './edit-reducer';
import {
  canSave,
  kindChangeBlocker,
  saveStatus,
  textOf,
  writeBlocker,
} from './edit-view';
import {
  EMPTY_SLOT,
  openDocument,
  type EditEvent,
  type EditSlot,
  type EditState,
} from './edit-state';

function opened(): EditState {
  const state = openDocument(HELLO_DOCUMENT);
  if (!state) throw new Error('The sample cannot be edited.');
  return state;
}

function run(state: EditState, ...events: EditEvent[]): EditState {
  return events.reduce((current, event) => {
    const next = reduce(current, event);
    if (!next) throw new Error(`${event.type} left nothing to edit.`);
    return next;
  }, state);
}

function finding(path: string, message = 'Wrong.'): DiagnosticView {
  return { message, path, line: 2, severity: 'error' };
}

// The keys of the saved stages that a draft keeps.
const KEPT_STAGES = HELLO_VIEW.stages.map(({ name, agent }) => ({
  name,
  agent,
}));

const NEW_DOCUMENT = {
  ...HELLO_DOCUMENT,
  hash: 'e'.repeat(64),
  view: { ...HELLO_VIEW, stages: [stageViewOf('only', 'k-tpm')] },
};

const SAVED_HASH = 'b'.repeat(64);

function savedResult(stages = HELLO_VIEW.stages): SaveResult {
  return {
    hash: SAVED_HASH,
    view: { ...HELLO_VIEW, stages },
    diagnostics: [],
  };
}

describe('a read-only workflow', () => {
  const readOnly = (): EditState => {
    const state = openDocument({ ...HELLO_DOCUMENT, readOnly: true });
    if (!state) throw new Error('The sample cannot be edited.');
    return state;
  };

  it.each([
    ['add', { type: 'add' }],
    ['insert', { type: 'insert', index: 1, agent: 'k-tpm' }],
    ['rename', { type: 'rename', id: 's1', name: 'other' }],
    ['set-agent', { type: 'set-agent', id: 's1', agent: 'k-tpm' }],
    ['remove', { type: 'remove', id: 's1' }],
    ['set-outcome', { type: 'set-outcome', outcome: 'Say hello' }],
  ] as const)('takes no %s', (_, event) => {
    const state = readOnly();

    expect(run(state, event)).toBe(state);
  });

  it('still lets a stage be selected', () => {
    expect(run(readOnly(), { type: 'select', id: 's2' }).selectedId).toBe('s2');
  });
});

describe('open', () => {
  it('starts a draft of the saved stages with the first one selected', () => {
    const state = opened();

    expect(stagesOf(state.draft)).toEqual(KEPT_STAGES);
    expect(state.selectedId).toBe('s1');
    expect(state.revision).toBe(0);
    expect(state.save).toEqual({ phase: 'idle' });
  });

  it.each([
    ['no file', { text: null, hash: null, view: null }],
    ['a file with errors', { view: null }],
  ])('leaves nothing to edit for %s', (_, change) => {
    expect(openDocument({ ...HELLO_DOCUMENT, ...change })).toBeUndefined();
  });

  it('ignores every other event until a workflow is open', () => {
    expect(reduce(undefined, { type: 'add' })).toBeUndefined();
    expect(
      reduce(undefined, { type: 'open', document: HELLO_DOCUMENT }),
    ).toBeDefined();
  });
});

describe('the intent outcome', () => {
  it('changes the outcome of the draft, and a save writes it', () => {
    const state = run(opened(), {
      type: 'set-outcome',
      outcome: 'Say hello in the README',
    });

    expect(state.draft.outcome).toBe('Say hello in the README');
    expect(state.revision).toBe(1);
    expect(textOf(state)).toBe(
      HELLO_TEXT.replace(
        '  outcome: Add a greeting to the README',
        '  outcome: Say hello in the README',
      ),
    );
    expect(canSave(state)).toBe(true);
  });

  it('takes no outcome over a text typed over the file', () => {
    const typed = run(opened(), { type: 'set-text', text: `${HELLO_TEXT}\n` });

    expect(run(typed, { type: 'set-outcome', outcome: 'Say hello' })).toBe(
      typed,
    );
  });
});

describe('renaming a stage whose outputs are read', () => {
  const TEXT = [
    'format: konductor/1',
    'name: hello',
    'version: 0.1.0',
    'intent:',
    '  outcome: Add a greeting to the README',
    'stages:',
    '  - name: draft',
    '    agent: k-developer',
    '    prompt: Write the greeting.',
    '    outputs:',
    '      note: NOTE.md',
    '  - name: review',
    '    agent: k-quality-assurance',
    '    prompt: Read {draft.note}.',
    '',
  ].join('\n');
  const linked = (): EditState => {
    const state = openDocument({
      ...HELLO_DOCUMENT,
      text: TEXT,
      view: {
        ...HELLO_VIEW,
        intent: { outcome: 'Add a greeting to the README' },
        params: {},
        stages: [
          { ...HELLO_VIEW.stages[0]!, outputs: { note: 'NOTE.md' } },
          HELLO_VIEW.stages[1]!,
        ],
      },
    });
    if (!state) throw new Error('The sample cannot be edited.');
    return state;
  };

  it('writes the new name and the references that follow it in one revision', () => {
    const start = linked();
    const state = run(start, { type: 'rename', id: 's1', name: 'write' });

    expect(state.revision).toBe(start.revision + 1);
    expect(textOf(state)).toBe(
      TEXT.replace('- name: draft', '- name: write').replace(
        'prompt: Read {draft.note}.',
        'prompt: "Read {write.note}."',
      ),
    );
  });

  it('takes the name and the references back together in one step', () => {
    const start = linked();
    const renamed = run(start, { type: 'rename', id: 's1', name: 'write' });
    const back = run(renamed, {
      type: 'restore',
      point: { shown: TEXT, draft: start.draft, selectedId: 's1' },
    });

    expect(textOf(back)).toBe(TEXT);
  });
});

describe('editing the draft', () => {
  it('adds a stage, selects it and counts a revision', () => {
    const state = run(opened(), { type: 'add' });

    expect(state.draft.stages.at(-1)).toMatchObject({ name: 'agent-1' });
    expect(state.selectedId).toBe(state.draft.stages.at(-1)?.id);
    expect(state.revision).toBe(1);
  });

  it('renames a stage and changes the agent of a stage', () => {
    const state = run(
      opened(),
      { type: 'rename', id: 's1', name: 'write' },
      { type: 'set-agent', id: 's2', agent: 'k-architect' },
    );

    expect(stagesOf(state.draft)).toEqual([
      { name: 'write', agent: 'k-developer' },
      { name: 'review', agent: 'k-architect' },
    ]);
    expect(state.revision).toBe(2);
  });

  it('does not count a revision when a value does not change', () => {
    const start = opened();

    expect(reduce(start, { type: 'rename', id: 's1', name: 'draft' })).toBe(
      start,
    );
    expect(
      reduce(start, { type: 'set-agent', id: 's1', agent: 'k-developer' }),
    ).toBe(start);
    expect(reduce(start, { type: 'rename', id: 'nope', name: 'x' })).toBe(
      start,
    );
  });

  it('deletes the selected stage and selects the one before it', () => {
    const state = run(
      opened(),
      { type: 'select', id: 's2' },
      { type: 'remove', id: 's2' },
    );

    expect(stagesOf(state.draft)).toEqual([KEPT_STAGES[0]]);
    expect(state.selectedId).toBe('s1');
  });

  it('deletes the first stage and selects the next one', () => {
    const state = run(opened(), { type: 'remove', id: 's1' });

    expect(state.selectedId).toBe('s2');
  });

  it('keeps the selection when another stage is deleted', () => {
    const state = run(opened(), { type: 'remove', id: 's2' });

    expect(state.selectedId).toBe('s1');
  });

  it('keeps the last stage', () => {
    const one = run(opened(), { type: 'remove', id: 's2' });

    expect(reduce(one, { type: 'remove', id: 's1' })).toBe(one);
  });

  it('selects only a stage that is in the draft', () => {
    const start = opened();

    expect(run(start, { type: 'select', id: 's2' }).selectedId).toBe('s2');
    expect(reduce(start, { type: 'select', id: 'nope' })).toBe(start);
  });
});

describe('check', () => {
  it('keeps the findings of the check of the current draft', () => {
    const state = run(
      opened(),
      { type: 'add' },
      {
        type: 'checked',
        revision: 1,
        diagnostics: [finding('stages[2].name')],
      },
    );

    expect(state.check).toEqual({
      revision: 1,
      diagnostics: [finding('stages[2].name')],
      problems: [
        { message: 'Wrong.', severity: 'error', stageId: 's3', field: 'name' },
      ],
    });
  });

  it('keeps the findings of an older draft on show until the new check answers', () => {
    const state = run(
      opened(),
      { type: 'add' },
      {
        type: 'checked',
        revision: 1,
        diagnostics: [finding('stages[2].name')],
      },
      { type: 'rename', id: 's3', name: 'x' },
    );

    expect(state.revision).toBe(2);
    expect(state.check.revision).toBe(1);
    expect(state.check.diagnostics).toEqual([finding('stages[2].name')]);
  });

  it('drops the findings of a draft that has changed since', () => {
    const state = run(
      opened(),
      { type: 'add' },
      { type: 'add' },
      {
        type: 'checked',
        revision: 1,
        diagnostics: [finding('stages[2].name')],
      },
    );

    expect(state.check.revision).toBe(0);
  });
});

describe('save', () => {
  const dirty = () =>
    run(opened(), { type: 'set-agent', id: 's1', agent: 'k-tpm' });

  it('starts only when there is something to save', () => {
    expect(run(dirty(), { type: 'save' }).save).toEqual({ phase: 'saving' });
    const clean = opened();
    expect(reduce(clean, { type: 'save' })).toBe(clean);
  });

  it('does not start while the check of the draft has found errors', () => {
    const bad = run(dirty(), {
      type: 'checked',
      revision: 1,
      diagnostics: [finding('stages[0].agent')],
    });

    expect(reduce(bad, { type: 'save' })).toBe(bad);
  });

  it('does not start a second save while one is going', () => {
    const saving = run(dirty(), { type: 'save' });

    expect(reduce(saving, { type: 'save' })).toBe(saving);
  });

  it('makes the sent text the saved one and keeps the draft', () => {
    const saved = run(
      dirty(),
      { type: 'save' },
      {
        type: 'saved',
        text: 'new text',
        result: savedResult([
          stageViewOf('draft', 'k-tpm'),
          HELLO_VIEW.stages[1]!,
        ]),
      },
    );

    expect(saved.saved).toMatchObject({ text: 'new text', hash: SAVED_HASH });
    expect(saved.saved.view.stages[0]?.agent).toBe('k-tpm');
    expect(saved.save).toEqual({ phase: 'saved' });
    expect(stagesOf(saved.draft)[0]?.agent).toBe('k-tpm');
  });

  it('settles after removing the last saved output', () => {
    const text = HELLO_TEXT.replace(
      '    agent: k-developer\n',
      '    agent: k-developer\n    outputs:\n      design: DESIGN.md\n',
    );
    const state = openDocument({
      ...HELLO_DOCUMENT,
      text,
      view: {
        ...HELLO_VIEW,
        stages: [
          { ...HELLO_VIEW.stages[0]!, outputs: { design: 'DESIGN.md' } },
          HELLO_VIEW.stages[1]!,
        ],
      },
    })!;
    const outputId = state.draft.stages[0]!.outputs![0]!.id;
    const saving = run(
      state,
      { type: 'remove-output', stageId: 's1', outputId },
      { type: 'save' },
    );
    const saved = run(saving, {
      type: 'saved',
      text: textOf(saving)!,
      result: savedResult([
        { ...HELLO_VIEW.stages[0]!, outputs: {} },
        HELLO_VIEW.stages[1]!,
      ]),
    });

    expect(saveStatus(saved)).toEqual({ kind: 'success', text: 'Saved' });
  });

  it('replaces the findings of an older draft with those of the save', () => {
    const saved = run(
      opened(),
      { type: 'set-agent', id: 's1', agent: 'nope' },
      {
        type: 'checked',
        revision: 1,
        diagnostics: [finding('stages[0].agent')],
      },
      { type: 'set-agent', id: 's1', agent: 'k-tpm' },
      { type: 'save' },
      {
        type: 'saved',
        text: 'x',
        result: savedResult([
          stageViewOf('draft', 'k-tpm'),
          HELLO_VIEW.stages[1]!,
        ]),
      },
    );

    expect(saved.check).toEqual({ revision: 2, diagnostics: [], problems: [] });
  });

  it('leaves the findings alone when the draft changed during the save', () => {
    const note: DiagnosticView = {
      message: 'Odd.',
      path: 'stages[0].agent',
      line: 2,
      severity: 'warning',
    };
    const saving = run(
      opened(),
      { type: 'set-agent', id: 's1', agent: 'k-tpm' },
      { type: 'checked', revision: 1, diagnostics: [note] },
      { type: 'save' },
    );
    expect(saving.save).toEqual({ phase: 'saving' });

    const saved = run(
      saving,
      { type: 'rename', id: 's2', name: 'qa' },
      {
        type: 'saved',
        text: 'x',
        result: {
          ...savedResult([
            stageViewOf('draft', 'k-tpm'),
            HELLO_VIEW.stages[1]!,
          ]),
          diagnostics: [finding('stages[1].name', 'From the save.')],
        },
      },
    );

    expect(saved.save).toEqual({ phase: 'saved' });
    expect(saved.saved.hash).toBe(SAVED_HASH);
    expect(saved.check).toBe(saving.check);
    expect(saved.check.diagnostics).toEqual([note]);
  });

  it('keeps an edit made while the save was going, unsaved and due a check', () => {
    const saving = run(dirty(), { type: 'save' });
    const edited = run(saving, { type: 'rename', id: 's2', name: 'qa' });
    expect(edited.save).toEqual({ phase: 'saving' });

    const saved = run(edited, {
      type: 'saved',
      text: textOf(saving)!,
      result: savedResult([
        stageViewOf('draft', 'k-tpm'),
        HELLO_VIEW.stages[1]!,
      ]),
    });

    expect(saved.draft.stages[1]?.name).toBe('qa');
    expect(saved.saved.view.stages[1]?.name).toBe('review');
    expect(saveStatus(saved)).toEqual({
      kind: 'warning',
      text: 'Unsaved changes',
    });
    expect(saved.check.revision).toBeLessThan(saved.revision);
    expect(canSave(saved)).toBe(true);
    expect(textOf(saved)).toContain('name: qa');
  });

  it('forgets that it was saved once the draft changes again', () => {
    const state = run(
      dirty(),
      { type: 'save' },
      { type: 'saved', text: 'x', result: savedResult() },
      { type: 'add' },
    );

    expect(state.save).toEqual({ phase: 'idle' });
  });

  it('waits for a reload after a conflict, and edits do not clear it', () => {
    const state = run(
      dirty(),
      { type: 'save' },
      { type: 'conflict' },
      { type: 'add' },
    );

    expect(state.save).toEqual({ phase: 'conflict' });
    expect(reduce(state, { type: 'save' })).toBe(state);
  });

  it('shows the findings of a refused save for the draft that was sent', () => {
    const state = run(
      dirty(),
      { type: 'save' },
      {
        type: 'refused',
        revision: 1,
        diagnostics: [finding('stages[0].agent')],
      },
    );

    expect(state.save).toEqual({ phase: 'idle' });
    expect(state.check).toEqual({
      revision: 1,
      diagnostics: [finding('stages[0].agent')],
      problems: [
        { message: 'Wrong.', severity: 'error', stageId: 's1', field: 'agent' },
      ],
    });
  });

  it('ignores the findings of a refused save if the draft has changed since', () => {
    const state = run(
      dirty(),
      { type: 'save' },
      { type: 'rename', id: 's2', name: 'qa' },
      {
        type: 'refused',
        revision: 1,
        diagnostics: [finding('stages[0].agent')],
      },
    );

    expect(state.check.revision).toBe(0);
    expect(state.save).toEqual({ phase: 'idle' });
  });

  it('keeps the sentence of a save that failed, until the draft changes', () => {
    const failed = run(
      dirty(),
      { type: 'save' },
      { type: 'failed', message: 'The server did not answer.' },
    );

    expect(failed.save).toEqual({
      phase: 'failed',
      message: 'The server did not answer.',
    });
    expect(run(failed, { type: 'add' }).save).toEqual({ phase: 'idle' });
  });
});

describe('reload', () => {
  it('starts a new draft from the document and drops the old one', () => {
    const state = run(
      opened(),
      { type: 'add' },
      { type: 'save' },
      { type: 'conflict' },
      { type: 'reload' },
    );
    expect(state.save).toEqual({ phase: 'reloading' });

    const next = run(state, { type: 'reloaded', document: NEW_DOCUMENT });

    expect(stagesOf(next.draft)).toEqual([{ name: 'only', agent: 'k-tpm' }]);
    expect(next.saved.hash).toBe(NEW_DOCUMENT.hash);
    expect(next.revision).toBeGreaterThan(state.revision);
    expect(next.save.phase).toBe('reloaded');
  });

  it('stays in the conflict, with a reason, when the file can no longer be edited', () => {
    const state = run(
      opened(),
      { type: 'conflict' },
      { type: 'reload' },
      { type: 'reloaded', document: { ...HELLO_DOCUMENT, view: null } },
    );

    expect(state.save).toMatchObject({ phase: 'conflict' });
    expect(state.save).toHaveProperty('problem');
  });

  it('stays in the conflict, with the sentence, when the load failed', () => {
    const state = run(
      opened(),
      { type: 'conflict' },
      { type: 'reload' },
      { type: 'reload-failed', message: 'The server did not answer.' },
    );

    expect(state.save).toEqual({
      phase: 'conflict',
      problem: 'The server did not answer.',
    });
  });
});

describe('an answer that is meant for an earlier document or an earlier save', () => {
  const OLD_ERROR = finding('stages[0].name');

  function reloadedAfterEdits(): { before: EditState; after: EditState } {
    const before = run(
      opened(),
      { type: 'rename', id: 's1', name: 'a' },
      { type: 'rename', id: 's1', name: 'b' },
      { type: 'save' },
      { type: 'conflict' },
      { type: 'reload' },
    );
    const after = run(
      before,
      { type: 'reloaded', document: NEW_DOCUMENT },
      { type: 'rename', id: 's1', name: 'c' },
      { type: 'rename', id: 's1', name: 'd' },
    );
    return { before, after };
  }

  it('does not count a revision twice, also across a reload', () => {
    const { before, after } = reloadedAfterEdits();

    expect(after.revision).toBeGreaterThan(before.revision);
  });

  it('ignores the check of a draft from before a reload', () => {
    const { before, after } = reloadedAfterEdits();

    const next = run(after, {
      type: 'checked',
      revision: before.revision,
      diagnostics: [OLD_ERROR],
    });

    expect(next.check).toBe(after.check);
  });

  it('ignores the check of a draft from before a new document was opened', () => {
    const before = run(opened(), { type: 'rename', id: 's1', name: 'a' });
    const after = reduce(before, { type: 'open', document: NEW_DOCUMENT })!;

    expect(after.revision).toBeGreaterThan(before.revision);
    expect(
      run(after, {
        type: 'checked',
        revision: before.revision,
        diagnostics: [OLD_ERROR],
      }).check,
    ).toBe(after.check);
  });

  it.each([
    ['saved', { type: 'saved', text: 'x', result: savedResult() }],
    ['conflict', { type: 'conflict' }],
    ['refused', { type: 'refused', revision: 0, diagnostics: [] }],
    ['failed', { type: 'failed', message: 'Late.' }],
  ] as const)('ignores a late %s when no save is going on', (_, event) => {
    const state = run(opened(), { type: 'rename', id: 's1', name: 'a' });

    expect(reduce(state, event)).toBe(state);
  });

  it.each([
    ['reloaded', { type: 'reloaded', document: NEW_DOCUMENT }],
    ['reload-failed', { type: 'reload-failed', message: 'Late.' }],
  ] as const)('ignores a late %s when no reload is going on', (_, event) => {
    const state = run(opened(), { type: 'rename', id: 's1', name: 'a' });

    expect(reduce(state, event)).toBe(state);
  });

  it('does not let a late save answer replace the file of a reload', () => {
    const { after } = reloadedAfterEdits();

    const next = reduce(after, {
      type: 'saved',
      text: 'old',
      result: savedResult(),
    });

    expect(next?.saved.hash).toBe(NEW_DOCUMENT.hash);
  });

  it('keeps that a failed save may have been written', () => {
    const state = run(
      opened(),
      { type: 'rename', id: 's1', name: 'a' },
      { type: 'save' },
      { type: 'failed', message: 'No answer.', uncertain: true },
    );

    expect(state.save).toEqual({
      phase: 'failed',
      message: 'No answer.',
      uncertain: true,
    });
  });
});

describe('an edit made while a save is in flight', () => {
  const sentStages = [stageViewOf('draft', 'k-tpm'), HELLO_VIEW.stages[1]!];
  const outputText = HELLO_TEXT.replace(
    '    agent: k-developer\n',
    '    agent: k-developer\n    outputs:\n      a: A.md\n      b: B.md\n',
  );
  const outputStages = [
    {
      ...HELLO_VIEW.stages[0]!,
      outputs: { a: 'A.md', b: 'B.md' },
    },
    HELLO_VIEW.stages[1]!,
  ];
  const outputSaving = () => {
    const initial = openDocument({
      ...HELLO_DOCUMENT,
      text: outputText,
      view: { ...HELLO_VIEW, stages: outputStages },
    });
    if (!initial) throw new Error('The output sample cannot be edited.');
    const first = initial.draft.stages[0]!;
    const a = first.outputs![0]!;
    const b = first.outputs![1]!;
    const changed = run(
      initial,
      { type: 'remove-output', stageId: first.id, outputId: a.id },
      { type: 'add-output', stageId: first.id },
    );
    const c = changed.draft.stages[0]!.outputs!.at(-1)!;
    const saving = run(
      changed,
      {
        type: 'set-output',
        stageId: first.id,
        outputId: c.id,
        output: { name: 'c', path: 'C.md' },
      },
      { type: 'save' },
    );
    return { saving, b, c };
  };
  const outputSaveResult = () =>
    savedResult([
      {
        ...HELLO_VIEW.stages[0]!,
        outputs: { b: 'B.md', c: 'C.md' },
      },
      HELLO_VIEW.stages[1]!,
    ]);
  const checkText = HELLO_TEXT.replace(
    '    - id: readme-exists\n      file: README.md\n',
    '    - id: a\n      file: A.md\n    - id: b\n      file: B.md\n',
  );
  const checkView = {
    ...HELLO_VIEW,
    intent: {
      ...HELLO_VIEW.intent,
      accept: [
        { id: 'a', file: 'A.md' },
        { id: 'b', file: 'B.md' },
      ],
    },
  };
  const checkSaving = (replacement: boolean) => {
    const initial = openDocument({
      ...HELLO_DOCUMENT,
      text: checkText,
      view: checkView,
    });
    if (!initial) throw new Error('The check sample cannot be edited.');
    const a = initial.draft.checks![0]!;
    const b = initial.draft.checks![1]!;
    let changed = run(initial, { type: 'remove-check', key: a.key });
    let c: NonNullable<typeof changed.draft.checks>[number] | undefined;
    if (replacement) {
      changed = run(changed, { type: 'add-check' });
      c = changed.draft.checks!.at(-1)!;
      changed = run(changed, {
        type: 'set-check',
        key: c.key,
        check: { id: 'c', kind: 'file', file: 'C.md', run: [] },
      });
    }
    return { saving: run(changed, { type: 'save' }), b, c };
  };
  const checkSaveResult = (withReplacement: boolean): SaveResult => ({
    ...savedResult(),
    view: {
      ...HELLO_VIEW,
      intent: {
        ...HELLO_VIEW.intent,
        accept: [
          { id: 'b', file: 'B.md' },
          ...(withReplacement ? [{ id: 'c', file: 'C.md' }] : []),
        ],
      },
    },
  });
  const saving = () =>
    run(
      opened(),
      { type: 'set-agent', id: 's1', agent: 'k-tpm' },
      { type: 'save' },
    );
  const editedWhileSaving = () =>
    run(saving(), { type: 'rename', id: 's2', name: 'qa' });

  it('keeps source identity for a scalar output edit made during a structural save', () => {
    const { saving, b, c } = outputSaving();
    const edited = run(saving, {
      type: 'set-output',
      stageId: 's1',
      outputId: b.id,
      output: { name: 'b', path: 'B2.md' },
    });
    const saved = run(edited, {
      type: 'saved',
      text: saving.submitted!.text,
      result: outputSaveResult(),
    });

    expect(saved.draft.stages[0]!.outputs).toEqual([
      expect.objectContaining({ id: b.id, sourceIndex: 0, path: 'B2.md' }),
      expect.objectContaining({ id: c.id, sourceIndex: 1, path: 'C.md' }),
    ]);
    expect(textOf(saved)).toContain('b: B2.md');
    expect(textOf(saved)).toContain('c: C.md');
  });

  it('keeps remaining row identity after removal during a structural save', () => {
    const { saving, b, c } = outputSaving();
    const edited = run(saving, {
      type: 'remove-output',
      stageId: 's1',
      outputId: b.id,
    });
    const saved = run(edited, {
      type: 'saved',
      text: saving.submitted!.text,
      result: outputSaveResult(),
    });

    expect(saved.draft.stages[0]!.outputs).toEqual([
      expect.objectContaining({ id: c.id, sourceIndex: 1 }),
    ]);
    expect(textOf(saved)).not.toContain('b: B.md');
    expect(textOf(saved)).toContain('c: C.md');
  });

  it('resolves saved output rows after their stage is removed during a save', () => {
    const { saving } = outputSaving();
    const edited = run(saving, { type: 'remove', id: 's1' });
    const saved = run(edited, {
      type: 'saved',
      text: saving.submitted!.text,
      result: outputSaveResult(),
    });

    expect(saved.draft.stages.map(({ id }) => id)).toEqual(['s2']);
    expect(textOf(saved)).toContain('name: review');
    expect(textOf(saved)).not.toContain('name: draft');
  });

  it('keeps check identity for a scalar edit during a structural save', () => {
    const { saving, b, c } = checkSaving(true);
    const edited = run(saving, {
      type: 'set-check',
      key: b.key,
      check: { id: 'b', kind: 'file', file: 'B2.md', run: [] },
    });
    const saved = run(edited, {
      type: 'saved',
      text: saving.submitted!.text,
      result: checkSaveResult(true),
    });

    expect(saved.draft.checks).toEqual([
      expect.objectContaining({ key: b.key, sourceIndex: 0, file: 'B2.md' }),
      expect.objectContaining({ key: c!.key, sourceIndex: 1, file: 'C.md' }),
    ]);
    expect(textOf(saved)).toContain('file: B2.md');
    expect(textOf(saved)).toContain('file: C.md');
  });

  it('keeps check identity after removal without replacement', () => {
    const { saving, b } = checkSaving(false);
    const edited = run(saving, {
      type: 'set-check',
      key: b.key,
      check: { id: 'b', kind: 'file', file: 'B2.md', run: [] },
    });
    const saved = run(edited, {
      type: 'saved',
      text: saving.submitted!.text,
      result: checkSaveResult(false),
    });

    expect(saved.draft.checks).toEqual([
      expect.objectContaining({ key: b.key, sourceIndex: 0, file: 'B2.md' }),
    ]);
    expect(textOf(saved)).toContain('file: B2.md');
  });

  it('keeps the surviving check identity after removal during a save', () => {
    const { saving, b, c } = checkSaving(true);
    const edited = run(saving, { type: 'remove-check', key: b.key });
    const saved = run(edited, {
      type: 'saved',
      text: saving.submitted!.text,
      result: checkSaveResult(true),
    });

    expect(saved.draft.checks).toEqual([
      expect.objectContaining({ key: c!.key, sourceIndex: 1 }),
    ]);
    expect(textOf(saved)).not.toContain('id: b');
    expect(textOf(saved)).toContain('id: c');
  });

  it('takes no Add or indexed insertion while a form save is held', () => {
    const state = saving();

    expect(reduce(state, { type: 'add' })).toBe(state);
    expect(
      reduce(state, { type: 'insert', index: 1, agent: 'k-architect' }),
    ).toBe(state);
  });

  it('takes no insertion while a raw edit is held', () => {
    const state = run(opened(), {
      type: 'set-text',
      text: `${HELLO_TEXT}# raw`,
    });

    expect(
      reduce(state, { type: 'insert', index: 1, agent: 'k-architect' }),
    ).toBe(state);
  });

  it('is kept, with the sentence shown, when the save fails', () => {
    const failed = run(editedWhileSaving(), {
      type: 'failed',
      message: 'The server did not answer.',
    });

    expect(failed.save).toEqual({
      phase: 'failed',
      message: 'The server did not answer.',
    });
    expect(failed.draft.stages[1]?.name).toBe('qa');
    expect(saveStatus(failed).text).toBe('Unsaved changes');
    expect(textOf(failed)).toContain('name: qa');
    expect(failed.saved.hash).toBe(HELLO_DOCUMENT.hash);
    expect(canSave(failed)).toBe(true);
  });

  it('is kept, with the conflict standing, when the file changed', () => {
    const conflict = run(editedWhileSaving(), { type: 'conflict' });

    expect(conflict.save).toEqual({ phase: 'conflict' });
    expect(conflict.draft.stages[1]?.name).toBe('qa');
    expect(canSave(conflict)).toBe(false);
  });

  it('is kept as the text a reload replaces, so it can be taken away', () => {
    const reloading = run(
      editedWhileSaving(),
      { type: 'conflict' },
      { type: 'reload' },
    );
    const reloaded = run(reloading, {
      type: 'reloaded',
      document: NEW_DOCUMENT,
    });

    expect(reloaded.discarded).toContain('name: qa');
    expect(reloaded.discarded).toContain('agent: k-tpm');
    expect(reloaded.saved.hash).toBe(NEW_DOCUMENT.hash);
  });

  it('is not undone by the saved edit, with two edits made during one save', () => {
    const twice = run(
      saving(),
      { type: 'rename', id: 's2', name: 'q' },
      { type: 'rename', id: 's2', name: 'qa' },
    );
    expect(twice.revision).toBe(saving().revision + 2);

    const saved = run(twice, {
      type: 'saved',
      text: 'sent',
      result: savedResult(sentStages),
    });

    expect(saved.draft.stages[1]?.name).toBe('qa');
    expect(saveStatus(saved).text).toBe('Unsaved changes');
    expect(saved.check.revision).toBeLessThan(saved.revision);
  });

  it('keeps the findings of a check that answered for it before the save did', () => {
    const answered = run(editedWhileSaving(), {
      type: 'checked',
      revision: editedWhileSaving().revision,
      diagnostics: [finding('stages[1].name')],
    });

    const saved = run(answered, {
      type: 'saved',
      text: 'sent',
      result: savedResult(sentStages),
    });

    expect(saved.check).toBe(answered.check);
    expect(saved.check.revision).toBe(saved.revision);
    expect(canSave(saved)).toBe(false);
  });

  it('takes the findings of the save when the edit put the draft back to what was sent', () => {
    const back = run(
      saving(),
      { type: 'rename', id: 's2', name: 'qa' },
      { type: 'rename', id: 's2', name: 'review' },
    );

    const saved = run(back, {
      type: 'saved',
      text: 'sent',
      result: savedResult(sentStages),
    });

    expect(saveStatus(saved).text).toBe('Saved');
    expect(saved.check.revision).toBe(saved.revision);
  });

  it('ignores a check that answers for an earlier revision than the latest edit', () => {
    const twice = run(
      saving(),
      { type: 'rename', id: 's2', name: 'q' },
      { type: 'rename', id: 's2', name: 'qa' },
    );

    const late = run(twice, {
      type: 'checked',
      revision: twice.revision - 1,
      diagnostics: [finding('stages[1].name')],
    });

    expect(late.check).toBe(twice.check);
  });

  it('is not replaced by a save answer that comes after a reload began', () => {
    const reloading = run(editedWhileSaving(), { type: 'reload' });

    const late = reduce(reloading, {
      type: 'saved',
      text: 'sent',
      result: savedResult(sentStages),
    });

    expect(late).toBe(reloading);
  });
});

describe('removing a stage that is not in the draft', () => {
  it('is not a change', () => {
    const state = opened();

    expect(reduce(state, { type: 'remove', id: 'nope' })).toBe(state);
  });
});

describe('a reload', () => {
  const NEWER = {
    ...HELLO_DOCUMENT,
    text: HELLO_TEXT.slice(0, HELLO_TEXT.indexOf('  - name: draft')).concat(
      '  - name: only\n    agent: k-tpm\n',
    ),
    hash: 'e'.repeat(64),
    view: { ...HELLO_VIEW, stages: [stageViewOf('only', 'k-tpm')] },
  };

  function reloading(): EditState {
    return run(
      opened(),
      { type: 'rename', id: 's1', name: 'mine' },
      { type: 'save' },
      { type: 'conflict' },
      { type: 'reload' },
    );
  }

  it.each([
    ['add', { type: 'add' }],
    ['insert', { type: 'insert', index: 1, agent: 'k-tpm' }],
    ['rename', { type: 'rename', id: 's1', name: 'other' }],
    ['set-agent', { type: 'set-agent', id: 's1', agent: 'k-tpm' }],
    ['remove', { type: 'remove', id: 's2' }],
  ] as const)('takes no %s while the file loads', (_, event) => {
    const state = reloading();

    expect(reduce(state, event)).toBe(state);
  });

  it('keeps the text of the draft that it replaces', () => {
    const next = run(reloading(), { type: 'reloaded', document: NEWER });

    expect(next.save.phase).toBe('reloaded');
    expect(next.discarded).toContain('- name: mine');
  });

  it('keeps that text when the person goes on to edit', () => {
    const reloaded = run(reloading(), { type: 'reloaded', document: NEWER });

    const next = run(reloaded, { type: 'rename', id: 's1', name: 'again' });

    expect(next.save.phase).toBe('idle');
    expect(next.discarded).toBe(reloaded.discarded);
  });

  it('drops that text when the file is loaded again, or after a save', () => {
    const reloaded = run(reloading(), { type: 'reloaded', document: NEWER });
    const saved = run(
      reloaded,
      { type: 'rename', id: 's1', name: 'again' },
      { type: 'save' },
      { type: 'saved', text: 'text', result: savedResult() },
    );

    expect(run(reloaded, { type: 'reload' }).discarded).toBeUndefined();
    expect(saved.discarded).toBeUndefined();
  });

  it('keeps no text when the draft had no changes', () => {
    const state = run(
      opened(),
      { type: 'rename', id: 's1', name: 'mine' },
      { type: 'rename', id: 's1', name: 'draft' },
      { type: 'save' },
      { type: 'conflict' },
      { type: 'reload' },
    );

    const next = run(state, { type: 'reloaded', document: NEWER });
    expect(next.save).toEqual({ phase: 'reloaded' });
    expect(next.discarded).toBeUndefined();
  });

  it('keeps the draft when the file cannot be loaded', () => {
    const next = run(reloading(), { type: 'reload-failed', message: 'No.' });

    expect(stagesOf(next.draft)[0]?.name).toBe('mine');
  });
});

describe('reduce, when the session is lost', () => {
  const lost: EditEvent = { type: 'session-lost', message: 'Gone.' };

  it('shows the failure, as a lost session, and not as a save that failed', () => {
    const next = run(opened(), lost);

    expect(next.save).toEqual({
      phase: 'failed',
      message: 'Gone.',
      sessionLost: true,
    });
  });

  it('leaves a save or a load that is going on to its own answer', () => {
    const saving = run(
      opened(),
      { type: 'rename', id: 's1', name: 'x' },
      { type: 'save' },
    );
    const reloading = run(opened(), { type: 'reload' });

    expect(reduce(saving, lost)).toBe(saving);
    expect(reduce(reloading, lost)).toBe(reloading);
  });

  it('is cleared by the next change, as a failed save is', () => {
    const next = run(opened(), lost, { type: 'rename', id: 's1', name: 'x' });

    expect(next.save).toEqual({ phase: 'idle' });
  });
});

describe('revisions across a document that cannot be edited', () => {
  const NO_FILE = { ...HELLO_DOCUMENT, text: null, hash: null, view: null };
  const open = (document = HELLO_DOCUMENT): EditEvent => ({
    type: 'open',
    document,
  });

  function runSlot(...events: EditEvent[]): EditSlot {
    return events.reduce(reduceSlot, EMPTY_SLOT);
  }

  it('does not let a late check of the first document fit the next one', () => {
    const first = runSlot(open());
    const firstRevision = first.current!.revision;

    const second = runSlot(open(), open(NO_FILE), open(NEW_DOCUMENT));
    const late = reduceSlot(second, {
      type: 'checked',
      revision: firstRevision,
      diagnostics: [finding('stages[0].name')],
    });

    expect(second.current!.revision).toBeGreaterThan(firstRevision);
    expect(late).toBe(second);
  });

  it('keeps the count through a document with no file', () => {
    const edited = runSlot(
      open(),
      { type: 'add' },
      { type: 'add' },
      open(NO_FILE),
    );

    expect(edited.current).toBeUndefined();
    expect(edited.lastRevision).toBe(2);
    expect(reduceSlot(edited, open()).current!.revision).toBe(3);
  });

  it('keeps the count when a reload finds a document with no file', () => {
    const slot = runSlot(
      open(),
      { type: 'conflict' },
      { type: 'reload' },
      { type: 'reloaded', document: NO_FILE },
      open(NEW_DOCUMENT),
    );

    expect(slot.current!.revision).toBeGreaterThan(0);
  });

  it('still applies a check of the current revision', () => {
    const slot = runSlot(open(), open(NO_FILE), open(), {
      type: 'rename',
      id: 's1',
      name: 'a',
    });
    const next = reduceSlot(slot, {
      type: 'checked',
      revision: slot.current!.revision,
      diagnostics: [finding('stages[0].name')],
    });

    expect(next.current!.check.diagnostics).toHaveLength(1);
  });

  it('ignores events while there is nothing to edit', () => {
    const slot = runSlot(open(NO_FILE));

    expect(reduceSlot(slot, { type: 'add' })).toBe(slot);
    expect(slot.lastRevision).toBe(-1);
  });

  const EDITS: Record<string, EditEvent[]> = {
    open: [open()],
    'open new': [open(NEW_DOCUMENT)],
    'open without file': [open(NO_FILE)],
    edit: [{ type: 'add' }],
    reload: [
      { type: 'conflict' },
      { type: 'reload' },
      { type: 'reloaded', document: NEW_DOCUMENT },
    ],
    'reload without file': [
      { type: 'conflict' },
      { type: 'reload' },
      { type: 'reloaded', document: NO_FILE },
    ],
  };
  const NAMES = Object.keys(EDITS);

  it.each(
    Array.from({ length: 6 ** 3 }, (_, n) =>
      [0, 1, 2].map((digit) => NAMES[Math.floor(n / 6 ** digit) % 6]!),
    ),
  )('never gives a revision twice: %s, %s, %s', (...names) => {
    const seen = new Set<number>();
    let slot = EMPTY_SLOT;
    for (const name of names) {
      for (const event of EDITS[name]!) {
        const previous = slot.current;
        slot = reduceSlot(slot, event);
        const revision = slot.current?.revision;
        if (revision !== undefined && revision !== previous?.revision) {
          expect(seen.has(revision)).toBe(false);
          seen.add(revision);
        }
      }
    }
  });
});

describe('set-prompt', () => {
  const PROMPT = 'Write the greeting to README.md.';

  it('changes the prompt of the draft stage, counts a revision and leaves the check for it', () => {
    const state = opened();

    const next = run(state, { type: 'set-prompt', id: 's1', prompt: 'Hi.' });

    expect(next.draft.stages[0]?.prompt).toBe('Hi.');
    expect(next.draft.stages[1]?.prompt).toBe('');
    expect(next.revision).toBe(state.revision + 1);
    expect(next.check.revision).toBe(state.revision);
  });

  it('starts with the prompts of the saved text', () => {
    expect(opened().draft.stages.map((s) => s.prompt)).toEqual([PROMPT, '']);
  });

  it('changes nothing for the text the stage has, or for a stage that is not there', () => {
    const state = opened();

    expect(
      reduce(state, { type: 'set-prompt', id: 's1', prompt: PROMPT }),
    ).toBe(state);
    expect(reduce(state, { type: 'set-prompt', id: 's9', prompt: 'x' })).toBe(
      state,
    );
  });

  it('is refused while the workflow is read-only', () => {
    const state = openDocument({ ...HELLO_DOCUMENT, readOnly: true })!;

    expect(reduce(state, { type: 'set-prompt', id: 's1', prompt: 'x' })).toBe(
      state,
    );
  });

  it('forgets that a save finished, as any change does', () => {
    const saved = run(
      opened(),
      { type: 'set-prompt', id: 's1', prompt: 'Hi.' },
      { type: 'save' },
      {
        type: 'saved',
        text: textOf(
          run(opened(), { type: 'set-prompt', id: 's1', prompt: 'Hi.' }),
        )!,
        result: savedResult(),
      },
    );
    expect(saved.save.phase).toBe('saved');

    const next = run(saved, { type: 'set-prompt', id: 's1', prompt: 'Hello.' });

    expect(next.save.phase).toBe('idle');
  });

  it('keeps what a save wrote as the prompt the file has', () => {
    const typed = run(opened(), {
      type: 'set-prompt',
      id: 's1',
      prompt: 'One.\nTwo.',
    });
    const text = textOf(typed)!;

    const saved = run(
      typed,
      {
        type: 'save',
      },
      { type: 'saved', text, result: savedResult() },
    );

    expect(saved.saved.text).toBe(text);
    expect(textOf(saved)).toBe(text);
    expect(canSave(saved)).toBe(false);
  });
});

describe('reduce, moving a stage', () => {
  const names = (state: EditState) =>
    state.draft.stages.map((stage) => stage.name);

  it('puts the stage at the place asked for and keeps it selected', () => {
    const start = opened();
    const second = start.draft.stages[1]!.id;

    const next = run(start, { type: 'move', id: second, to: 0 });

    expect(names(next)).toEqual(['review', 'draft']);
    expect(next.selectedId).toBe(second);
    expect(next.revision).toBeGreaterThan(start.revision);
  });

  it('writes the file in the new order, with every other byte kept', () => {
    const start = opened();
    const next = run(start, {
      type: 'move',
      id: start.draft.stages[1]!.id,
      to: 0,
    });
    const text = textOf(next);

    expect(text).toBeDefined();
    expect(text!.indexOf('name: review')).toBeLessThan(
      text!.indexOf('name: draft'),
    );
    expect([...text!].sort().join('')).toBe([...HELLO_TEXT].sort().join(''));
  });

  it('leaves the draft alone for a place it already holds', () => {
    const start = opened();

    const next = run(start, {
      type: 'move',
      id: start.draft.stages[0]!.id,
      to: 0,
    });

    expect(next).toBe(start);
  });

  it('leaves the draft alone when a reference would then point forward', () => {
    const linked = run(opened(), {
      type: 'add-output',
      stageId: opened().draft.stages[0]!.id,
    });
    const first = linked.draft.stages[0]!;
    const second = linked.draft.stages[1]!;
    const withOutput = run(linked, {
      type: 'set-output',
      stageId: first.id,
      outputId: first.outputs![0]!.id,
      output: { name: 'notes', path: 'notes.md' },
    });
    const withLink = run(withOutput, {
      type: 'link-output',
      sourceId: first.id,
      targetId: second.id,
      outputName: 'notes',
    });

    const next = run(withLink, { type: 'move', id: second.id, to: 0 });

    expect(next).toBe(withLink);
    expect(names(next)).toEqual(['draft', 'review']);
  });
});

describe('reduce, restoring a step of the edit history', () => {
  // A step of the history as the view records one: the text a save would
  // write, with the draft that writes it.
  function pointOf(state: EditState) {
    const text = textOf(state);
    if (text === undefined) throw new Error('The draft writes no text.');
    return {
      text,
      shown: text,
      draft: state.draft,
      selectedId: state.selectedId,
    };
  }

  it('puts the draft back, so the text a save writes is the step’s', () => {
    const start = opened();
    const point = pointOf(start);
    const changed = run(start, { type: 'rename', id: 's1', name: 'drafting' });

    const back = run(changed, { type: 'restore', point });

    expect(stagesOf(back.draft).map(({ name }) => name)).toEqual(
      stagesOf(start.draft).map(({ name }) => name),
    );
    expect(textOf(back)).toBe(HELLO_TEXT);
    expect(back.revision).toBeGreaterThan(changed.revision);
  });

  it('brings a deleted stage back with the step that still had it', () => {
    const start = opened();
    const point = pointOf(start);
    const deleted = run(start, { type: 'remove', id: 's1' });
    expect(deleted.draft.stages).toHaveLength(1);

    const back = run(deleted, { type: 'restore', point });

    expect(back.draft.stages).toHaveLength(2);
    expect(textOf(back)).toBe(point.text);
  });

  it('keeps the picked stage while the step still has it', () => {
    const start = opened();
    const point = pointOf(start);
    const changed = run(
      start,
      { type: 'rename', id: 's1', name: 'drafting' },
      { type: 'select', id: 's2' },
    );

    expect(run(changed, { type: 'restore', point }).selectedId).toBe('s2');
  });

  it('picks the step’s stage when the one picked is not in it', () => {
    const start = opened();
    const added = run(start, { type: 'add' });
    const point = pointOf(added);
    const removed = run(added, { type: 'remove', id: 's1' });
    const picked = run(removed, { type: 'select', id: 's2' });
    const gone = run(picked, { type: 'remove', id: 's2' });

    const back = run(gone, { type: 'restore', point });

    expect(back.draft.stages.map(({ id }) => id)).toContain('s1');
    expect(back.draft.stages.map(({ id }) => id)).toContain(back.selectedId);
  });

  it('takes a raw edit back to the step before it', () => {
    const start = opened();
    const point = pointOf(start);
    const typed = run(start, {
      type: 'set-text',
      text: `${HELLO_TEXT}# typed over\n`,
    });
    expect(typed.raw).toBeDefined();

    const back = run(typed, { type: 'restore', point });

    expect(back.raw).toBeUndefined();
    expect(textOf(back)).toBe(HELLO_TEXT);
  });

  it('adopts the text whole when the step’s draft does not write it', () => {
    // The step the YAML box records when the whole text is typed over: its
    // text is the typed one and its draft is the one the file holds, which
    // does not write it. The text is taken as typed text, so a save writes
    // it as it stands and the box shows the step either way.
    const start = opened();
    const typed = `${HELLO_TEXT}# typed over\n`;
    const point = {
      text: typed,
      shown: typed,
      draft: start.draft,
      selectedId: start.selectedId,
    };

    const back = run(start, { type: 'restore', point });

    expect(back.raw).toBe(typed);
    expect(textOf(back)).toBe(typed);
  });

  it('writes a stage deleted and saved back into its own place', () => {
    const start = opened();
    const point = pointOf(start);
    const removed = run(start, { type: 'remove', id: 's1' });
    const saved = run(
      removed,
      { type: 'save' },
      {
        type: 'saved',
        text: textOf(removed) ?? '',
        result: savedResult([HELLO_VIEW.stages[1]!]),
      },
    );

    const back = run(saved, { type: 'restore', point });

    // The file lost the first stage, so the step puts it back where it was
    // rather than after the stage that outlived it.
    expect(textOf(back)).toBe(point.text);
    expect(back.raw).toBeUndefined();
  });

  it('puts a draft the writer cannot write back as it was', () => {
    // A half-filled output row: the writer refuses it, so the step holds no
    // text. The step still puts the row back, and the save stays shut.
    const start = opened();
    const half = run(start, { type: 'add-output', stageId: 's1' });
    expect(textOf(half)).toBeUndefined();
    const point = {
      shown: HELLO_TEXT,
      draft: half.draft,
      selectedId: half.selectedId,
    };
    const back = run(half, { type: 'restore', point: pointOf(start) });
    expect(back.draft.stages[0]?.outputs ?? []).toHaveLength(0);

    const forward = run(back, { type: 'restore', point });

    expect(forward.draft.stages[0]?.outputs ?? []).toHaveLength(1);
    expect(forward.draft).toBe(half.draft);
    expect(textOf(forward)).toBeUndefined();
    expect(forward.raw).toBeUndefined();
  });

  it('refuses a step while a save is in flight', () => {
    const start = opened();
    const point = pointOf(start);
    const saving = run(
      start,
      { type: 'rename', id: 's1', name: 'drafting' },
      { type: 'save' },
    );

    expect(reduce(saving, { type: 'restore', point })).toBe(saving);
  });
});

describe('the keys of a gate', () => {
  const TEXT = `${HELLO_TEXT.split('stages:')[0]}stages:
  - name: draft
    agent: k-developer
  - name: approve
    human_review: Look at it.
    outputs:
      note: NOTE.md
`;
  const gated = (): EditState => {
    const state = openDocument({
      ...HELLO_DOCUMENT,
      text: TEXT,
      view: {
        ...HELLO_VIEW,
        stages: [
          stageViewOf('draft', 'k-developer'),
          {
            name: 'approve',
            kind: 'human_review',
            agent: '',
            human_review: 'Look at it.',
            outputs: { note: 'NOTE.md' },
            range: { line: 9, end_line: 12 },
          },
        ],
      },
    });
    if (!state) throw new Error('The sample cannot be edited.');
    return state;
  };

  it('takes the instruction of a gate and writes it in place', () => {
    const state = run(gated(), {
      type: 'set-instruction',
      id: 's2',
      instruction: 'Read it.',
    });

    expect(textOf(state)).toBe(TEXT.replace('Look at it.', 'Read it.'));
  });

  it('takes no instruction for a stage that is no gate', () => {
    const state = gated();

    expect(
      run(state, { type: 'set-instruction', id: 's1', instruction: 'x' }),
    ).toBe(state);
  });

  it('takes the note path of a review, and none for a stage that is no review', () => {
    const state = gated();

    expect(
      textOf(
        run(state, { type: 'set-note-path', stageId: 's2', path: 'N.md' }),
      ),
    ).toBe(TEXT.replace('note: NOTE.md', 'note: N.md'));
    expect(
      run(state, { type: 'set-note-path', stageId: 's1', path: 'N.md' }),
    ).toBe(state);
  });
});

describe('the kind of a stage', () => {
  const TEXT = `${HELLO_TEXT.split('stages:')[0]}stages:
  - name: draft
    agent: k-developer
    prompt: Write the greeting.
    outputs:
      note: NOTE.md
  - name: review
    agent: k-quality-assurance
    on_fail: draft
    max_iterations: 4
    on_exhausted: continue
  - name: ship
    agent: k-developer
`;
  const loaded = (): EditState => {
    const state = openDocument({
      ...HELLO_DOCUMENT,
      text: TEXT,
      view: {
        ...HELLO_VIEW,
        stages: [
          {
            name: 'draft',
            kind: 'agent',
            agent: 'k-developer',
            prompt: 'Write the greeting.',
            outputs: { note: 'NOTE.md' },
            range: { line: 7, end_line: 11 },
          },
          {
            name: 'review',
            kind: 'agent',
            agent: 'k-quality-assurance',
            on_fail: 'draft',
            max_iterations: 4,
            on_exhausted: 'continue',
            range: { line: 12, end_line: 16 },
          },
          {
            name: 'ship',
            kind: 'agent',
            agent: 'k-developer',
            range: { line: 17, end_line: 18 },
          },
        ],
      },
    });
    if (!state) throw new Error('The sample cannot be edited.');
    return state;
  };

  it('makes a stage with a prompt and outputs a review: the keys of an agent go, and the file has every other byte', () => {
    const state = run(loaded(), {
      type: 'set-kind',
      id: 's1',
      kind: 'human_review',
    });

    expect(textOf(state)).toBe(
      TEXT.replace(
        '    agent: k-developer\n    prompt: Write the greeting.\n    outputs:\n      note: NOTE.md\n',
        '    human_review: Read the work so far and decide.\n',
      ),
    );
  });

  it('takes an on_exhausted of continue out when a stage becomes a review, and keeps the rest of the loop', () => {
    const state = run(loaded(), {
      type: 'set-kind',
      id: 's2',
      kind: 'human_review',
    });

    expect(textOf(state)).toBe(
      TEXT.replace(
        '    agent: k-quality-assurance\n',
        '    human_review: Read the work so far and decide.\n',
      ).replace('    on_exhausted: continue\n', ''),
    );
  });

  it('makes a stage an input that starts with the suggested answer', () => {
    const state = run(loaded(), {
      type: 'set-kind',
      id: 's3',
      kind: 'human_input',
    });

    expect(textOf(state)).toBe(
      TEXT.replace(
        '  - name: ship\n    agent: k-developer\n',
        '  - name: ship\n    human_input: Answer the questions.\n    outputs:\n      answer: ship.md\n',
      ),
    );
  });

  it('gives no input to a stage that is in a loop, and one that is not is given it', () => {
    const state = loaded();

    expect(
      run(state, { type: 'set-kind', id: 's1', kind: 'human_input' }),
    ).toBe(state);
    expect(
      run(state, { type: 'set-kind', id: 's2', kind: 'human_input' }),
    ).toBe(state);
    expect(
      run(state, { type: 'set-kind', id: 's3', kind: 'human_input' }),
    ).not.toBe(state);
  });

  it('needs an agent for a gate that is made an agent stage, and writes none until one is picked', () => {
    const { text, state } = single(
      '  - name: ship\n    human_review: Look at it.\n',
      { kind: 'human_review', agent: '', human_review: 'Look at it.' },
    );
    const back = run(state, { type: 'set-kind', id: 's1', kind: 'agent' });

    expect(back.draft.stages[0]?.agent).toBe('');
    expect(writeBlocker(back)).toContain('Pick an agent');
    const picked = run(back, { type: 'set-agent', id: 's1', agent: 'k-tpm' });
    expect(textOf(picked)).toBe(
      text.replace('human_review: Look at it.', 'agent: k-tpm'),
    );
  });

  it('adds a gate at the end, and a gate that is added keeps every other byte', () => {
    const state = run(loaded(), {
      type: 'insert',
      index: 3,
      agent: 'human_input',
    });

    expect(state.draft.stages[3]).toMatchObject({
      name: 'input-1',
      kind: 'human_input',
      instruction: 'Answer the questions.',
      outputs: [{ name: 'answer', path: 'input-1.md' }],
    });
    expect(textOf(state)).toBe(
      `${TEXT}  - name: input-1\n    human_input: Answer the questions.\n    outputs:\n      answer: input-1.md\n`,
    );
  });

  it('adds no input inside a loop, and a review there is fine', () => {
    const state = loaded();

    expect(run(state, { type: 'insert', index: 1, agent: 'human_input' })).toBe(
      state,
    );
    expect(
      run(state, { type: 'insert', index: 1, agent: 'human_review' }).draft
        .stages,
    ).toHaveLength(4);
  });

  it('moves no input into a loop, and makes no loop over one', () => {
    const asInput = run(loaded(), {
      type: 'set-kind',
      id: 's3',
      kind: 'human_input',
    });
    const moved = run(asInput, { type: 'move', id: 's3', to: 1 });
    expect(moved.draft.stages.map((stage) => stage.id)).toEqual([
      's1',
      's2',
      's3',
    ]);

    const added = run(asInput, { type: 'insert', index: 3, agent: 'k-tpm' });
    const looped = run(added, {
      type: 'set-loop',
      stageId: 's4',
      loop: { entry: 's1', maxIterations: 3 },
    });
    expect(looped.draft.stages[3]?.loop).toBeUndefined();
  });

  it('still saves and moves a file with a stage of a kind the page does not know', () => {
    const text = `${HELLO_TEXT.split('stages:')[0]}stages:
  - name: draft
    agent: k-developer
  - name: later
    uses: other
`;
    const state = openDocument({
      ...HELLO_DOCUMENT,
      text,
      view: {
        ...HELLO_VIEW,
        stages: [
          {
            name: 'draft',
            kind: 'agent',
            agent: 'k-developer',
            range: { line: 7, end_line: 8 },
          },
          {
            name: 'later',
            kind: 'uses',
            agent: '',
            range: { line: 9, end_line: 10 },
          },
        ],
      },
    });
    if (!state) throw new Error('The sample cannot be edited.');

    const renamed = run(state, { type: 'rename', id: 's1', name: 'first' });
    expect(textOf(renamed)).toBe(text.replace('name: draft', 'name: first'));
  });

  const single = (body: string, stage: Record<string, unknown>) => {
    const text = `${HELLO_TEXT.split('stages:')[0]}stages:\n${body}`;
    const state = openDocument({
      ...HELLO_DOCUMENT,
      text,
      view: {
        ...HELLO_VIEW,
        stages: [
          {
            name: 'ship',
            kind: 'agent',
            agent: 'k-developer',
            range: { line: 7, end_line: 12 },
            ...stage,
          } as never,
        ],
      },
    });
    if (!state) throw new Error('The sample cannot be edited.');
    return { text, state };
  };

  it('writes the answer of an input again when the old outputs were the same', () => {
    const { text, state } = single(
      '  - name: ship\n    agent: k-developer\n    outputs:\n      answer: ship.md\n',
      { outputs: { answer: 'ship.md' } },
    );
    const next = run(state, {
      type: 'set-kind',
      id: 's1',
      kind: 'human_input',
    });

    expect(textOf(next)).toBe(
      text.replace(
        '    agent: k-developer\n',
        '    human_input: Answer the questions.\n',
      ),
    );
  });

  it('goes from a review to an input and back, with every other byte kept', () => {
    const { text, state } = single(
      '  - name: ship\n    human_review: Look at it.\n    outcome: Read.\n',
      { kind: 'human_review', agent: '', human_review: 'Look at it.' },
    );
    const asInput = run(state, {
      type: 'set-kind',
      id: 's1',
      kind: 'human_input',
    });
    const back = run(asInput, {
      type: 'set-kind',
      id: 's1',
      kind: 'human_review',
    });

    expect(textOf(asInput)).toContain('human_input: Look at it.');
    expect(textOf(back)).toBe(text);
  });

  it('gives an input the starting instruction of an input when it still has the one of a review', () => {
    const state = run(loaded(), {
      type: 'insert',
      index: 3,
      agent: 'human_review',
    });
    const asInput = run(state, {
      type: 'set-kind',
      id: 's4',
      kind: 'human_input',
    });

    expect(textOf(asInput)).toContain('human_input: Answer the questions.');
  });

  it('lets another stage change kind and move while a gate waits for its agent', () => {
    const waiting = run(loaded(), {
      type: 'set-kind',
      id: 's3',
      kind: 'human_review',
    });
    const asAgent = run(waiting, { type: 'set-kind', id: 's3', kind: 'agent' });

    expect(kindChangeBlocker(asAgent, 's1', 'human_review')).toBeUndefined();
    expect(writeBlocker(asAgent)).toContain('Pick an agent');
  });

  it('names the answer after the stage as it is called when it becomes an input', () => {
    const renamed = run(loaded(), { type: 'rename', id: 's3', name: 'gate' });
    const asInput = run(renamed, {
      type: 'set-kind',
      id: 's3',
      kind: 'human_input',
    });

    expect(textOf(asInput)).toContain('answer: gate.md');
  });

  it('writes the whole stage of an agent made a review: done_when, prompt_file, typed_input and outputs go', () => {
    const { text, state } = single(
      '  - name: ship\n    agent: k-developer\n    prompt_file: p.md\n    typed_input: true\n    done_when:\n      - readme-exists\n    outputs:\n      note: NOTE.md\n    outcome: Done.\n',
      {
        prompt_file: 'p.md',
        done_when: ['readme-exists'],
        outputs: { note: 'NOTE.md' },
      },
    );
    const next = run(state, {
      type: 'set-kind',
      id: 's1',
      kind: 'human_review',
    });

    expect(textOf(next)).toBe(
      text.replace(
        '    agent: k-developer\n    prompt_file: p.md\n    typed_input: true\n    done_when:\n      - readme-exists\n    outputs:\n      note: NOTE.md\n',
        '    human_review: Read the work so far and decide.\n',
      ),
    );
  });

  it('gives each kind its outputs after a change: none for a review, the answer for an input', () => {
    const body =
      '  - name: ship\n    agent: k-developer\n    outputs:\n      note: NOTE.md\n';
    const { text, state } = single(body, { outputs: { note: 'NOTE.md' } });

    expect(
      textOf(run(state, { type: 'set-kind', id: 's1', kind: 'human_review' })),
    ).toBe(
      text.replace(
        body,
        '  - name: ship\n    human_review: Read the work so far and decide.\n',
      ),
    );
    expect(
      textOf(run(state, { type: 'set-kind', id: 's1', kind: 'human_input' })),
    ).toBe(
      text.replace(
        body,
        '  - name: ship\n    human_input: Answer the questions.\n    outputs:\n      answer: ship.md\n',
      ),
    );
  });

  it('changes the kind of a gate that was added in the same draft', () => {
    const added = run(loaded(), {
      type: 'insert',
      index: 3,
      agent: 'human_review',
    });
    const asInput = run(added, {
      type: 'set-kind',
      id: 's4',
      kind: 'human_input',
    });

    expect(textOf(asInput)).toBe(
      `${TEXT}  - name: review-1\n    human_input: Answer the questions.\n    outputs:\n      answer: review-1.md\n`,
    );
  });

  // Every stage that the Designer's own writers make is read by a change of kind.
  it('accepts a change of kind for each stage the Designer writes, across prompts, outputs and checks', () => {
    const prompts = [
      '',
      'Write it',
      'Fix issue #3',
      'Say "hi"',
      'a\\b',
      'Colon: here',
      'Line one\nLine two',
      'Line one\n\n',
      '  lead\n\n',
      '- starts with a dash',
    ];
    const outputs: [string, string][][] = [
      [],
      [['a', 'A.md']],
      [
        ['a', 'A.md'],
        ['b', 'B #1.md'],
      ],
      [['no', 'NO.md']],
    ];
    const checks = [false, true];
    let tried = 0;
    for (const prompt of prompts) {
      for (const rows of outputs) {
        for (const withChecks of checks) {
          let state = single(
            '  - name: ship\n    agent: k-developer\n',
            {},
          ).state;
          state = run(state, { type: 'set-prompt', id: 's1', prompt });
          for (const [name, path] of rows) {
            state = run(state, { type: 'add-output', stageId: 's1' });
            const added = state.draft.stages[0]!.outputs!.at(-1)!;
            state = run(state, {
              type: 'set-output',
              stageId: 's1',
              outputId: added.id,
              output: { name, path },
            });
          }
          if (withChecks) {
            const key = (state.draft.checks ?? [])[0]?.key;
            if (key !== undefined) {
              state = run(state, {
                type: 'set-done-when',
                stageId: 's1',
                keys: [key],
              });
            }
          }
          const text = textOf(state);
          expect(text).toBeDefined();
          const body = text!.split('stages:\n')[1]!;
          if (prompt !== '') expect(body).toContain('prompt:');
          if (prompt.endsWith('\n\n')) expect(body).toMatch(/\|[0-9]?\+/);
          if (rows.length > 0) expect(body).toContain('outputs:');
          if (withChecks) expect(body).toContain('done_when:');
          // The view of the saved file holds what the body holds, as a reload reads it.
          const again = single(body, {
            ...(rows.length === 0 ? {} : { outputs: Object.fromEntries(rows) }),
            ...(withChecks ? { done_when: ['readme-exists'] } : {}),
          }).state;
          const head = `${text!.split('stages:\n')[0]}stages:\n`;
          expect(
            kindChangeBlocker(again, 's1', 'human_review'),
          ).toBeUndefined();
          expect(kindChangeBlocker(again, 's1', 'human_input')).toBeUndefined();
          // The change writes exactly the new stage, and no line of the old one is left behind.
          expect(
            textOf(
              run(again, { type: 'set-kind', id: 's1', kind: 'human_review' }),
            ),
          ).toBe(
            `${head}  - name: ship\n    human_review: Read the work so far and decide.\n`,
          );
          expect(
            textOf(
              run(again, { type: 'set-kind', id: 's1', kind: 'human_input' }),
            ),
          ).toBe(
            `${head}  - name: ship\n    human_input: Answer the questions.\n    outputs:\n      answer: ship.md\n`,
          );
          tried += 1;
        }
      }
    }
    expect(tried).toBe(prompts.length * outputs.length * checks.length);
  });

  it('accepts a change of kind for each gate the Designer writes, across instructions', () => {
    for (const instruction of ['Look', 'Fix #3', 'Say "hi"', 'a: b', 'a\\b']) {
      for (const note of ['', 'NOTE.md']) {
        const { state } = single(
          '  - name: ship\n    human_review: Look at it.\n',
          { kind: 'human_review', agent: '', human_review: 'Look at it.' },
        );
        let typed = run(state, {
          type: 'set-instruction',
          id: 's1',
          instruction,
        });
        if (note !== '') {
          typed = run(typed, {
            type: 'set-note-path',
            stageId: 's1',
            path: note,
          });
        }
        const text = textOf(typed)!;
        const head = `${text.split('stages:\n')[0]}stages:\n`;
        const again = single(text.split('stages:\n')[1]!, {
          kind: 'human_review',
          agent: '',
          human_review: instruction,
          ...(note === '' ? {} : { outputs: { note } }),
        }).state;
        expect(kindChangeBlocker(again, 's1', 'agent')).toBeUndefined();
        expect(kindChangeBlocker(again, 's1', 'human_input')).toBeUndefined();
        const asAgent = run(
          run(again, { type: 'set-kind', id: 's1', kind: 'agent' }),
          { type: 'set-agent', id: 's1', agent: 'k-tpm' },
        );
        expect(textOf(asAgent)).toBe(
          `${head}  - name: ship\n    agent: k-tpm\n`,
        );
      }
    }
  });

  it('writes the loop keys of a stage made a review, with a block prompt and a CRLF file', () => {
    const text = `${HELLO_TEXT.split('stages:')[0]}stages:\r\n  - name: draft\r\n    agent: k-developer\r\n  - name: ship\r\n    agent: k-developer\r\n    prompt: |\r\n      a\r\n      b\r\n    on_fail: draft\r\n    max_iterations: 3\r\n    on_exhausted: continue\r\n`;
    const state = openDocument({
      ...HELLO_DOCUMENT,
      text,
      view: {
        ...HELLO_VIEW,
        stages: [
          { name: 'draft', kind: 'agent', agent: 'k-developer' },
          {
            name: 'ship',
            kind: 'agent',
            agent: 'k-developer',
            on_fail: 'draft',
            max_iterations: 3,
            on_exhausted: 'continue',
          },
        ] as never,
      },
    });
    if (!state) throw new Error('The sample cannot be edited.');
    const next = run(state, {
      type: 'set-kind',
      id: 's2',
      kind: 'human_review',
    });

    expect(textOf(next)).toBe(
      text
        .replace(
          '    agent: k-developer\r\n    prompt: |\r\n      a\r\n      b\r\n',
          '    human_review: Read the work so far and decide.\r\n',
        )
        .replace('    on_exhausted: continue\r\n', ''),
    );
  });

  it('says in the YAML tab words why a file with its stages in brackets cannot change a kind', () => {
    const text = `${HELLO_TEXT.split('stages:')[0]}stages: [{name: ship, agent: k-developer}]\n`;
    const state = openDocument({
      ...HELLO_DOCUMENT,
      text,
      view: {
        ...HELLO_VIEW,
        stages: [
          { name: 'ship', kind: 'agent', agent: 'k-developer' },
        ] as never,
      },
    });
    if (!state) throw new Error('The sample cannot be edited.');

    expect(kindChangeBlocker(state, 's1', 'human_review')).toContain(
      'YAML tab',
    );
  });

  it('says why a stage laid out in a way the writer cannot change cannot be given another kind', () => {
    const { state } = single('  - name: ship\n    prompt: Hi.\n', {
      agent: '',
    });

    expect(kindChangeBlocker(state, 's1', 'human_review')).toContain(
      'no `agent` key',
    );
  });
});
