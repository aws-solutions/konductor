// SPDX-License-Identifier: Apache-2.0
/**
 * A gate's instruction on every path of the page: a file with no value under the gate key, one with the empty text,
 * and one with a text. "No value" is absent on every path and never the empty text, so an untouched gate is never seen
 * as changed and a save of the file keeps it as it is.
 */
import { describe, expect, it, vi } from 'vitest';
import { parseView } from '../../api/parse';
import { instructionOf, type StageKeys } from '../../api/types';
import { fieldValuesOf } from '../../design-view/view-stage';
import type { CheckAnswer } from '../../designer-view/yaml-draft';
import { createNextPorts } from '../../next-ui/next-http';
import { oneCheck } from '../../next-ui/one-check';
import { HELLO_DOCUMENT } from '../../test-support/fixtures';
import { draftOf, sameStages, stagesOf } from './draft';
import { reduce } from './edit-reducer';
import { openDocument } from './edit-state';
import { writtenOf } from './edit-view';
import { withStages, type StageToWrite } from './stage-text';

const CASES = [
  {
    label: 'no value',
    yaml: 'human_review:',
    view: {},
    instruction: undefined,
  },
  {
    label: 'the empty text',
    yaml: "human_review: ''",
    view: { human_review: '' },
    instruction: '',
  },
  {
    label: 'a text',
    yaml: 'human_review: Look at it.',
    view: { human_review: 'Look at it.' },
    instruction: 'Look at it.',
  },
] as const;

const textOf = (yaml: string) => `format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Do it.
stages:
  - name: draft
    agent: k-developer
  - name: approve
    ${yaml}
`;

const viewStagesOf = (view: object) => [
  {
    name: 'draft',
    kind: 'agent',
    agent: 'k-developer',
    range: { line: 7, end_line: 8 },
  },
  {
    name: 'approve',
    kind: 'human_review',
    agent: '',
    range: { line: 9, end_line: 10 },
    ...view,
  },
];

const viewOf = (view: object) => ({
  format: 'konductor/1',
  version: '0.1.0',
  name: 'hello',
  intent: { outcome: 'Do it.' },
  stages: viewStagesOf(view),
});

describe.each(CASES)('a gate whose file has $label', (gate) => {
  const saved = parseView(viewOf(gate.view))!.stages as StageKeys[];

  it('reads it from a workflow document', () => {
    expect(instructionOf(saved[1]!)).toBe(gate.instruction);
    expect('human_review' in saved[1]!).toBe(gate.instruction !== undefined);
  });

  it('reads it from the reply of a check, through the port and the shared check', async () => {
    const fetchFn = vi.fn(
      async () =>
        ({
          ok: true,
          status: 200,
          json: async () => ({ view: viewOf(gate.view), diagnostics: [] }),
        }) as unknown as Response,
    );
    const ports = createNextPorts('token', { fetchFn });
    const answer: CheckAnswer = await ports.validate(
      { text: textOf(gate.yaml) },
      new AbortController().signal,
    );
    const checked = await oneCheck(() => Promise.resolve(answer)).check(
      textOf(gate.yaml),
    );
    const stage = checked.view!.stages[1]!;
    expect(instructionOf(stage)).toBe(gate.instruction);
    expect('human_review' in stage).toBe(gate.instruction !== undefined);
  });

  it('holds it in the draft and gives it back as it came, so the gate is not changed', () => {
    const draft = draftOf(saved);
    expect(draft.stages[1]?.instruction).toBe(gate.instruction);
    expect(instructionOf(stagesOf(draft)[1]!)).toBe(gate.instruction);
    expect(sameStages(saved, stagesOf(draft))).toBe(true);
  });

  it('shows it in the form, and no key when the file has none', () => {
    const values = fieldValuesOf(undefined, draftOf(saved).stages[1]!);
    expect(values.human_review).toBe(gate.instruction);
  });

  it('keeps the gate byte for byte when another stage is renamed', () => {
    const stages: StageToWrite[] = stagesOf(draftOf(saved)).map(
      (stage, from) => ({ ...stage, from }),
    );
    stages[0] = { ...stages[0]!, name: 'write' };
    expect(withStages(textOf(gate.yaml), { stages: saved }, stages)).toEqual({
      ok: true,
      text: textOf(gate.yaml).replace('name: draft', 'name: write'),
    });
  });

  it('saves the file as it was, and with another stage renamed, through the save check', () => {
    const text = textOf(gate.yaml);
    const opened = openDocument({
      ...HELLO_DOCUMENT,
      text,
      view: parseView(viewOf(gate.view)),
    })!;
    expect(writtenOf(opened)).toEqual({ ok: true, text });
    const renamed = reduce(opened, {
      type: 'rename',
      id: opened.draft.stages[0]!.id,
      name: 'write',
    })!;
    expect(writtenOf(renamed)).toEqual({
      ok: true,
      text: text.replace('name: draft', 'name: write'),
    });
  });

  it('writes a typed instruction over a value, and says why when there is none', () => {
    const stages: StageToWrite[] = saved.map((stage, from) => ({
      ...stage,
      from,
    }));
    stages[1] = { ...stages[1]!, human_review: 'Read it.' };
    const written = withStages(textOf(gate.yaml), { stages: saved }, stages);
    if (gate.instruction === undefined) {
      expect(written.ok).toBe(false);
    } else {
      expect(written).toEqual({
        ok: true,
        text: textOf('human_review: Read it.'),
      });
    }
  });
});
