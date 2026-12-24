// SPDX-License-Identifier: Apache-2.0
import createWrapper from '@cloudscape-design/components/test-utils/dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useMemo } from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { StageView, WorkflowDocument } from '../api/types';
import { CHECK_REFERENCE_ERROR } from '../designer/core/done-when-text';
import { OUTPUT_NAME_ERROR } from '../designer/core/outputs-text';
import { PARAM_NAME_ERROR } from '../designer/core/param-text';
import type { StageFieldRule } from '../designer-view/field-rules';
import type { CheckAnswer, ValidateRequest } from '../designer-view/yaml-draft';
import { useEditor, type Editor } from '../designer/use-editor';
import {
  dataLinkStructureBlocker,
  MAX_STAGES,
  openDocument,
  RAW_EDIT_REASON,
  READ_ONLY_REASON,
  textOf,
} from '../designer/core';
import {
  SaveConflict,
  SaveLost,
  SaveRefused,
  SessionLost,
} from '../designer/core/ports';
import { oneCheck } from '../next-ui/one-check';
import { FakeScheduler } from '../test-support/fake-scheduler';
import {
  acceptingEdits,
  viewOfText,
  SAVED_HASH,
  type FakeEdits,
} from '../test-support/fake-edits';
import {
  HELLO_DOCUMENT,
  HELLO_TEXT,
  HELLO_VIEW,
} from '../test-support/fixtures';
import { BLANK_OUTCOME } from '../designer/core/outcome-text';
import { NO_OUTCOME } from '../graph';
import { DATA_IN_HINT } from '../canvas/port-hints';
import { DesignView, type StageFieldsByKind } from './DesignView';
import { bareInstructionNote } from './view-stage';
import { FINDINGS_PER_PAGE, FINDINGS_SHOWN_MOST } from './findings';

const settle = () => act(async () => {});

// These tests wrap their updates in `act`, which React only accepts when the
// environment says so.
const actFlag = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const actBefore = actFlag.IS_REACT_ACT_ENVIRONMENT;
beforeAll(() => {
  actFlag.IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  actFlag.IS_REACT_ACT_ENVIRONMENT = actBefore;
});

const RULES: readonly StageFieldRule[] = [
  { key: 'name', type: 'name', required: true, max_length: 64 },
  { key: 'agent', type: 'name', required: true, max_length: 64 },
  { key: 'prompt', type: 'text', required: false, min_length: 1 },
  { key: 'prompt_file', type: 'path', required: false },
];

const FIELDS: StageFieldsByKind = { agent: RULES };

const TEXT_WITH_PROMPT = `format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Add a greeting to the README
stages:
  - name: draft
    agent: k-developer
    prompt: Write the greeting to README.md.
  - name: review
    agent: k-quality-assurance
`;

const TEXT_WITH_PROMPT_FILE = `format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Add a greeting to the README
stages:
  - name: draft
    agent: k-developer
    prompt_file: review.md
  - name: review
    agent: k-quality-assurance
`;

// A loaded workflow whose first stage has a key that only the file holds:
// the parsed view the page keeps has the name and the agent only.
const withText = (text: string): WorkflowDocument => ({
  ...HELLO_DOCUMENT,
  text,
});

const WITH_PROMPT = withText(TEXT_WITH_PROMPT);
const WITH_PROMPT_FILE = withText(TEXT_WITH_PROMPT_FILE);
const WITH_OUTCOME: WorkflowDocument = {
  ...withText(
    TEXT_WITH_PROMPT.replace(
      '    agent: k-developer\n',
      '    agent: k-developer\n    outcome: A greeting in README.md\n',
    ),
  ),
  view: {
    ...HELLO_DOCUMENT.view!,
    stages: [
      {
        ...HELLO_DOCUMENT.view!.stages[0]!,
        outcome: 'A greeting in README.md',
      },
      HELLO_DOCUMENT.view!.stages[1]!,
    ],
  },
};

// The second stage is the one with the prompt, so a save that lands after the
// first stage was deleted would pair them wrongly by position.
const PROMPT_SECOND = withText(`format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Add a greeting to the README
stages:
  - name: draft
    agent: k-developer
  - name: review
    agent: k-quality-assurance
    prompt: Check the greeting.
`);

// A comment inside the stage that is edited. The writer changes the bytes of
// the value it was asked to change and leaves the rest, so the comment stays.
const COMMENT_INSIDE = withText(`format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Add a greeting to the README
stages:
  - name: draft
    # The one that writes it.
    agent: k-developer
  - name: review
    agent: k-quality-assurance
`);

// A comment in front of a later stage, which the writer keeps with that
// stage when it saves it.
const COMMENT_BEFORE = withText(`format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Add a greeting to the README
stages:
  - name: draft
    agent: k-developer
  # The one that checks it.
  - name: review
    agent: k-quality-assurance
`);

// Another workflow, as the page opens when a second address is pasted.
const OTHER_WORKFLOW: WorkflowDocument = {
  ...HELLO_DOCUMENT,
  name: 'ship',
  hash: 'd'.repeat(64),
  text: `format: konductor/1
name: ship
version: 0.1.0
intent:
  outcome: Ship the greeting
stages:
  - name: package
    agent: k-developer
`,
  view: {
    ...HELLO_DOCUMENT.view!,
    name: 'ship',
    stages: [savedStage('package', 'k-developer')],
  },
};

// A file the stage writer cannot edit in place: its stages are a list in the
// flow form, so the writer refuses the save and the file is not written.
const FLOW_STAGES = withText(`# The greeting workflow.
format: konductor/1
name: hello
version: 2.3.0
params:
  tone:
    type: string
    default: friendly
intent:
  outcome: Add a greeting to the README
stages: [{ name: draft, agent: k-developer }, { name: review, agent: k-quality-assurance }]
`);

// A file whose stage names an agent that `GET /api/agents` does not list.
const UNLISTED_AGENT: WorkflowDocument = {
  ...withText(`format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Add a greeting to the README
stages:
  - name: draft
    agent: k-legacy
  - name: review
    agent: k-quality-assurance
`),
  view: {
    ...HELLO_DOCUMENT.view!,
    stages: [
      savedStage('draft', 'k-legacy'),
      savedStage('review', 'k-quality-assurance', 1),
    ],
  },
};

// A stage of a saved view. The contract gives every stage a kind and the
// lines it takes up; a fixture that only cares about the name and the agent
// takes the kind of this release and a range past the head of the file.
function savedStage(name: string, agent: string, at = 0): StageView {
  return {
    name,
    kind: 'agent',
    agent,
    range: { line: 7 + at * 2, end_line: 8 + at * 2 },
  };
}

// The stages of a text, as the sample lays them out, with the lines they
// take up and a prompt when the text has one, which a real check works out
// from the whole file.
function stagesOf(text: string) {
  const lines = text.split('\n');
  return lines.flatMap((line, index) => {
    const name = /^ {2}- name: (.+)$/.exec(line)?.[1];
    if (name === undefined) return [];
    // The keys of the stage are the lines under it, up to the next item.
    const body: string[] = [];
    for (let at = index + 1; at < lines.length; at += 1) {
      const next = lines[at] ?? '';
      if (!/^ {4}\S/.test(next) && !/^ {4}#/.test(next)) break;
      body.push(next);
    }
    const keyed = (key: string) =>
      body
        .map((one) => new RegExp(`^ {4}${key}: (.+)$`).exec(one)?.[1])
        .find((one) => one !== undefined);
    const prompt = keyed('prompt');
    const file = keyed('prompt_file');
    const outcome = keyed('outcome');
    const review = keyed('human_review');
    const input = keyed('human_input');
    return [
      {
        name,
        // A gate key with no value still names the kind, and gives no instruction.
        kind: body.some((one) => /^ {4}human_review:/.test(one))
          ? 'human_review'
          : body.some((one) => /^ {4}human_input:/.test(one))
            ? 'human_input'
            : 'agent',
        agent: keyed('agent') ?? '',
        ...(review === undefined ? {} : { human_review: review }),
        ...(input === undefined ? {} : { human_input: input }),
        ...(prompt === undefined ? {} : { prompt }),
        ...(file === undefined ? {} : { prompt_file: file }),
        ...(outcome === undefined ? {} : { outcome }),
        range: { line: index + 1, end_line: index + 1 + body.length },
      },
    ];
  });
}

function goodAnswer(text: string): CheckAnswer {
  return {
    errors: 0,
    warnings: 0,
    infos: 0,
    view: {
      format: 'konductor/1',
      version: '0.1.0',
      name: 'hello',
      intent: {
        outcome:
          /^ {2}outcome: (.+)$/m.exec(text)?.[1] ??
          'Add a greeting to the README',
      },
      stages: stagesOf(text),
    },
    diagnostics: [],
  };
}

const badAnswer: CheckAnswer = {
  errors: 1,
  warnings: 0,
  infos: 0,
  view: null,
  diagnostics: [
    {
      code: 'INVALID_NAME',
      severity: 'error',
      path: 'stages[0].name',
      line: 13,
      column: 11,
      end_line: 13,
      end_column: 13,
      message: 'A stage name is lower case letters, digits and hyphens.',
    },
  ],
};

// A loaded file whose `done_when` names a check that is not declared. The
// reference cannot be resolved, so the panel holds an error from the moment
// the file opens, without anyone having typed anything.
const STALE_DONE_WHEN: WorkflowDocument = {
  ...HELLO_DOCUMENT,
  text: HELLO_TEXT.replace(
    '    agent: k-developer\n',
    '    agent: k-developer\n    done_when:\n      - gone-check\n',
  ),
  view: {
    ...HELLO_DOCUMENT.view!,
    stages: [
      { ...HELLO_DOCUMENT.view!.stages[0]!, done_when: ['gone-check'] },
      HELLO_DOCUMENT.view!.stages[1]!,
    ],
  },
};

// A check that refuses any text holding a data reference, so a drawn link is
// a link that breaks the flow and a stage renamed to this is a rename that
// breaks it. Anything else comes back valid.
const breaksTheFlow = async (request: ValidateRequest) =>
  request.text.includes('{draft.') || request.text.includes('Not A Name')
    ? badAnswer
    : goodAnswer(request.text);

function Harness({
  document: workflow = HELLO_DOCUMENT,
  edits,
  scheduler,
  validate,
  stageFields = FIELDS,
  agents,
  useOneCheck = false,
  onEditor,
}: {
  document?: WorkflowDocument;
  edits: FakeEdits;
  scheduler: FakeScheduler;
  validate: (
    request: ValidateRequest,
    signal: AbortSignal,
  ) => Promise<CheckAnswer>;
  stageFields?: StageFieldsByKind;
  agents?: readonly { readonly id: string; readonly summary: string }[];
  useOneCheck?: boolean;
  /** Hands the editor to the test, which other views of the page also hold. */
  onEditor?: (editor: Editor) => void;
}) {
  const checks = useMemo(
    () => oneCheck(validate, workflow.name),
    [validate, workflow.name],
  );
  const editorEdits = useMemo(
    () => (useOneCheck ? { ...edits, check: checks.check } : edits),
    [checks.check, edits, useOneCheck],
  );
  const workflowRef = useMemo(
    () => ({
      harness: 'kiro-cli',
      document: workflow,
      edits: editorEdits,
    }),
    [workflow, editorEdits],
  );
  const editor = useEditor(workflowRef, scheduler);
  if (editor) onEditor?.(editor);
  if (!editor) return null;
  return (
    <DesignView
      editor={editor}
      loaded={workflowRef}
      harness="kiro-cli"
      validate={useOneCheck ? checks.validate : validate}
      scheduler={scheduler}
      stageFields={stageFields}
      {...(agents ? { agents } : {})}
    />
  );
}

function drawn({
  document: workflow = HELLO_DOCUMENT,
  answers,
  openedFails,
  openedRecovers = false,
  openedHeld = false,
  stageFields = FIELDS,
  agents,
  useOneCheck = false,
}: {
  document?: WorkflowDocument;
  /** The answers of the checks that follow an edit, in order. */
  answers?: CheckAnswer[];
  /** The check of the loaded text fails with this message. */
  openedFails?: string;
  /** Only the first check of the loaded text fails; a later one answers. */
  openedRecovers?: boolean;
  /** The check of the loaded text never answers, as one in flight. */
  openedHeld?: boolean;
  /** The stage keys the server reports. */
  stageFields?: StageFieldsByKind;
  /** The agents on offer for the `agent` key. */
  agents?: readonly { readonly id: string; readonly summary: string }[];
  useOneCheck?: boolean;
} = {}) {
  const scheduler = new FakeScheduler();
  const edits = acceptingEdits();
  const queued = [...(answers ?? [])];
  const savedText = workflow.text ?? '';
  let openedTries = 0;
  // The check of the text as loaded is its own call; the queued answers are
  // for the checks that follow an edit.
  const validate = vi.fn(async (request: ValidateRequest) => {
    if (request.text === savedText) {
      openedTries += 1;
      if (openedHeld) return new Promise<CheckAnswer>(() => undefined);
      const stillFails = !openedRecovers || openedTries === 1;
      if (openedFails !== undefined && stillFails) {
        throw new Error(openedFails);
      }
      return goodAnswer(request.text);
    }
    return queued.length > 0 ? queued.shift()! : goodAnswer(request.text);
  });
  // The editor of the page, which another view could edit while this one is
  // on show.
  const held: { editor?: Editor } = {};
  const view = render(
    <Harness
      document={workflow}
      edits={edits}
      scheduler={scheduler}
      validate={validate}
      stageFields={stageFields}
      useOneCheck={useOneCheck}
      onEditor={(one) => {
        held.editor = one;
      }}
      {...(agents ? { agents } : {})}
    />,
  );
  const editorOf = () => {
    if (!held.editor) throw new Error('The view has no editor yet.');
    return held.editor;
  };
  /** Draws the page again with another workflow, as opening one does. */
  const open = (next: WorkflowDocument) =>
    act(async () => {
      view.rerender(
        <Harness
          document={next}
          edits={edits}
          scheduler={scheduler}
          validate={validate}
          stageFields={stageFields}
          onEditor={(one) => {
            held.editor = one;
          }}
          {...(agents ? { agents } : {})}
        />,
      );
    });
  return { scheduler, validate, edits, editorOf, open };
}

const wrapper = () => createWrapper(document.body);
const tab = (name: string) => screen.getByRole('tab', { name });
const panelOf = (name: string) =>
  screen.getByRole('tabpanel', { name }) as HTMLElement;
const nameInput = () =>
  within(panelOf('Properties')).getByRole('textbox', {
    name: 'name',
  }) as HTMLInputElement;
const promptInput = () =>
  within(panelOf('Properties')).getByRole('textbox', {
    name: 'prompt',
  }) as HTMLTextAreaElement;
// The text Properties shows for a key the page does not edit.
const plainValue = (key: string) =>
  wrapper()
    .findKeyValuePairs()
    ?.findItems()
    .find((item) => item.findLabel()?.getElement().textContent === key)
    ?.findValue()
    ?.getElement().textContent;
const button = (label: string) =>
  screen.getByRole('button', { name: label }) as HTMLButtonElement;
const isOff = (element: HTMLElement) =>
  element.hasAttribute('disabled') ||
  element.getAttribute('aria-disabled') === 'true';

async function openProperties() {
  await act(async () => {
    fireEvent.click(tab('Properties'));
  });
}

async function openYaml() {
  await act(async () => {
    fireEvent.click(tab('YAML'));
  });
}

async function chooseAgent(id: string) {
  await act(async () => {
    wrapper().findSelect()!.openDropdown();
  });
  const select = wrapper().findSelect()!;
  const index = select
    .findDropdown()
    .findOptions()
    .findIndex((option) => option.getElement().textContent?.startsWith(id));
  if (index < 0) throw new Error(`The agent ${id} is not offered.`);
  await act(async () => {
    select.selectOption(index + 1);
  });
}

async function checkNow(scheduler: FakeScheduler) {
  await act(async () => {
    scheduler.tick();
  });
  await act(async () => {});
}

// The stage name takes effect when the field is left, so each typing ends
// there, as a person moving on to the next control does.
async function typeInto(input: HTMLElement, value: string) {
  await act(async () => {
    fireEvent.change(input, { target: { value } });
  });
  await act(async () => {
    fireEvent.focusOut(input);
  });
}

describe('DesignView, the drawing', () => {
  // Each stage, and a stop mark on the one the run ends after. One drawing
  // answers both: mounting the view again for the second would only draw the
  // same one.
  it('draws each stage of the workflow, the last ending in a stop mark', async () => {
    drawn();
    await settle();

    expect(screen.getByTestId('node-stage-draft')).toBeTruthy();
    expect(screen.getByTestId('node-stage-review')).toBeTruthy();
    expect(
      screen.getByRole('img', { name: 'The run ends after review' }),
    ).toBeTruthy();
  });

  it('shows the stage outcome before its prompt', async () => {
    drawn({ document: WITH_OUTCOME });
    await settle();

    expect(screen.getByTestId('node-stage-draft').textContent).toContain(
      'A greeting in README.md',
    );
    expect(screen.getByTestId('node-stage-draft').textContent).not.toContain(
      'Write the greeting to README.md.',
    );
  });

  it('falls back to the first prompt line', async () => {
    drawn({ document: WITH_PROMPT });
    await settle();

    expect(screen.getByTestId('node-stage-draft').textContent).toContain(
      'Write the greeting to README.md.',
    );
  });

  it('shows no prompt text for a prompt file', async () => {
    drawn({ document: WITH_PROMPT_FILE });
    await settle();

    expect(screen.getByTestId('node-stage-draft').textContent).not.toContain(
      'review.md',
    );
  });
});

describe('DesignView, a read-only workflow', () => {
  it('keeps every workflow control read-only and says why', async () => {
    drawn({ document: { ...HELLO_DOCUMENT, readOnly: true } });
    await settle();

    expect(screen.getByTestId('read-only-note').textContent).toContain(
      READ_ONLY_REASON,
    );
    await openProperties();

    expect(nameInput().readOnly).toBe(true);
    expect(promptInput().readOnly).toBe(true);
    expect(
      wrapper()
        .findSelect()!
        .findTrigger()
        .getElement()
        .hasAttribute('disabled'),
    ).toBe(true);

    await openYaml();
    const yaml = screen.getByTestId('yaml-text') as HTMLTextAreaElement;
    expect(yaml.readOnly).toBe(true);
    expect(panelOf('YAML').textContent).toContain(READ_ONLY_REASON);
  });

  it('has no components, no Add and no Save, since none could act', async () => {
    drawn({ document: { ...HELLO_DOCUMENT, readOnly: true } });
    await settle();

    expect(screen.queryByRole('region', { name: 'Components' })).toBeNull();
    expect(screen.queryByTestId('components-tray')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Add agent-/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('offers no stage actions in Properties, since none could act', async () => {
    drawn({ document: { ...HELLO_DOCUMENT, readOnly: true } });
    await settle();
    await openProperties();

    const panel = within(panelOf('Properties'));
    expect(panel.queryByRole('button', { name: 'Delete stage' })).toBeNull();
    expect(panel.queryByRole('button', { name: 'Move up' })).toBeNull();
    expect(panel.queryByRole('button', { name: 'Move down' })).toBeNull();
  });

  it('drops the history controls when a reload makes the workflow read-only', async () => {
    const { edits, editorOf } = drawn();
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await settle();

    edits.reload.mockResolvedValue({ ...HELLO_DOCUMENT, readOnly: true });
    await act(async () => {
      editorOf().reload();
    });
    await settle();

    for (const name of ['Undo', 'Redo']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }

    await openYaml();
    const yaml = screen.getByTestId('yaml-text') as HTMLTextAreaElement;
    expect(yaml.value).toBe(HELLO_TEXT);

    for (const modifiers of [
      { ctrlKey: true },
      { metaKey: true },
      { ctrlKey: true, shiftKey: true },
      { metaKey: true, shiftKey: true },
    ]) {
      await act(async () => {
        fireEvent.keyDown(yaml, { key: 'z', ...modifiers });
      });
      expect(yaml.value).toBe(HELLO_TEXT);
    }
  });
});

describe('DesignView, moving a stage', () => {
  it('keeps a grip on every card at the stage limit, where Add stops', async () => {
    const { editorOf } = drawn();
    await settle();
    await act(async () => {
      for (let n = 0; n < MAX_STAGES; n += 1) editorOf().add();
    });
    await settle();

    // A move adds no stage, so the limit that takes Add away leaves every
    // grip in place.
    expect(screen.getAllByTestId(/^stage-grip-/)).toHaveLength(MAX_STAGES);
    expect(isOff(screen.getByRole('button', { name: /^Add agent-/ }))).toBe(
      true,
    );
  });

  it('takes both move buttons away while the text is typed over', async () => {
    drawn();
    await settle();
    await typeInto(
      screen.getByTestId('yaml-text'),
      HELLO_TEXT.replace('name: draft', 'name: drafting'),
    );
    await settle();
    await openProperties();

    for (const label of ['Move up', 'Move down']) {
      expect(isOff(button(label))).toBe(true);
    }
    const down = button('Move down');
    await act(async () => down.focus());
    const cloudscape = wrapper()
      .findAllButtons()
      .find((one) => one.getElement() === down);
    expect(
      cloudscape?.findDisabledReason()?.getElement().textContent,
    ).toContain(RAW_EDIT_REASON);
  });
});

describe('DesignView, the YAML tab', () => {
  it('shows the text of the workflow in a box that can be typed into', async () => {
    drawn();
    await settle();

    const box = screen.getByTestId('yaml-text') as HTMLTextAreaElement;
    expect(box.value).toBe(HELLO_TEXT);
    expect(box.disabled).toBe(false);
    expect(panelOf('YAML').textContent).toContain(
      'Type to change the whole file',
    );
    expect(screen.queryByTestId('stage-keys-frozen')).toBeNull();
  });

  // One answer says both where the check got to and which lines it names.
  it('says the flow is valid and marks the lines of the picked stage', async () => {
    const { scheduler } = drawn();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await checkNow(scheduler);

    expect(screen.getByTestId('yaml-check-status').textContent).toContain(
      'Flow valid',
    );
    await openYaml();

    expect(panelOf('YAML').textContent).toContain('are stage drafting');
  });

  it('announces a settled flow check once, through the one live region', async () => {
    const { scheduler } = drawn({
      answers: [goodAnswer(HELLO_DOCUMENT.text ?? ''), badAnswer],
    });
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    // Typing has put the check back to waiting, which is not announced.
    expect(live()).toBe('');

    await checkNow(scheduler);

    expect(live()).toBe('Flow valid');

    await typeInto(nameInput(), 'Not A Name');

    expect(live()).toBe('Flow valid');

    await checkNow(scheduler);

    expect(live()).toBe('Flow needs fixes');
    expect(screen.getAllByTestId('designer-live')).toHaveLength(1);
    const pill = screen.getByTestId('yaml-check-status');
    expect(
      pill.closest('[aria-live], [role="status"], [role="alert"]'),
    ).toBeNull();
  });

  it('keeps what a delete did over the valid check of the draft it made', async () => {
    const { scheduler } = drawn();
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await openProperties();

    await act(async () => {
      fireEvent.click(button('Delete stage'));
    });
    await checkNow(scheduler);

    expect(live()).toBe('Deleted stage draft. Undo brings it back.');
  });

  it('says a problem the check finds after a delete', async () => {
    const { scheduler } = drawn({ answers: [badAnswer] });
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await openProperties();

    await act(async () => {
      fireEvent.click(button('Delete stage'));
    });
    await checkNow(scheduler);

    expect(live()).toBe('Flow needs fixes');
  });

  it('keeps a refused delete over the check of the delete before it', async () => {
    // The check of the delete finds a problem, which the delete's own words
    // would not hold back: only the refusal's hold keeps its reason.
    const { scheduler } = drawn({ answers: [badAnswer] });
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await openProperties();
    await act(async () => {
      fireEvent.click(button('Delete stage'));
    });

    await act(async () => {
      fireEvent.keyDown(
        screen.getByTestId('node-stage-review').parentElement!,
        {
          key: 'Delete',
        },
      );
    });
    await checkNow(scheduler);

    expect(live()).toBe('A recipe needs at least one stage.');
  });

  it('keeps what an added stage did over the valid check of the draft it made', async () => {
    const { scheduler } = drawn();
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await settle();

    await act(async () => {
      fireEvent.click(button('Add agent-1'));
    });
    await checkNow(scheduler);

    expect(live()).toMatch(/^Stage agent-1 added with /);
  });

  it('keeps what a move did over the valid check of the draft it made', async () => {
    const { scheduler } = drawn();
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await openProperties();

    await act(async () => {
      fireEvent.click(button('Move down'));
    });
    await checkNow(scheduler);

    expect(live()).toBe('Stage draft moved to step 2 of 2.');
  });

  // A check settled before the edit is the last edit's answer, not this
  // one's, so it must not spend the edit's hold.
  describe('after a check has settled', () => {
    async function settled() {
      const { scheduler } = drawn({
        answers: [goodAnswer(HELLO_DOCUMENT.text ?? '')],
      });
      await openProperties();
      await typeInto(nameInput(), 'drafting');
      await checkNow(scheduler);
      expect(live()).toBe('Flow valid');
      return scheduler;
    }
    const live = () => screen.getByTestId('designer-live').textContent ?? '';

    it('keeps what a delete did over the valid check of the draft it made', async () => {
      const scheduler = await settled();
      await act(async () => {
        fireEvent.click(button('Delete stage'));
      });
      await checkNow(scheduler);

      expect(live()).toBe('Deleted stage drafting. Undo brings it back.');
    });

    it('keeps what an added stage did over the valid check of the draft it made', async () => {
      const scheduler = await settled();
      await act(async () => {
        fireEvent.click(button('Add agent-1'));
      });
      await checkNow(scheduler);

      expect(live()).toMatch(/^Stage agent-1 added with /);
    });

    it('keeps what a move did over the valid check of the draft it made', async () => {
      const scheduler = await settled();
      await act(async () => {
        fireEvent.click(button('Move down'));
      });
      await checkNow(scheduler);

      expect(live()).toBe('Stage drafting moved to step 2 of 2.');
    });

    it('answers a rename after kept edit words with its own check only', async () => {
      const scheduler = await settled();
      await act(async () => {
        fireEvent.click(button('Move down'));
      });
      await checkNow(scheduler);
      await typeInto(nameInput(), 'drafting-again');

      expect(live()).toBe('Stage drafting moved to step 2 of 2.');
      await checkNow(scheduler);
      expect(live()).toBe('Flow valid');
    });
  });

  // A refusal holds the check of its own text. A raw edit keeps the draft and
  // changes the text, so its check is its answer and must be said.
  it('answers a raw edit after a refused delete with its check', async () => {
    const { scheduler } = drawn({
      answers: [goodAnswer(HELLO_DOCUMENT.text ?? ''), badAnswer],
    });
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await openProperties();
    await act(async () => {
      fireEvent.click(button('Delete stage'));
    });
    await checkNow(scheduler);
    await act(async () => {
      fireEvent.keyDown(
        screen.getByTestId('node-stage-review').parentElement!,
        {
          key: 'Delete',
        },
      );
    });
    expect(live()).toBe('A recipe needs at least one stage.');

    await openYaml();
    const box = screen.getByTestId('yaml-text');
    await typeInto(box, `${(box as HTMLTextAreaElement).value}# typed\n`);
    await checkNow(scheduler);

    expect(live()).toBe('Flow needs fixes');

    await act(async () => {
      fireEvent.click(button('Undo'));
    });
    await checkNow(scheduler);

    expect(live()).toBe('Flow valid');
  });

  // A raw edit keeps the draft, so after a refusal the text can leave the
  // held text and come back to it; the check that comes back is a new answer.
  it('answers Undo then Redo of a raw edit after a refused delete', async () => {
    const { scheduler } = drawn();
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await openProperties();
    await act(async () => {
      fireEvent.click(button('Delete stage'));
    });
    await openYaml();
    const box = screen.getByTestId('yaml-text') as HTMLTextAreaElement;
    await typeInto(box, `${box.value}# typed\n`);
    await checkNow(scheduler);
    await act(async () => {
      fireEvent.keyDown(
        screen.getByTestId('node-stage-review').parentElement!,
        {
          key: 'Delete',
        },
      );
    });
    expect(live()).toContain(RAW_EDIT_REASON);

    await act(async () => {
      fireEvent.click(button('Undo'));
    });
    await act(async () => {
      fireEvent.click(button('Redo'));
    });
    await checkNow(scheduler);

    expect(live()).toBe('Flow valid');
  });

  it('says a valid check after Undo back from a raw edit made under kept words', async () => {
    const { scheduler } = drawn({ answers: [badAnswer] });
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await openProperties();
    await act(async () => {
      fireEvent.click(button('Delete stage'));
    });
    await openYaml();
    const box = screen.getByTestId('yaml-text') as HTMLTextAreaElement;
    await typeInto(box, `${box.value}# typed\n`);
    await checkNow(scheduler);
    expect(live()).toBe('Flow needs fixes');

    await act(async () => {
      fireEvent.click(button('Undo'));
    });
    await checkNow(scheduler);

    expect(live()).toBe('Flow valid');
  });

  // A lost session settles every status at once, so a hold must go when the
  // text leaves it even though no check starts in between.
  it('says Check failed once over edits after a refusal on a lost session', async () => {
    const scheduler = new FakeScheduler();
    const validate = vi.fn(async (request: ValidateRequest) => {
      if (request.text === HELLO_TEXT) return goodAnswer(request.text);
      throw new SessionLost('The session is gone.');
    });
    render(
      <Harness
        edits={acceptingEdits()}
        scheduler={scheduler}
        validate={validate}
      />,
    );
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await settle();
    await openYaml();
    const box = () => screen.getByTestId('yaml-text') as HTMLTextAreaElement;
    await typeInto(box(), `${HELLO_TEXT}# one\n`);
    await checkNow(scheduler);
    await act(async () => {
      fireEvent.keyDown(
        screen.getByTestId('node-stage-review').parentElement!,
        {
          key: 'Delete',
        },
      );
    });
    expect(live()).toContain(RAW_EDIT_REASON);

    for (const text of ['# two', '# one', '# three']) {
      await typeInto(box(), `${HELLO_TEXT}${text}\n`);
      await checkNow(scheduler);
    }

    expect(live()).toContain(RAW_EDIT_REASON);
  });

  it('answers a Redo back to a deleted stage with its check', async () => {
    const { scheduler } = drawn();
    const node = () =>
      screen.getByTestId('designer-live').querySelector('span');
    await openProperties();
    await act(async () => {
      fireEvent.click(button('Delete stage'));
    });
    await checkNow(scheduler);
    await act(async () => {
      fireEvent.click(button('Undo'));
    });
    await checkNow(scheduler);
    const afterUndo = node();

    await act(async () => {
      fireEvent.click(button('Redo'));
    });
    await checkNow(scheduler);

    // The draft Redo brings back is the one the delete made, so a hold left
    // on it would swallow this check, and Redo says nothing else.
    expect(node()?.textContent).toBe('Flow valid');
    expect(node()).not.toBe(afterUndo);
  });

  // Two edits that both leave the flow valid are two answers, so each one is
  // announced: the words repeat, the event does not.
  it('announces every settled check, including one that repeats the last words', async () => {
    const { scheduler } = drawn();
    const said = () => screen.getByTestId('designer-live').textContent ?? '';
    const node = () =>
      screen.getByTestId('designer-live').querySelector('span');
    await openProperties();

    await typeInto(nameInput(), 'drafting');
    await checkNow(scheduler);

    expect(said()).toBe('Flow valid');
    const first = node();

    await typeInto(nameInput(), 'drafting-again');

    // The check is running again, which says nothing of its own and leaves
    // the last answer where it was.
    expect(said()).toBe('Flow valid');
    expect(node()).toBe(first);

    await checkNow(scheduler);

    // The same words, a new announcement: the node carrying them is replaced,
    // which is what a screen reader reads out again.
    expect(said()).toBe('Flow valid');
    expect(node()).not.toBe(first);
  });

  // The field error and the check share the one live region, and the check
  // settles a moment after the keystroke that caused the error. The error is
  // the answer to what the person just did, so it stays.
  it('leaves a field error standing when a check settles behind it', async () => {
    const { scheduler } = drawn();
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await openProperties();
    await act(async () => {
      fireEvent.click(button('Add output'));
    });
    const outputField = (name: string) =>
      within(panelOf('Properties')).getByRole('textbox', { name });

    // A whole output row writes the text, which schedules a check. The check
    // is left running while the next keystroke makes the name wrong.
    await typeInto(outputField('Output name 1'), 'notes');
    await typeInto(outputField('Output path 1'), 'notes.md');
    await typeInto(outputField('Output name 1'), 'Bad_Name');

    expect(live()).toBe(OUTPUT_NAME_ERROR);

    // The bad name is refused, so the check reads the text with the good one
    // and comes back valid. It must not take the error's place.
    await checkNow(scheduler);

    expect(live()).toBe(OUTPUT_NAME_ERROR);

    // Once the field is right again, the check that was held back is said.
    await typeInto(outputField('Output name 1'), 'notes');
    await checkNow(scheduler);

    expect(live()).toBe('Flow valid');
  });

  // The hold is on the check that answers the same edit, not on the error
  // standing. A hold on the error would silence every check after it, so an
  // edit elsewhere would get no answer at all.
  // The reviewer's case: a field error nobody has touched since must not take
  // the answer away from the edit that comes after it.
  it('answers a later edit while an untouched field error stands', async () => {
    const scheduler = new FakeScheduler();
    render(
      <Harness
        document={STALE_DONE_WHEN}
        edits={acceptingEdits()}
        scheduler={scheduler}
        validate={vi.fn(breaksTheFlow)}
      />,
    );
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await settle();

    // The file opens with the error, which is the answer to opening it.
    expect(live()).toBe(CHECK_REFERENCE_ERROR);

    await openProperties();
    await typeInto(nameInput(), 'Not A Name');
    await checkNow(scheduler);

    // The reference is still unresolved and the panel still shows its error.
    // The check answers the rename, so the rename is what gets answered.
    expect(live()).toBe('Flow needs fixes');
    expect(panelOf('Properties').textContent).toContain(CHECK_REFERENCE_ERROR);
  });

  // Not one check let through and then silence again: the error holds nothing
  // after its own edit, so every later check is spoken while it stands.
  it('goes on answering edits while a done_when names a check that is gone', async () => {
    const scheduler = new FakeScheduler();
    render(
      <Harness
        document={STALE_DONE_WHEN}
        edits={acceptingEdits()}
        scheduler={scheduler}
        validate={vi.fn(breaksTheFlow)}
      />,
    );
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await settle();
    await openProperties();

    await typeInto(nameInput(), 'Not A Name');
    await checkNow(scheduler);

    expect(live()).toBe('Flow needs fixes');

    await typeInto(nameInput(), 'drafting');
    await checkNow(scheduler);

    expect(live()).toBe('Flow valid');
  });

  // A second wrong value in the same field says the same thing about the same
  // field, so nothing is announced again. The check behind that keystroke
  // still answers that edit, so it must not take the error's place: the hold
  // follows the field, not the words.
  it('keeps an output error when the same field goes wrong twice', async () => {
    const { scheduler } = drawn();
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await openProperties();
    await act(async () => {
      fireEvent.click(button('Add output'));
    });
    const outputField = (name: string) =>
      within(panelOf('Properties')).getByRole('textbox', { name });
    await typeInto(outputField('Output name 1'), 'notes');
    await typeInto(outputField('Output path 1'), 'notes.md');

    await typeInto(outputField('Output name 1'), 'Bad');

    expect(live()).toBe(OUTPUT_NAME_ERROR);

    // Wrong again, in the same field, before the check settles.
    await typeInto(outputField('Output name 1'), 'Bad_Name');
    await checkNow(scheduler);

    expect(live()).toBe(OUTPUT_NAME_ERROR);
  });

  // The check that settled before the error said `Flow valid` already, so a
  // fix whose text the check has read must still be answered, not skipped as
  // words said before.
  it('says the status when a field is fixed after a check settled', async () => {
    const { scheduler } = drawn();
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await openProperties();
    await act(async () => {
      fireEvent.click(button('Add output'));
    });
    const outputField = (name: string) =>
      within(panelOf('Properties')).getByRole('textbox', { name });
    await typeInto(outputField('Output name 1'), 'notes');
    await typeInto(outputField('Output path 1'), 'notes.md');
    await checkNow(scheduler);
    expect(live()).toBe('Flow valid');

    await typeInto(outputField('Output name 1'), 'Bad_Name');
    await checkNow(scheduler);
    expect(live()).toBe(OUTPUT_NAME_ERROR);

    await typeInto(outputField('Output name 1'), 'notes');
    await checkNow(scheduler);

    expect(live()).toBe('Flow valid');
  });

  it('answers a field fixed to a new value with that value check only', async () => {
    const { scheduler } = drawn({
      answers: [goodAnswer(HELLO_DOCUMENT.text ?? ''), badAnswer],
    });
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await openProperties();
    await act(async () => {
      fireEvent.click(button('Add output'));
    });
    const outputField = (name: string) =>
      within(panelOf('Properties')).getByRole('textbox', { name });
    await typeInto(outputField('Output name 1'), 'notes');
    await typeInto(outputField('Output path 1'), 'notes.md');
    await checkNow(scheduler);
    await typeInto(outputField('Output name 1'), 'Bad_Name');
    await checkNow(scheduler);

    await typeInto(outputField('Output name 1'), 'notes-two');

    // The fix makes new text, so the error stands until its own check.
    expect(live()).toBe(OUTPUT_NAME_ERROR);
    await checkNow(scheduler);
    expect(live()).toBe('Flow needs fixes');
  });

  it('keeps a parameter name error when the same field goes wrong twice', async () => {
    const { scheduler } = drawn();
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await settle();
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', {
          name: 'params 1, edit declared parameters',
        }),
      );
    });
    await settle();
    await act(async () => {
      fireEvent.click(button('Add parameter'));
    });
    const paramName = () =>
      within(panelOf('Properties')).getAllByRole('textbox', {
        name: 'name',
      })[1]!;

    await typeInto(paramName(), 'Bad Name');

    expect(live()).toBe(PARAM_NAME_ERROR);

    await typeInto(paramName(), 'Bad Name 2');
    await checkNow(scheduler);

    expect(live()).toBe(PARAM_NAME_ERROR);
  });

  it('keeps a check id error when the same field goes wrong twice', async () => {
    const { scheduler } = drawn();
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await settle();
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', {
          name: 'checks 1, edit acceptance checks',
        }),
      );
    });
    await settle();
    const checkId = () =>
      within(panelOf('Properties')).getByRole('textbox', {
        name: 'Check id 1',
      });

    await typeInto(checkId(), 'Bad_Id');
    const said = live();

    expect(said).not.toBe('');
    expect(said).not.toBe('Flow valid');

    await typeInto(checkId(), 'Bad_Id2');
    await checkNow(scheduler);

    expect(live()).toBe(said);
  });

  // The done_when control only offers declared checks, so the panel cannot
  // leave a reference unresolved twice. `setDoneWhen` is the call it makes,
  // and an unresolved key is what the hold has to cover.
  it('keeps a done_when error when the same field goes wrong twice', async () => {
    const { scheduler, editorOf } = drawn();
    const live = () => screen.getByTestId('designer-live').textContent ?? '';
    await settle();

    await act(async () => {
      editorOf().setDoneWhen('s1', ['gone']);
    });

    expect(live()).toBe(CHECK_REFERENCE_ERROR);

    await act(async () => {
      editorOf().setDoneWhen('s1', ['gone-as-well']);
    });
    await checkNow(scheduler);

    expect(live()).toBe(CHECK_REFERENCE_ERROR);
  });

  it('lists what the check found wrong with the text', async () => {
    const { scheduler } = drawn({ answers: [badAnswer] });
    await openProperties();
    await typeInto(nameInput(), 'Not A Name');
    await checkNow(scheduler);

    expect(screen.getByTestId('yaml-problems').textContent).toContain(
      'A stage name is lower case letters, digits and hyphens.',
    );
  });

  it('keeps the marks of the last good check while the text has problems', async () => {
    const { scheduler } = drawn({
      answers: [goodAnswer(HELLO_DOCUMENT.text ?? ''), badAnswer],
    });
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await checkNow(scheduler);
    await typeInto(nameInput(), 'Not A Name');
    await checkNow(scheduler);

    await openYaml();

    expect(panelOf('YAML').textContent).toContain('are stage Not A Name');
  });

  it('says so when the text could not be checked', async () => {
    const scheduler = new FakeScheduler();
    const validate = vi.fn(() =>
      Promise.reject(new Error('The check failed.')),
    );
    render(
      <Harness
        edits={acceptingEdits()}
        scheduler={scheduler}
        validate={validate}
      />,
    );
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await checkNow(scheduler);

    expect(screen.getByTestId('yaml-check-status').textContent).toContain(
      'The check failed.',
    );
  });
});

describe('DesignView, the Properties tab', () => {
  it('shows the keys that stage_fields names', async () => {
    drawn();
    await settle();

    await openProperties();

    const fields = within(panelOf('Properties')).getAllByRole('textbox');
    expect(fields).toHaveLength(2);
    expect(nameInput().value).toBe('draft');
    expect(plainValue('prompt_file')).toBe('-');
  });

  it('shows no form when the workflow has no stage to pick', async () => {
    const empty: WorkflowDocument = {
      ...HELLO_DOCUMENT,
      view: { ...HELLO_DOCUMENT.view!, stages: [] },
    };
    drawn({ document: empty });
    await settle();

    expect(
      screen.getByText('Pick a stage in the drawing to edit its keys.'),
    ).toBeTruthy();
  });

  it('sends a new name to the editor, which draws it', async () => {
    drawn();
    await openProperties();

    await typeInto(nameInput(), 'drafting');

    expect(screen.getByTestId('node-stage-drafting')).toBeTruthy();
  });

  it('sends a new agent to the editor', async () => {
    drawn();
    await openProperties();

    await chooseAgent('k-architect');

    expect(
      within(screen.getByTestId('node-stage-draft')).getByTitle(
        'k-architect · kiro-cli',
      ),
    ).toBeTruthy();
  });

  it('deletes the first stage, selects the next one and moves focus to its name', async () => {
    drawn();
    await openProperties();

    await act(async () => {
      fireEvent.click(button('Delete stage'));
    });

    expect(screen.queryByTestId('node-stage-draft')).toBeNull();
    expect(nameInput().value).toBe('review');
    expect(document.activeElement).toBe(nameInput());
    expect(screen.getByTestId('designer-live').textContent).toBe(
      'Deleted stage draft. Undo brings it back.',
    );
    expect(isOff(button('Delete stage'))).toBe(true);
  });

  it('selects the stage before one deleted later in the workflow', async () => {
    drawn();
    await act(async () => {
      fireEvent.click(screen.getByTestId('node-stage-review'));
    });

    await act(async () => {
      fireEvent.click(button('Delete stage'));
    });

    expect(screen.queryByTestId('node-stage-review')).toBeNull();
    expect(nameInput().value).toBe('draft');
    expect(document.activeElement).toBe(nameInput());
    expect(screen.getByTestId('designer-live').textContent).toBe(
      'Deleted stage review. Undo brings it back.',
    );
  });

  it('associates and announces one invalid parameter name error', async () => {
    drawn();
    await settle();
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', {
          name: 'params 1, edit declared parameters',
        }),
      );
    });
    await settle();
    await act(async () => {
      fireEvent.click(button('Add parameter'));
    });
    const names = within(panelOf('Properties')).getAllByRole('textbox', {
      name: 'name',
    });

    await typeInto(names[1]!, 'topic: {description: injected} #');
    await settle();

    const input = names[1]!;
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const described = (input.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent)
      .join(' ');
    expect(described).toContain(PARAM_NAME_ERROR);
    const live = screen.getByTestId('designer-live').textContent ?? '';
    expect(live.split(PARAM_NAME_ERROR).length - 1).toBe(1);
    expect(screen.queryByTestId('save-refused')).toBeNull();
  });

  // The chip is part of the drawing, which shows the edits a save writes, so
  // an undo of the text alone must not move it away from the panel.
  it('takes a parameter back with Undo: the chip, the rows and what Save writes', async () => {
    const { edits } = drawn();
    await settle();
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', {
          name: 'params 1, edit declared parameters',
        }),
      );
    });
    await settle();
    await act(async () => {
      fireEvent.click(button('Add parameter'));
    });
    await settle();
    expect(
      screen.getByRole('button', {
        name: 'params 2, edit declared parameters',
      }),
    ).toBeTruthy();

    await act(async () => {
      fireEvent.click(button('Undo'));
    });
    await settle();

    expect(
      screen.getByRole('button', {
        name: 'params 1, edit declared parameters',
      }),
    ).toBeTruthy();
    expect(
      within(panelOf('Properties')).getAllByRole('textbox', { name: 'name' }),
    ).toHaveLength(1);
    await act(async () => {
      fireEvent.click(button('Save'));
    });
    expect(edits.save.mock.calls[0]?.[0] ?? '').not.toContain('param_1');
  });

  // A tick holds no keystrokes for the browser to take back, so the press on
  // one has to reach the page and step the recipe instead.
  it('takes the required tick back with Ctrl+Z pressed on the tick itself', async () => {
    drawn();
    await settle();
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', {
          name: 'params 1, edit declared parameters',
        }),
      );
    });
    await settle();
    await act(async () => {
      fireEvent.click(button('Add parameter'));
    });
    await settle();
    const nameOf = () =>
      within(panelOf('Properties')).getAllByRole('textbox', {
        name: 'name',
      })[1] as HTMLInputElement;
    await typeInto(nameOf(), 'audience');
    await settle();
    const requiredOf = () =>
      within(panelOf('Properties')).getAllByRole('checkbox', {
        name: 'required',
      })[1] as HTMLInputElement;
    await act(async () => {
      fireEvent.click(requiredOf());
    });
    await settle();
    expect(requiredOf().checked).toBe(true);

    await act(async () => {
      fireEvent.keyDown(requiredOf(), { key: 'z', ctrlKey: true });
    });
    await settle();

    expect(requiredOf().checked).toBe(false);
    expect(nameOf().value).toBe('audience');
  });

  // The keys of the file as it was loaded, and which of them can be edited:
  // the same form answers both.
  it('shows the keys the file has before anything is edited and leaves writable keys editable', async () => {
    drawn({ document: WITH_PROMPT });
    await settle();

    await openProperties();

    expect(promptInput().value).toBe('Write the greeting to README.md.');
    expect(nameInput().value).toBe('draft');
    expect(promptInput().readOnly).toBe(false);
  });

  it('shows a prompt file the same way', async () => {
    drawn({ document: WITH_PROMPT_FILE });
    await settle();

    await openProperties();

    expect(plainValue('prompt_file')).toBe('review.md');
  });

  it('says while it is reading the keys of each stage', async () => {
    // The check of the loaded text is held, so the view stays in the state
    // this test is about and nothing settles behind the assertion.
    drawn({ document: WITH_PROMPT, openedHeld: true });
    await settle();

    expect(screen.getByTestId('reading-keys')).toBeTruthy();
  });

  it('says so when the keys could not be read, and how to read them again', async () => {
    drawn({ document: WITH_PROMPT, openedFails: 'The server said no.' });
    await settle();
    const said = screen.getByTestId('reading-keys-failed').textContent ?? '';

    expect(said).toContain('The server said no.');
    expect(said).toContain(
      'The name, the agent and any prompt the editor can read are still there to change',
    );
  });

  // The warning names the prompt because the editor finds it in the file
  // itself, so a failed check does not take it off the page.
  it('still takes a prompt after the first check failed', async () => {
    const { edits } = drawn({
      document: WITH_PROMPT,
      openedFails: 'The server said no.',
    });
    await settle();
    await openProperties();

    expect(promptInput().readOnly).toBe(false);
    await typeInto(promptInput(), 'Write it twice.');
    await act(async () => {
      fireEvent.click(button('Save'));
    });
    await settle();

    expect(edits.save).toHaveBeenCalledWith(
      expect.stringContaining('prompt: Write it twice.'),
      WITH_PROMPT.hash,
    );
  });

  // The writer reads the file's own bytes, not the check, so a check that
  // could not be made costs the keys on show and nothing else.
  it('saves after a failed first check, keeping the keys it could not read', async () => {
    const { edits } = drawn({
      document: WITH_PROMPT,
      openedFails: 'The server said no.',
    });
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    await act(async () => {
      fireEvent.click(button('Save'));
    });

    expect(screen.queryByTestId('save-refused')).toBeNull();
    expect(edits.save).toHaveBeenCalledTimes(1);
    const written = edits.save.mock.calls[0]?.[0] ?? '';
    expect(written).toContain('name: drafting');
    expect(written).toContain('prompt: Write the greeting to README.md.');
  });

  it('reads the keys again on Check again, and the save still goes ahead', async () => {
    // The default file, whose stages hold the name and the agent only, so the
    // keys the check brings back are the two the form can type in.
    const { edits } = drawn({
      openedFails: 'The server said no.',
      openedRecovers: true,
    });
    await settle();
    expect(screen.getByTestId('reading-keys-failed')).toBeTruthy();

    await act(async () => {
      fireEvent.click(button('Check again'));
    });
    await settle();

    expect(screen.queryByTestId('reading-keys-failed')).toBeNull();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    expect(screen.queryByTestId('save-refused')).toBeNull();

    await act(async () => {
      fireEvent.click(button('Save'));
    });

    expect(edits.save).toHaveBeenCalledTimes(1);
  });

  it('leaves the name and the agent editable', async () => {
    drawn({ document: WITH_PROMPT });
    await settle();
    await openProperties();

    expect(nameInput().readOnly).toBe(false);
    await typeInto(nameInput(), 'drafting');

    expect(screen.getByTestId('node-stage-drafting')).toBeTruthy();
  });
});

describe('DesignView, undo and redo', () => {
  it('has nothing to undo before an edit', async () => {
    drawn();
    await settle();

    expect(isOff(button('Undo'))).toBe(true);
    expect(isOff(button('Redo'))).toBe(true);
  });

  // Redo only means anything after an undo, so the two steps are walked on
  // one draft rather than typed out twice.
  it('takes the whole recipe back a step, and forward again with Redo', async () => {
    drawn();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    expect(screen.getByTestId('node-stage-drafting')).toBeTruthy();

    await act(async () => {
      fireEvent.click(button('Undo'));
    });

    // The drawing, the keys of the stage and the text are all one step back.
    expect(screen.queryByTestId('node-stage-drafting')).toBeNull();
    expect(screen.getByTestId('node-stage-draft')).toBeTruthy();
    expect(nameInput().value).toBe('draft');
    await openYaml();
    expect(panelOf('YAML').textContent).toContain('name: draft');

    await act(async () => {
      fireEvent.click(button('Redo'));
    });

    expect(panelOf('YAML').textContent).toContain('name: drafting');
    expect(screen.getByTestId('node-stage-drafting')).toBeTruthy();
  });

  it('writes the step it is on when a save follows an undo', async () => {
    const { edits } = drawn();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await typeInto(nameInput(), 'drafted');

    await act(async () => {
      fireEvent.click(button('Undo'));
    });
    await act(async () => {
      fireEvent.click(button('Save'));
    });

    expect(edits.save).toHaveBeenLastCalledWith(
      expect.stringContaining('name: drafting'),
      HELLO_DOCUMENT.hash,
    );
    expect(edits.save.mock.calls[0]?.[0] ?? '').not.toContain('drafted');
  });

  it('leaves nothing to save once every edit is undone', async () => {
    drawn();
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    await act(async () => {
      fireEvent.click(button('Undo'));
    });

    // The recipe is the file again, so there is nothing a save could write.
    expect(screen.getByTestId('save-status').textContent).toContain(
      'No changes',
    );
    expect(isOff(button('Save'))).toBe(true);
  });

  it('takes a half-filled row back, and Redo puts it back as it was', async () => {
    const { edits } = drawn();
    await settle();
    await openProperties();

    // A new output row has no name and no path, so the writer cannot write
    // the draft and the save is shut. The step is still the person's to undo
    // and redo.
    await act(async () => {
      fireEvent.click(button('Add output'));
    });
    expect(
      within(panelOf('Properties')).getAllByRole('textbox', {
        name: /^Output name/,
      }),
    ).toHaveLength(1);
    expect(isOff(button('Save'))).toBe(true);

    await act(async () => {
      fireEvent.click(button('Undo'));
    });

    expect(
      within(panelOf('Properties')).queryAllByRole('textbox', {
        name: /^Output name/,
      }),
    ).toHaveLength(0);
    expect(isOff(button('Redo'))).toBe(false);

    await act(async () => {
      fireEvent.click(button('Redo'));
    });

    expect(
      within(panelOf('Properties')).getAllByRole('textbox', {
        name: /^Output name/,
      }),
    ).toHaveLength(1);
    // The row is back as it was: still empty, and still no save.
    expect(
      within(panelOf('Properties'))
        .getAllByRole('textbox', { name: /^Output name/ })[0]
        ?.getAttribute('value'),
    ).toBe('');
    expect(isOff(button('Save'))).toBe(true);
    expect(edits.save).not.toHaveBeenCalled();
  });

  it('undoes on the keyboard shortcut outside a box a person types in', async () => {
    drawn();
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    });

    expect(screen.getByTestId('node-stage-draft')).toBeTruthy();
    await openYaml();
    expect(panelOf('YAML').textContent).toContain('name: draft');
  });

  it('leaves the shortcut to the box the keys landed in', async () => {
    drawn();
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    // The box takes back its own keystrokes, so the page does not step the
    // recipe out from under it.
    await act(async () => {
      fireEvent.keyDown(nameInput(), { key: 'z', ctrlKey: true });
    });

    expect(screen.getByTestId('node-stage-drafting')).toBeTruthy();
    expect(nameInput().value).toBe('drafting');
  });

  it('starts the history over when the page opens another workflow', async () => {
    const { open } = drawn();
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    await open(OTHER_WORKFLOW);
    await settle();

    // The texts of the workflow that was left are gone with its draft.
    expect(isOff(button('Undo'))).toBe(true);
    await openYaml();
    expect(panelOf('YAML').textContent).toContain('name: package');
    expect(panelOf('YAML').textContent).not.toContain('drafting');
  });

  it('starts the history over for another workflow that reads the same', async () => {
    // Two workflows can hold the same bytes under the same name, so the
    // history goes by the load the page opened, not by what it reads.
    const { open } = drawn();
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    await open({ ...HELLO_DOCUMENT });
    await settle();

    expect(isOff(button('Undo'))).toBe(true);
    await openYaml();
    expect(panelOf('YAML').textContent).not.toContain('drafting');
  });

  it('starts the history over for another workflow after a save that failed', async () => {
    const { open, edits, editorOf } = drawn();
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    const sent = textOf(editorOf().state);
    edits.save.mockRejectedValue(new Error('The server said no.'));
    await act(async () => {
      fireEvent.click(button('Save'));
    });
    await settle();

    // The workflow opened next holds the very text that save sent, which is
    // no reason to keep the history of the one it replaced.
    await open({ ...HELLO_DOCUMENT, text: sent ?? null, hash: 'e'.repeat(64) });
    await settle();

    expect(isOff(button('Undo'))).toBe(true);
    await openYaml();
    expect(panelOf('YAML').textContent).toContain('name: drafting');
    expect(screen.queryByTestId('earlier-text-note')).toBeNull();
  });

  it('keeps the history through a save of the same workflow', async () => {
    const { edits } = drawn();
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await act(async () => {
      fireEvent.click(button('Save'));
    });
    await settle();

    // The save gives the next version of the same file, with a new hash, and
    // the text it wrote is in the history already.
    expect(edits.save).toHaveBeenCalledTimes(1);
    expect(isOff(button('Undo'))).toBe(false);
  });

  it('leaves another key press to the browser', async () => {
    drawn();
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    await act(async () => {
      fireEvent.keyDown(nameInput(), { key: 'z' });
    });
    await openYaml();

    expect(panelOf('YAML').textContent).toContain('name: drafting');
  });
});

describe('DesignView, saving', () => {
  it('writes the text of the stages when Save is pressed', async () => {
    const { edits } = drawn();
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    await act(async () => {
      fireEvent.click(button('Save'));
    });

    expect(edits.save).toHaveBeenCalledTimes(1);
    expect(edits.save.mock.calls[0]?.[0]).toContain('name: drafting');
  });

  it('says nothing until an edit, then keeps the prompt of the stage it changed', async () => {
    const { edits } = drawn({ document: WITH_PROMPT });
    await settle();

    expect(screen.queryByTestId('save-refused')).toBeNull();
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    await act(async () => {
      fireEvent.click(button('Save'));
    });

    // The writer replaces the bytes of the value it was asked to change and
    // leaves every other byte of the item, the prompt among them.
    expect(screen.queryByTestId('save-refused')).toBeNull();
    const written = edits.save.mock.calls[0]?.[0] ?? '';
    expect(written).toContain('name: drafting');
    expect(written).toContain('prompt: Write the greeting to README.md.');
  });

  it('keeps a prompt file through a save', async () => {
    const { edits } = drawn({ document: WITH_PROMPT_FILE });
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    await act(async () => {
      fireEvent.click(button('Save'));
    });

    const written = edits.save.mock.calls[0]?.[0] ?? '';
    expect(written).toContain('name: drafting');
    expect(written).toContain('prompt_file: review.md');
  });

  it('saves a stage changed before the keys of the file are read', async () => {
    const { edits } = drawn({ document: WITH_PROMPT, openedHeld: true });
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    await act(async () => {
      fireEvent.click(button('Save'));
    });

    // The keys on show are unknown while that check is out, but the writer
    // works from the file, so the prompt it holds is kept all the same.
    expect(screen.queryByTestId('save-refused')).toBeNull();
    const written = edits.save.mock.calls[0]?.[0] ?? '';
    expect(written).toContain('prompt: Write the greeting to README.md.');
  });

  it('keeps the prompt of a stage renamed after another was added', async () => {
    const { edits } = drawn({ document: WITH_PROMPT });
    await settle();
    await act(async () => {
      fireEvent.click(button('Add agent-1'));
    });

    // The stage that was added is drawn under the name the button offered.
    expect(screen.getByTestId('node-stage-agent-1')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByTestId('node-stage-draft'));
    });
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    await act(async () => {
      fireEvent.click(button('Save'));
    });

    // Neither the count of the stages nor the name finds the item the file
    // holds the prompt in; the place the stage was loaded from does.
    expect(screen.queryByTestId('save-refused')).toBeNull();
    const written = edits.save.mock.calls[0]?.[0] ?? '';
    expect(written).toContain('name: drafting');
    expect(written).toContain('prompt: Write the greeting to README.md.');
    expect(written).toContain('name: agent-1');
  });

  it('lets a save of another stage with no other key go ahead', async () => {
    const { edits } = drawn({ document: WITH_PROMPT });
    await settle();
    await act(async () => {
      fireEvent.click(screen.getByTestId('node-stage-review'));
    });
    await openProperties();
    await typeInto(nameInput(), 'reviewing');

    await act(async () => {
      fireEvent.click(button('Save'));
    });

    expect(edits.save).toHaveBeenCalledTimes(1);
  });

  it('refuses every save of a file whose stages the writer cannot edit in place', async () => {
    const { edits } = drawn({ document: FLOW_STAGES });
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    await act(async () => {
      fireEvent.click(button('Save'));
    });

    // A list in the flow form has no item the writer can edit, so it says so
    // rather than writing the file again and losing its params and comments.
    expect(edits.save).not.toHaveBeenCalled();
    const said = screen.getByTestId('save-refused').textContent ?? '';
    expect(said).toContain('written in brackets');
    expect(said).toContain('text editor');
  });

  it('says so before anything is edited in such a file', async () => {
    drawn({ document: FLOW_STAGES });
    await settle();

    expect(screen.getByTestId('save-refused').textContent).toContain(
      'written in brackets',
    );
  });

  it('keeps a comment inside the stage it changed', async () => {
    const { edits } = drawn({ document: COMMENT_INSIDE });
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    expect(screen.queryByTestId('save-refused')).toBeNull();
    await act(async () => {
      fireEvent.click(button('Save'));
    });

    const written = edits.save.mock.calls[0]?.[0] ?? '';
    expect(written).toContain('name: drafting');
    expect(written).toContain('# The one that writes it.');
  });

  it('keeps a comment in front of the stage it changed', async () => {
    const { edits } = drawn({ document: COMMENT_BEFORE });
    await settle();
    await act(async () => {
      fireEvent.click(screen.getByTestId('node-stage-review'));
    });
    await openProperties();
    await typeInto(nameInput(), 'reviewing');

    await act(async () => {
      fireEvent.click(button('Save'));
    });

    // The writer reads that comment as part of the stage that follows it and
    // moves it with that stage, so it is still in the file.
    expect(screen.queryByTestId('save-refused')).toBeNull();
    const written = edits.save.mock.calls[0]?.[0] ?? '';
    expect(written).toContain('name: reviewing');
    expect(written).toContain('# The one that checks it.');
  });
  it('lets a save go ahead for the stage the comment is not part of', async () => {
    const { edits } = drawn({ document: COMMENT_BEFORE });
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    await act(async () => {
      fireEvent.click(button('Save'));
    });

    expect(edits.save).toHaveBeenCalledTimes(1);
  });

  it('refuses a save of a stage renamed while a save of another was in flight', async () => {
    const { edits, editorOf } = drawn({ document: PROMPT_SECOND });
    await settle();
    // The answer of the save is held, so the draft moves on under it.
    let land: () => void = () => undefined;
    const sent = new Promise<void>((resolve) => {
      land = resolve;
    });
    edits.save.mockImplementation(async (text: string) => {
      await sent;
      return { hash: SAVED_HASH, view: viewOfText(text), diagnostics: [] };
    });
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    // The save of both stages goes out, the first is deleted while it is in
    // flight, and the answer lands with that edit on the page.
    await act(async () => {
      fireEvent.click(button('Save'));
    });
    await act(async () => {
      editorOf().remove('s1');
    });
    await act(async () => {
      land();
      await sent;
    });
    await settle();
    // The stage with the prompt is the one left. Renaming it must read the
    // place it has in the file that was written, which is the second, not the
    // place the deleted stage left behind.
    await openProperties();
    await typeInto(nameInput(), 'reviewing');

    edits.save.mockClear();
    await act(async () => {
      fireEvent.click(button('Save'));
    });

    // The stage with the prompt is the one left, and its place in the file
    // that was written is the first, not the one the deleted stage left
    // behind, so the writer edits that item and the prompt stays with it.
    expect(edits.save).toHaveBeenCalledTimes(1);
    const written = edits.save.mock.calls[0]?.[0] ?? '';
    expect(written).toContain('name: reviewing');
    expect(written).toContain('prompt: Check the greeting.');
  });
});

describe('DesignView, what went wrong with a save', () => {
  const press = async (label: string) => {
    await act(async () => {
      fireEvent.click(button(label));
    });
  };

  /** Changes the name of the picked stage and presses Save. */
  const changeThenSave = async () => {
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await press('Save');
    await settle();
  };

  const saveOnlyFinding = {
    message: 'The saved name is not allowed.',
    path: 'stages[0].name',
    line: 7,
    severity: 'error',
  } as const;

  const expectSaveState = (status: string, disabled: boolean) => {
    expect(screen.getByTestId('save-status').textContent).toContain(status);
    expect(isOff(button('Save'))).toBe(disabled);
  };

  const expectFindings = (...messages: string[]) => {
    const list = screen.getByTestId('yaml-problems');
    for (const message of messages) expect(list.textContent).toContain(message);
  };

  const expectNoFindings = () => {
    expect(screen.queryByTestId('yaml-problems')).toBeNull();
  };

  const startFromRefusedSave = async (edits: FakeEdits) => {
    edits.save.mockRejectedValueOnce(
      new SaveRefused('The workflow has errors.', [saveOnlyFinding]),
    );

    await changeThenSave();

    expectFindings(saveOnlyFinding.message);
    expectSaveState('Unsaved changes', true);
  };

  it('says why an ordinary save failed', async () => {
    const { edits } = drawn();
    edits.save.mockRejectedValue(new Error('The server said no.'));

    await changeThenSave();

    const alerts = screen.getByTestId('edit-alerts');
    expect(alerts.textContent).toContain('The recipe was not saved');
    expect(alerts.textContent).toContain('The server said no.');
  });

  it('shows the findings of a refused save until the draft changes', async () => {
    const { edits } = drawn();
    edits.save.mockRejectedValue(
      new SaveRefused('The workflow has errors.', [
        {
          message: 'The saved name is not allowed.',
          path: 'stages[0].name',
          line: 7,
          severity: 'error',
        },
        {
          message: 'The workflow has an unsupported combination.',
          path: '',
          line: undefined,
          severity: 'error',
        },
      ]),
    );

    await changeThenSave();

    const problems = screen.getByTestId('yaml-problems');
    expect(problems.textContent).toContain(
      'Line 7: The saved name is not allowed.',
    );
    expect(problems.textContent).toContain(
      'The workflow has an unsupported combination.',
    );
    expect(problems.textContent).not.toContain('Line undefined');

    await typeInto(nameInput(), 'drafting-again');

    expect(screen.queryByTestId('yaml-problems')).toBeNull();
  });

  it('lists a finding once when the check and refused save report it', async () => {
    const { edits, scheduler } = drawn({ answers: [badAnswer] });
    const finding = {
      message: badAnswer.diagnostics[0]!.message,
      path: badAnswer.diagnostics[0]!.path,
      line: badAnswer.diagnostics[0]!.line,
      severity: badAnswer.diagnostics[0]!.severity,
    } as const;
    edits.save.mockRejectedValue(
      new SaveRefused('The workflow has errors.', [finding]),
    );
    edits.check.mockImplementation(() => new Promise(() => undefined));

    await changeThenSave();
    await checkNow(scheduler);

    expect(
      within(screen.getByTestId('yaml-problems')).getAllByRole('listitem'),
    ).toHaveLength(1);
  });

  it('lists a refused-save finding only while the recipe is the one refused', async () => {
    const { edits } = drawn();
    await startFromRefusedSave(edits);

    await press('Undo');
    await settle();

    // The step put the recipe back to the file, so the findings of the text
    // that was refused are not about what is on the page any more.
    expectNoFindings();
    expectSaveState('No changes', true);

    await press('Redo');
    await settle();

    // A step forward is a change of the recipe too, and the refused save did
    // not answer for it: the check of that text is what speaks for it now.
    expectNoFindings();
    expectSaveState('Unsaved changes', false);
  });

  it('replaces a refused-save finding when a later check reports a different one', async () => {
    const { edits, scheduler } = drawn();
    await startFromRefusedSave(edits);
    edits.check.mockResolvedValue({
      view: HELLO_DOCUMENT.view,
      diagnostics: [
        {
          message: 'The live check found another problem.',
          path: 'stages[0].agent',
          line: 8,
          severity: 'error',
        },
      ],
    });

    await typeInto(nameInput(), 'drafting-again');
    await checkNow(scheduler);

    expectFindings('The live check found another problem.');
    expect(screen.getByTestId('yaml-problems').textContent).not.toContain(
      saveOnlyFinding.message,
    );
    expectSaveState('Unsaved changes', true);
  });

  it('clears a refused-save finding when a later check finds none', async () => {
    const { edits, scheduler } = drawn();
    await startFromRefusedSave(edits);

    await typeInto(nameInput(), 'drafting-again');
    await checkNow(scheduler);

    expectNoFindings();
    expectSaveState('Unsaved changes', false);
  });

  it('keeps a refused-save finding when unchanged text has a cached clean answer', async () => {
    const { edits, scheduler, validate } = drawn({ useOneCheck: true });
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await checkNow(scheduler);
    edits.save.mockRejectedValueOnce(
      new SaveRefused('The workflow has errors.', [saveOnlyFinding]),
    );

    await press('Save');
    await settle();
    await checkNow(scheduler);

    expectFindings(saveOnlyFinding.message);
    expectSaveState('Unsaved changes', true);
    expect(
      validate.mock.calls.filter(([request]) =>
        request.text.includes('name: drafting'),
      ),
    ).toHaveLength(1);
  });

  it('clears a refused-save finding when the same workflow is loaded again', async () => {
    const { edits, editorOf } = drawn();
    await startFromRefusedSave(edits);

    await act(async () => {
      editorOf().reload();
    });
    await settle();

    expectNoFindings();
    expectSaveState('Loaded again from the server', true);
  });

  it('clears a refused-save finding when another workflow is opened', async () => {
    const { edits, open } = drawn();
    await startFromRefusedSave(edits);

    await open(OTHER_WORKFLOW);
    await settle();

    expectNoFindings();
    expectSaveState('No changes', true);
  });

  it('clears a refused-save finding when a reload makes the workflow read-only', async () => {
    const { edits, editorOf } = drawn();
    await startFromRefusedSave(edits);
    edits.reload.mockResolvedValue({ ...HELLO_DOCUMENT, readOnly: true });

    await act(async () => {
      editorOf().reload();
    });
    await settle();

    expectNoFindings();
    // A read-only recipe has no Save to show a state beside.
    expect(screen.queryByTestId('save-status')).toBeNull();
    expect(screen.getByTestId('read-only-note')).toBeTruthy();
  });

  it('keeps a refused-save finding cleared while a later save is in flight', async () => {
    const { edits, scheduler } = drawn();
    await startFromRefusedSave(edits);
    await typeInto(nameInput(), 'drafting-again');
    await checkNow(scheduler);
    edits.save.mockImplementation(() => new Promise(() => undefined));

    await press('Save');

    expectNoFindings();
    expectSaveState('Saving', true);
  });

  it('says a save whose answer was lost may not have finished', async () => {
    const { edits } = drawn();
    edits.save.mockRejectedValue(new SaveLost('The answer was lost.'));
    edits.reload.mockRejectedValue(new Error('The file could not be read.'));

    await changeThenSave();

    expect(screen.getByTestId('edit-alerts').textContent).toContain(
      'The save did not finish',
    );
  });

  it('says when the server no longer knows the session', async () => {
    const { edits, scheduler } = drawn();
    edits.check.mockRejectedValue(new SessionLost('The session is gone.'));
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');

    await act(async () => {
      scheduler.tick();
    });
    await settle();

    expect(screen.getByTestId('edit-alerts').textContent).toContain(
      'The session is lost',
    );
  });

  // One conflict, walked to its end: the offer to load the file again, the
  // load itself, and what is left of the draft after it. Each step needs the
  // one before it, so they are one draft rather than three of the same.
  it('offers to load the file again when it changed on disk, and says what became of the draft', async () => {
    const { edits } = drawn();
    edits.save.mockRejectedValue(
      new SaveConflict('The file changed.', 'c'.repeat(64)),
    );

    await changeThenSave();

    expect(screen.getByTestId('conflict')).toBeTruthy();
    expect(button('Load the file again')).toBeTruthy();

    await press('Load the file again');
    await settle();

    expect(edits.reload).toHaveBeenCalled();
    const discarded = screen.getByTestId('discarded');
    expect(discarded.textContent).toContain(
      'replaced by the file as it is now',
    );
    // The work that was replaced can still be taken away.
    expect(
      within(discarded).getByRole('button', { name: 'Copy my version' }),
    ).toBeTruthy();
  });
});

describe('DesignView, the agent of a stage', () => {
  const OTHERS = [
    { id: 'k-developer', summary: 'Writes code.' },
    { id: 'k-architect', summary: 'Designs systems.' },
  ];

  const agentOptionIds = () => {
    const select = wrapper().findSelect()!;
    return select
      .findDropdown()
      .findOptions()
      .map((option) => option.getElement().textContent ?? '');
  };

  it('keeps the agent the file names on offer after another is chosen, and takes it back', async () => {
    // The file names an agent that GET /api/agents no longer lists.
    drawn({ document: UNLISTED_AGENT, agents: OTHERS });
    await settle();
    await openProperties();

    await chooseAgent('k-architect');
    await act(async () => {
      wrapper().findSelect()!.openDropdown();
    });

    expect(agentOptionIds().join(' ')).toContain('k-legacy');

    // Still on offer means it can be chosen again, which is what it is for,
    // so it is taken from the list that was just read.
    const select = wrapper().findSelect()!;
    const legacy = select
      .findDropdown()
      .findOptions()
      .findIndex((option) =>
        option.getElement().textContent?.startsWith('k-legacy'),
      );
    await act(async () => {
      select.selectOption(legacy + 1);
    });

    expect(
      within(screen.getByTestId('node-stage-draft')).getByTitle(
        'k-legacy · kiro-cli',
      ),
    ).toBeTruthy();
  });
});

describe('DesignView, choosing a stage in the drawing', () => {
  const nodeOf = (name: string) =>
    screen.getByTestId(`node-stage-${name}`).parentElement!;

  it('opens the keys of a stage activated with the keyboard, with the focus in the first one', async () => {
    drawn();
    await settle();

    await act(async () => {
      fireEvent.keyDown(nodeOf('review'), { key: 'Enter' });
    });

    expect(panelOf('Properties').hidden).toBe(false);
    expect(nameInput().value).toBe('review');
    // A person who reached the drawing by keyboard goes on typing there.
    expect(document.activeElement).toBe(nameInput());
  });

  it('leaves the focus on the tab when the keyboard reaches Properties', async () => {
    drawn();
    await settle();
    // A stage was picked, so its keys were opened once and the focus moved.
    await act(async () => {
      fireEvent.keyDown(nodeOf('review'), { key: 'Enter' });
    });
    await openYaml();

    // The arrow keys walk the tabs, and the focus stays on the one reached.
    await act(async () => {
      tab('YAML').focus();
      fireEvent.keyDown(tab('YAML'), { key: 'ArrowRight', keyCode: 39 });
    });

    expect(panelOf('Properties').hidden).toBe(false);
    expect(document.activeElement).toBe(tab('Properties'));
  });

  it('opens the keys of the stage chosen with the pointer', async () => {
    drawn();
    await settle();

    await act(async () => {
      fireEvent.click(screen.getByTestId('node-stage-review'));
    });

    expect(panelOf('Properties').hidden).toBe(false);
    // The stage that was clicked is the one the editor picked.
    expect(nameInput().value).toBe('review');
  });
});

describe('DesignView, many problems in the text', () => {
  const manyFindings = (count: number): CheckAnswer => ({
    errors: count,
    warnings: 0,
    infos: 0,
    view: null,
    diagnostics: Array.from({ length: count }, (_, index) => ({
      code: 'UNKNOWN_KEY',
      severity: 'error' as const,
      path: `stages[${index}]`,
      line: index + 1,
      column: 1,
      end_line: index + 1,
      end_column: 2,
      message: `Problem ${index + 1}.`,
    })),
  });

  const findingItems = () =>
    within(screen.getByTestId('yaml-problems')).getAllByRole('listitem');

  // One list of findings, asked for page by page to its end: a page at a
  // time, how many are left, and the limit the view stops at. Which findings
  // a page holds, and that the page count stops at the limit whatever the
  // server sends, are rules of `findingsPage` and `nextShown`, which
  // findings.test.ts puts 5,000 findings through without a view at all.
  it('shows a page of problems at a time, says how many are left, and stops at its own limit', async () => {
    const { scheduler } = drawn({ answers: [manyFindings(500)] });
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await checkNow(scheduler);

    expect(findingItems()).toHaveLength(FINDINGS_PER_PAGE);
    expect(screen.getByTestId('yaml-problems-left').textContent).toContain(
      '480 more problems',
    );

    await act(async () => {
      fireEvent.click(button(`Show ${FINDINGS_PER_PAGE} more`));
    });

    expect(findingItems()).toHaveLength(FINDINGS_PER_PAGE * 2);

    for (let page = 2; page * FINDINGS_PER_PAGE < FINDINGS_SHOWN_MOST; page++) {
      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', { name: /^Show [\d,]+ more$/ }),
        );
      });
    }

    expect(findingItems()).toHaveLength(FINDINGS_SHOWN_MOST);
    expect(screen.getByTestId('yaml-problems-left').textContent).toContain(
      'Fix these and check again',
    );
  });

  it('summarizes stage problems and moves focus to the full list', async () => {
    const diagnostics = Array.from({ length: 100 }, (_, index) => ({
      message: `Reference ${index + 1} names no output.`,
      path: 'stages[0].prompt',
      line: 14,
      severity: 'error' as const,
    }));
    drawn({
      document: { ...HELLO_DOCUMENT, diagnostics },
      openedHeld: true,
    });
    await settle();

    const action = screen.getByRole('button', {
      name: 'Show 100 findings for stage draft',
    });
    expect(action.textContent).toBe('Reference 1 names no output. 99 more.');
    await act(async () => {
      fireEvent.click(action);
    });
    expect(document.activeElement).toBe(
      screen.getByLabelText('Recipe findings'),
    );
    expect(findingItems()).toHaveLength(FINDINGS_PER_PAGE);
  });

  it('shows every problem of a short list with nothing left', async () => {
    const { scheduler } = drawn({ answers: [manyFindings(3)] });
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await checkNow(scheduler);

    expect(findingItems()).toHaveLength(3);
    expect(screen.queryByTestId('yaml-problems-left')).toBeNull();
  });
});

describe('DesignView, a stage renamed to the name of another one', () => {
  // The keys and the lines both come from where the stage was loaded from,
  // so one rename answers for both.
  it('keeps the keys and the lines of the stage that is picked, not the one of that name', async () => {
    const { scheduler } = drawn({ document: WITH_PROMPT });
    await settle();
    await openProperties();

    await typeInto(nameInput(), 'review');

    expect(promptInput().value).toBe('Write the greeting to README.md.');

    await checkNow(scheduler);
    await openYaml();

    // The contract's range covers every line of the item, the prompt included.
    expect(panelOf('YAML').textContent).toContain('Lines 7 to 9 are stage');
  });
});

describe('DesignView, the intent', () => {
  const intentCard = () => screen.getByTestId('node-intent');
  const outcomeInput = () =>
    within(panelOf('Properties')).getByRole('textbox', {
      name: 'outcome',
    }) as HTMLInputElement;
  const pickIntent = async () => {
    await act(async () => {
      fireEvent.click(intentCard());
    });
  };

  it('says a blank recipe has no outcome yet on its card', async () => {
    drawn({
      document: {
        ...HELLO_DOCUMENT,
        text: HELLO_TEXT.replace(
          'outcome: Add a greeting to the README',
          `outcome: ${BLANK_OUTCOME}`,
        ),
        view: { ...HELLO_VIEW, intent: { outcome: BLANK_OUTCOME } },
      },
    });
    await settle();

    expect(intentCard().textContent).toContain(NO_OUTCOME);
    expect(intentCard().textContent).not.toContain(BLANK_OUTCOME);
    const outcome = intentCard().querySelector('.wf-node-intent-outcome');
    expect(outcome?.getAttribute('data-blank')).toBe('true');
    expect(outcome?.getAttribute('title')).toBe(NO_OUTCOME);
  });

  it('keeps a blank recipe calm, and refuses to save its ask as the outcome', async () => {
    drawn({
      document: {
        ...HELLO_DOCUMENT,
        text: HELLO_TEXT.replace(
          'outcome: Add a greeting to the README',
          `outcome: ${BLANK_OUTCOME}`,
        ),
        view: { ...HELLO_VIEW, intent: { outcome: BLANK_OUTCOME } },
      },
    });
    await settle();
    // Opening it is no step, so there is nothing to undo yet.
    expect(isOff(button('Undo'))).toBe(true);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Add agent-/ }));
    });
    await settle();
    await pickIntent();

    expect(screen.queryByTestId('save-refused')).toBeNull();
    expect(outcomeInput().getAttribute('aria-invalid')).not.toBe('true');
    const save = button('Save');
    expect(isOff(save)).toBe(true);
    await act(async () => save.focus());
    expect(
      wrapper()
        .findAllButtons()
        .find((one) => one.getElement() === save)
        ?.findDisabledReason()
        ?.getElement().textContent,
    ).toBe(BLANK_OUTCOME);
  });

  it('opens the keys of the intent when its card is picked', async () => {
    drawn();
    await settle();
    await pickIntent();

    expect(tab('Properties').getAttribute('aria-selected')).toBe('true');
    expect(outcomeInput().value).toBe('Add a greeting to the README');
    expect(
      within(panelOf('Properties')).queryByRole('form', {
        name: 'Keys of draft',
      }),
    ).toBeNull();
  });

  it('draws and saves an outcome typed into the intent keys', async () => {
    const { edits } = drawn();
    await settle();
    await pickIntent();
    await typeInto(outcomeInput(), 'Say hello in the README');
    await settle();

    expect(intentCard().textContent).toContain('Say hello in the README');
    await act(async () => {
      fireEvent.click(button('Save'));
    });
    await settle();
    expect(edits.save.mock.calls.at(-1)?.[0]).toContain(
      '  outcome: Say hello in the README\n',
    );
  });

  it('opens the checks and the parameters from the intent keys', async () => {
    drawn();
    await settle();
    await pickIntent();
    await act(async () => {
      fireEvent.click(button('Checks (1)'));
    });
    expect(button('Add check')).toBeTruthy();

    await pickIntent();
    await act(async () => {
      fireEvent.click(button('Params (1)'));
    });
    expect(button('Add parameter')).toBeTruthy();
  });

  it('draws an outcome typed over the YAML once the check finds it valid, before a save', async () => {
    const { scheduler } = drawn();
    await settle();
    await typeInto(
      screen.getByTestId('yaml-text'),
      HELLO_TEXT.replace(
        '  outcome: Add a greeting to the README',
        '  outcome: Say hello in the README',
      ),
    );
    expect(intentCard().textContent).toContain('Add a greeting to the README');

    await checkNow(scheduler);
    expect(intentCard().textContent).toContain('Say hello in the README');
    expect(screen.getByTestId('save-status').textContent).toContain(
      'Unsaved changes',
    );
  });

  it('shows a block outcome read-only, with the reason', async () => {
    const block: WorkflowDocument = {
      ...HELLO_DOCUMENT,
      text: HELLO_TEXT.replace(
        '  outcome: Add a greeting to the README',
        '  outcome: >-\n    Add a greeting to the README',
      ),
    };
    drawn({ document: block });
    await settle();
    await pickIntent();

    expect(outcomeInput().readOnly).toBe(true);
    expect(panelOf('Properties').textContent).toContain(
      'The outcome uses a layout the editor cannot keep byte for byte.',
    );
  });

  it('says a rename leaves the prompt files alone when a stage with outputs is picked', async () => {
    const withOutput: WorkflowDocument = {
      ...HELLO_DOCUMENT,
      text: HELLO_TEXT.replace(
        '    prompt: Write the greeting to README.md.\n',
        '    prompt: Write the greeting to README.md.\n    outputs:\n      note: NOTE.md\n',
      ),
      view: {
        ...HELLO_DOCUMENT.view!,
        stages: [
          { ...HELLO_DOCUMENT.view!.stages[0]!, outputs: { note: 'NOTE.md' } },
          { ...HELLO_DOCUMENT.view!.stages[1]!, prompt_file: 'review.md' },
        ],
      },
    };
    drawn({ document: withOutput });
    await settle();
    await openProperties();

    expect(
      wrapper()
        .findAllFormFields()
        .find((one) => one.findLabel()?.getElement().textContent === 'name')!
        .findConstraint()
        ?.getElement().textContent,
    ).toContain(
      'A rename does not change the prompt files of review (review.md); edit them by hand.',
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId('node-stage-review'));
    });
    expect(
      wrapper()
        .findAllFormFields()
        .find((one) => one.findLabel()?.getElement().textContent === 'name')!
        .findConstraint()
        ?.getElement().textContent,
    ).not.toContain('A rename does not change');
  });
});

describe('DesignView, typing over the whole text', () => {
  const TYPED = `${HELLO_TEXT}# typed over\n`;

  const yamlBox = () => screen.getByTestId('yaml-text') as HTMLTextAreaElement;

  const press = async (label: string) => {
    await act(async () => {
      fireEvent.click(button(label));
    });
  };

  /** Types `text` into the YAML box and lets the view settle. */
  const typeText = async (text: string) => {
    await settle();
    await typeInto(yamlBox(), text);
    await settle();
  };

  it('shows what was typed and says the keys of a stage are frozen', async () => {
    drawn();

    await typeText(TYPED);

    expect(yamlBox().value).toBe(TYPED);
    expect(screen.getByTestId('stage-keys-frozen').textContent).toBe(
      'You edited the YAML. Save to see it on the canvas.',
    );
    expect(screen.getByTestId('save-status').textContent).toContain(
      'Unsaved changes',
    );
  });

  it('says it in the banner alone, not again over the components', async () => {
    drawn();

    await typeText(TYPED);

    expect(screen.getByTestId('components-tray').dataset.dead).toBe('true');
    expect(screen.queryByTestId('tray-hint')).toBeNull();
  });

  it('keeps the keys of a stage read-only while it is pending', async () => {
    drawn();

    await typeText(TYPED);
    await openProperties();

    expect(nameInput().readOnly).toBe(true);
    const add = screen.getByRole('button', {
      name: /^Add agent-/,
    }) as HTMLButtonElement;
    expect(isOff(add)).toBe(true);
  });

  it('saves that text as it stands, on the hash of the file', async () => {
    const { edits } = drawn();

    await typeText(TYPED);
    await press('Save');
    await settle();

    expect(edits.save).toHaveBeenCalledWith(TYPED, HELLO_DOCUMENT.hash);
    expect(screen.getByTestId('save-status').textContent).toContain('Saved');
    expect(screen.queryByTestId('stage-keys-frozen')).toBeNull();
  });

  it('offers to load the file again when it changed under a raw edit', async () => {
    const { edits } = drawn();
    edits.save.mockRejectedValue(
      new SaveConflict('The file changed.', 'c'.repeat(64)),
    );

    await typeText(TYPED);
    await press('Save');
    await settle();

    expect(screen.getByTestId('conflict')).toBeTruthy();
    expect(button('Load the file again')).toBeTruthy();
    expect(yamlBox().value).toBe(TYPED);
  });

  it('takes a key of a stage again once the raw text is saved', async () => {
    const { edits } = drawn();

    await typeText(TYPED);
    await press('Save');
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await press('Save');
    await settle();

    expect(edits.save).toHaveBeenLastCalledWith(
      expect.stringContaining('name: drafting'),
      SAVED_HASH,
    );
  });

  it('steps back to the text before the raw edit with Undo, and forward with Redo', async () => {
    drawn();

    await typeText(TYPED);
    await press('Undo');
    await settle();

    expect(yamlBox().value).toBe(HELLO_TEXT);
    expect(screen.queryByTestId('earlier-text-note')).toBeNull();
    expect(screen.queryByTestId('stage-keys-frozen')).toBeNull();

    await press('Redo');
    await settle();

    expect(yamlBox().value).toBe(TYPED);
  });

  it('saves the text shown after Undo and Redo over a raw edit', async () => {
    const { edits } = drawn();
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await settle();
    const beforeRaw = yamlBox().value;
    const typed = `${beforeRaw}# typed over\n`;

    await typeText(typed);
    await press('Undo');
    await settle();

    expect(yamlBox().value).toBe(beforeRaw);
    await press('Save');
    await settle();
    expect(edits.save).toHaveBeenLastCalledWith(
      yamlBox().value,
      HELLO_DOCUMENT.hash,
    );

    await press('Redo');
    await settle();
    const redone = yamlBox().value;
    expect(redone).toBe(typed);
    await press('Save');
    await settle();

    expect(edits.save).toHaveBeenLastCalledWith(redone, SAVED_HASH);
  });

  it('steps back from a raw edit over an earlier text to the file itself', async () => {
    const { edits } = drawn();
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await settle();
    await typeInto(nameInput(), 'drafted');
    await settle();
    await press('Undo');
    await settle();
    const earlier = yamlBox().value;

    await typeText(`${earlier}# typed over\n`);
    await settle();
    for (let step = 0; step < 2; step += 1) {
      await press('Undo');
      await settle();
    }

    // The whole recipe is the file again: the stage keys are no longer stale
    // and there is nothing a save could write.
    expect(yamlBox().value).toBe(HELLO_TEXT);
    expect(screen.queryByTestId('stage-keys-frozen')).toBeNull();
    expect(screen.getByTestId('save-status').textContent).toContain(
      'No changes',
    );
    expect(isOff(button('Save'))).toBe(true);
    expect(edits.save).not.toHaveBeenCalled();
  });

  it('saves the text shown after Redo back over the same chain', async () => {
    const { edits } = drawn();
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await settle();
    await typeInto(nameInput(), 'drafted');
    await settle();
    await press('Undo');
    await settle();
    const earlier = yamlBox().value;
    const typed = `${earlier}# typed over\n`;
    await typeText(typed);
    await settle();
    await press('Undo');
    await settle();
    await press('Undo');
    await settle();

    await press('Redo');
    await settle();
    expect(yamlBox().value).toBe(earlier);
    expect(screen.queryByTestId('earlier-text-note')).toBeNull();

    await press('Redo');
    await settle();
    expect(yamlBox().value).toBe(typed);
    await press('Save');
    await settle();
    expect(edits.save).toHaveBeenLastCalledWith(typed, HELLO_DOCUMENT.hash);
  });

  it('steps back over a key of a stage and then over a raw edit', async () => {
    drawn();

    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await settle();
    const afterForm = yamlBox().value;
    expect(afterForm).toContain('name: drafting');

    await typeText(`${afterForm}# typed over\n`);
    await press('Undo');
    await settle();

    expect(yamlBox().value).toBe(afterForm);

    await press('Undo');
    await settle();

    expect(yamlBox().value).toBe(HELLO_TEXT);
  });

  it('adopts the text that Undo shows when it is typed into again', async () => {
    drawn();

    await typeText(TYPED);
    await press('Undo');
    await settle();
    await typeText(`${HELLO_TEXT}# another\n`);

    expect(yamlBox().value).toBe(`${HELLO_TEXT}# another\n`);
    expect(screen.queryByTestId('earlier-text-note')).toBeNull();
  });
});

describe('DesignView, the prompt of a stage', () => {
  const press = async (label: string) => {
    await act(async () => {
      fireEvent.click(button(label));
    });
  };

  it('types a prompt, which the text shows at once', async () => {
    drawn({ document: WITH_PROMPT });
    await settle();
    await openProperties();

    await typeInto(promptInput(), 'Write it twice.');

    expect(promptInput().value).toBe('Write it twice.');
    expect(
      (screen.getByTestId('yaml-text') as HTMLTextAreaElement).value,
    ).toContain('Write it twice.');
    expect(screen.getByTestId('save-status').textContent).toContain(
      'Unsaved changes',
    );
  });

  it('saves the typed prompt through the writer of the file', async () => {
    const { edits } = drawn({ document: WITH_PROMPT });
    await settle();
    await openProperties();

    await typeInto(promptInput(), 'Write it twice.');
    await press('Save');
    await settle();

    expect(edits.save).toHaveBeenCalledWith(
      expect.stringContaining('prompt: Write it twice.'),
      WITH_PROMPT.hash,
    );
    expect(screen.getByTestId('save-status').textContent).toContain('Saved');
  });

  it('keeps the other keys of the stage as they were', async () => {
    const { edits } = drawn({ document: WITH_PROMPT });
    await settle();
    await openProperties();

    await typeInto(promptInput(), 'Write it twice.');
    await press('Save');
    await settle();

    const [written] = edits.save.mock.calls[0] ?? [];
    expect(written).toContain('name: draft');
    expect(written).toContain('agent: k-developer');
    expect(written).toContain('name: review');
  });

  it('shows the stage outcome read-only and keeps it on save', async () => {
    const { edits } = drawn({
      document: WITH_OUTCOME,
      stageFields: {
        agent: [
          ...RULES,
          {
            key: 'outcome',
            type: 'text',
            required: false,
            min_length: 1,
            max_length: 300,
          },
        ],
      },
    });
    await settle();
    await openProperties();

    expect(
      within(panelOf('Properties')).queryByRole('textbox', { name: 'outcome' }),
    ).toBeNull();
    expect(plainValue('outcome')).toBe('A greeting in README.md');

    await typeInto(nameInput(), 'writer');
    await press('Save');
    await settle();

    expect(edits.save).toHaveBeenCalledWith(
      expect.stringContaining('outcome: A greeting in README.md'),
      WITH_OUTCOME.hash,
    );
  });

  it('keeps a prompt read-only when the stage reads a file', async () => {
    drawn({ document: WITH_PROMPT_FILE });
    await settle();
    await openProperties();

    expect(
      within(panelOf('Properties')).queryByRole('textbox', { name: /^prompt/ }),
    ).toBeNull();
    expect(plainValue('prompt')).toBe('-');
    expect(plainValue('prompt_file')).toBe('review.md');
  });

  it('says why a prompt it cannot edit has no box', async () => {
    drawn({
      document: withText(
        TEXT_WITH_PROMPT.replace('prompt: Write', 'prompt: !!str Write'),
      ),
    });
    await settle();
    await openProperties();

    expect(
      within(panelOf('Properties')).queryByRole('textbox', { name: 'prompt' }),
    ).toBeNull();
    expect(plainValue('prompt')).toContain('has an anchor or a tag');
  });

  it('steps back over a typed prompt with Undo', async () => {
    drawn({ document: WITH_PROMPT });
    await settle();
    await openProperties();
    const before = (screen.getByTestId('yaml-text') as HTMLTextAreaElement)
      .value;

    await typeInto(promptInput(), 'Write it twice.');
    await press('Undo');
    await settle();

    expect((screen.getByTestId('yaml-text') as HTMLTextAreaElement).value).toBe(
      before,
    );
  });
});

describe('DesignView, saving while the text is typed over', () => {
  const TYPED = `${HELLO_TEXT}# typed over\n`;

  const yamlBox = () => screen.getByTestId('yaml-text') as HTMLTextAreaElement;

  const press = async (label: string) => {
    await act(async () => {
      fireEvent.click(button(label));
    });
  };

  const addButton = () =>
    wrapper()
      .findAllButtons()
      .find((one) => /^Add agent-/.test(one.getElement().textContent ?? ''))!;

  it('says why Add is off while the text is typed over', async () => {
    drawn();
    await settle();

    await typeInto(yamlBox(), TYPED);
    await settle();

    await act(async () => {
      addButton().focus();
    });
    expect(
      addButton().findDisabledReason()?.getElement().textContent,
    ).toContain(RAW_EDIT_REASON);
  });

  it('says the stage limit when that is why Add is off', async () => {
    const { editorOf } = drawn();
    await settle();
    await act(async () => {
      for (let n = 0; n < MAX_STAGES; n += 1) editorOf().add();
    });
    await settle();

    await act(async () => {
      addButton().focus();
    });
    expect(
      addButton().findDisabledReason()?.getElement().textContent,
    ).toContain('at most');
    // No banner says it, so the tray does.
    expect(screen.queryByTestId('stage-keys-frozen')).toBeNull();
    expect(screen.getByTestId('tray-hint').textContent).toContain('at most');
  });

  // One save held open, walked through: the box refuses typing while it runs,
  // and shows what the file holds once the answer has come.
  const heldSave = (edits: FakeEdits) => {
    let finish: (text: string) => void = () => {};
    edits.save.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = (written: string) =>
            resolve({
              hash: SAVED_HASH,
              view: viewOfText(written),
              diagnostics: [],
            });
        }),
    );
    return () => finish;
  };

  it('refuses typing while a form save is in flight, and says why', async () => {
    const { edits } = drawn();
    const held = heldSave(edits);
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await settle();
    const sent = yamlBox().value;
    await press('Save');

    expect(yamlBox().readOnly).toBe(true);
    expect(panelOf('YAML').textContent).toContain('typing is paused');
    await typeInto(yamlBox(), TYPED);

    expect(yamlBox().value).toBe(sent);

    await act(async () => {
      held()(sent);
    });
    await settle();

    expect(yamlBox().readOnly).toBe(false);
    expect(yamlBox().value).toBe(sent);
    expect(screen.getByTestId('save-status').textContent).toContain('Saved');
  });

  it('refuses typing while a raw save is in flight, and says why', async () => {
    const { edits } = drawn();
    const held = heldSave(edits);
    await settle();
    await typeInto(yamlBox(), TYPED);
    await settle();
    await press('Save');

    expect(yamlBox().readOnly).toBe(true);
    expect(isOff(button('Undo'))).toBe(true);
    expect(screen.getByTestId('stage-keys-frozen')).toBeTruthy();
    expect(screen.queryByTestId('tray-hint')).toBeNull();
    await typeInto(yamlBox(), `${TYPED}# newer\n`);
    await typeInto(yamlBox(), HELLO_TEXT);

    expect(yamlBox().value).toBe(TYPED);

    await act(async () => {
      held()(TYPED);
    });
    await settle();

    expect(edits.save).toHaveBeenCalledWith(TYPED, HELLO_DOCUMENT.hash);
    expect(yamlBox().value).toBe(TYPED);
    expect(screen.getByTestId('save-status').textContent).toContain('Saved');
  });

  it('keeps Undo off while a raw save runs on a text that Undo adopted', async () => {
    const { edits } = drawn();
    const held = heldSave(edits);
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await settle();
    await typeInto(nameInput(), 'drafted');
    await settle();
    await press('Undo');
    await settle();
    const earlier = yamlBox().value;
    await typeInto(yamlBox(), `${earlier}# typed over\n`);
    await settle();
    await press('Undo');
    await settle();
    expect(yamlBox().value).toBe(earlier);

    await press('Save');

    expect(isOff(button('Undo'))).toBe(true);
    await act(async () => {
      fireEvent.keyDown(yamlBox(), { key: 'z', ctrlKey: true });
    });
    await settle();
    expect(yamlBox().value).toBe(earlier);
    expect(edits.save).toHaveBeenLastCalledWith(earlier, HELLO_DOCUMENT.hash);

    await act(async () => {
      held()(earlier);
    });
    await settle();
    expect(yamlBox().value).toBe(earlier);
  });

  it('keeps the blocked box reachable, so its text can be read and copied', async () => {
    const { edits } = drawn();
    heldSave(edits);
    await settle();
    await typeInto(yamlBox(), TYPED);
    await settle();
    await press('Save');

    const box = yamlBox();
    expect(box.readOnly).toBe(true);
    expect(box.hasAttribute('disabled')).toBe(false);
    await act(async () => {
      box.focus();
    });
    expect(document.activeElement).toBe(box);
    box.setSelectionRange(0, box.value.length);
    expect(box.value.slice(box.selectionStart, box.selectionEnd)).toBe(TYPED);
  });

  it('keeps the raw text to save again when the save fails', async () => {
    const { edits } = drawn();
    edits.save.mockRejectedValue(new Error('The server said no.'));
    await settle();
    await typeInto(yamlBox(), TYPED);
    await settle();
    await press('Save');
    await settle();

    expect(yamlBox().readOnly).toBe(false);
    expect(yamlBox().value).toBe(TYPED);
    expect(screen.getByTestId('save-status').textContent).toContain(
      'Unsaved changes',
    );
  });

  it('keeps the raw text to copy when the file changed under the save', async () => {
    const { edits } = drawn();
    edits.save.mockRejectedValue(
      new SaveConflict('The file changed.', 'c'.repeat(64)),
    );
    await settle();
    await typeInto(yamlBox(), TYPED);
    await settle();
    await press('Save');
    await settle();

    expect(screen.getByTestId('conflict')).toBeTruthy();
    expect(yamlBox().readOnly).toBe(false);
    expect(yamlBox().value).toBe(TYPED);
  });

  it('writes the loaded text typed over a renamed stage, leaving the file as it was', async () => {
    const { edits } = drawn();
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await settle();
    expect(yamlBox().value).toContain('name: drafting');

    await typeInto(yamlBox(), HELLO_TEXT);
    await settle();
    await press('Save');
    await settle();

    expect(edits.save).toHaveBeenCalledWith(HELLO_TEXT, HELLO_DOCUMENT.hash);
    await openProperties();
    expect(nameInput().value).toBe('draft');
  });
});

describe('DesignView, a raw edit taken back', () => {
  const TYPED = `${HELLO_TEXT}# typed over\n`;

  const yamlBox = () => screen.getByTestId('yaml-text') as HTMLTextAreaElement;

  const press = async (label: string) => {
    await act(async () => {
      fireEvent.click(button(label));
    });
  };

  it('opens the keys of a stage again, and saves the next form edit', async () => {
    const { edits } = drawn();
    await settle();

    await typeInto(yamlBox(), TYPED);
    await settle();
    expect(screen.getByTestId('stage-keys-frozen')).toBeTruthy();

    await typeInto(yamlBox(), HELLO_TEXT);
    await settle();
    expect(screen.queryByTestId('stage-keys-frozen')).toBeNull();

    await openProperties();
    expect(nameInput().readOnly).toBe(false);
    await typeInto(nameInput(), 'drafting');
    await press('Save');
    await settle();

    expect(edits.save).toHaveBeenCalledWith(
      expect.stringContaining('name: drafting'),
      HELLO_DOCUMENT.hash,
    );
    const [written] = edits.save.mock.calls[0] ?? [];
    expect(written).not.toBe(TYPED);
  });

  it('keeps the keys of a stage shut while a raw save runs, even typed back', async () => {
    const { edits } = drawn();
    let finish = (): void => {};
    edits.save.mockImplementation(
      (text: string) =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              hash: SAVED_HASH,
              view: viewOfText(text),
              diagnostics: [],
            });
        }),
    );
    await settle();
    await typeInto(yamlBox(), TYPED);
    await settle();
    await press('Save');

    await typeInto(yamlBox(), HELLO_TEXT);
    await settle();
    expect(screen.getByTestId('stage-keys-frozen').textContent).toContain(
      'is being saved',
    );
    await openProperties();
    expect(nameInput().readOnly).toBe(true);

    await act(async () => {
      finish();
    });
    await settle();

    expect(edits.save).toHaveBeenCalledWith(TYPED, HELLO_DOCUMENT.hash);
    expect(screen.queryByTestId('stage-keys-frozen')).toBeNull();
    expect(nameInput().readOnly).toBe(false);
  });

  it('comes back to the text of a form edit without a save in between', async () => {
    drawn();
    await settle();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await settle();
    const formText = yamlBox().value;

    await typeInto(yamlBox(), TYPED);
    await settle();
    expect(screen.getByTestId('stage-keys-frozen')).toBeTruthy();

    await typeInto(yamlBox(), formText);
    await settle();

    expect(screen.queryByTestId('stage-keys-frozen')).toBeNull();
    await openProperties();
    expect(nameInput().value).toBe('drafting');
    expect(nameInput().readOnly).toBe(false);
  });
});

// Everything of the sample above its stages, so a replacement text keeps the
// same header and differs only in the stages.
const HEAD_TEXT = HELLO_TEXT.slice(0, HELLO_TEXT.indexOf('stages:\n'));

describe('DesignView, the lines named while the text is typed over', () => {
  const yamlBox = () => screen.getByTestId('yaml-text') as HTMLTextAreaElement;

  const noteOf = () => panelOf('YAML').textContent ?? '';

  // Each of these keeps the stage count, so marking by place would pair the
  // picked stage with another one's lines.
  const SWAPPED = `${HEAD_TEXT}stages:
  - name: review
    agent: k-quality-assurance
  - name: draft
    agent: k-developer
`;
  const RENAMED = `${HEAD_TEXT}stages:
  - name: drafting
    agent: k-developer
  - name: review
    agent: k-quality-assurance
`;
  const REPLACED = `${HEAD_TEXT}stages:
  - name: package
    agent: k-developer
  - name: ship
    agent: k-quality-assurance
`;

  it('names the lines of the picked stage while nothing is typed over', async () => {
    const { scheduler } = drawn();
    await openProperties();
    await typeInto(nameInput(), 'drafting');
    await checkNow(scheduler);

    expect(noteOf()).toContain('are stage drafting');
  });

  it.each([
    ['the stages are swapped', SWAPPED],
    ['the picked stage is renamed', RENAMED],
    ['every stage is replaced', REPLACED],
  ])('names no lines once %s in the text', async (_, text) => {
    const { scheduler } = drawn();
    await settle();

    await typeInto(yamlBox(), text);
    await checkNow(scheduler);

    expect(noteOf()).not.toContain('are stage');
    expect(noteOf()).not.toContain('is stage');
  });

  it('names them again once the text is typed back', async () => {
    const { scheduler } = drawn();
    await settle();
    await typeInto(yamlBox(), SWAPPED);
    await checkNow(scheduler);
    expect(noteOf()).not.toContain('are stage');

    await typeInto(yamlBox(), HELLO_TEXT);
    await checkNow(scheduler);

    expect(noteOf()).toContain('stage draft');
  });
});

describe('DesignView, deleting a stage from the drawing', () => {
  // The card React Flow draws a stage on, which is what takes the keys.
  const card = (name: string) =>
    screen.getByTestId(`node-stage-${name}`).parentElement!;

  const liveText = () => screen.getByTestId('designer-live').textContent;

  async function pressOn(element: HTMLElement, key: string) {
    await act(async () => {
      fireEvent.keyDown(element, { key });
    });
  }

  it('deletes the stage of the card the key was pressed on', async () => {
    drawn();
    await settle();

    await pressOn(card('draft'), 'Delete');

    expect(screen.queryByTestId('node-stage-draft')).toBeNull();
    expect(screen.getByTestId('node-stage-review')).toBeTruthy();
    expect(liveText()).toContain('Deleted stage draft. Undo brings it back.');
  });

  it('takes Backspace for the same ask', async () => {
    drawn();
    await settle();

    await pressOn(card('review'), 'Backspace');

    expect(screen.queryByTestId('node-stage-review')).toBeNull();
  });

  it('brings the stage back with Undo', async () => {
    drawn();
    await settle();
    await pressOn(card('draft'), 'Delete');

    await act(async () => {
      fireEvent.click(button('Undo'));
    });

    expect(screen.getByTestId('node-stage-draft')).toBeTruthy();
    expect(screen.getByTestId('node-stage-review')).toBeTruthy();
  });

  it('refuses the last stage and says why, leaving it where it is', async () => {
    drawn();
    await settle();
    await pressOn(card('draft'), 'Delete');

    await pressOn(card('review'), 'Delete');

    expect(screen.getByTestId('node-stage-review')).toBeTruthy();
    expect(screen.getByTestId('delete-refused').textContent).toContain(
      'A recipe needs at least one stage.',
    );
    expect(liveText()).toContain('A recipe needs at least one stage.');
  });

  it('deletes nothing for a key pressed in a box a person types in', async () => {
    drawn();
    await settle();
    await openProperties();

    await pressOn(nameInput(), 'Delete');

    expect(screen.getByTestId('node-stage-draft')).toBeTruthy();
  });

  it('writes the recipe without the stage when Save follows the key', async () => {
    const { edits } = drawn();
    await settle();

    await pressOn(card('draft'), 'Delete');
    await act(async () => {
      fireEvent.click(button('Save'));
    });

    const written = edits.save.mock.calls[0]?.[0] ?? '';
    expect(written).toContain('name: review');
    expect(written).not.toContain('name: draft');
  });
});

describe('DesignView, choosing a stage card', () => {
  const card = (name: string) =>
    screen.getByTestId(`node-stage-${name}`).parentElement!;

  const selectedTab = () =>
    screen
      .getAllByRole('tab')
      .find((one) => one.getAttribute('aria-selected') === 'true')?.textContent;

  it('shows the Properties tab, so Delete stage and the moves are in view', async () => {
    drawn();
    await settle();
    expect(selectedTab()).toBe('YAML');

    await act(async () => {
      fireEvent.click(card('draft'));
    });

    expect(selectedTab()).toBe('Properties');
    expect(button('Delete stage')).toBeTruthy();
    expect(button('Move down')).toBeTruthy();
  });

  it('shows the keys of the card that was clicked', async () => {
    drawn();
    await settle();

    await act(async () => {
      fireEvent.click(card('review'));
    });

    expect(selectedTab()).toBe('Properties');
    expect(nameInput().value).toBe('review');
  });

  it('leaves the tabs alone while the YAML pane is being typed in', async () => {
    drawn();
    await settle();
    const box = screen.getByTestId('yaml-text') as HTMLTextAreaElement;
    await act(async () => box.focus());

    // Adding a stage asks for its keys; the ask waits while the caret is in
    // the box, so the text the person is typing stays in front of them.
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', {
          name: /^Add agent-/,
        }) as HTMLButtonElement,
      );
    });

    expect(selectedTab()).toBe('YAML');
    expect(document.activeElement).toBe(box);
  });
});

// A file with a review and an input gate, as the server's check reads it.
const GATES_TEXT = `format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Add a greeting to the README
stages:
  - name: draft
    agent: k-developer
  # The person reads the draft.
  - name: approve
    human_review: Look at the draft.
    outcome: The draft is read.
    outputs:
      note: NOTE.md
    on_fail: draft
  - name: scope
    human_input: Which part should it touch?
    outputs:
      area: AREA.md
      limit: LIMIT.md
`;

const GATE_RULES: readonly StageFieldRule[] = [
  { key: 'name', type: 'name', required: true, max_length: 64 },
  {
    key: 'human_review',
    type: 'text',
    required: true,
    min_length: 1,
    max_length: 2048,
  },
  { key: 'outcome', type: 'text', required: false, min_length: 1 },
];

const GATE_FIELDS: StageFieldsByKind = {
  agent: RULES,
  human_review: GATE_RULES,
  human_input: GATE_RULES.map((rule) =>
    rule.key === 'human_review' ? { ...rule, key: 'human_input' } : rule,
  ),
};

const GATES: WorkflowDocument = {
  ...HELLO_DOCUMENT,
  text: GATES_TEXT,
  view: {
    ...HELLO_DOCUMENT.view!,
    stages: [
      savedStage('draft', 'k-developer'),
      {
        name: 'approve',
        kind: 'human_review',
        agent: '',
        human_review: 'Look at the draft.',
        outcome: 'The draft is read.',
        outputs: { note: 'NOTE.md' },
        on_fail: 'draft',
        range: { line: 10, end_line: 14 },
      },
      {
        name: 'scope',
        kind: 'human_input',
        agent: '',
        human_input: 'Which part should it touch?',
        outputs: { area: 'AREA.md', limit: 'LIMIT.md' },
        range: { line: 15, end_line: 19 },
      },
    ],
  },
};

describe('DesignView, gates in the file', () => {
  const card = (name: string) =>
    screen.getByTestId(`node-stage-${name}`).parentElement!;
  const pick = async (name: string) => {
    await act(async () => {
      fireEvent.click(card(name));
    });
  };
  const instruction = (key: string) =>
    within(panelOf('Properties')).getByRole('textbox', {
      name: key,
    }) as HTMLTextAreaElement;

  it('draws a gate with a person mark and says in words that it waits for a person', async () => {
    drawn({ document: GATES, stageFields: GATE_FIELDS });
    await settle();

    const review = screen.getByTestId('node-stage-approve');
    expect(review.textContent).toContain('Human review');
    expect(review.textContent).toContain('waits for a person');
    expect(review.querySelector('.wf-person-badge')).not.toBeNull();
    expect(screen.getByTestId('node-stage-scope').textContent).toContain(
      'Human input',
    );
    expect(
      screen.getByTestId('node-stage-draft').querySelector('.wf-person-badge'),
    ).toBeNull();
  });

  it('shows the instruction of a review in a box that writes it in place and keeps every other byte', async () => {
    const { scheduler, editorOf } = drawn({
      document: GATES,
      stageFields: GATE_FIELDS,
    });
    await settle();
    await pick('approve');

    expect(instruction('human_review').value).toBe('Look at the draft.');
    await typeInto(instruction('human_review'), 'Read the draft and decide.');
    await checkNow(scheduler);

    expect(textOf(editorOf().state)).toBe(
      GATES_TEXT.replace('Look at the draft.', 'Read the draft and decide.'),
    );
  });

  it('shows the instruction of an input in a box of its own key', async () => {
    drawn({ document: GATES, stageFields: GATE_FIELDS });
    await settle();
    await pick('scope');

    expect(instruction('human_input').value).toBe(
      'Which part should it touch?',
    );
  });

  it('shows the instruction of a gate whose file has none as read-only, with why', async () => {
    const bare: WorkflowDocument = {
      ...GATES,
      text: GATES_TEXT.replace(
        'human_review: Look at the draft.',
        'human_review:',
      ),
      view: {
        ...GATES.view!,
        stages: GATES.view!.stages.map((stage) =>
          stage.name === 'approve'
            ? { ...stage, human_review: undefined }
            : stage,
        ),
      },
    };
    drawn({ document: bare, stageFields: GATE_FIELDS });
    await settle();
    await pick('approve');

    const properties = panelOf('Properties');
    expect(
      within(properties).queryByRole('textbox', { name: 'human_review' }),
    ).toBeNull();
    expect(properties.textContent).toContain(
      bareInstructionNote('human_review'),
    );
  });

  it('shows a review its note path, and takes it out when it is emptied', async () => {
    const { scheduler, editorOf } = drawn({
      document: GATES,
      stageFields: GATE_FIELDS,
    });
    await settle();
    await pick('approve');
    const note = () =>
      within(panelOf('Properties')).getByRole('textbox', {
        name: 'Note path',
      }) as HTMLInputElement;

    expect(note().value).toBe('NOTE.md');
    expect(screen.queryByRole('button', { name: 'Add output' })).toBeNull();
    await typeInto(note(), 'docs/NOTE.md');
    await checkNow(scheduler);
    expect(textOf(editorOf().state)).toBe(
      GATES_TEXT.replace('note: NOTE.md', 'note: docs/NOTE.md'),
    );
  });

  it('shows an input its questions, at most eight, with names and paths', async () => {
    drawn({ document: GATES, stageFields: GATE_FIELDS });
    await settle();
    await pick('scope');
    const panel = within(panelOf('Properties'));

    expect(panel.getByText('Questions')).toBeTruthy();
    expect(
      (
        panel.getByRole('textbox', {
          name: 'Question name 1',
        }) as HTMLInputElement
      ).value,
    ).toBe('area');
    expect(
      (
        panel.getByRole('textbox', {
          name: 'Question path 2',
        }) as HTMLInputElement
      ).value,
    ).toBe('LIMIT.md');
    expect(panel.getByRole('button', { name: 'Add question' })).toBeTruthy();
    expect(
      panel.getByRole('button', { name: 'Remove question 2' }),
    ).toBeTruthy();
    for (let count = 2; count < 8; count += 1) {
      await act(async () => {
        fireEvent.click(panel.getByRole('button', { name: 'Add question' }));
      });
    }
    expect(isOff(panel.getByRole('button', { name: 'Add question' }))).toBe(
      true,
    );
  });

  it('shows an input no loop controls, no done_when and no typed input', async () => {
    drawn({ document: GATES, stageFields: GATE_FIELDS });
    await settle();
    await pick('scope');
    const panel = within(panelOf('Properties'));

    expect(panel.queryByText('on_fail')).toBeNull();
    expect(panel.queryByText('max_iterations')).toBeNull();
    expect(panel.queryByText('on_exhausted')).toBeNull();
    expect(panel.queryByText('done_when')).toBeNull();
  });

  it('shows a review the loop controls, with halt as the only way to run out', async () => {
    drawn({ document: GATES, stageFields: GATE_FIELDS });
    await settle();
    await pick('approve');
    const panel = within(panelOf('Properties'));

    expect(panel.getByText('on_fail')).toBeTruthy();
    expect(panel.getByText('max_iterations')).toBeTruthy();
    expect(panel.getAllByText('on_exhausted').length).toBeGreaterThan(0);
    expect(panel.queryByText('done_when')).toBeNull();
    const segments = wrapper().findSegmentedControl()!.findSegments();
    const choice = segments.find(
      (segment) => segment.getElement().textContent === 'continue',
    )!;
    expect(isOff(choice.getElement())).toBe(true);
  });

  it('keeps an agent stage as it was: done_when, loop controls and outputs', async () => {
    drawn({ document: GATES, stageFields: GATE_FIELDS });
    await settle();
    await pick('draft');
    const panel = within(panelOf('Properties'));

    expect(panel.getByText('done_when')).toBeTruthy();
    expect(panel.getAllByText('on_exhausted').length).toBeGreaterThan(0);
    expect(panel.getByRole('button', { name: 'Add output' })).toBeTruthy();
  });

  it('shows the instruction as text and never as markup', async () => {
    const markup = '<img src=x onerror="alert(1)"> **bold**';
    const hostile: WorkflowDocument = {
      ...GATES,
      text: GATES_TEXT.replace('Look at the draft.', JSON.stringify(markup)),
      view: {
        ...GATES.view!,
        stages: GATES.view!.stages.map((stage) =>
          stage.name === 'approve' ? { ...stage, human_review: markup } : stage,
        ),
      },
    };
    drawn({ document: hostile, stageFields: GATE_FIELDS });
    await settle();
    await pick('approve');

    expect(instruction('human_review').value).toBe(markup);
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  it('offers no data link into a gate, which has no prompt to read it', async () => {
    drawn({ document: GATES, stageFields: GATE_FIELDS });
    await settle();
    expect(
      card('approve').querySelector(`[title="${DATA_IN_HINT}"]`),
    ).toBeNull();
    expect(
      card('draft').querySelector(`[title="${DATA_IN_HINT}"]`),
    ).not.toBeNull();
    await pick('draft');

    expect(
      within(panelOf('Properties')).queryByRole('button', {
        name: /Link output to/,
      }),
    ).toBeNull();
    const state = openDocument(GATES)!;
    const [draft, approve] = state.draft.stages;
    expect(dataLinkStructureBlocker(state, draft!.id, approve!.id, true)).toBe(
      'A gate has no prompt, so it cannot take a data link.',
    );
  });
});

describe('DesignView, the kind of a stage and new gates', () => {
  const card = (name: string) =>
    screen.getByTestId(`node-stage-${name}`).parentElement!;
  const pick = async (name: string) => {
    await act(async () => {
      fireEvent.click(card(name));
    });
  };
  const kindSelect = () => {
    const found = createWrapper(document.body)
      .findAllSelects()
      .find(
        (select) =>
          panelOf('Properties').contains(select.getElement()) &&
          /^(Agent|Human review|Human input)$/.test(
            select.findTrigger().getElement().textContent ?? '',
          ),
      );
    if (!found) throw new Error('No Kind select.');
    return found;
  };
  const openKinds = async () => {
    await act(async () => {
      kindSelect().openDropdown();
    });
    return kindSelect().findDropdown().findOptions();
  };
  const choose = async (label: string) => {
    const options = await openKinds();
    const index = options.findIndex((option) =>
      (option.getElement().textContent ?? '').startsWith(label),
    );
    await act(async () => {
      kindSelect().selectOption(index + 1);
    });
  };
  const addFromTray = async (title: string) => {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: new RegExp(title) }));
    });
  };

  it('asks first, says what goes, and clears the keys the new kind does not take', async () => {
    const { scheduler, editorOf } = drawn({
      document: GATES,
      stageFields: GATE_FIELDS,
    });
    await settle();
    await pick('scope');
    await choose('Human review');

    expect(screen.getByText('Make scope a Human review?')).toBeTruthy();
    expect(document.body.textContent).toContain('its outputs');
    expect(document.body.textContent).toContain('reads its outputs');
    // Nothing is written until the question is answered.
    expect(textOf(editorOf().state)).toBe(GATES_TEXT);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Change the kind' }));
    });
    await checkNow(scheduler);

    const text = textOf(editorOf().state);
    expect(text).toContain('human_review: Which part should it touch?');
    expect(text).not.toContain('human_input:');
    expect(text).not.toContain('AREA.md');
  });

  it('leaves the stage as it was when the question is cancelled', async () => {
    const { editorOf } = drawn({ document: GATES, stageFields: GATE_FIELDS });
    await settle();
    await pick('scope');
    await choose('Human review');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    });

    expect(textOf(editorOf().state)).toBe(GATES_TEXT);
  });

  it('offers no Human input for a stage in a loop body, and says why', async () => {
    drawn({ document: GATES, stageFields: GATE_FIELDS });
    await settle();
    await pick('draft');
    const options = await openKinds();
    const input = options.find((option) =>
      (option.getElement().textContent ?? '').startsWith('Human input'),
    )!;

    expect(input.getElement().closest('[aria-disabled="true"]')).not.toBeNull();
    expect(input.getElement().textContent).toContain('cannot be in a loop');
  });

  it('adds a Human review from the tray with the starting instruction', async () => {
    const { scheduler, editorOf } = drawn({
      document: GATES,
      stageFields: GATE_FIELDS,
    });
    await settle();
    await addFromTray('Human review');
    await checkNow(scheduler);

    const text = textOf(editorOf().state);
    expect(text).toContain('human_review: Read the work so far and decide.');
    expect(text!.startsWith(GATES_TEXT.split('stages:')[0]!)).toBe(true);
    expect(text).toContain(GATES_TEXT.split('stages:')[1]!.trimEnd());
  });

  it('adds a Human input from the tray with an answer file named for it', async () => {
    const { scheduler, editorOf } = drawn({
      document: GATES,
      stageFields: GATE_FIELDS,
    });
    await settle();
    await addFromTray('Human input');
    await checkNow(scheduler);

    const text = textOf(editorOf().state);
    expect(text).toContain('human_input: Answer the questions.');
    expect(text).toMatch(/answer: input-\d+\.md/);
  });

  it('takes a change of kind back with Undo, and forward again with Redo', async () => {
    const { scheduler, editorOf } = drawn({
      document: GATES,
      stageFields: GATE_FIELDS,
    });
    await settle();
    await pick('scope');
    await choose('Human review');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Change the kind' }));
    });
    await checkNow(scheduler);
    const changed = textOf(editorOf().state);
    expect(changed).toContain('human_review: Which part');

    await act(async () => {
      fireEvent.click(button('Undo'));
    });
    expect(textOf(editorOf().state)).toBe(GATES_TEXT);
    await act(async () => {
      fireEvent.click(button('Redo'));
    });
    expect(textOf(editorOf().state)).toBe(changed);
  });

  it('shows the agent choice empty, with no blank agent on offer, after a gate becomes an agent stage', async () => {
    drawn({
      document: GATES,
      stageFields: GATE_FIELDS,
      agents: [{ id: 'k-developer', summary: 'Writes code.' }],
    });
    await settle();
    await pick('scope');
    await choose('Agent');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Change the kind' }));
    });
    const agent = createWrapper(document.body)
      .findAllSelects()
      .find(
        (select) =>
          (select.findTrigger().getElement().textContent ?? '') !== 'Agent' &&
          panelOf('Properties').contains(select.getElement()),
      )!;
    await act(async () => {
      agent.openDropdown();
    });
    const texts = agent
      .findDropdown()
      .findOptions()
      .map((option) => option.getElement().textContent ?? '');

    expect(texts.join(' ')).not.toContain('Not in the list of agents');
    expect(texts.join(' ')).toContain('k-developer');
  });

  it('offers no way back to the kind the file has but Undo', async () => {
    drawn({ document: GATES, stageFields: GATE_FIELDS });
    await settle();
    await pick('scope');
    await choose('Human review');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Change the kind' }));
    });
    const options = await openKinds();
    const back = options.find((option) =>
      (option.getElement().textContent ?? '').startsWith('Human input'),
    )!;

    expect(back.getElement().closest('[aria-disabled="true"]')).not.toBeNull();
    expect(back.getElement().textContent).toContain('Undo');
  });

  it('leaves out of the on_fail entries each stage whose body would hold a Human input', async () => {
    const text = `${GATES_TEXT.split('stages:')[0]}stages:
  - name: draft
    agent: k-developer
  - name: scope
    human_input: Which part should it touch?
    outputs:
      area: AREA.md
  - name: approve
    human_review: Look at the draft.
`;
    drawn({
      document: {
        ...GATES,
        text,
        view: {
          ...GATES.view!,
          stages: [
            GATES.view!.stages[0]!,
            { ...GATES.view!.stages[2]!, range: { line: 9, end_line: 12 } },
            {
              ...GATES.view!.stages[1]!,
              outcome: undefined,
              outputs: undefined,
              on_fail: undefined,
              range: { line: 13, end_line: 14 },
            },
          ],
        },
      } as WorkflowDocument,
      stageFields: GATE_FIELDS,
    });
    await settle();
    await pick('approve');
    const onFail = createWrapper(document.body)
      .findAllSelects()
      .find(
        (select) =>
          panelOf('Properties').contains(select.getElement()) &&
          select.findTrigger().getElement().textContent === 'None',
      )!;
    await act(async () => {
      onFail.openDropdown();
    });
    const texts = onFail
      .findDropdown()
      .findOptions()
      .map((option) => option.getElement().textContent ?? '');

    expect(texts.some((one) => one.startsWith('approve'))).toBe(true);
    expect(texts.some((one) => one.startsWith('draft'))).toBe(false);
    expect(texts.some((one) => one.startsWith('scope'))).toBe(false);
  });

  it('draws a stage of a kind the page does not know without a request to pick an agent', async () => {
    drawn({
      document: {
        ...GATES,
        view: {
          ...GATES.view!,
          stages: GATES.view!.stages.map((stage) =>
            stage.name === 'draft'
              ? { ...stage, kind: 'uses', agent: '' }
              : stage,
          ),
        },
      },
      stageFields: GATE_FIELDS,
    });
    await settle();

    expect(screen.getByTestId('node-stage-draft').textContent).not.toContain(
      'No agent picked',
    );
  });

  it('offers no gate in the tray and no Kind choice when the server does not describe gates', async () => {
    drawn();
    await settle();
    await openProperties();

    expect(screen.queryByRole('button', { name: /Human review/ })).toBeNull();
    expect(
      screen.queryByText('What the stage is', { exact: false }),
    ).toBeNull();
  });
});
