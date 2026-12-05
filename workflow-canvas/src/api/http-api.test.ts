// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { createHttpApi } from './http-api';

const SESSION_BODY = {
  token: 't-1',
  root: 'hello',
  harness: 'kiro-cli',
  api_version: 1,
  future_field: true,
};

// A workflow in the first-release format, and its view as the contract has
// it. The page reads only the keys it draws, and ignores the others.
const TEXT =
  'format: konductor/1\nname: hello\nversion: 0.1.0\nintent:\n  outcome: Add a greeting\nstages:\n  - name: draft\n    agent: k-developer\n    prompt: Write the greeting.\n';

// The stage fields of the contract, with a kind that this page does not know.
const STAGE_FIELDS_BODY = {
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
      key: 'prompt',
      type: 'text',
      required: false,
      min_length: 1,
      max_length: 32768,
      excludes: ['prompt_file'],
    },
    {
      key: 'outcome',
      type: 'text',
      required: false,
      min_length: 1,
      max_length: 300,
      pattern: '^[^\\r\\n]*$',
    },
  ],
  later_kind: [{ key: 'ask', type: 'text', required: true }],
};

// A stage of a view as the contract has it, on one line of the text.
function stageBody(name: string, agent: string) {
  return { name, kind: 'agent', agent, range: { line: 7, end_line: 7 } };
}

const DOCUMENT_BODY = {
  name: 'hello',
  text: TEXT,
  hash: 'a'.repeat(64),
  read_only: false,
  view: {
    format: 'konductor/1',
    version: '0.1.0',
    name: 'hello',
    intent: { outcome: 'Add a greeting' },
    stages: [
      {
        name: 'draft',
        kind: 'agent',
        agent: 'k-developer',
        outcome: 'A greeting in the README',
        prompt: 'Write the greeting.',
        range: { line: 7, end_line: 9 },
      },
    ],
  },
  diagnostics: [],
  stage_fields: STAGE_FIELDS_BODY,
};

/** The view of `DOCUMENT_BODY` as the page reads it. */
const VIEW = {
  name: 'hello',
  intent: { outcome: 'Add a greeting' },
  stages: [
    {
      name: 'draft',
      kind: 'agent',
      agent: 'k-developer',
      outcome: 'A greeting in the README',
      prompt: 'Write the greeting.',
      range: { line: 7, end_line: 9 },
    },
  ],
};

/** The stage fields of `DOCUMENT_BODY` as the page reads them: the kind it knows. */
const STAGE_FIELDS = { agent: STAGE_FIELDS_BODY.agent };

const SAVE_BODY = {
  hash: 'c'.repeat(64),
  view: DOCUMENT_BODY.view,
  diagnostics: [],
};

const CHECK_BODY = {
  errors: 1,
  warnings: 0,
  infos: 0,
  view: null,
  diagnostics: [
    {
      code: 'DUPLICATE_STAGE',
      severity: 'error',
      path: 'stages[1].name',
      line: 6,
      message: 'The stage name `write` is already used.',
    },
  ],
  summary: { valid: false, counts: { stages: 0 } },
};

const RUN_STARTED_BODY = { run_id: '20261024-0412-a7b3c' };

const RUN_BODY = {
  run: {
    run_id: '20261024-0412-a7b3c',
    workflow: 'hello',
    harness: 'kiro-cli',
    status: 'running',
    started_at: '2026-10-24T04:12:05Z',
    finished_at: null,
    exit_code: null,
    order: ['write', 'review'],
    stages: { write: { status: 'passed' }, review: { status: 'running' } },
    future_field: true,
  },
};

// The run above with some fields replaced.
function run(changes: Record<string, unknown>) {
  return { run: { ...RUN_BODY.run, ...changes } };
}

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function apiFor(response: Response | Error) {
  const fetchFn = vi.fn(() =>
    response instanceof Error
      ? Promise.reject(response)
      : Promise.resolve(response),
  );
  return { fetchFn, api: createHttpApi(fetchFn as unknown as typeof fetch) };
}

describe('createHttpApi', () => {
  it('posts the launch code as JSON to /api/session', async () => {
    const { api, fetchFn } = apiFor(reply(SESSION_BODY));

    await api.createSession('code-1');

    const [path, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(path).toBe('/api/session');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body as string)).toEqual({ code: 'code-1' });
  });

  it('reads the session and ignores fields it does not know', async () => {
    const { api } = apiFor(reply(SESSION_BODY));

    expect(await api.createSession('c')).toEqual({
      token: 't-1',
      root: 'hello',
      harness: 'kiro-cli',
      apiVersion: 1,
    });
  });

  it('reads the capabilities of a session that lists them', async () => {
    const { api } = apiFor(
      reply({ ...SESSION_BODY, capabilities: ['getWorkflow', 'startRun'] }),
    );

    expect((await api.createSession('c')).capabilities).toEqual([
      'getWorkflow',
      'startRun',
    ]);
  });

  it('leaves out the capabilities of a session that lists none', async () => {
    const { api } = apiFor(reply(SESSION_BODY));

    expect(await api.createSession('c')).not.toHaveProperty('capabilities');
  });

  it.each([
    ['capabilities that are not a list', 'listLibrary'],
    ['a capability that is not a string', [1]],
  ])('refuses a session with %s', async (_what, capabilities) => {
    const { api } = apiFor(reply({ ...SESSION_BODY, capabilities }));

    await expect(api.createSession('c')).rejects.toBeInstanceOf(ApiError);
  });

  it.each(['kiro-cli', 'claude', 'fake', 'future-harness'])(
    'reads a session of the harness %s, as it is',
    async (harness) => {
      const { api } = apiFor(reply({ ...SESSION_BODY, harness }));

      expect((await api.createSession('c')).harness).toBe(harness);
    },
  );

  it('gets /api/workflow with the bearer token', async () => {
    const { api, fetchFn } = apiFor(reply(DOCUMENT_BODY));

    await api.getWorkflow('t-1');

    const [path, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(path).toBe('/api/workflow');
    expect(init.headers).toEqual({ Authorization: 'Bearer t-1' });
  });

  it('reads the workflow view', async () => {
    const { api } = apiFor(reply(DOCUMENT_BODY));

    expect(await api.getWorkflow('t')).toEqual({
      name: 'hello',
      text: TEXT,
      hash: 'a'.repeat(64),
      readOnly: false,
      view: VIEW,
      diagnostics: [],
      stageFields: STAGE_FIELDS,
    });
  });

  it('reads every declared param and rejects wrong optional field types', async () => {
    const withParams = (goal: unknown) =>
      reply({
        ...DOCUMENT_BODY,
        view: {
          ...DOCUMENT_BODY.view,
          params: { goal, other: { default: 'x' } },
        },
      });

    expect(
      (
        await apiFor(
          withParams({ description: 'Say it.', default: 'Do it' }),
        ).api.getWorkflow('t')
      ).view?.params,
    ).toEqual({
      goal: { description: 'Say it.', default: 'Do it' },
      other: { default: 'x' },
    });
    for (const bad of [
      { type: 7 },
      { description: false },
      { default: 7 },
      { required: 'yes' },
    ]) {
      await expect(
        apiFor(withParams(bad)).api.getWorkflow('t'),
      ).rejects.toBeInstanceOf(ApiError);
    }
    expect(
      (
        await apiFor(
          reply({
            ...DOCUMENT_BODY,
            view: { ...DOCUMENT_BODY.view, params: {} },
          }),
        ).api.getWorkflow('t')
      ).view?.params,
    ).toEqual({});
  });

  it('reads a read-only workflow', async () => {
    const { api } = apiFor(reply({ ...DOCUMENT_BODY, read_only: true }));

    expect(await api.getWorkflow('t')).toMatchObject({ readOnly: true });
  });

  it('refuses a workflow that does not say whether it is read-only', async () => {
    const without: Record<string, unknown> = { ...DOCUMENT_BODY };
    delete without.read_only;
    const { api } = apiFor(reply(without));

    await expect(api.getWorkflow('t')).rejects.toBeInstanceOf(ApiError);
  });

  it('reads a workflow with no file as no text and no view', async () => {
    const none = { ...DOCUMENT_BODY, text: null, hash: null, view: null };
    const { api } = apiFor(reply(none));

    expect(await api.getWorkflow('t')).toMatchObject({
      text: null,
      hash: null,
      view: null,
    });
  });

  it('reads the message, line, path and severity of each diagnostic', async () => {
    const body = {
      ...DOCUMENT_BODY,
      view: null,
      diagnostics: [
        {
          code: 'MISSING_KEY',
          severity: 'error',
          path: 'stages.write',
          message: 'Missing key',
          line: 3,
        },
        {
          code: 'WRONG_TYPE',
          severity: 'warning',
          path: 'intent',
          message: 'Wrong type',
        },
      ],
    };
    const { api } = apiFor(reply(body));

    expect((await api.getWorkflow('t')).diagnostics).toEqual([
      {
        message: 'Missing key',
        line: 3,
        path: 'stages.write',
        severity: 'error',
      },
      {
        message: 'Wrong type',
        line: undefined,
        path: 'intent',
        severity: 'warning',
      },
    ]);
  });

  it('takes a severity it does not know as an error', async () => {
    const body = {
      ...DOCUMENT_BODY,
      view: null,
      diagnostics: [{ message: 'Odd', severity: 'fatal', path: '' }],
    };
    const { api } = apiFor(reply(body));

    expect((await api.getWorkflow('t')).diagnostics).toMatchObject([
      { severity: 'error' },
    ]);
  });

  it.each([0, -1, 2.5, '3', null])(
    'leaves out a line that is not a whole number from 1: %j',
    async (line) => {
      const body = {
        ...DOCUMENT_BODY,
        view: null,
        diagnostics: [{ code: 'X', message: 'Odd line', line }],
      };
      const { api } = apiFor(reply(body));

      expect((await api.getWorkflow('t')).diagnostics).toMatchObject([
        { message: 'Odd line', line: undefined },
      ]);
    },
  );

  // A stage of the first document with one key replaced; `undefined` leaves
  // the key out of the JSON.
  const withStage = (change: Record<string, unknown>) =>
    reply({
      ...DOCUMENT_BODY,
      view: {
        ...DOCUMENT_BODY.view,
        stages: [{ ...DOCUMENT_BODY.view.stages[0], ...change }],
      },
    });

  it('reads the kind of a stage, and keeps one that it does not know', async () => {
    expect(
      (await apiFor(withStage({ kind: 'human_review' })).api.getWorkflow('t'))
        .view?.stages[0],
    ).toMatchObject({ kind: 'human_review' });
    expect(
      (await apiFor(withStage({})).api.getWorkflow('t')).view?.stages[0],
    ).toMatchObject({ kind: 'agent' });
  });

  it.each([
    ['no kind', undefined],
    ['an empty kind', ''],
    ['a kind that is a number', 7],
    ['a kind that is null', null],
  ])('fails on a stage with %s', async (_, kind) => {
    const { api } = apiFor(withStage({ kind }));

    await expect(api.getWorkflow('t')).rejects.toBeInstanceOf(ApiError);
  });

  it('reads the lines of a stage', async () => {
    const { api } = apiFor(withStage({ range: { line: 12, end_line: 17 } }));

    expect((await api.getWorkflow('t')).view?.stages[0]?.range).toEqual({
      line: 12,
      end_line: 17,
    });
  });

  it.each([
    ['no range', undefined],
    ['a range that is null', null],
    ['a range that is a list', [1, 2]],
    ['a range with no end line', { line: 1 }],
    ['a range with no line', { end_line: 2 }],
    ['a range with a line that is a string', { line: '1', end_line: 2 }],
    ['a range with an end line that is null', { line: 1, end_line: null }],
    ['a range that starts at line 0', { line: 0, end_line: 2 }],
    ['a range with a line that is not whole', { line: 1.5, end_line: 2 }],
    ['a range that ends before line 1', { line: 1, end_line: -1 }],
  ])('fails on a stage with %s', async (_, range) => {
    const { api } = apiFor(withStage({ range }));

    await expect(api.getWorkflow('t')).rejects.toBeInstanceOf(ApiError);
  });

  it('reads the stage fields, leaves out a rule that is not there and skips a kind it does not know', async () => {
    const { api } = apiFor(reply(DOCUMENT_BODY));
    const { stageFields } = await api.getWorkflow('t');

    expect(stageFields).toEqual(STAGE_FIELDS);
    expect(stageFields.agent[1]).not.toHaveProperty('pattern');
    expect(stageFields.agent[1]).not.toHaveProperty('reserved');
    expect(stageFields).not.toHaveProperty('later_kind');
  });

  it('refuses a stage outcome that is not a string', async () => {
    const body = {
      ...DOCUMENT_BODY,
      view: {
        ...DOCUMENT_BODY.view,
        stages: [{ ...DOCUMENT_BODY.view.stages[0], outcome: 123 }],
      },
    };

    await expect(
      apiFor(reply(body)).api.getWorkflow('t'),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('reads the stage fields of a workflow with no file', async () => {
    const none = { ...DOCUMENT_BODY, text: null, hash: null, view: null };
    const { api } = apiFor(reply(none));

    expect((await api.getWorkflow('t')).stageFields).toEqual(STAGE_FIELDS);
  });

  it('reads a stage field of a type that it does not know', async () => {
    const body = {
      ...DOCUMENT_BODY,
      stage_fields: { agent: [{ key: 'k', type: 'number', required: false }] },
    };
    const { api } = apiFor(reply(body));

    expect((await api.getWorkflow('t')).stageFields.agent).toEqual([
      { key: 'k', type: 'number', required: false },
    ]);
  });

  it('fails on a workflow with no stage fields', async () => {
    const without: Record<string, unknown> = { ...DOCUMENT_BODY };
    delete without.stage_fields;
    const { api } = apiFor(reply(without));

    await expect(api.getWorkflow('t')).rejects.toBeInstanceOf(ApiError);
  });

  const FIELD = { key: 'prompt', type: 'text', required: false };

  it.each([
    ['stage fields that are null', null],
    ['stage fields that are a list', []],
    ['no field list for the agent kind', {}],
    ['a field list that is an object', { agent: {} }],
    ['a field that is a string', { agent: ['prompt'] }],
    ['a field with no key', { agent: [{ ...FIELD, key: undefined }] }],
    ['a field with a key that is a number', { agent: [{ ...FIELD, key: 1 }] }],
    ['a field with no type', { agent: [{ ...FIELD, type: undefined }] }],
    ['a field with a type that is null', { agent: [{ ...FIELD, type: null }] }],
    [
      'a field with no required',
      { agent: [{ ...FIELD, required: undefined }] },
    ],
    [
      'a field with a required that is a string',
      { agent: [{ ...FIELD, required: 'no' }] },
    ],
    [
      'a minimum length that is a string',
      { agent: [{ ...FIELD, min_length: '1' }] },
    ],
    ['a minimum length below 0', { agent: [{ ...FIELD, min_length: -1 }] }],
    [
      'a maximum length that is not whole',
      { agent: [{ ...FIELD, max_length: 2.5 }] },
    ],
    ['a maximum length of 0', { agent: [{ ...FIELD, max_length: 0 }] }],
    ['a pattern that is a number', { agent: [{ ...FIELD, pattern: 7 }] }],
    ['a pattern that is null', { agent: [{ ...FIELD, pattern: null }] }],
    [
      'reserved values that are a string',
      { agent: [{ ...FIELD, reserved: 'start' }] },
    ],
    [
      'a reserved value that is a number',
      { agent: [{ ...FIELD, reserved: ['start', 1] }] },
    ],
    [
      'excluded keys that are an object',
      { agent: [{ ...FIELD, excludes: {} }] },
    ],
  ])('fails on %s', async (_, stageFields) => {
    const { api } = apiFor(
      reply({ ...DOCUMENT_BODY, stage_fields: stageFields }),
    );

    await expect(api.getWorkflow('t')).rejects.toBeInstanceOf(ApiError);
  });

  it('reads the stages of a saved workflow and of a check with their kind and lines', async () => {
    const saved = await apiFor(reply(SAVE_BODY)).api.saveWorkflow(
      't',
      'x',
      null,
    );
    const checked = await apiFor(
      reply({ ...CHECK_BODY, view: DOCUMENT_BODY.view, diagnostics: [] }),
    ).api.checkWorkflow('t', 'x');

    expect(saved.view.stages).toEqual(VIEW.stages);
    expect(checked.view?.stages).toEqual(VIEW.stages);
  });

  it('keeps the fix of a run refused for trust, apart from the sentence', async () => {
    const fix =
      'Run `konductor flow trust hello` in a terminal, then try again.';
    const { api } = apiFor(
      reply(
        {
          error: 'The workflow is not trusted yet.',
          code: 'trust_required',
          fix,
        },
        409,
      ),
    );

    await expect(api.startRun('t', 'g')).rejects.toMatchObject({
      name: 'ApiError',
      message: `The workflow is not trusted yet. ${fix}`,
      status: 409,
      code: 'trust_required',
      fix,
    });
  });

  it('fails with the sentence and code of an error body', async () => {
    const { api } = apiFor(
      reply(
        { error: 'The launch code is not valid.', code: 'invalid_code' },
        401,
      ),
    );

    await expect(api.createSession('x')).rejects.toMatchObject({
      name: 'ApiError',
      message: 'The launch code is not valid.',
      status: 401,
      code: 'invalid_code',
    });
  });

  it('fails with the status when the error body is not an error body', async () => {
    const { api } = apiFor(new Response('<html>', { status: 502 }));

    await expect(api.getWorkflow('t')).rejects.toMatchObject({
      message: 'The server answered 502.',
      status: 502,
    });
  });

  it('fails with a plain message when the server does not answer', async () => {
    const { api } = apiFor(new TypeError('Failed to fetch'));

    const error = await api.getWorkflow('t').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0 });
    expect((error as ApiError).message).toContain('did not answer');
  });

  it.each([
    ['a body that is not an object', 'oops'],
    [
      'a session with no token',
      { root: 'hello', harness: 'kiro-cli', api_version: 1 },
    ],
    [
      'a session with no version',
      { token: 't', root: 'hello', harness: 'kiro-cli' },
    ],
    ['a session with no harness', { ...SESSION_BODY, harness: undefined }],
    ['a session with an empty harness', { ...SESSION_BODY, harness: '' }],
    [
      'a session whose harness is not a string',
      { ...SESSION_BODY, harness: 1 },
    ],
  ])('fails on %s', async (_, body) => {
    const { api } = apiFor(reply(body));

    await expect(api.createSession('c')).rejects.toBeInstanceOf(ApiError);
  });

  it.each([
    [
      'a view with no intent',
      { ...DOCUMENT_BODY, view: { name: 'h', stages: [] } },
    ],
    ['diagnostics that are not a list', { ...DOCUMENT_BODY, diagnostics: {} }],
    [
      'a stage with no agent',
      {
        ...DOCUMENT_BODY,
        view: {
          ...DOCUMENT_BODY.view,
          stages: [
            { name: 'd', kind: 'agent', range: { line: 7, end_line: 7 } },
          ],
        },
      },
    ],
    [
      'two stages with one name',
      {
        ...DOCUMENT_BODY,
        view: {
          ...DOCUMENT_BODY.view,
          stages: [
            stageBody('d', 'k-developer'),
            stageBody('d', 'k-quality-assurance'),
          ],
        },
      },
    ],
  ])('fails on a workflow with %s', async (_, body) => {
    const { api } = apiFor(reply(body));

    await expect(api.getWorkflow('t')).rejects.toBeInstanceOf(ApiError);
  });

  it('posts the goal as JSON to /api/run with the bearer token', async () => {
    const { api, fetchFn } = apiFor(reply(RUN_STARTED_BODY, 202));

    await api.startRun('t-1', 'Ship it', undefined, 'hello');

    const [path, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(path).toBe('/api/run');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      Authorization: 'Bearer t-1',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(init.body as string)).toEqual({
      name: 'hello',
      params: { goal: 'Ship it' },
    });
  });

  it('reads the id of the run that was accepted', async () => {
    const { api } = apiFor(reply(RUN_STARTED_BODY, 202));

    expect(await api.startRun('t', 'g')).toBe('20261024-0412-a7b3c');
  });

  it('fails with the sentence of a refused run, such as one already active', async () => {
    const { api } = apiFor(
      reply(
        {
          error: 'A run is already active.',
          code: 'already_running',
          run_id: '20261024-0412-a7b3c',
        },
        409,
      ),
    );

    await expect(api.startRun('t', 'g')).rejects.toMatchObject({
      message: 'A run is already active.',
      status: 409,
      code: 'already_running',
      runId: '20261024-0412-a7b3c',
    });
  });

  it('carries no run id when the error body has one that is not a run id', async () => {
    const { api } = apiFor(
      reply(
        { error: 'Busy.', code: 'already_running', run_id: '../etc/passwd' },
        409,
      ),
    );

    const error = await api
      .startRun('t', 'g')
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).runId).toBeUndefined();
  });

  it('carries no run id when the error body has none', async () => {
    const { api } = apiFor(
      reply(
        { error: 'kiro-cli is not installed.', code: 'harness_unavailable' },
        409,
      ),
    );

    const error = await api
      .startRun('t', 'g')
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).runId).toBeUndefined();
  });

  it('puts the text and base hash as JSON to /api/workflow with the token', async () => {
    const { api, fetchFn } = apiFor(reply(SAVE_BODY));

    await api.saveWorkflow('t-1', TEXT, 'b'.repeat(64), 'hello');

    const [path, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(path).toBe('/api/workflow');
    expect(init.method).toBe('PUT');
    expect(init.headers).toEqual({
      Authorization: 'Bearer t-1',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(init.body as string)).toEqual({
      name: 'hello',
      text: TEXT,
      base_hash: 'b'.repeat(64),
    });
  });

  it('reads the hash and view of a saved workflow', async () => {
    const { api } = apiFor(reply({ ...SAVE_BODY, future_field: true }));

    expect(await api.saveWorkflow('t', 'x', 'b'.repeat(64))).toEqual({
      hash: 'c'.repeat(64),
      view: VIEW,
      diagnostics: [],
    });
  });

  it('fails when a save is answered without a view', async () => {
    const { api } = apiFor(reply({ hash: 'c'.repeat(64), diagnostics: [] }));

    await expect(api.saveWorkflow('t', 'x', null)).rejects.toBeInstanceOf(
      ApiError,
    );
  });

  it('fails a conflicting save with the code conflict', async () => {
    const { api } = apiFor(
      reply({ error: 'The file changed on disk.', code: 'conflict' }, 409),
    );

    await expect(
      api.saveWorkflow('t', 'x', 'b'.repeat(64)),
    ).rejects.toMatchObject({
      status: 409,
      code: 'conflict',
      message: 'The file changed on disk.',
    });
  });

  it('carries the hash of the file in a conflict', async () => {
    const { api } = apiFor(
      reply(
        {
          error: 'The file changed on disk.',
          code: 'conflict',
          current_hash: 'c'.repeat(64),
        },
        409,
      ),
    );

    const error = await api
      .saveWorkflow('t', 'x', 'b'.repeat(64))
      .catch((caught: unknown) => caught);

    expect((error as ApiError).currentHash).toBe('c'.repeat(64));
  });

  it('carries no hash in a conflict about a file that is gone', async () => {
    const { api } = apiFor(
      reply({ error: 'The file is gone.', code: 'conflict' }, 409),
    );

    const error = await api
      .saveWorkflow('t', 'x', 'b'.repeat(64))
      .catch((caught: unknown) => caught);

    expect((error as ApiError).currentHash).toBeUndefined();
  });

  it('carries the findings of a refused save', async () => {
    const { api } = apiFor(
      reply(
        {
          error: 'The workflow has errors.',
          code: 'invalid_workflow',
          diagnostics: [
            {
              code: 'DUPLICATE_STAGE',
              severity: 'error',
              path: 'stages[1].name',
              line: 6,
              message: 'The stage name `write` is already used.',
            },
          ],
        },
        422,
      ),
    );

    const error = await api
      .saveWorkflow('t', 'x', 'b'.repeat(64))
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ status: 422, code: 'invalid_workflow' });
    expect((error as ApiError).diagnostics).toEqual([
      {
        message: 'The stage name `write` is already used.',
        line: 6,
        path: 'stages[1].name',
        severity: 'error',
      },
    ]);
  });

  it('carries no findings when the error body has none or cannot be read', async () => {
    const { api } = apiFor(
      reply({ error: 'Bad.', code: 'invalid_workflow', diagnostics: [7] }, 422),
    );

    const error = await api
      .saveWorkflow('t', 'x', null)
      .catch((caught: unknown) => caught);

    expect((error as ApiError).diagnostics).toEqual([]);
  });

  it('posts the text as JSON to /api/validate with the token', async () => {
    const { api, fetchFn } = apiFor(reply(CHECK_BODY));

    await api.checkWorkflow('t-1', TEXT, 'hello');

    const [path, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(path).toBe('/api/validate');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      Authorization: 'Bearer t-1',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(init.body as string)).toEqual({
      name: 'hello',
      text: TEXT,
    });
  });

  it('reads the view and findings of a check', async () => {
    const { api } = apiFor(reply(CHECK_BODY));

    expect(await api.checkWorkflow('t', 'x')).toEqual({
      view: null,
      diagnostics: [
        {
          message: 'The stage name `write` is already used.',
          line: 6,
          path: 'stages[1].name',
          severity: 'error',
        },
      ],
    });
  });

  it('reads a check with no problems as a view', async () => {
    const { api } = apiFor(
      reply({ ...CHECK_BODY, view: DOCUMENT_BODY.view, diagnostics: [] }),
    );

    expect(await api.checkWorkflow('t', 'x')).toEqual({
      view: VIEW,
      diagnostics: [],
    });
  });

  it('gets /api/runs/{id} with the bearer token', async () => {
    const { api, fetchFn } = apiFor(reply(RUN_BODY));

    await api.getRun('t-1', '20261024-0412-a7b3c');

    const [path, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(path).toBe('/api/runs/20261024-0412-a7b3c');
    expect(init.headers).toEqual({ Authorization: 'Bearer t-1' });
  });

  it('encodes an id so it cannot change the path', async () => {
    const { api, fetchFn } = apiFor(reply(RUN_BODY));

    await api.getRun('t', '../workflow?x=1');

    const [path] = fetchFn.mock.calls[0] as unknown as [string];
    expect(path).toBe('/api/runs/..%2Fworkflow%3Fx%3D1');
  });

  it('reads a run that is running, with its stages in run order', async () => {
    const { api } = apiFor(reply(RUN_BODY));

    expect(await api.getRun('t', 'r')).toEqual({
      runId: '20261024-0412-a7b3c',
      harness: 'kiro-cli',
      status: 'running',
      exitCode: null,
      stages: [
        { name: 'write', status: 'passed' },
        { name: 'review', status: 'running' },
      ],
    });
  });

  it.each(['kiro-cli', 'claude', 'fake', 'future-harness'])(
    'reads a run of the harness %s, as it is',
    async (harness) => {
      const { api } = apiFor(reply(run({ harness })));

      expect((await api.getRun('t', 'r')).harness).toBe(harness);
    },
  );

  it('reads a run that halted, with the stage that was blocked', async () => {
    const halted = {
      run: {
        ...RUN_BODY.run,
        status: 'halted',
        finished_at: '2026-10-24T04:12:49Z',
        exit_code: 1,
        stages: {
          write: { status: 'blocked', reason: 'RESULT_MISSING' },
          review: { status: 'pending' },
        },
      },
    };
    const { api } = apiFor(reply(halted));

    expect(await api.getRun('t', 'r')).toMatchObject({
      status: 'halted',
      exitCode: 1,
      stages: [
        { name: 'write', status: 'blocked', reason: 'RESULT_MISSING' },
        { name: 'review', status: 'pending' },
      ],
    });
  });

  // A halted run whose blocked stage has the reason given.
  const haltedWith = (write: Record<string, unknown>) =>
    run({
      status: 'halted',
      finished_at: '2026-10-24T04:12:49Z',
      exit_code: 1,
      stages: {
        write: { status: 'blocked', ...write },
        review: { status: 'pending' },
      },
    });

  it('reads a reason that this page does not know, as it is', async () => {
    const { api } = apiFor(reply(haltedWith({ reason: 'OUT_OF_CREDIT' })));

    expect((await api.getRun('t', 'r')).stages[0]).toEqual({
      name: 'write',
      status: 'blocked',
      reason: 'OUT_OF_CREDIT',
    });
  });

  it('keeps no reason on a stage that is not blocked', async () => {
    const { api } = apiFor(
      reply(
        run({
          stages: {
            write: { status: 'passed', reason: 'RESULT_MISSING' },
            review: { status: 'running' },
          },
        }),
      ),
    );

    expect((await api.getRun('t', 'r')).stages[0]).toEqual({
      name: 'write',
      status: 'passed',
    });
  });

  it.each([
    ['no reason', {}],
    ['an empty reason', { reason: '' }],
  ])(
    'reads a blocked stage with %s as blocked, with no reason',
    async (_, write) => {
      const { api } = apiFor(reply(haltedWith(write)));

      const view = await api.getRun('t', 'r');

      expect(view.status).toBe('halted');
      expect(view.stages[0]).toEqual({ name: 'write', status: 'blocked' });
    },
  );

  it.each([
    ['a number', 1],
    ['null', null],
    ['an object', { code: 'TIMEOUT' }],
  ])('refuses a blocked stage whose reason is %s', async (_, reason) => {
    const { api } = apiFor(reply(haltedWith({ reason })));

    await expect(api.getRun('t', 'r')).rejects.toBeInstanceOf(ApiError);
  });

  it('takes the order from `order`, not from the keys of `stages`', async () => {
    const swapped = {
      run: {
        ...RUN_BODY.run,
        order: ['review', 'write'],
        stages: RUN_BODY.run.stages,
      },
    };
    const { api } = apiFor(reply(swapped));

    expect((await api.getRun('t', 'r')).stages.map((s) => s.name)).toEqual([
      'review',
      'write',
    ]);
  });

  it('fails with the sentence of a run that is not there', async () => {
    const { api } = apiFor(
      reply({ error: 'There is no run with this id.', code: 'not_found' }, 404),
    );

    await expect(api.getRun('t', 'r')).rejects.toMatchObject({
      message: 'There is no run with this id.',
      status: 404,
    });
  });

  it.each([
    ['a body with no run', {}],
    ['a run with an unknown status', run({ status: 'paused' })],
    ['a run with no harness', run({ harness: undefined })],
    ['a run with an empty harness', run({ harness: '' })],
    ['a run whose harness is not a string', run({ harness: ['claude'] })],
    ['a run with no run id', run({ run_id: undefined })],
    ['an order that is not a list', run({ order: 'write' })],
    ['a stage in `order` that `stages` lacks', run({ order: ['nope'] })],
    [
      'a stage with an unknown status',
      run({ stages: { write: { status: 'skipped' }, review: {} } }),
    ],
    ['stages that are not an object', run({ stages: [] })],
    ['a stage that `order` lists twice', run({ order: ['write', 'write'] })],
    ['an exit code that is a string', run({ exit_code: '1' })],
    ['an exit code that is not whole', run({ exit_code: 1.5 })],
    ['a run with no exit code', run({ exit_code: undefined })],
    ['a run id that is not in the pattern', run({ run_id: 'not-a-run-id' })],
    ['an empty run id', run({ run_id: '' })],
    ['a stage that `order` leaves out', run({ order: ['write'] })],
    [
      'a stage in `stages` that `order` does not list',
      run({
        order: [],
        stages: { ghost: { status: 'running' } },
      }),
    ],
    ['a running run with an exit code', run({ exit_code: 0 })],
    [
      'a passed run with a stage that is not passed',
      run({ status: 'passed', exit_code: 0 }),
    ],
    [
      'a passed run with a non-zero exit code',
      run({
        status: 'passed',
        exit_code: 1,
        stages: { write: { status: 'passed' }, review: { status: 'passed' } },
      }),
    ],
    [
      'a halted run with no stage blocked',
      run({ status: 'halted', exit_code: 1 }),
    ],
    [
      'a halted run with exit code 0',
      run({
        status: 'halted',
        exit_code: 0,
        stages: { write: { status: 'blocked' }, review: { status: 'pending' } },
      }),
    ],
    [
      'a halted run with two stages blocked',
      run({
        status: 'halted',
        exit_code: 1,
        stages: { write: { status: 'blocked' }, review: { status: 'blocked' } },
      }),
    ],
  ])('fails on %s', async (_, body) => {
    const { api } = apiFor(reply(body));

    await expect(api.getRun('t', 'r')).rejects.toBeInstanceOf(ApiError);
  });

  it('fails when the run is accepted with no id', async () => {
    const { api } = apiFor(reply({}, 202));

    await expect(api.startRun('t', 'g')).rejects.toBeInstanceOf(ApiError);
  });

  it.each(['constructor', '__proto__', 'toString'])(
    'does not take the stage name %s for a stage the run lacks',
    async (name) => {
      const { api } = apiFor(
        reply(run({ order: [name], stages: { write: { status: 'passed' } } })),
      );

      await expect(api.getRun('t', 'r')).rejects.toBeInstanceOf(ApiError);
    },
  );

  it('adds the fix of an error body to its sentence', async () => {
    const { api } = apiFor(
      reply(
        {
          error: 'kiro-cli is not installed.',
          code: 'harness_unavailable',
          fix: 'Install kiro-cli and sign in, then try again.',
        },
        409,
      ),
    );

    await expect(api.startRun('t', 'g')).rejects.toMatchObject({
      message:
        'kiro-cli is not installed. Install kiro-cli and sign in, then try again.',
    });
  });

  it('says the run may have started when it is accepted with a reply it cannot read', async () => {
    const { api } = apiFor(new Response('ok', { status: 202 }));

    await expect(api.startRun('t', 'g')).rejects.toMatchObject({
      status: 202,
      message: expect.stringContaining('may have started'),
    });
  });

  it('says the run may have started when it is accepted with an empty id', async () => {
    const { api } = apiFor(reply({ run_id: '' }, 202));

    await expect(api.startRun('t', 'g')).rejects.toMatchObject({
      message: expect.stringContaining('may have started'),
    });
  });
});

describe('createHttpApi, when a call does not go through', () => {
  it('reports no answer, status 0, when the connection fails', async () => {
    const { api } = apiFor(new TypeError('fetch failed'));

    await expect(api.getRun('t', 'r')).rejects.toMatchObject({ status: 0 });
    await expect(api.startRun('t', 'g')).rejects.toMatchObject({ status: 0 });
  });

  it('reports the status of a server error whose body is not JSON', async () => {
    const { api } = apiFor(
      new Response('<html>Bad gateway</html>', { status: 502 }),
    );

    await expect(api.getRun('t', 'r')).rejects.toMatchObject({
      status: 502,
      message: 'The server answered 502.',
    });
  });

  it('reports no answer when the body stops arriving, so the read can be tried again', async () => {
    const stream = new ReadableStream({
      start: (controller) => controller.error(new TypeError('terminated')),
    });
    const { api } = apiFor(new Response(stream, { status: 200 }));

    await expect(api.getRun('t', 'r')).rejects.toMatchObject({ status: 0 });
  });

  it('passes a signal to fetch, and aborts it when the caller aborts', async () => {
    let seen: AbortSignal | undefined;
    const fetchFn = vi.fn(
      (_path: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          seen = init?.signal ?? undefined;
          seen?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const api = createHttpApi(fetchFn as unknown as typeof fetch);
    const caller = new AbortController();

    const call = api.getRun('t', 'r', caller.signal);
    expect(seen?.aborted).toBe(false);
    caller.abort();

    await expect(call).rejects.toMatchObject({ status: 0 });
    expect(seen?.aborted).toBe(true);
  });

  it('does not call at all when the caller has already aborted', async () => {
    let aborted = false;
    const fetchFn = vi.fn(
      (_path: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          aborted = init?.signal?.aborted ?? false;
          reject(new Error('aborted'));
        }),
    );
    const api = createHttpApi(fetchFn as unknown as typeof fetch);
    const caller = new AbortController();
    caller.abort();

    await expect(api.getRun('t', 'r', caller.signal)).rejects.toMatchObject({
      status: 0,
    });
    expect(aborted).toBe(true);
  });

  describe('with a server that never answers', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    const hanging = () =>
      vi.fn(
        (_path: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new Error('aborted')),
            );
          }),
      );

    it('gives up after the timeout and reports no answer', async () => {
      vi.useFakeTimers();
      const api = createHttpApi(hanging() as unknown as typeof fetch, 5000);

      const call = api.getRun('t', 'r');
      const outcome = expect(call).rejects.toMatchObject({ status: 0 });
      await vi.advanceTimersByTimeAsync(4999);
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);

      await outcome;
    });

    it('gives up when the body hangs after the headers came', async () => {
      vi.useFakeTimers();
      let hang: ReadableStreamDefaultController | undefined;
      const stream = new ReadableStream({ start: (c) => (hang = c) });
      const fetchFn = vi.fn(
        (_path: string, init?: RequestInit) =>
          new Promise<Response>((resolve) => {
            const response = new Response(stream);
            init?.signal?.addEventListener('abort', () =>
              hang?.error(new Error('aborted')),
            );
            resolve(response);
          }),
      );
      const api = createHttpApi(fetchFn as unknown as typeof fetch, 5000);

      const call = api.getRun('t', 'r');
      const outcome = expect(call).rejects.toMatchObject({ status: 0 });
      await vi.advanceTimersByTimeAsync(5000);

      await outcome;
    });

    it('does not cut the launch code short at the ordinary timeout', async () => {
      vi.useFakeTimers();
      let answer: (response: Response) => void = () => {};
      let aborted = false;
      const fetchFn = vi.fn(
        (_path: string, init?: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            answer = resolve;
            init?.signal?.addEventListener('abort', () => {
              aborted = true;
              reject(new Error('aborted'));
            });
          }),
      );
      const api = createHttpApi(fetchFn as unknown as typeof fetch, 5000);

      const session = api.createSession('code-1');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(aborted).toBe(false);
      answer(reply(SESSION_BODY));

      await expect(session).resolves.toMatchObject({ token: 't-1' });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('stops its timer when the call ends', async () => {
      vi.useFakeTimers();
      const { api } = apiFor(reply(RUN_BODY));

      await api.getRun('t', 'r');

      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
