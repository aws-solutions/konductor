// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import {
  parseRunList,
  parseSession,
  parseStageOutput,
  parseView,
  parseWorkflowDocument,
} from './parse';

describe('parseWorkflowDocument, the trust fields (contract 1.39.0)', () => {
  const HASH = 'a'.repeat(64);
  const document = (over: Record<string, unknown> = {}) => ({
    name: 'hello',
    text: 'format: konductor/1\n',
    hash: HASH,
    read_only: false,
    view: null,
    diagnostics: [],
    stage_fields: { agent: [] },
    ...over,
  });

  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ])(
    'reads trusted %s and can_ask_trust %s, with the hash they were read for',
    (trusted, canAsk) => {
      expect(
        parseWorkflowDocument(document({ trusted, can_ask_trust: canAsk }))
          .trust,
      ).toEqual({ trusted, canAsk, hash: HASH });
    },
  );

  it('keeps no hash for a document with no file, so no hint can match it', () => {
    const parsed = parseWorkflowDocument(
      document({
        text: null,
        hash: null,
        trusted: false,
        can_ask_trust: false,
      }),
    );

    expect(parsed.trust).toEqual({ trusted: false, canAsk: false, hash: null });
  });

  // A server before 1.39.0 leaves both out: that is unknown, never trusted.
  it('leaves the hint out when the server sent neither field', () => {
    expect(parseWorkflowDocument(document())).not.toHaveProperty('trust');
  });

  it.each([
    ['only trusted', { trusted: true }],
    ['only can_ask_trust', { can_ask_trust: true }],
    [
      'a trusted that is not a boolean',
      { trusted: 'yes', can_ask_trust: true },
    ],
    ['a can_ask_trust that is null', { trusted: true, can_ask_trust: null }],
  ])('leaves the hint out for %s', (_, fields) => {
    expect(parseWorkflowDocument(document(fields))).not.toHaveProperty('trust');
  });
});

describe('parseSession', () => {
  const SESSION = { token: 't', harness: 'fake', api_version: 1 };

  it('reads the root of a server that has a workflow open', () => {
    expect(parseSession({ ...SESSION, root: 'hello' }).root).toBe('hello');
  });

  it('reads a session with no root, as a server with nothing open sends it', () => {
    const session = parseSession(SESSION);
    expect(session).not.toHaveProperty('root');
    expect(session.token).toBe('t');
  });

  it.each([
    ['null', null],
    ['a number', 7],
  ])(
    'fails on a root that is %s, which the contract never sends',
    (_, root) => {
      expect(() => parseSession({ ...SESSION, root })).toThrow(ApiError);
    },
  );
});

const RUN = {
  run_id: '20261024-0412-a7b3c',
  started_at: '2026-10-24T04:12:05Z',
  status: 'passed',
  goal: 'Add a greeting to the README',
  goal_truncated: false,
  future_field: true,
};

// The run above with some keys replaced; `undefined` leaves a key out.
const runWith = (change: Record<string, unknown>) => ({
  runs: [{ ...RUN, ...change }],
});

describe('parseRunList', () => {
  it('reads each run of the list, in the order the server sent them', () => {
    const older = { ...RUN, run_id: '20261023-0900-b8c4d', status: 'halted' };

    expect(parseRunList({ runs: [RUN, older], future_field: 1 })).toEqual([
      {
        run_id: '20261024-0412-a7b3c',
        started_at: '2026-10-24T04:12:05Z',
        status: 'passed',
        goal: 'Add a greeting to the README',
        goal_truncated: false,
      },
      {
        run_id: '20261023-0900-b8c4d',
        started_at: '2026-10-24T04:12:05Z',
        status: 'halted',
        goal: 'Add a greeting to the README',
        goal_truncated: false,
      },
    ]);
  });

  it('reads an empty list', () => {
    expect(parseRunList({ runs: [] })).toEqual([]);
  });

  it('reads a goal that was cut, and an empty goal', () => {
    expect(
      parseRunList(runWith({ goal: 'Plan the CSV exp', goal_truncated: true })),
    ).toMatchObject([{ goal: 'Plan the CSV exp', goal_truncated: true }]);
    expect(parseRunList(runWith({ goal: '' }))).toMatchObject([{ goal: '' }]);
  });

  it.each([
    ['no goal_truncated', undefined],
    ['a goal_truncated that is null', null],
    ['a goal_truncated that is a string', 'true'],
    ['a goal_truncated that is a number', 1],
  ])('fails on a run with %s', (_, goal_truncated) => {
    expect(() => parseRunList(runWith({ goal_truncated }))).toThrow(ApiError);
  });

  it.each([
    ['no run_id', { run_id: undefined }],
    ['a run_id that is not a run id', { run_id: 'run-1' }],
    ['no started_at', { started_at: undefined }],
    ['a started_at that is a number', { started_at: 1 }],
    ['no status', { status: undefined }],
    ['a status it does not know', { status: 'paused' }],
    ['no goal', { goal: undefined }],
    ['a goal that is a number', { goal: 7 }],
  ])('fails on a run with %s', (_, change) => {
    expect(() => parseRunList(runWith(change))).toThrow(ApiError);
  });

  it.each([
    ['no runs', {}],
    ['runs that are an object', { runs: {} }],
    ['a run that is a string', { runs: ['x'] }],
    ['a body that is a list', []],
  ])('fails on %s', (_, body) => {
    expect(() => parseRunList(body)).toThrow(ApiError);
  });
});

describe('parseStageOutput', () => {
  const OUTPUT = {
    size: 109,
    next_offset: 60,
    records: [{ kind: 'final', text: 'Wrote DRAFT.md.', future_field: 1 }],
    finished: false,
    future_field: true,
  };

  it('reads the size, the next offset, each record and whether the stage ended', () => {
    expect(parseStageOutput(OUTPUT)).toEqual({
      size: 109,
      nextOffset: 60,
      records: [{ kind: 'final', text: 'Wrote DRAFT.md.' }],
      finished: false,
    });
  });

  it('keeps a kind it does not know, for the page to show as plain text', () => {
    const later = { ...OUTPUT, records: [{ kind: 'tool', text: 'ls' }] };
    expect(parseStageOutput(later).records).toEqual([
      { kind: 'tool', text: 'ls' },
    ]);
  });

  it.each([
    ['a missing size', { size: undefined }],
    ['a size that is not a whole number', { size: 1.5 }],
    ['a negative next offset', { next_offset: -1 }],
    ['a record with no text', { records: [{ kind: 'final' }] }],
    ['records that are not a list', { records: {} }],
    ['a finished that is not a boolean', { finished: 'yes' }],
  ])('refuses %s', (_name, change) => {
    expect(() => parseStageOutput({ ...OUTPUT, ...change })).toThrow(ApiError);
  });
});

describe('parseView, typed_input on a stage', () => {
  const viewWith = (stage: Record<string, unknown>) => ({
    name: 'hello',
    intent: { outcome: 'Add a greeting' },
    stages: [
      {
        name: 'draft',
        kind: 'agent',
        agent: 'k-developer',
        range: { line: 1, end_line: 2 },
        ...stage,
      },
    ],
  });

  it('keeps typed_input only when the view sets it to true', () => {
    expect(parseView(viewWith({ typed_input: true }))?.stages[0]).toMatchObject(
      {
        typed_input: true,
      },
    );
    for (const value of [undefined, false, 'true']) {
      expect(
        parseView(viewWith({ typed_input: value }))?.stages[0],
      ).not.toHaveProperty('typed_input');
    }
  });
});

describe('parseView and parseWorkflowDocument, the gate kinds of contract 1.41.0', () => {
  const stage = (over: Record<string, unknown>) => ({
    name: 'approve',
    range: { line: 8, end_line: 10 },
    ...over,
  });
  const view = (stages: unknown[]) => ({
    format: 'konductor/1',
    version: '0.1.0',
    name: 'hello',
    intent: { outcome: 'Do it.' },
    stages,
  });

  it('reads a gate with no agent and its instruction under the key of its kind', () => {
    const parsed = parseView(
      view([
        stage({ kind: 'human_review', human_review: 'Look at it.' }),
        stage({
          name: 'scope',
          kind: 'human_input',
          human_input: 'Which part?',
          outputs: { area: 'AREA.md' },
        }),
      ]),
    );

    expect(parsed?.stages[0]).toMatchObject({
      kind: 'human_review',
      agent: '',
      human_review: 'Look at it.',
    });
    expect(parsed?.stages[1]).toMatchObject({
      kind: 'human_input',
      agent: '',
      human_input: 'Which part?',
      outputs: { area: 'AREA.md' },
    });
  });

  it('still needs an agent for an agent stage', () => {
    expect(() => parseView(view([stage({ kind: 'agent' })]))).toThrow(ApiError);
  });

  it('refuses a gate whose instruction is not text', () => {
    expect(() =>
      parseView(view([stage({ kind: 'human_review', human_review: 3 })])),
    ).toThrow(ApiError);
  });

  it('reads the keys of each kind that stage_fields has, and of no other', () => {
    const field = (key: string) => ({ key, type: 'text', required: true });
    const parsed = parseWorkflowDocument({
      name: 'hello',
      text: 'x',
      hash: 'a'.repeat(64),
      read_only: false,
      view: null,
      diagnostics: [],
      stage_fields: {
        agent: [field('agent')],
        human_review: [field('human_review')],
        human_input: [field('human_input')],
        later: [field('x')],
      },
    });

    expect(Object.keys(parsed.stageFields)).toEqual([
      'agent',
      'human_review',
      'human_input',
    ]);
    expect(parsed.stageFields.human_review?.[0]?.key).toBe('human_review');
  });
});
