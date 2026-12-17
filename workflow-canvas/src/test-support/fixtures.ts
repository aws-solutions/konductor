// SPDX-License-Identifier: Apache-2.0
import type {
  Session,
  StageFields,
  StageView,
  WorkflowDocument,
  WorkflowView,
} from '../api/types';
import type { EditPort } from '../designer/core';
import type { CheckAnswer } from '../designer-view/yaml-draft';
import type { RunSource } from '../run-view/run-source';
import type { LoadedWorkflow, LoadResult } from '../workflow/load-workflow';

/**
 * A stage as the server sends it. The lines are one place-holder line: the
 * tests that use this do not read them.
 */
export function stageViewOf(name: string, agent: string): StageView {
  return { name, kind: 'agent', agent, range: { line: 1, end_line: 1 } };
}

/** The workflow that the stub serves: a draft stage, then a review stage. */
export const HELLO_VIEW: WorkflowView = {
  name: 'hello',
  intent: {
    outcome: 'Add a greeting to the README',
    accept: [{ id: 'readme-exists', file: 'README.md' }],
  },
  params: {
    goal: {
      description: 'What the workflow should accomplish.',
      default: 'Add a greeting to the README',
    },
  },
  stages: [
    {
      name: 'draft',
      kind: 'agent',
      agent: 'k-developer',
      range: { line: 14, end_line: 16 },
    },
    {
      name: 'review',
      kind: 'agent',
      agent: 'k-quality-assurance',
      range: { line: 17, end_line: 19 },
    },
  ],
};

/** The session that the stub opens for the launch code. */
export const HELLO_SESSION: Session = {
  token: 'token-1',
  root: 'hello',
  harness: 'kiro-cli',
  apiVersion: 1,
};

/**
 * The text of the file behind the workflow above, in the first-release format:
 * every slice 1 key, and stages with a `prompt` and a `prompt_file`.
 */
export const HELLO_TEXT = [
  'format: konductor/1',
  'name: hello',
  'version: 0.1.0',
  'intent:',
  '  outcome: Add a greeting to the README',
  '  accept:',
  '    - id: readme-exists',
  '      file: README.md',
  'params:',
  '  goal:',
  '    description: What the workflow should accomplish.',
  '    default: Add a greeting to the README',
  'stages:',
  '  - name: draft',
  '    agent: k-developer',
  '    prompt: Write the greeting to README.md.',
  '  - name: review',
  '    agent: k-quality-assurance',
  '    prompt_file: review.md',
  '',
].join('\n');

/** The hash that the server gives that text; a test only needs it to differ. */
export const HELLO_HASH = 'a'.repeat(64);

/**
 * The saved file a run controller keeps, with the stages named in run order.
 * The text is the file above unless the caller gives its own.
 */
export function savedSourceOf(
  stages: readonly string[],
  text: string = HELLO_TEXT,
): RunSource {
  return {
    view: {
      ...HELLO_VIEW,
      stages: stages.map((name) => stageViewOf(name, 'k-developer')),
    },
    text,
  };
}

/**
 * The answer of `POST /api/validate` for a text whose view is `view`, or for
 * a text with an error when it is `null`.
 */
export function checkAnswerOf(view: WorkflowView | null): CheckAnswer {
  return {
    errors: view === null ? 1 : 0,
    warnings: 0,
    infos: 0,
    view: view && {
      ...view,
      format: 'konductor/1',
      version: '0.1.0',
      stages: view.stages.map((stage) => ({ ...stage })),
    },
    diagnostics: [],
  };
}

/** The keys of a stage that a client may edit, as the stub serves them. */
export const HELLO_STAGE_FIELDS: StageFields = {
  agent: [
    {
      key: 'name',
      type: 'name',
      required: true,
      max_length: 64,
      pattern: '^[a-z0-9][a-z0-9-]{0,63}$',
      reserved: ['start', 'end', 'run', 'halt'],
    },
    {
      key: 'agent',
      type: 'name',
      required: true,
      max_length: 64,
      pattern: '^[a-z0-9][a-z0-9-]{0,63}$',
    },
    {
      key: 'prompt',
      type: 'text',
      required: false,
      min_length: 1,
      max_length: 32768,
      excludes: ['prompt_file'],
    },
    { key: 'prompt_file', type: 'path', required: false, excludes: ['prompt'] },
  ],
};

/** The document that `GET /api/workflow` returns for the workflow above. */
export const HELLO_DOCUMENT: WorkflowDocument = {
  name: 'hello',
  text: HELLO_TEXT,
  hash: HELLO_HASH,
  readOnly: false,
  view: HELLO_VIEW,
  diagnostics: [],
  stageFields: HELLO_STAGE_FIELDS,
};

/** Edit calls that are never used, for a test that edits nothing. */
export const NO_EDITS: EditPort = {
  save: () => Promise.reject(new Error('This test saves nothing.')),
  check: () => Promise.reject(new Error('This test checks nothing.')),
  reload: () => Promise.reject(new Error('This test loads nothing again.')),
};

/** A load that succeeded with the document. */
export function loaded(
  document: WorkflowDocument,
  edits: EditPort = NO_EDITS,
): Extract<LoadResult, { ok: true; workflow: LoadedWorkflow }> {
  return {
    ok: true,
    workflow: { harness: 'kiro-cli', document, edits },
    remember: () => undefined,
  };
}

/** A load that failed with the message. */
export function failed(message: string): LoadResult {
  return { ok: false, message };
}
