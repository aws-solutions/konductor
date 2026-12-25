// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/api';
import {
  RunAlreadyActive,
  RunNeedsTrust,
  RunStartUnsure,
} from '../execution/core/ports';
import {
  NEXT_REQUEST_TIMEOUT_MS,
  ROOT_UNCERTAIN_CODE,
  createNextPorts,
} from './next-http';

// `flow view` waits up to 12 seconds for a person to answer a trust question
// while a Run is open (contract 1.29.0). The page has to wait longer, or it gives
// up on a start that is still being answered and says it does not know whether
// the run started.
const FLOW_VIEW_TRUST_QUESTION_MS = 12_000;
const START_MARGIN_MS = 2_000;

describe('the time the page gives a call', () => {
  it('is longer than the trust question of flow view plus a margin to read the file and start', () => {
    expect(NEXT_REQUEST_TIMEOUT_MS).toBeGreaterThanOrEqual(
      FLOW_VIEW_TRUST_QUESTION_MS + START_MARGIN_MS,
    );
    expect(NEXT_REQUEST_TIMEOUT_MS).toBeGreaterThanOrEqual(15_000);
  });
});

const TOKEN = 'token-1';
const RUN_ID = '20261024-0412-a7b3c';

const DOCUMENT = {
  name: 'hello',
  text: 'format: konductor/1\n',
  hash: 'a'.repeat(64),
  read_only: false,
  view: {
    format: 'konductor/1',
    version: '0.1.0',
    name: 'hello',
    intent: { outcome: 'Add a greeting' },
    params: { goal: { default: 'Say hello' } },
    stages: [
      {
        name: 'draft',
        kind: 'agent',
        agent: 'k-developer',
        range: { line: 7, end_line: 8 },
      },
    ],
  },
  diagnostics: [],
  stage_fields: {
    agent: [{ key: 'name', type: 'name', required: true }],
  },
};

const RUN_ROW = {
  run_id: RUN_ID,
  started_at: '2026-10-24T04:12:05Z',
  status: 'running',
  goal: 'Say hello',
  goal_truncated: false,
};

interface Call {
  path: string;
  init: RequestInit;
}

function serverOf(
  reply: { status?: number; body?: unknown; text?: string } = {},
) {
  const calls: Call[] = [];
  const fetchFn = vi.fn(async (path: unknown, init: unknown) => {
    calls.push({ path: String(path), init: (init ?? {}) as RequestInit });
    const status = reply.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () =>
        reply.text === undefined
          ? reply.body
          : Promise.reject(new SyntaxError('not JSON')),
    } as unknown as Response;
  });
  return { calls, fetchFn: fetchFn as unknown as typeof fetch };
}

function sequenceServerOf(
  replies: readonly { status?: number; body: unknown }[],
) {
  const calls: string[] = [];
  let next = 0;
  const fetchFn = vi.fn(async (path: unknown) => {
    calls.push(String(path));
    const reply = replies[next++] ?? { status: 500, body: {} };
    const status = reply.status ?? 200;
    return new Response(JSON.stringify(reply.body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  return { calls, fetchFn: fetchFn as unknown as typeof fetch };
}

function interruptedCopyServerOf(recovery: unknown, source: unknown) {
  const calls: string[] = [];
  const fetchFn = vi.fn(async (path: unknown) => {
    calls.push(String(path));
    if (calls.length === 1) throw new TypeError('network error');
    const body = calls.length === 2 ? recovery : source;
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  return { calls, fetchFn: fetchFn as unknown as typeof fetch };
}

const headerOf = (call: Call | undefined) =>
  (call?.init.headers as Record<string, string> | undefined)?.Authorization;

describe('createNextPorts, the extra fields of the workflow', () => {
  it('reads them from the workflow of the session', async () => {
    const { calls, fetchFn } = serverOf({ body: DOCUMENT });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const extras = await ports.loadExtras();

    expect(calls[0]?.path).toBe('/api/workflow');
    expect(headerOf(calls[0])).toBe(`Bearer ${TOKEN}`);
    expect(extras.stageFields.agent).toEqual([
      { key: 'name', type: 'name', required: true },
    ]);
    expect(extras.goalDefault).toBe('Say hello');
  });

  it('refuses a reply that does not fit the contract', async () => {
    const { fetchFn } = serverOf({ body: { name: 'hello' } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.loadExtras()).rejects.toThrow(ApiError);
  });
});

describe('createNextPorts, the agents', () => {
  it('lists the agents the server gives', async () => {
    const { calls, fetchFn } = serverOf({
      body: { agents: [{ id: 'k-developer', summary: 'Code' }] },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const agents = await ports.listAgents();

    expect(calls[0]?.path).toBe('/api/agents');
    expect(agents).toEqual([{ id: 'k-developer', summary: 'Code' }]);
  });

  it('refuses a list that is not of agents', async () => {
    const { fetchFn } = serverOf({ body: { agents: ['k-developer'] } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.listAgents()).rejects.toThrow(ApiError);
  });
});

describe('createNextPorts, the library', () => {
  const ready = {
    name: 'library/k-adversarial-pull-request-review',
    title: 'Adversarial pull request review',
    summary: 'Review a pull request.',
    status: 'ready',
  };
  const planned = {
    name: 'library/k-design-doc-creation',
    title: 'Design document creation',
    summary: 'Create a design document.',
    status: 'planned',
    waits: 'The recipe needs multi-turn human input.',
  };

  const detailDocument = {
    ...DOCUMENT,
    name: ready.name,
    read_only: true,
    view: { ...DOCUMENT.view, name: 'k-adversarial-pull-request-review' },
  };
  const copyDocument = (name: string) => ({
    ...DOCUMENT,
    name,
    view: { ...DOCUMENT.view, name },
  });

  function sharedCopyServerOf({ libraryFails = false } = {}) {
    let root = DOCUMENT;
    let copyRequests = 0;
    const calls: string[] = [];
    const fetchFn = vi.fn(async (path: unknown, init: RequestInit = {}) => {
      const requestPath = String(path);
      calls.push(requestPath);
      if (init.method === 'POST') {
        copyRequests += 1;
        if (copyRequests === 1) {
          root = copyDocument('review-copy');
          return new Response(JSON.stringify(root), { status: 200 });
        }
        throw new TypeError('copy refusal reply lost');
      }
      if (requestPath === '/api/workflow') {
        return new Response(JSON.stringify(root), { status: 200 });
      }
      if (requestPath === `/api/library/${encodeURIComponent(ready.name)}`) {
        return new Response(
          JSON.stringify(
            libraryFails
              ? { error: 'The Library source could not be read.' }
              : detailDocument,
          ),
          { status: libraryFails ? 500 : 200 },
        );
      }
      return new Response(JSON.stringify({ error: 'Not found.' }), {
        status: 404,
      });
    }) as unknown as typeof fetch;
    return {
      calls,
      fetchFn,
      editRoot: (text: string) => {
        root = {
          ...copyDocument('review-copy'),
          text,
          hash: 'b'.repeat(64),
        };
      },
    };
  }

  it('lists ready and planned entries', async () => {
    const { calls, fetchFn } = serverOf({
      body: { entries: [ready, planned] },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.listLibrary()).resolves.toEqual([ready, planned]);
    expect(calls[0]?.path).toBe('/api/library');
  });

  it('accepts the list and display limits at their maximum', async () => {
    const entries = Array.from({ length: 100 }, (_, index) => ({
      ...planned,
      name: `library/workflow-${index}`,
      title: 't'.repeat(120),
      summary: 's'.repeat(240),
      waits: 'w'.repeat(240),
    }));
    const { fetchFn } = serverOf({ body: { entries } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.listLibrary()).resolves.toHaveLength(100);
  });

  it('refuses one entry over the list limit', async () => {
    const entries = Array.from({ length: 101 }, (_, index) => ({
      ...ready,
      name: `library/workflow-${index}`,
    }));
    const { fetchFn } = serverOf({ body: { entries } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.listLibrary()).rejects.toThrow(ApiError);
  });

  it.each([
    ['title', { ...ready, title: 't'.repeat(121) }],
    ['summary', { ...ready, summary: 's'.repeat(241) }],
    ['waits', { ...planned, waits: 'w'.repeat(241) }],
  ])('refuses a %s one character over its limit', async (_, entry) => {
    const { fetchFn } = serverOf({ body: { entries: [entry] } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.listLibrary()).rejects.toThrow(ApiError);
  });

  it('refuses duplicate lookup ids', async () => {
    const { fetchFn } = serverOf({
      body: { entries: [ready, { ...ready, title: 'Another row' }] },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.listLibrary()).rejects.toThrow(ApiError);
  });

  it('keeps the trust hint of an entry and of a copy, each with the hash it was read for', async () => {
    const name = 'library/k-adversarial-pull-request-review';
    const entry = serverOf({
      body: { ...detailDocument, trusted: true, can_ask_trust: false },
    });
    const copy = serverOf({
      body: {
        ...copyDocument('review-copy'),
        trusted: false,
        can_ask_trust: true,
      },
    });

    const opened = await createNextPorts(TOKEN, {
      fetchFn: entry.fetchFn,
    }).getLibrary(name);
    const copied = await createNextPorts(TOKEN, {
      fetchFn: copy.fetchFn,
    }).copyLibrary(name, 'review-copy');

    expect(opened.trust).toEqual({
      trusted: true,
      canAsk: false,
      hash: detailDocument.hash,
    });
    expect(copied.trust).toEqual({
      trusted: false,
      canAsk: true,
      hash: copyDocument('review-copy').hash,
    });
  });

  it('knows nothing of trust for a server that leaves the fields out', async () => {
    const name = 'library/k-adversarial-pull-request-review';
    const { fetchFn } = serverOf({ body: detailDocument });

    const opened = await createNextPorts(TOKEN, { fetchFn }).getLibrary(name);

    expect(opened).not.toHaveProperty('trust');
  });

  it('opens a ready entry read-only', async () => {
    const name = 'library/k-adversarial-pull-request-review';
    const { calls, fetchFn } = serverOf({ body: detailDocument });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.getLibrary(name)).resolves.toMatchObject({
      name,
      readOnly: true,
    });
    expect(calls[0]?.path).toBe(`/api/library/${encodeURIComponent(name)}`);
  });

  it('reads the inputs of a ready entry from the same answer it opens, with one request', async () => {
    const name = 'library/k-adversarial-pull-request-review';
    const body = {
      ...detailDocument,
      view: {
        ...detailDocument.view,
        params: {
          goal: { default: 'Review the diff' },
          pr: { required: true },
        },
      },
    };
    const { calls, fetchFn } = serverOf({ body });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const opened = await ports.getLibrary(name);

    expect(calls).toHaveLength(1);
    expect(opened.extras.goalDefault).toBe('Review the diff');
    expect(opened.extras.params?.map((param) => param.name)).toEqual(['pr']);
  });

  it('copies a ready entry under the requested name', async () => {
    const name = 'library/k-adversarial-pull-request-review';
    const { calls, fetchFn } = serverOf({ body: copyDocument('review-copy') });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.copyLibrary(name, 'review-copy')).resolves.toMatchObject(
      { name: 'review-copy', readOnly: false },
    );
    expect(calls[0]?.path).toBe(
      `/api/library/${encodeURIComponent(name)}/copy`,
    );
    expect(calls[0]?.init).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ as: 'review-copy' }),
    });
  });

  it('blocks when another tab edited the target before a lost refusal', async () => {
    const server = sharedCopyServerOf();
    const tabA = createNextPorts(TOKEN, { fetchFn: server.fetchFn });
    const tabB = createNextPorts(TOKEN, { fetchFn: server.fetchFn });
    await tabB.copyLibrary(ready.name, 'review-copy');
    server.editRoot(`${detailDocument.text}# edited by tab B\n`);

    const failure = await tabA
      .copyLibrary(ready.name, 'review-copy')
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe(ROOT_UNCERTAIN_CODE);
    expect(server.calls).toContain(
      `/api/library/${encodeURIComponent(ready.name)}`,
    );
  });

  it('accepts another tab unedited copy after a lost refusal', async () => {
    const server = sharedCopyServerOf();
    const tabA = createNextPorts(TOKEN, { fetchFn: server.fetchFn });
    const tabB = createNextPorts(TOKEN, { fetchFn: server.fetchFn });
    await tabB.copyLibrary(ready.name, 'review-copy');

    await expect(
      tabA.copyLibrary(ready.name, 'review-copy'),
    ).resolves.toMatchObject({
      name: 'review-copy',
      text: detailDocument.text,
    });
    expect(server.calls).toContain(
      `/api/library/${encodeURIComponent(ready.name)}`,
    );
  });

  it('blocks when the Library source cannot be read during reconciliation', async () => {
    const server = sharedCopyServerOf({ libraryFails: true });
    const tabA = createNextPorts(TOKEN, { fetchFn: server.fetchFn });
    const tabB = createNextPorts(TOKEN, { fetchFn: server.fetchFn });
    await tabB.copyLibrary(ready.name, 'review-copy');

    const failure = await tabA
      .copyLibrary(ready.name, 'review-copy')
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe(ROOT_UNCERTAIN_CODE);
  });

  it('recovers a committed copy after an unreadable success body', async () => {
    let root = 'hello';
    const calls: string[] = [];
    const fetchFn = vi.fn(async (path: unknown, init: RequestInit = {}) => {
      calls.push(String(path));
      if (init.method === 'POST') {
        root = 'review-copy';
        return new Response(JSON.stringify({ copied: true }), { status: 200 });
      }
      if (String(path).startsWith('/api/library/')) {
        return new Response(JSON.stringify(detailDocument), { status: 200 });
      }
      return new Response(JSON.stringify(copyDocument(root)), {
        status: 200,
      });
    }) as unknown as typeof fetch;
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(
      ports.copyLibrary(ready.name, 'review-copy'),
    ).resolves.toMatchObject({ name: 'review-copy', readOnly: false });
    expect(root).toBe('review-copy');
    expect(calls).toEqual([
      `/api/library/${encodeURIComponent(ready.name)}/copy`,
      '/api/workflow',
      `/api/library/${encodeURIComponent(ready.name)}`,
    ]);
  });

  it('recovers when a committed copy response body fails to read', async () => {
    let root = 'hello';
    const calls: string[] = [];
    const fetchFn = vi.fn(async (path: unknown, init: RequestInit = {}) => {
      calls.push(String(path));
      if (init.method === 'POST') {
        root = 'review-copy';
        return {
          ok: true,
          status: 200,
          json: () => Promise.reject(new TypeError('body stream failed')),
        } as Response;
      }
      if (String(path).startsWith('/api/library/')) {
        return new Response(JSON.stringify(detailDocument), { status: 200 });
      }
      return new Response(JSON.stringify(copyDocument(root)), { status: 200 });
    }) as unknown as typeof fetch;
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(
      ports.copyLibrary(ready.name, 'review-copy'),
    ).resolves.toMatchObject({ name: 'review-copy', readOnly: false });
    expect(root).toBe('review-copy');
    expect(calls).toEqual([
      `/api/library/${encodeURIComponent(ready.name)}/copy`,
      '/api/workflow',
      `/api/library/${encodeURIComponent(ready.name)}`,
    ]);
  });

  it.each([500, 408, 429])(
    'reconciles a committed copy after status %i',
    async (status) => {
      const { calls, fetchFn } = sequenceServerOf([
        { status, body: { error: 'Reply lost.' } },
        { body: copyDocument('review-copy') },
        { body: detailDocument },
      ]);
      const ports = createNextPorts(TOKEN, { fetchFn });

      await expect(
        ports.copyLibrary(ready.name, 'review-copy'),
      ).resolves.toMatchObject({ name: 'review-copy' });
      expect(calls[1]).toBe('/api/workflow');
    },
  );

  it.each([500, 408, 429])(
    'blocks an unconfirmed copy after status %i',
    async (status) => {
      const { calls, fetchFn } = sequenceServerOf([
        { status, body: { error: 'Reply lost.' } },
        { body: DOCUMENT },
      ]);
      const ports = createNextPorts(TOKEN, { fetchFn });

      const failure = await ports
        .copyLibrary(ready.name, 'review-copy')
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(ApiError);
      expect((failure as ApiError).code).toBe(ROOT_UNCERTAIN_CODE);
      expect(calls[1]).toBe('/api/workflow');
    },
  );

  it('reconciles a committed copy after the server does not answer', async () => {
    const { calls, fetchFn } = interruptedCopyServerOf(
      copyDocument('review-copy'),
      detailDocument,
    );
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(
      ports.copyLibrary(ready.name, 'review-copy'),
    ).resolves.toMatchObject({ name: 'review-copy' });
    expect(calls[1]).toBe('/api/workflow');
  });

  it('blocks an unconfirmed copy after the server does not answer', async () => {
    const { calls, fetchFn } = interruptedCopyServerOf(
      DOCUMENT,
      detailDocument,
    );
    const ports = createNextPorts(TOKEN, { fetchFn });

    const failure = await ports
      .copyLibrary(ready.name, 'review-copy')
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe(ROOT_UNCERTAIN_CODE);
    expect(calls[1]).toBe('/api/workflow');
  });

  it('leaves a clear copy refusal as an ordinary failure', async () => {
    const { calls, fetchFn } = sequenceServerOf([
      { status: 409, body: { error: 'Name exists.', code: 'conflict' } },
    ]);
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(
      ports.copyLibrary(ready.name, 'review-copy'),
    ).rejects.toMatchObject({ status: 409, code: 'conflict' });
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['the recovery read fails', { status: 500, body: { error: 'Failed.' } }],
    ['another workflow is open', { body: DOCUMENT }],
  ])('blocks after an unreadable copy when %s', async (_, recovery) => {
    const { fetchFn } = sequenceServerOf([
      { body: { copied: true } },
      recovery,
    ]);
    const ports = createNextPorts(TOKEN, { fetchFn });

    const failure = await ports
      .copyLibrary(ready.name, 'review-copy')
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe(ROOT_UNCERTAIN_CODE);
  });

  it.each([
    ['an editable detail', { ...detailDocument, read_only: false }],
    ['another detail name', { ...detailDocument, name: 'library/another' }],
    ['no parsed view', { ...detailDocument, view: null }],
    ['a null hash', { ...detailDocument, hash: null }],
    ['a malformed hash', { ...detailDocument, hash: 'not-a-hash' }],
    [
      'a mismatched view name',
      { ...detailDocument, view: { ...detailDocument.view, name: 'other' } },
    ],
  ])('refuses a detail with %s', async (_, document) => {
    const { fetchFn } = serverOf({ body: document });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.getLibrary(ready.name)).rejects.toThrow(ApiError);
  });

  it.each([
    ['a read-only flag', { ...copyDocument('review-copy'), read_only: true }],
    ['a null hash', { ...copyDocument('review-copy'), hash: null }],
    ['a malformed hash', { ...copyDocument('review-copy'), hash: 'bad' }],
    [
      'a mismatched view name',
      {
        ...copyDocument('review-copy'),
        view: { ...DOCUMENT.view, name: 'other' },
      },
    ],
  ])('reconciles a copy with %s', async (_, badCopy) => {
    const { calls, fetchFn } = sequenceServerOf([
      { body: badCopy },
      { body: copyDocument('review-copy') },
      { body: detailDocument },
    ]);
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(
      ports.copyLibrary(ready.name, 'review-copy'),
    ).resolves.toMatchObject({ name: 'review-copy' });
    expect(calls[1]).toBe('/api/workflow');
  });

  it.each([
    ['a ready entry with waits', { ...ready, waits: 'No reason.' }],
    ['a planned entry without waits', { ...planned, waits: undefined }],
    ['a multiline title', { ...ready, title: 'One\nTwo' }],
    ['a multiline reason', { ...planned, waits: 'One\nTwo' }],
    ['an unknown status', { ...ready, status: 'retired' }],
    ['an empty summary', { ...ready, summary: '' }],
  ])('refuses %s', async (_, entry) => {
    const { fetchFn } = serverOf({ body: { entries: [entry] } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.listLibrary()).rejects.toThrow(ApiError);
  });
});

describe('createNextPorts, creating a workflow', () => {
  const TEXT = 'format: konductor/1\nname: my-workflow\nversion: 0.1.0\n';
  const created = {
    ...DOCUMENT,
    name: 'my-workflow',
    text: TEXT,
    view: { ...DOCUMENT.view, name: 'my-workflow' },
  };

  it('posts the name and the text and opens the new root', async () => {
    const { calls, fetchFn } = serverOf({ body: created });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(
      ports.createWorkflow('my-workflow', TEXT),
    ).resolves.toMatchObject({ name: 'my-workflow', readOnly: false });
    expect(calls[0]?.path).toBe('/api/workflows');
    expect(calls[0]?.init).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ name: 'my-workflow', text: TEXT }),
    });
  });

  it('refuses a reply whose root is another workflow', async () => {
    const { fetchFn } = serverOf({ body: created });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.createWorkflow('other-name', TEXT)).rejects.toThrow(
      ApiError,
    );
  });

  it.each([400, 409, 413, 422])(
    'passes a refusal of status %i through with the server sentence',
    async (status) => {
      const { calls, fetchFn } = serverOf({
        status,
        body: { error: 'The workflow has errors.', code: 'invalid_workflow' },
      });
      const ports = createNextPorts(TOKEN, { fetchFn });

      const failure = await ports
        .createWorkflow('my-workflow', TEXT)
        .catch((error: unknown) => error);
      expect((failure as ApiError).message).toBe('The workflow has errors.');
      expect((failure as ApiError).code).toBe('invalid_workflow');
      expect(calls).toHaveLength(1);
    },
  );

  it.each([500, 408, 429])(
    'reconciles a committed create after status %i',
    async (status) => {
      const { calls, fetchFn } = sequenceServerOf([
        { status, body: { error: 'Reply lost.' } },
        { body: created },
      ]);
      const ports = createNextPorts(TOKEN, { fetchFn });

      await expect(
        ports.createWorkflow('my-workflow', TEXT),
      ).resolves.toMatchObject({ name: 'my-workflow', text: TEXT });
      expect(calls).toEqual(['/api/workflows', '/api/workflow']);
    },
  );

  it.each([500, 408, 429])(
    'blocks a create whose root has other bytes after status %i',
    async (status) => {
      const { fetchFn } = sequenceServerOf([
        { status, body: { error: 'Reply lost.' } },
        { body: { ...created, text: `${TEXT}# edited elsewhere\n` } },
      ]);
      const ports = createNextPorts(TOKEN, { fetchFn });

      const failure = await ports
        .createWorkflow('my-workflow', TEXT)
        .catch((error: unknown) => error);
      expect((failure as ApiError).code).toBe(ROOT_UNCERTAIN_CODE);
      expect((failure as ApiError).message).toMatch(
        /The recipe may have been created/,
      );
    },
  );

  it('blocks when the root read fails during reconciliation', async () => {
    const { fetchFn } = sequenceServerOf([
      { status: 500, body: { error: 'Reply lost.' } },
      { status: 500, body: { error: 'The root could not be read.' } },
    ]);
    const ports = createNextPorts(TOKEN, { fetchFn });

    const failure = await ports
      .createWorkflow('my-workflow', TEXT)
      .catch((error: unknown) => error);
    expect((failure as ApiError).code).toBe(ROOT_UNCERTAIN_CODE);
  });

  it('reconciles a committed create after the server does not answer', async () => {
    const { calls, fetchFn } = interruptedCopyServerOf(created, created);
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(
      ports.createWorkflow('my-workflow', TEXT),
    ).resolves.toMatchObject({ name: 'my-workflow' });
    expect(calls).toEqual(['/api/workflows', '/api/workflow']);
  });

  it('recovers a committed create after an unreadable success body', async () => {
    const calls: string[] = [];
    const fetchFn = vi.fn(async (path: unknown, init: RequestInit = {}) => {
      calls.push(String(path));
      if (init.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: () => Promise.reject(new TypeError('body stream failed')),
        } as Response;
      }
      return new Response(JSON.stringify(created), { status: 200 });
    }) as unknown as typeof fetch;
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(
      ports.createWorkflow('my-workflow', TEXT),
    ).resolves.toMatchObject({ name: 'my-workflow', readOnly: false });
    expect(calls).toEqual(['/api/workflows', '/api/workflow']);
  });
});

describe('createNextPorts, the past runs', () => {
  it('lists the runs the server gives', async () => {
    const { calls, fetchFn } = serverOf({ body: { runs: [RUN_ROW] } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const runs = await ports.listRuns(new AbortController().signal);

    expect(calls[0]?.path).toBe('/api/runs');
    expect(runs).toEqual([RUN_ROW]);
  });

  it.each([
    ['a time', { finished_at: '2026-10-24T04:12:49Z', harness: 'codex' }],
    ['null while it runs', { finished_at: null, harness: 'kiro-cli' }],
  ])('keeps the end and harness of a run whose end is %s', async (_, more) => {
    const { fetchFn } = serverOf({ body: { runs: [{ ...RUN_ROW, ...more }] } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const [run] = await ports.listRuns(new AbortController().signal);

    expect(run).toEqual({ ...RUN_ROW, ...more });
  });

  // An older server lists neither field. A null end would mean the run is
  // running, and would hide the note to open a run for its length.
  it('leaves the end and harness out of a row that has neither', async () => {
    const { fetchFn } = serverOf({ body: { runs: [RUN_ROW] } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const [run] = await ports.listRuns(new AbortController().signal);

    expect(run).not.toHaveProperty('finished_at');
    expect(run).not.toHaveProperty('harness');
  });

  it.each([
    ['an end that is not a time or null', { ...RUN_ROW, finished_at: 12 }],
    ['an empty harness', { ...RUN_ROW, harness: '' }],
    ['a harness that is not text', { ...RUN_ROW, harness: null }],
    ['a status it does not know', { ...RUN_ROW, status: 'paused' }],
    ['no start time', { ...RUN_ROW, started_at: undefined }],
    ['no goal', { ...RUN_ROW, goal: undefined }],
    ['no goal_truncated', { ...RUN_ROW, goal_truncated: undefined }],
  ])('refuses a run with %s', async (_, run) => {
    const { fetchFn } = serverOf({ body: { runs: [run] } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.listRuns(new AbortController().signal)).rejects.toThrow(
      ApiError,
    );
  });
});

describe('createNextPorts, the start of a run', () => {
  const signal = () => new AbortController().signal;

  it('sends the goal and the params, and gives back the run id', async () => {
    const { calls, fetchFn } = serverOf({
      status: 202,
      body: { run_id: RUN_ID },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const runId = await ports.startRun(
      'hello',
      { goal: 'Add a greeting', diff_input: 'the.diff' },
      signal(),
    );

    expect(runId).toBe(RUN_ID);
    expect(calls[0]?.path).toBe('/api/run');
    expect(calls[0]?.init.method).toBe('POST');
    expect(headerOf(calls[0])).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      name: 'hello',
      params: { goal: 'Add a greeting', diff_input: 'the.diff' },
    });
  });

  it('follows the run the server already has', async () => {
    const { fetchFn } = serverOf({
      status: 409,
      body: {
        error: 'A run is already active.',
        code: 'already_running',
        run_id: RUN_ID,
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const failed = await ports
      .startRun('hello', { goal: 'Add a greeting' }, signal())
      .catch((error: unknown) => error);

    expect(failed).toBeInstanceOf(RunAlreadyActive);
    expect((failed as RunAlreadyActive).runId).toBe(RUN_ID);
  });

  it.each([
    ['a run id that is not a run id', { run_id: '../etc/passwd' }],
    ['no run id', {}],
  ])('follows no run when the 409 carries %s', async (_, extra) => {
    const { fetchFn } = serverOf({
      status: 409,
      body: { error: 'Busy.', code: 'already_running', ...extra },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const failed = await ports
      .startRun('hello', { goal: 'Add a greeting' }, signal())
      .catch((error: unknown) => error);

    expect(failed).toBeInstanceOf(ApiError);
    expect((failed as ApiError).runId).toBeUndefined();
  });

  it('asks for trust with the server fix', async () => {
    const fix =
      'Run `konductor flow trust hello` in a terminal, then try again.';
    const { fetchFn } = serverOf({
      status: 409,
      body: {
        error:
          'This recipe is not trusted yet, and flow view cannot ask in its terminal.',
        code: 'trust_required',
        reason: 'timed_out',
        fix,
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const failed = await ports
      .startRun('hello', { goal: 'Add a greeting' }, signal())
      .catch((error: unknown) => error);

    expect(failed).toBeInstanceOf(RunNeedsTrust);
    expect((failed as RunNeedsTrust).fix).toBe(fix);
    expect((failed as RunNeedsTrust).declined).toBe(false);
    expect((failed as RunNeedsTrust).reason).toBe('timed_out');
  });

  it('asks for trust with no reason from a server that sends none', async () => {
    const fix =
      'Run `konductor flow trust hello` in a terminal, then try again.';
    const { fetchFn } = serverOf({
      status: 409,
      body: { error: 'Not trusted.', code: 'trust_required', fix },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const failed = await ports
      .startRun('hello', { goal: 'Add a greeting' }, signal())
      .catch((error: unknown) => error);

    expect(failed).toBeInstanceOf(RunNeedsTrust);
    expect((failed as RunNeedsTrust).reason).toBeUndefined();
  });

  it('asks for trust, marked as declined, when the person said no and the server gives the fix', async () => {
    const fix =
      'Run `konductor flow trust hello` in a terminal, then try again.';
    const { fetchFn } = serverOf({
      status: 409,
      body: {
        error:
          'You did not answer yes in the flow view terminal, so it will not ask again until flow view restarts.',
        code: 'trust_declined',
        reason: 'declined',
        fix,
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const failed = await ports
      .startRun('hello', { goal: 'Add a greeting' }, signal())
      .catch((error: unknown) => error);

    expect(failed).toBeInstanceOf(RunNeedsTrust);
    expect((failed as RunNeedsTrust).fix).toBe(fix);
    expect((failed as RunNeedsTrust).declined).toBe(true);
    expect((failed as RunNeedsTrust).reason).toBe('declined');
  });

  it('leaves a trust_declined with no fix, from an older server, a plain failure', async () => {
    const { fetchFn } = serverOf({
      status: 409,
      body: {
        error:
          'You did not answer yes to this workflow in the terminal of flow view.',
        code: 'trust_declined',
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const failed = await ports
      .startRun('hello', { goal: 'Add a greeting' }, signal())
      .catch((error: unknown) => error);

    expect(failed).toBeInstanceOf(ApiError);
    expect(failed).not.toBeInstanceOf(RunNeedsTrust);
    expect((failed as ApiError).code).toBe('trust_declined');
  });

  it('says what the server said about params it refused', async () => {
    const { fetchFn } = serverOf({
      status: 422,
      body: {
        error: 'The workflow does not declare the param "branch".',
        code: 'bad_params',
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(
      ports.startRun(
        'hello',
        { goal: 'Add a greeting', branch: 'main' },
        signal(),
      ),
    ).rejects.toThrow('does not declare the param "branch"');
  });

  it('is unsure when the server does not answer', async () => {
    const fetchFn = vi.fn(() =>
      Promise.reject(new Error('socket closed')),
    ) as unknown as typeof fetch;
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(
      ports.startRun('hello', { goal: 'Add a greeting' }, signal()),
    ).rejects.toThrow(RunStartUnsure);
  });

  it('is unsure when the accepted run has a reply it cannot read', async () => {
    const { fetchFn } = serverOf({ status: 202, body: { run_id: 7 } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(
      ports.startRun('hello', { goal: 'Add a greeting' }, signal()),
    ).rejects.toThrow(/may have started/);
  });

  it('tells the page when the server no longer knows the session', async () => {
    const { fetchFn } = serverOf({
      status: 401,
      body: { error: 'The session is gone.' },
    });
    const lost = vi.fn();
    const ports = createNextPorts(TOKEN, { fetchFn, onSessionLost: lost });

    await expect(
      ports.startRun('hello', { goal: 'Add a greeting' }, signal()),
    ).rejects.toThrow(/Start `flow view` again/);
    expect(lost).toHaveBeenCalledTimes(1);
  });
});

describe('createNextPorts, the checks of a run', () => {
  const signal = () => new AbortController().signal;

  it('reads the state of each check of the run', async () => {
    const { calls, fetchFn } = serverOf({
      body: {
        run: {
          run_id: RUN_ID,
          checks: { 'readme-exists': 'verified', 'tests-pass': 'deferred' },
        },
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const states = await ports.readChecks(RUN_ID, signal());

    expect(calls[0]?.path).toBe(`/api/runs/${RUN_ID}`);
    expect(headerOf(calls[0])).toBe(`Bearer ${TOKEN}`);
    expect(states).toEqual({
      'readme-exists': 'verified',
      'tests-pass': 'deferred',
    });
  });

  it('reads an empty map for a workflow that declares no check', async () => {
    const { fetchFn } = serverOf({ body: { run: { checks: {} } } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    expect(await ports.readChecks(RUN_ID, signal())).toEqual({});
  });

  it('keeps a state it does not know, for the view to judge', async () => {
    const { fetchFn } = serverOf({
      body: { run: { checks: { 'readme-exists': 'reported' } } },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    expect(await ports.readChecks(RUN_ID, signal())).toEqual({
      'readme-exists': 'reported',
    });
  });

  it.each([
    ['no checks at all', { run: { run_id: RUN_ID } }],
    ['checks that are not a mapping', { run: { checks: [] } }],
    ['a state that is not a string', { run: { checks: { a: 1 } } }],
    ['no run', { checks: {} }],
  ])('refuses a reply with %s', async (_, body) => {
    const { fetchFn } = serverOf({ body });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.readChecks(RUN_ID, signal())).rejects.toThrow(ApiError);
  });
});

describe('createNextPorts, the state of a run', () => {
  const signal = () => new AbortController().signal;

  const RUNNING = {
    run: {
      run_id: RUN_ID,
      status: 'running',
      exit_code: null,
      finished_at: null,
      order: ['draft', 'review'],
      stages: { draft: { status: 'running' }, review: { status: 'pending' } },
      checks: {},
    },
  };

  it('reads the status of the run and of each of its stages', async () => {
    const { calls, fetchFn } = serverOf({ body: RUNNING });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const reply = await ports.readRunState(RUN_ID, signal());

    expect(calls[0]?.path).toBe(`/api/runs/${RUN_ID}`);
    expect(headerOf(calls[0])).toBe(`Bearer ${TOKEN}`);
    expect(reply).toEqual({
      ok: true,
      state: {
        status: 'running',
        order: ['draft', 'review'],
        stages: { draft: { status: 'running' }, review: { status: 'pending' } },
        exitCode: null,
      },
    });
  });

  it('reads the pass, the earlier passes and the detail of a stage of a loop body', async () => {
    const { fetchFn } = serverOf({
      body: {
        run: {
          ...RUNNING.run,
          stages: {
            draft: {
              status: 'running',
              iteration: 2,
              passes: [
                { iteration: 1, status: 'passed', reason: null, detail: null },
              ],
            },
            review: {
              status: 'blocked',
              reason: 'LOOP_EXHAUSTED',
              detail: 'Last pass ended with CHECK_FAILED.',
              iteration: 2,
              passes: [
                {
                  iteration: 1,
                  status: 'blocked',
                  reason: 'CHECK_FAILED',
                  detail: null,
                },
                { iteration: 21, status: 'blocked', reason: 'CHECK_FAILED' },
                { iteration: 1, status: 'running' },
              ],
            },
          },
        },
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const reply = await ports.readRunState(RUN_ID, signal());

    expect(reply).toMatchObject({
      ok: true,
      state: {
        stages: {
          draft: { iteration: 2, passes: [{ iteration: 1, status: 'passed' }] },
          review: {
            detail: 'Last pass ended with CHECK_FAILED.',
            iteration: 2,
            // A pass this page cannot read is left out.
            passes: [
              { iteration: 1, status: 'blocked', reason: 'CHECK_FAILED' },
            ],
          },
        },
      },
    });
  });

  it('reads input_open and its end on a running stage only', async () => {
    const { fetchFn } = serverOf({
      body: {
        run: {
          ...RUNNING.run,
          stages: {
            draft: {
              status: 'running',
              input_open: true,
              input_ends_at: '2026-10-24T04:42:05Z',
            },
            review: { status: 'pending', input_open: true },
          },
        },
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const reply = await ports.readRunState(RUN_ID, signal());

    expect(reply).toMatchObject({
      ok: true,
      state: {
        stages: {
          draft: {
            status: 'running',
            inputOpen: true,
            inputEndsAt: Date.parse('2026-10-24T04:42:05Z'),
          },
          review: { status: 'pending' },
        },
      },
    });
    expect(reply.ok && reply.state.stages.review).toEqual({
      status: 'pending',
    });
  });

  it('reads the end of a run and when it ended', async () => {
    const { fetchFn } = serverOf({
      body: {
        run: {
          ...RUNNING.run,
          status: 'passed',
          exit_code: 0,
          finished_at: '2026-10-24T04:12:49Z',
          stages: { draft: { status: 'passed' }, review: { status: 'passed' } },
        },
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const reply = await ports.readRunState(RUN_ID, signal());

    expect(reply).toMatchObject({
      ok: true,
      state: {
        status: 'passed',
        exitCode: 0,
        finishedAt: Date.parse('2026-10-24T04:12:49Z'),
      },
    });
  });

  it('reads the reason of a blocked stage', async () => {
    const { fetchFn } = serverOf({
      body: {
        run: {
          ...RUNNING.run,
          status: 'halted',
          exit_code: 1,
          stages: {
            draft: { status: 'passed' },
            review: { status: 'blocked', reason: 'RESULT_MISSING' },
          },
        },
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const reply = await ports.readRunState(RUN_ID, signal());

    expect(reply).toMatchObject({
      ok: true,
      state: {
        stages: { review: { status: 'blocked', reason: 'RESULT_MISSING' } },
      },
    });
  });

  it('keeps the paths of a passed stage, and drops the empty list of the rest', async () => {
    const { fetchFn } = serverOf({
      body: {
        run: {
          ...RUNNING.run,
          stages: {
            draft: { status: 'passed', outputs: ['PLAN.md'] },
            review: { status: 'running', outputs: [] },
          },
        },
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const reply = await ports.readRunState(RUN_ID, signal());

    expect(reply).toMatchObject({
      ok: true,
      state: {
        stages: {
          draft: { status: 'passed', outputs: ['PLAN.md'] },
          review: { status: 'running' },
        },
      },
    });
    expect(reply.ok && reply.state.stages.review).not.toHaveProperty('outputs');
  });

  it.each([
    ['no run', { status: 'running' }],
    [
      'a status it does not know',
      { run: { ...RUNNING.run, status: 'queued' } },
    ],
    ['no order', { run: { ...RUNNING.run, order: undefined } }],
    ['no stages', { run: { ...RUNNING.run, stages: undefined } }],
    [
      'an order naming a stage the stages have not got',
      { run: { ...RUNNING.run, order: ['draft', 'gone'] } },
    ],
    [
      'a stage state it does not know',
      {
        run: {
          ...RUNNING.run,
          stages: { ...RUNNING.run.stages, draft: { status: 'queued' } },
        },
      },
    ],
    [
      'an exit code that is neither a number nor null',
      { run: { ...RUNNING.run, exit_code: 'none' } },
    ],
    [
      'stage paths that are not a list',
      {
        run: {
          ...RUNNING.run,
          stages: {
            draft: { status: 'passed', outputs: 'PLAN.md' },
            review: { status: 'pending' },
          },
        },
      },
    ],
    [
      'a stage path that is not text',
      {
        run: {
          ...RUNNING.run,
          stages: {
            draft: { status: 'passed', outputs: [7] },
            review: { status: 'pending' },
          },
        },
      },
    ],
  ])('refuses a reply with %s', async (_what, body) => {
    const { fetchFn } = serverOf({ body });
    const ports = createNextPorts(TOKEN, { fetchFn });

    expect(await ports.readRunState(RUN_ID, signal())).toMatchObject({
      ok: false,
      status: 200,
    });
  });

  it('gives the status and the sentence of an answer that carried no run', async () => {
    const { fetchFn } = serverOf({
      status: 404,
      body: { code: 'not_found', error: 'There is no such run.' },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    expect(await ports.readRunState(RUN_ID, signal())).toEqual({
      ok: false,
      status: 404,
      message: 'There is no such run.',
    });
  });
});

describe('createNextPorts, the harness of a run', () => {
  const signal = () => new AbortController().signal;

  it('reads the harness the run used from the run itself', async () => {
    const { fetchFn, calls } = serverOf({
      body: { run: { run_id: RUN_ID, harness: 'claude-code', checks: {} } },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const harness = await ports.readRunHarness(RUN_ID, signal());

    expect(calls[0]?.path).toBe(`/api/runs/${RUN_ID}`);
    expect(headerOf(calls[0])).toBe(`Bearer ${TOKEN}`);
    expect(harness).toBe('claude-code');
  });

  it('keeps a harness the contract does not name yet', async () => {
    const { fetchFn } = serverOf({ body: { run: { harness: 'later-cli' } } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    expect(await ports.readRunHarness(RUN_ID, signal())).toBe('later-cli');
  });

  it.each([
    ['no harness at all', { run: { run_id: RUN_ID } }],
    ['a harness that is not a string', { run: { harness: 7 } }],
    ['an empty harness', { run: { harness: '' } }],
    ['no run', { harness: 'kiro-cli' }],
  ])('refuses a reply with %s', async (_what, body) => {
    const { fetchFn } = serverOf({ body });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.readRunHarness(RUN_ID, signal())).rejects.toThrow(
      ApiError,
    );
  });
});

describe('createNextPorts, the params of a run', () => {
  const signal = () => new AbortController().signal;

  it('reads every param value the run started with', async () => {
    const params = { goal: 'Add a greeting', feature: 'CSV export' };
    const { fetchFn, calls } = serverOf({ body: { run: { params } } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    expect(await ports.readRunParams(RUN_ID, signal())).toEqual(params);
    expect(calls[0]?.path).toBe(`/api/runs/${RUN_ID}`);
    expect(headerOf(calls[0])).toBe(`Bearer ${TOKEN}`);
  });

  it('gives none for a run an older server sends without params', async () => {
    const { fetchFn } = serverOf({ body: { run: { run_id: RUN_ID } } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    expect(await ports.readRunParams(RUN_ID, signal())).toBeUndefined();
  });

  it.each([
    ['params that are a list', { run: { params: ['goal'] } }],
    ['a value that is not a string', { run: { params: { goal: 7 } } }],
  ])('refuses a reply with %s', async (_what, body) => {
    const { fetchFn } = serverOf({ body });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.readRunParams(RUN_ID, signal())).rejects.toThrow(
      ApiError,
    );
  });
});

describe('createNextPorts, the file a run used', () => {
  const signal = () => new AbortController().signal;

  it('reads the text and the changed flag of the run', async () => {
    const { fetchFn, calls } = serverOf({
      body: { text: 'format: konductor/1\n', changed: true },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const answer = await ports.readRunWorkflow(RUN_ID, signal());

    expect(calls[0]?.path).toBe(`/api/runs/${RUN_ID}/workflow`);
    expect(headerOf(calls[0])).toBe(`Bearer ${TOKEN}`);
    expect(answer).toEqual({ text: 'format: konductor/1\n', changed: true });
  });

  it('rejects with the code of a run that kept no copy', async () => {
    const { fetchFn } = serverOf({
      status: 404,
      body: {
        error: 'This run did not keep a copy of its workflow.',
        code: 'workflow_not_kept',
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.readRunWorkflow(RUN_ID, signal())).rejects.toMatchObject(
      { status: 404, code: 'workflow_not_kept' },
    );
  });

  it.each([
    ['no text', { changed: false }],
    ['a text that is not a string', { text: 7, changed: false }],
    ['no changed flag', { text: 'x' }],
    ['a changed flag that is not a boolean', { text: 'x', changed: 'yes' }],
  ])('refuses a reply with %s', async (_what, body) => {
    const { fetchFn } = serverOf({ body });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.readRunWorkflow(RUN_ID, signal())).rejects.toThrow(
      ApiError,
    );
  });
});

describe('createNextPorts, the output a stage kept', () => {
  const signal = () => new AbortController().signal;

  it('reads the stage of the run from the offset and parses the answer', async () => {
    const { fetchFn, calls } = serverOf({
      body: {
        size: 40,
        next_offset: 40,
        records: [{ kind: 'final', text: 'Done.' }],
        finished: true,
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const answer = await ports.readStageOutput(RUN_ID, 'a b/c', 12, signal());

    expect(calls[0]?.path).toBe(
      `/api/runs/${RUN_ID}/stages/a%20b%2Fc/output?offset=12`,
    );
    expect(headerOf(calls[0])).toBe(`Bearer ${TOKEN}`);
    expect(answer).toEqual({
      size: 40,
      nextOffset: 40,
      records: [{ kind: 'final', text: 'Done.' }],
      finished: true,
    });
  });

  it('rejects with the code of a stage that kept no output', async () => {
    const { fetchFn } = serverOf({
      status: 404,
      body: { error: 'This stage kept no output.', code: 'no_output' },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(
      ports.readStageOutput(RUN_ID, 'draft', 0, signal()),
    ).rejects.toMatchObject({ status: 404, code: 'no_output' });
  });
});

describe('createNextPorts, the ask to stop a run', () => {
  const signal = () => new AbortController().signal;

  it('posts an empty body to the stop of the run and reads 202 as requested', async () => {
    const { calls, fetchFn } = serverOf({
      status: 202,
      body: { run: { run_id: RUN_ID, status: 'running' } },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const answer = await ports.stopRun(RUN_ID, signal());

    expect(calls[0]?.path).toBe(`/api/runs/${RUN_ID}/stop`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({});
    expect(headerOf(calls[0])).toBe(`Bearer ${TOKEN}`);
    expect(answer).toBe('requested');
  });

  it('reads a 409 not_running as an answer, not a failure', async () => {
    const { fetchFn } = serverOf({
      status: 409,
      body: {
        error: 'The run is not running, so there is nothing to stop.',
        code: 'not_running',
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.stopRun(RUN_ID, signal())).resolves.toBe('not_running');
  });

  it.each([
    [409, 'conflict', 'Another call holds the workspace.'],
    [404, 'not_found', 'There is no run with this id.'],
  ])(
    'rejects a %i %s with the sentence of the server',
    async (status, code, error) => {
      const { fetchFn } = serverOf({ status, body: { error, code } });
      const ports = createNextPorts(TOKEN, { fetchFn });

      await expect(ports.stopRun(RUN_ID, signal())).rejects.toMatchObject({
        status,
        code,
        message: error,
      });
    },
  );
});

describe('createNextPorts, the ask to resume a run', () => {
  const signal = () => new AbortController().signal;
  const NEW_ID = '20261024-0501-k3m9q';

  it('posts an empty body to the resume of the run and reads the new run', async () => {
    const { calls, fetchFn } = serverOf({
      status: 202,
      body: { run_id: NEW_ID, resumed_from: RUN_ID },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const answer = await ports.resumeRun(RUN_ID, signal());

    expect(calls[0]?.path).toBe(`/api/runs/${RUN_ID}/resume`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({});
    expect(headerOf(calls[0])).toBe(`Bearer ${TOKEN}`);
    expect(answer).toEqual({ runId: NEW_ID, resumedFrom: RUN_ID });
  });

  it('keeps the reason of a cannot_resume refusal', async () => {
    const { fetchFn } = serverOf({
      status: 409,
      body: {
        error: 'The output `DRAFT.md` of stage `write` changed.',
        code: 'cannot_resume',
        reason: 'outputs_changed',
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.resumeRun(RUN_ID, signal())).rejects.toMatchObject({
      status: 409,
      code: 'cannot_resume',
      reason: 'outputs_changed',
    });
  });

  it('reads a 202 it cannot read as unsure, since the run may be going', async () => {
    const { fetchFn } = serverOf({ status: 202, body: { run_id: NEW_ID } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.resumeRun(RUN_ID, signal())).rejects.toThrow(
      RunStartUnsure,
    );
  });

  it('reads no answer as unsure, since the server may have taken the resume', async () => {
    const fetchFn = vi.fn(() =>
      Promise.reject(new TypeError('network error')),
    ) as unknown as typeof fetch;
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.resumeRun(RUN_ID, signal())).rejects.toThrow(
      RunStartUnsure,
    );
  });
});

describe('createNextPorts, a typed message to a stage', () => {
  const signal = () => new AbortController().signal;

  it('posts the text to the input of the stage and reads how many wait ahead', async () => {
    const { calls, fetchFn } = serverOf({ status: 202, body: { queued: 2 } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const queued = await ports.sendStageInput(
      RUN_ID,
      'wrap up',
      'Also cover the error path.',
      signal(),
    );

    expect(calls[0]?.path).toBe(`/api/runs/${RUN_ID}/stages/wrap%20up/input`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      text: 'Also cover the error path.',
    });
    expect(headerOf(calls[0])).toBe(`Bearer ${TOKEN}`);
    expect(queued).toBe(2);
  });

  it.each([
    [409, 'stage_ending', 'The stage is ending, so the message was not sent.'],
    [
      400,
      'input_command',
      'A typed message may not start with `/` or hold an `@` that does not follow a letter or digit.',
    ],
    [
      403,
      'not_this_server',
      'This server did not start the run, so it cannot send a message to it.',
    ],
  ])(
    'rejects a %i %s with the sentence of the server',
    async (status, code, error) => {
      const { fetchFn } = serverOf({ status, body: { error, code } });
      const ports = createNextPorts(TOKEN, { fetchFn });

      await expect(
        ports.sendStageInput(RUN_ID, 'draft', 'x', signal()),
      ).rejects.toMatchObject({ status, code, message: error });
    },
  );

  it.each([[{}], [{ queued: -1 }], [{ queued: 1.5 }], [{ queued: '0' }]])(
    'refuses a 202 of %j',
    async (body) => {
      const { fetchFn } = serverOf({ status: 202, body });
      const ports = createNextPorts(TOKEN, { fetchFn });

      await expect(
        ports.sendStageInput(RUN_ID, 'draft', 'x', signal()),
      ).rejects.toThrow(ApiError);
    },
  );
});

describe('createNextPorts, the events of a run', () => {
  it('asks for the events after the sequence it was given', async () => {
    const { calls, fetchFn } = serverOf({ body: { events: [], next: 0 } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const reply = await ports.readEvents(
      RUN_ID,
      3,
      20,
      new AbortController().signal,
    );

    expect(calls[0]?.path).toBe(`/api/runs/${RUN_ID}/events?after=3&wait=20`);
    expect(headerOf(calls[0])).toBe(`Bearer ${TOKEN}`);
    expect(reply.ok).toBe(true);
  });

  it('gives the reply as it came, for the follower to read', async () => {
    const { fetchFn } = serverOf({ status: 401, body: { error: 'Gone.' } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const reply = await ports.readEvents(
      RUN_ID,
      0,
      20,
      new AbortController().signal,
    );

    expect(reply.status).toBe(401);
    expect(await reply.json()).toEqual({ error: 'Gone.' });
  });
});

/** One character outside the first plane, which takes two units in a string. */
const ASTRAL = '\u{1d538}';

describe('createNextPorts, the check of a text', () => {
  const finding = {
    code: 'UNKNOWN_KEY',
    severity: 'warning',
    file: 'hello.yml',
    path: 'stages[0].nope',
    line: 2,
    column: 3,
    end_line: 2,
    end_column: 7,
    message: 'A key.',
  };
  const stage = {
    name: 'draft',
    kind: 'agent',
    agent: 'k-developer',
    prompt: 'Write it.',
    range: { line: 7, end_line: 8 },
  };
  const answer = {
    view: {
      format: 'konductor/1',
      version: '0.1.0',
      name: 'hello',
      intent: { outcome: 'Add a greeting' },
      stages: [stage],
    },
    diagnostics: [finding],
  };

  it('sends the text and counts what the check found', async () => {
    const { calls, fetchFn } = serverOf({ body: answer });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const checked = await ports.validate(
      { name: 'hello', text: 'format: konductor/1\n' },
      new AbortController().signal,
    );

    expect(calls[0]?.path).toBe('/api/validate');
    expect(calls[0]?.init.method).toBe('POST');
    expect(checked.errors).toBe(0);
    expect(checked.warnings).toBe(1);
    expect(checked.view?.stages[0]?.range).toEqual({ line: 7, end_line: 8 });
    expect(checked.view?.stages[0]?.prompt).toBe('Write it.');
  });

  it('reads a view with the keys the contract leaves room for', async () => {
    const view = {
      ...answer.view,
      params: { tone: { type: 'string' } },
      stages: [{ ...stage, done_when: ['draft-exists'], surprise: 7 }],
      surprise: 'a key of a later release',
    };
    const { fetchFn } = serverOf({ body: { view, diagnostics: [] } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const checked = await ports.validate(
      { text: '' },
      new AbortController().signal,
    );

    // The keys of the answer come through as they came, at the top of the
    // view and on a stage alike; the fields this page reads are checked.
    expect(checked.view?.params).toEqual({ tone: { type: 'string' } });
    expect(checked.view?.surprise).toBe('a key of a later release');
    expect(checked.view?.intent).toEqual({ outcome: 'Add a greeting' });
    expect(checked.view?.stages[0]?.done_when).toEqual(['draft-exists']);
    expect(checked.view?.stages[0]?.surprise).toBe(7);
    expect(checked.view?.stages).toHaveLength(1);
  });

  it('reads a gate with its instruction, and one whose file has no instruction key, as parse.ts does', async () => {
    const gate = {
      name: 'approve',
      kind: 'human_review',
      agent: '',
      range: { line: 9, end_line: 10 },
    };
    const view = {
      ...answer.view,
      stages: [
        stage,
        { ...gate, human_review: 'Look at it.' },
        { ...gate, name: 'again' },
      ],
    };
    const { fetchFn } = serverOf({ body: { view, diagnostics: [] } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const checked = await ports.validate(
      { text: '' },
      new AbortController().signal,
    );

    expect(checked.view?.stages[1]?.human_review).toBe('Look at it.');
    expect(checked.view?.stages[2]?.name).toBe('again');
    expect(checked.view?.stages[2]).not.toHaveProperty('human_review');
  });

  it('reads an outcome of 300 characters outside the first plane', async () => {
    // The contract counts characters, which are code points: these take two
    // units each in a JavaScript string, and the reply is within the limit.
    const outcome = ASTRAL.repeat(300);
    expect(outcome.length).toBe(600);
    const view = { ...answer.view, intent: { outcome } };
    const { fetchFn } = serverOf({ body: { view, diagnostics: [] } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const checked = await ports.validate(
      { text: '' },
      new AbortController().signal,
    );

    expect(checked.view?.intent).toEqual({ outcome });
  });

  it('reads an intent with the longest outcome the contract allows', async () => {
    const outcome = 'a'.repeat(300);
    const accept = [
      { id: 'readme', file: 'README.md' },
      { id: 'tests', run: ['npm', 'test'] },
    ];
    const view = { ...answer.view, intent: { outcome, accept } };
    const { fetchFn } = serverOf({ body: { view, diagnostics: [] } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const checked = await ports.validate(
      { text: '' },
      new AbortController().signal,
    );

    // Every other key of the intent comes through with it.
    expect(checked.view?.intent).toEqual({ outcome, accept });
  });

  it('reads a view with as many stages as a workflow may have', async () => {
    const stages = Array.from({ length: 40 }, (_one, index) => ({
      ...stage,
      name: `stage-${index}`,
    }));
    const { fetchFn } = serverOf({
      body: { view: { ...answer.view, stages }, diagnostics: [] },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const checked = await ports.validate(
      { text: '' },
      new AbortController().signal,
    );

    expect(checked.view?.stages).toHaveLength(40);
  });

  it('takes a severity it does not know as an error', async () => {
    const { fetchFn } = serverOf({
      body: {
        view: null,
        diagnostics: [{ ...finding, severity: 'fatal' }],
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const checked = await ports.validate(
      { text: '' },
      new AbortController().signal,
    );

    expect(checked.errors).toBe(1);
    expect(checked.view).toBeNull();
  });

  it('refuses a reply that leaves the view out', async () => {
    const { fetchFn } = serverOf({ body: { diagnostics: [] } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(
      ports.validate({ text: '' }, new AbortController().signal),
    ).rejects.toThrow(ApiError);
  });

  it('takes a view that is null as the answer of a text with errors', async () => {
    const { fetchFn } = serverOf({ body: { view: null, diagnostics: [] } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const checked = await ports.validate(
      { text: '' },
      new AbortController().signal,
    );

    expect(checked.view).toBeNull();
  });

  it('refuses a reply with no findings in it', async () => {
    const { fetchFn } = serverOf({ body: { view: null } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(
      ports.validate({ text: '' }, new AbortController().signal),
    ).rejects.toThrow(ApiError);
  });

  // Every field the contract requires of a stage, left out one at a time.
  const without = (key: keyof typeof stage) => {
    const rest: Record<string, unknown> = { ...stage };
    delete rest[key];
    return { ...answer.view, stages: [rest] };
  };

  it.each([
    ['a view with no stages', { format: 'konductor/1' }],
    ['stages that are not a list', { ...answer.view, stages: 'draft' }],
    ['a stage with no name', without('name')],
    ['a stage with no kind', without('kind')],
    ['a stage with no agent', without('agent')],
    ['a stage with no range', without('range')],
    [
      'a stage whose kind is not text',
      { ...answer.view, stages: [{ ...stage, kind: 7 }] },
    ],
    [
      'a stage whose agent is not text',
      { ...answer.view, stages: [{ ...stage, agent: 7 }] },
    ],
    [
      'a stage whose done_when is not a list',
      { ...answer.view, stages: [{ ...stage, done_when: 'check' }] },
    ],
    [
      'a stage whose done_when entry is not text',
      { ...answer.view, stages: [{ ...stage, done_when: [7] }] },
    ],
    [
      'a stage range that is not a mapping',
      { ...answer.view, stages: [{ ...stage, range: 'lines 1 to 2' }] },
    ],
    [
      'a stage range that ends before it starts',
      {
        ...answer.view,
        stages: [{ ...stage, range: { line: 9, end_line: 8 } }],
      },
    ],
    ['a view with no name', { ...answer.view, name: 7 }],
    ['a view with no format', { ...answer.view, format: undefined }],
    ['a view with no version', { ...answer.view, version: undefined }],
    ['a view with no intent', { ...answer.view, intent: undefined }],
    [
      'a view whose intent is not a mapping',
      { ...answer.view, intent: 'Ship' },
    ],
    ['an intent with no outcome', { ...answer.view, intent: { accept: [] } }],
    [
      'acceptance checks that are not a list',
      { ...answer.view, intent: { outcome: 'Ship', accept: 'readme' } },
    ],
    [
      'an acceptance check with both kinds',
      {
        ...answer.view,
        intent: {
          outcome: 'Ship',
          accept: [{ id: 'readme', file: 'README.md', run: ['test'] }],
        },
      },
    ],
    [
      'an acceptance check with an empty run',
      {
        ...answer.view,
        intent: {
          outcome: 'Ship',
          accept: [{ id: 'tests', run: [] }],
        },
      },
    ],
    [
      'an acceptance check with neither kind',
      {
        ...answer.view,
        intent: { outcome: 'Ship', accept: [{ id: 'tests' }] },
      },
    ],
    [
      'an intent whose outcome is not text',
      { ...answer.view, intent: { outcome: 7 } },
    ],
    [
      'an intent whose outcome is empty',
      { ...answer.view, intent: { outcome: '' } },
    ],
    [
      'an intent whose outcome is longer than the contract allows',
      { ...answer.view, intent: { outcome: 'a'.repeat(301) } },
    ],
    [
      'an intent of 301 characters outside the first plane',
      { ...answer.view, intent: { outcome: ASTRAL.repeat(301) } },
    ],
    [
      'an intent whose outcome runs over two lines',
      { ...answer.view, intent: { outcome: 'Add a greeting\nto the README' } },
    ],
    ['a view with no stage at all', { ...answer.view, stages: [] }],
    [
      'a view with more stages than a workflow may have',
      {
        ...answer.view,
        stages: Array.from({ length: 41 }, (_one, index) => ({
          ...stage,
          name: `stage-${index}`,
        })),
      },
    ],
  ])('refuses %s', async (_, view) => {
    const { fetchFn } = serverOf({ body: { view, diagnostics: [] } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(
      ports.validate({ text: '' }, new AbortController().signal),
    ).rejects.toThrow(ApiError);
  });

  it.each([
    ['no message', { ...finding, message: undefined }],
    ['no code', { ...finding, code: undefined }],
    ['no file', { ...finding, file: undefined }],
    ['no path', { ...finding, path: undefined }],
    ['no line', { ...finding, line: undefined }],
    ['a line of 0', { ...finding, line: 0 }],
    ['no end column', { ...finding, end_column: undefined }],
    ['a column that is not whole', { ...finding, column: 1.5 }],
  ])('refuses a finding with %s', async (_, one) => {
    const { fetchFn } = serverOf({ body: { view: null, diagnostics: [one] } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(
      ports.validate({ text: '' }, new AbortController().signal),
    ).rejects.toThrow(ApiError);
  });
});

describe('createNextPorts, when a call cannot be made', () => {
  it('says so without a session', async () => {
    const { calls, fetchFn } = serverOf({ body: DOCUMENT });
    const ports = createNextPorts(undefined, { fetchFn });

    await expect(ports.loadExtras()).rejects.toThrow(/no session/i);
    expect(calls).toEqual([]);
  });

  it('holds the token of the workflow it was built for', async () => {
    const { calls, fetchFn } = serverOf({ body: DOCUMENT });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await ports.loadExtras();
    await ports.loadExtras();

    expect(calls.map((call) => headerOf(call))).toEqual([
      `Bearer ${TOKEN}`,
      `Bearer ${TOKEN}`,
    ]);
  });

  it('tells the page once when the server no longer knows the session', async () => {
    const { fetchFn } = serverOf({
      status: 401,
      body: { error: 'The session is gone.' },
    });
    const lost = vi.fn();
    const ports = createNextPorts(TOKEN, { fetchFn, onSessionLost: lost });

    await expect(ports.loadExtras()).rejects.toThrow(/no longer knows/);
    await expect(ports.listAgents()).rejects.toThrow(/no longer knows/);

    expect(lost).toHaveBeenCalledTimes(1);
  });

  it('does not take a 403 for a session that is gone', async () => {
    const { fetchFn } = serverOf({
      status: 403,
      body: { error: 'This session may not read the workflow.' },
    });
    const lost = vi.fn();
    const ports = createNextPorts(TOKEN, { fetchFn, onSessionLost: lost });

    await expect(ports.loadExtras()).rejects.toThrow('may not read');

    expect(lost).not.toHaveBeenCalled();
  });

  it('passes on what the server said about the refusal', async () => {
    const { fetchFn } = serverOf({
      status: 403,
      body: { error: 'This session may not read the workflow.' },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.loadExtras()).rejects.toThrow(
      'This session may not read the workflow.',
    );
  });

  it('keeps the fix of an error, which says what to do about it', async () => {
    const { fetchFn } = serverOf({
      status: 409,
      body: {
        error:
          'This recipe is not trusted yet, and flow view cannot ask in its terminal.',
        fix: 'Run flow trust and open the address again.',
        code: 'trust_required',
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const failed = await ports.loadExtras().catch((error: unknown) => error);

    expect(failed).toBeInstanceOf(ApiError);
    expect((failed as ApiError).message).toBe(
      'This recipe is not trusted yet, and flow view cannot ask in its terminal. Run flow trust and open the address again.',
    );
    expect((failed as ApiError).code).toBe('trust_required');
  });

  it('says the server did not answer when the call fails', async () => {
    const fetchFn = vi.fn(() =>
      Promise.reject(new TypeError('network error')),
    ) as unknown as typeof fetch;
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.loadExtras()).rejects.toThrow(/did not answer/);
  });

  it('counts a body that is not JSON as a reply it cannot read', async () => {
    const { fetchFn } = serverOf({ text: 'not json' });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.loadExtras()).rejects.toThrow(ApiError);
  });
});

describe('createNextPorts, your recipes', () => {
  const MINE = {
    name: 'mine',
    scope: 'user',
    path: '~/.konductor/workflows/mine.yml',
  };
  const opened = {
    ...DOCUMENT,
    name: 'mine',
    view: { ...DOCUMENT.view, name: 'mine' },
  };

  it('lists the recipes of the two folders with their scope and path', async () => {
    const { calls, fetchFn } = serverOf({ body: { workflows: [MINE] } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.listWorkflows()).resolves.toEqual([MINE]);
    expect(calls[0]?.path).toBe('/api/workflows');
  });

  it.each([
    [
      'a scope it does not know',
      { workflows: [{ ...MINE, scope: 'shipped' }] },
    ],
    ['a name that is a path', { workflows: [{ ...MINE, name: 'a/b' }] }],
    ['an empty path', { workflows: [{ ...MINE, path: '' }] }],
    ['a name twice', { workflows: [MINE, MINE] }],
    ['no list', {}],
  ])('refuses a list with %s', async (_label, body) => {
    const { fetchFn } = serverOf({ body });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.listWorkflows()).rejects.toThrow(ApiError);
  });

  it('posts the bare name and opens the recipe as the new root', async () => {
    const { calls, fetchFn } = serverOf({ body: opened });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.openWorkflow('mine')).resolves.toMatchObject({
      name: 'mine',
      readOnly: false,
    });
    expect(calls[0]?.path).toBe('/api/workflow/open');
    expect(calls[0]?.init).toMatchObject({
      method: 'POST',
      body: JSON.stringify({ name: 'mine' }),
    });
  });

  it('opens a recipe with errors, which has no view', async () => {
    const { fetchFn } = serverOf({ body: { ...opened, view: null } });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.openWorkflow('mine')).resolves.toMatchObject({
      name: 'mine',
      view: null,
    });
  });

  it('refuses an answer that opened another recipe', async () => {
    const { fetchFn } = serverOf({ body: opened });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.openWorkflow('other')).rejects.toThrow(ApiError);
  });

  it('passes an active run through with the server sentence', async () => {
    const { calls, fetchFn } = serverOf({
      status: 409,
      body: {
        error: 'A run is already active in this workspace.',
        code: 'already_running',
        run_id: RUN_ID,
      },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const failure = await ports
      .openWorkflow('mine')
      .catch((error: unknown) => error);
    expect((failure as ApiError).code).toBe('already_running');
    expect(calls).toHaveLength(1);
  });

  it('confirms an open whose reply was lost by the name of the root', async () => {
    const { calls, fetchFn } = sequenceServerOf([
      { status: 500, body: { error: 'Reply lost.' } },
      { body: opened },
    ]);
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.openWorkflow('mine')).resolves.toMatchObject({
      name: 'mine',
    });
    expect(calls).toEqual(['/api/workflow/open', '/api/workflow']);
  });

  it('blocks the page when the root after a lost reply is another recipe', async () => {
    const { fetchFn } = sequenceServerOf([
      { status: 500, body: { error: 'Reply lost.' } },
      { body: DOCUMENT },
    ]);
    const ports = createNextPorts(TOKEN, { fetchFn });

    const failure = await ports
      .openWorkflow('mine')
      .catch((error: unknown) => error);
    expect((failure as ApiError).code).toBe(ROOT_UNCERTAIN_CODE);
  });
});

describe('createNextPorts, the trust of a recipe read again for Run again', () => {
  const ROOT = {
    ...DOCUMENT,
    trusted: false,
    can_ask_trust: true,
  };

  it('reads the root for a name that is not in the Library', async () => {
    const { calls, fetchFn } = serverOf({ body: ROOT });

    const trust = await createNextPorts(TOKEN, { fetchFn }).readTrust(
      'hello',
      new AbortController().signal,
    );

    expect(calls.map((call) => call.path)).toEqual(['/api/workflow']);
    expect(trust).toEqual({
      trusted: false,
      canAsk: true,
      hash: DOCUMENT.hash,
    });
  });

  it('reads the entry for a Library name', async () => {
    const name = 'library/hello';
    const { calls, fetchFn } = serverOf({ body: { ...ROOT, name } });

    const trust = await createNextPorts(TOKEN, { fetchFn }).readTrust(
      name,
      new AbortController().signal,
    );

    expect(calls.map((call) => call.path)).toEqual([
      `/api/library/${encodeURIComponent(name)}`,
    ]);
    expect(trust).toEqual({
      trusted: false,
      canAsk: true,
      hash: DOCUMENT.hash,
    });
  });

  it('knows nothing when the document is another recipe than the run is bound to', async () => {
    const { fetchFn } = serverOf({ body: { ...ROOT, name: 'other' } });

    const trust = await createNextPorts(TOKEN, { fetchFn }).readTrust(
      'hello',
      new AbortController().signal,
    );

    expect(trust).toBeUndefined();
  });

  it('knows nothing when the read fails', async () => {
    const { fetchFn } = serverOf({ status: 500, body: { error: 'Broken.' } });

    const trust = await createNextPorts(TOKEN, { fetchFn }).readTrust(
      'hello',
      new AbortController().signal,
    );

    expect(trust).toBeUndefined();
  });

  it('gives up on a read that is held, at the time the page gives a call', async () => {
    const fetchFn = vi.fn(
      (_path: unknown, init: unknown) =>
        new Promise<Response>((_, reject) => {
          (init as RequestInit).signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        }),
    ) as unknown as typeof fetch;

    const trust = await createNextPorts(TOKEN, {
      fetchFn,
      timeoutMs: 20,
    }).readTrust('hello', new AbortController().signal);

    expect(trust).toBeUndefined();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe('createNextPorts, a run that waits for a person', () => {
  const signal = () => new AbortController().signal;
  const ENDS = '2026-10-24T05:12:05Z';

  const WAITING = {
    run: {
      run_id: RUN_ID,
      status: 'waiting',
      exit_code: null,
      finished_at: null,
      order: ['draft', 'approve', 'scope'],
      stages: {
        draft: { kind: 'agent', status: 'passed', outputs: [] },
        approve: {
          kind: 'human_review',
          status: 'waiting',
          wait_ends_at: ENDS,
          answer_open: true,
          instruction: 'Look at the draft.',
          outcome: 'The draft is read.',
          note_path: 'NOTE.md',
        },
        scope: { kind: 'human_input', status: 'pending' },
      },
      checks: {},
    },
  };

  it('reads a waiting run and stage as running, with what the gate says', async () => {
    const { fetchFn } = serverOf({ body: WAITING });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const reply = await ports.readRunState(RUN_ID, signal());

    expect(reply).toMatchObject({
      ok: true,
      state: {
        status: 'running',
        waiting: true,
        stages: {
          draft: { status: 'passed', kind: 'agent' },
          approve: {
            status: 'running',
            kind: 'human_review',
            waiting: true,
            waitEndsAt: Date.parse(ENDS),
            answerOpen: true,
            instruction: 'Look at the draft.',
            outcome: 'The draft is read.',
            notePath: 'NOTE.md',
          },
          scope: { status: 'pending', kind: 'human_input' },
        },
      },
    });
  });

  it('reads a waiting stage of the kind unknown as a stage that waits and takes no answer', async () => {
    const body = structuredClone(WAITING);
    body.run.stages.approve = {
      kind: 'unknown',
      status: 'waiting',
      wait_ends_at: ENDS,
      answer_open: false,
    } as never;
    const { fetchFn } = serverOf({ body });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const reply = await ports.readRunState(RUN_ID, signal());

    expect(reply).toMatchObject({
      ok: true,
      state: {
        stages: {
          approve: {
            status: 'running',
            kind: 'unknown',
            waiting: true,
            waitEndsAt: Date.parse(ENDS),
            answerOpen: false,
          },
        },
      },
    });
    if (!reply.ok) throw new Error('The read failed.');
    expect('instruction' in reply.state.stages['approve']!).toBe(false);
  });

  it('refuses a stage of the kind unknown that carries an instruction', async () => {
    const body = structuredClone(WAITING);
    body.run.stages.approve = {
      kind: 'unknown',
      status: 'waiting',
      wait_ends_at: ENDS,
      answer_open: false,
      instruction: 'Look at it.',
    } as never;
    const { fetchFn } = serverOf({ body });
    const ports = createNextPorts(TOKEN, { fetchFn });

    expect(await ports.readRunState(RUN_ID, signal())).toMatchObject({
      ok: false,
    });
  });

  it('reads the questions of a waiting input', async () => {
    const body = structuredClone(WAITING);
    body.run.stages.scope = {
      kind: 'human_input',
      status: 'waiting',
      wait_ends_at: ENDS,
      answer_open: false,
      instruction: 'Which part?',
      questions: [{ name: 'area', path: 'AREA.md' }],
    } as never;
    const { fetchFn } = serverOf({ body });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const reply = await ports.readRunState(RUN_ID, signal());

    expect(reply).toMatchObject({
      state: {
        stages: {
          scope: {
            waiting: true,
            answerOpen: false,
            questions: [{ name: 'area', path: 'AREA.md' }],
          },
        },
      },
    });
  });

  it.each([
    ['questions that are not a list', { questions: 'area' }],
    ['a question with no path', { questions: [{ name: 'area' }] }],
    ['an answer_open that is not a boolean', { answer_open: 'yes' }],
    ['a wait end that is not a time', { wait_ends_at: 'soon' }],
    ['an empty kind', { kind: '' }],
    ['an instruction that is not text', { instruction: 4 }],
    ['an empty instruction', { instruction: '' }],
    ['an empty outcome', { outcome: '' }],
    ['an empty note path', { note_path: '' }],
    ['an empty list of questions', { questions: [] }],
    ['no wait end', { wait_ends_at: undefined }],
    ['no kind', { kind: undefined }],
    ['a kind it does not know', { kind: 'bogus' }],
    ['an agent kind', { kind: 'agent' }],
    ['no answer_open', { answer_open: undefined }],
    ['no instruction', { instruction: undefined }],
    ['questions on a review', { questions: [{ name: 'a', path: 'A.md' }] }],
    [
      'nine questions',
      {
        questions: Array.from({ length: 9 }, (_, at) => ({
          name: `q${at}`,
          path: `Q${at}.md`,
        })),
      },
    ],
    [
      'a question with an empty name',
      { questions: [{ name: '', path: 'A.md' }] },
    ],
  ])('refuses a waiting stage with %s', async (_, more) => {
    const body = structuredClone(WAITING);
    Object.assign(body.run.stages.approve, more);
    const { fetchFn } = serverOf({ body });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.readRunState(RUN_ID, signal())).resolves.toMatchObject({
      ok: false,
    });
  });

  it('keeps no wait end on a stage that has stopped waiting', async () => {
    const body = structuredClone(WAITING);
    Object.assign(body.run.stages.approve, {
      status: 'passed',
      outputs: [],
      answer_open: undefined,
      instruction: undefined,
      outcome: undefined,
      note_path: undefined,
    });
    const { fetchFn } = serverOf({ body });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const reply = await ports.readRunState(RUN_ID, signal());

    expect(reply).toMatchObject({
      state: { stages: { approve: { status: 'passed' } } },
    });
    expect(reply.ok && reply.state.stages.approve).not.toHaveProperty(
      'waitEndsAt',
    );
  });

  it.each([
    ['a kind that is not text', { kind: 4, status: 'passed', outputs: [] }],
    ['an empty kind', { kind: '', status: 'pending' }],
  ])('refuses a stage that does not wait and has %s', async (_, more) => {
    const body = structuredClone(WAITING);
    Object.assign(body.run.stages.draft, more);
    const { fetchFn } = serverOf({ body });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await expect(ports.readRunState(RUN_ID, signal())).resolves.toMatchObject({
      ok: false,
    });
  });

  it('reads a stage of a kind it does not know, when the stage does not wait', async () => {
    const body = structuredClone(WAITING);
    Object.assign(body.run.stages.draft, { kind: 'newer' });
    const { fetchFn } = serverOf({ body });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const reply = await ports.readRunState(RUN_ID, signal());

    expect(reply).toMatchObject({
      state: { stages: { draft: { kind: 'newer', status: 'passed' } } },
    });
  });

  it('lists a waiting run as running, and says it waits', async () => {
    const { fetchFn } = serverOf({
      body: { runs: [{ ...RUN_ROW, status: 'waiting' }] },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    const [run] = await ports.listRuns(signal());

    expect(run).toEqual({ ...RUN_ROW, status: 'running', waiting: true });
  });

  it('posts a decision to the answer of the stage', async () => {
    const { calls, fetchFn } = serverOf({
      body: { run: { run_id: RUN_ID, status: 'running' } },
    });
    const ports = createNextPorts(TOKEN, { fetchFn });

    await ports.answerStage(
      RUN_ID,
      'approve',
      { decision: 'reject', note: 'No.' },
      signal(),
    );

    expect(calls[0]?.path).toBe(`/api/runs/${RUN_ID}/stages/approve/answer`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      decision: 'reject',
      note: 'No.',
    });
    expect(headerOf(calls[0])).toBe(`Bearer ${TOKEN}`);
  });

  it('posts the answers of an input, and rejects a refusal with the sentence of the server', async () => {
    const ok = serverOf({ body: { run: { run_id: RUN_ID } } });
    await createNextPorts(TOKEN, { fetchFn: ok.fetchFn }).answerStage(
      RUN_ID,
      'scope',
      { answers: { area: 'The CLI.' } },
      signal(),
    );
    expect(JSON.parse(String(ok.calls[0]?.init.body))).toEqual({
      answers: { area: 'The CLI.' },
    });

    const refused = serverOf({
      status: 409,
      body: { error: 'The stage is not waiting.', code: 'not_waiting' },
    });
    await expect(
      createNextPorts(TOKEN, { fetchFn: refused.fetchFn }).answerStage(
        RUN_ID,
        'scope',
        { answers: { area: 'x' } },
        signal(),
      ),
    ).rejects.toMatchObject({ status: 409, code: 'not_waiting' });
  });

  it('rejects with status 0 when the post gets no answer', async () => {
    const fetchFn = vi.fn(() =>
      Promise.reject(new TypeError('network error')),
    ) as unknown as typeof fetch;

    await expect(
      createNextPorts(TOKEN, { fetchFn }).answerStage(
        RUN_ID,
        'scope',
        { answers: { area: 'x' } },
        signal(),
      ),
    ).rejects.toMatchObject({ status: 0 });
  });

  it('tells the page when the answer is refused for a session that is gone', async () => {
    const { fetchFn } = serverOf({
      status: 401,
      body: { error: 'The session is gone.' },
    });
    const lost = vi.fn();

    await expect(
      createNextPorts(TOKEN, { fetchFn, onSessionLost: lost }).answerStage(
        RUN_ID,
        'approve',
        { decision: 'approve' },
        signal(),
      ),
    ).rejects.toMatchObject({ status: 401 });
    expect(lost).toHaveBeenCalledTimes(1);
  });
});
