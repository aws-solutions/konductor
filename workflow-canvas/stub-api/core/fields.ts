// SPDX-License-Identifier: Apache-2.0
import {
  MAX_PROMPT_CHARS,
  NAME_PATTERN,
  PATH_PATTERN_SOURCE,
  RESERVED_STAGE_NAMES,
} from './contract.ts';
import { isBuiltIn, type Slice } from './keys.ts';
import type { StageField, StageFields } from './model.ts';

// A name has a first character and up to 63 more, as NAME_PATTERN says.
const MAX_NAME_CHARS = 64;

const nameField = (key: string): StageField => ({
  key,
  type: 'name',
  required: true,
  max_length: MAX_NAME_CHARS,
  pattern: NAME_PATTERN.source,
});

const outcomeField: StageField = {
  key: 'outcome',
  type: 'text',
  required: false,
  min_length: 1,
  max_length: 300,
  pattern: '^[^\\r\\n]*$',
};

// A gate has a name, the key that names its kind and holds its instruction, and an outcome.
function gateFields(kind: 'human_review' | 'human_input'): StageField[] {
  return [
    { ...nameField('name'), reserved: [...RESERVED_STAGE_NAMES] },
    {
      key: kind,
      type: 'text',
      required: true,
      min_length: 1,
      max_length: 2048,
    },
    outcomeField,
  ];
}

/** The keys of a stage that a person edits, by kind, as a build that reads slice 5 reports them. */
export const STAGE_FIELDS: StageFields = {
  agent: [
    { ...nameField('name'), reserved: [...RESERVED_STAGE_NAMES] },
    nameField('agent'),
    {
      key: 'prompt',
      type: 'text',
      required: false,
      min_length: 1,
      max_length: MAX_PROMPT_CHARS,
      excludes: ['prompt_file'],
    },
    {
      key: 'prompt_file',
      type: 'path',
      required: false,
      pattern: PATH_PATTERN_SOURCE,
      excludes: ['prompt'],
    },
    outcomeField,
  ],
  human_review: gateFields('human_review'),
  human_input: gateFields('human_input'),
};

/**
 * The kinds that a build reports: the gate kinds only when it reads their keys, so a client that builds the form of a
 * stage from them never offers a kind that the build refuses.
 */
export function stageFieldsOf(build: Slice): StageFields {
  return isBuiltIn('5', build) ? STAGE_FIELDS : { agent: STAGE_FIELDS.agent };
}
