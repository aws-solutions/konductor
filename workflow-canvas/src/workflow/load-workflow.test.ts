// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { ApiError, type WorkflowApi } from '../api/api';
import {
  sessionStorageMemory,
  type SessionRecord,
} from '../launch/session-memory';
import {
  HELLO_DOCUMENT,
  HELLO_HASH,
  HELLO_SESSION,
  HELLO_VIEW,
} from '../test-support/fixtures';
import { freshMemory, memoryStorage } from '../test-support/memory-storage';
import { SaveConflict, SaveLost, SaveRefused } from '../designer/core';
import {
  loadOnOpen,
  loadWorkflow,
  openWorkflowName,
  withDocument,
} from './load-workflow';
import type { Session } from '../api/types';

const SAVED = { hash: 'b'.repeat(64), view: HELLO_VIEW, diagnostics: [] };

function fakeApi(overrides: Partial<WorkflowApi> = {}): WorkflowApi {
  return {
    createSession: vi.fn().mockResolvedValue(HELLO_SESSION),
    getWorkflow: vi.fn().mockResolvedValue(HELLO_DOCUMENT),
    saveWorkflow: vi.fn().mockResolvedValue(SAVED),
    checkWorkflow: vi
      .fn()
      .mockResolvedValue({ view: HELLO_VIEW, diagnostics: [] }),
    ...overrides,
  };
}

describe('loadWorkflow', () => {
  it('opens a session with the code, then loads with its token', async () => {
    const api = fakeApi();

    const result = await loadWorkflow(api, 'code-1', freshMemory());

    expect(api.createSession).toHaveBeenCalledWith('code-1', undefined);
    expect(api.getWorkflow).toHaveBeenCalledWith('token-1');
    expect(result).toEqual({
      ok: true,
      workflow: {
        harness: 'kiro-cli',
        document: HELLO_DOCUMENT,
        edits: {
          save: expect.any(Function),
          check: expect.any(Function),
          reload: expect.any(Function),
        },
        retarget: expect.any(Function),
      },
      remember: expect.any(Function),
    });
  });

  it('carries the project folder of the session to the page and its memory', async () => {
    const api = fakeApi({
      createSession: vi
        .fn()
        .mockResolvedValue({ ...HELLO_SESSION, projectRoot: '~/work/app' }),
    });
    const memory = freshMemory();

    const result = await loadWorkflow(api, 'code-1', memory);

    expect(result.ok && result.workflow?.projectRoot).toBe('~/work/app');
    expect(
      result.ok && result.workflow?.retarget?.(HELLO_DOCUMENT).projectRoot,
    ).toBe('~/work/app');
    expect(memory.recall()?.projectRoot).toBe('~/work/app');
  });

  it('ties the edit calls to the session token', async () => {
    const api = fakeApi();
    const result = await loadWorkflow(api, 'code-1', freshMemory());
    if (!result.ok || !result.workflow) throw new Error('The load failed.');
    const { edits } = result.workflow;

    await edits.save('text', HELLO_HASH);
    await edits.check('text');
    await edits.reload();

    expect(api.saveWorkflow).toHaveBeenCalledWith(
      'token-1',
      'text',
      HELLO_HASH,
      'hello',
    );
    expect(api.checkWorkflow).toHaveBeenCalledWith('token-1', 'text', 'hello');
    expect(api.getWorkflow).toHaveBeenCalledTimes(2);
    expect(api.getWorkflow).toHaveBeenLastCalledWith('token-1');
  });

  it('retargets file-bound calls when the session root changes', async () => {
    const api = fakeApi();
    const result = await loadWorkflow(api, 'code-1', freshMemory());
    if (!result.ok || !result.workflow) throw new Error('The load failed.');
    const copy = {
      ...HELLO_DOCUMENT,
      name: 'review-copy',
      view: HELLO_DOCUMENT.view && {
        ...HELLO_DOCUMENT.view,
        name: 'review-copy',
      },
    };
    const retargeted = withDocument(result, copy);
    if (!retargeted?.ok || !retargeted.workflow)
      throw new Error('The retarget failed.');

    await retargeted.workflow.edits.save('text', HELLO_HASH);

    expect(api.saveWorkflow).toHaveBeenLastCalledWith(
      'token-1',
      'text',
      HELLO_HASH,
      'review-copy',
    );
  });

  it('turns the 409 of a changed file into a conflict', async () => {
    const api = fakeApi({
      saveWorkflow: vi
        .fn()
        .mockRejectedValue(
          new ApiError('The file changed on disk.', 409, 'conflict'),
        ),
    });
    const result = await loadWorkflow(api, 'code-1', freshMemory());
    if (!result.ok || !result.workflow) throw new Error('The load failed.');

    const refused = result.workflow.edits.save('text', HELLO_HASH);

    await expect(refused).rejects.toBeInstanceOf(SaveConflict);
  });

  it('turns the 422 of a text with errors into a refusal with its findings', async () => {
    const findings = [
      { message: 'Unknown key.', line: 3, path: 'owner', severity: 'error' },
    ] as const;
    const api = fakeApi({
      saveWorkflow: vi
        .fn()
        .mockRejectedValue(
          new ApiError(
            'The workflow has errors.',
            422,
            'invalid_workflow',
            undefined,
            findings,
          ),
        ),
    });
    const result = await loadWorkflow(api, 'code-1', freshMemory());
    if (!result.ok || !result.workflow) throw new Error('The load failed.');

    const refused = await result.workflow.edits
      .save('text', HELLO_HASH)
      .catch((caught: unknown) => caught);

    expect(refused).toBeInstanceOf(SaveRefused);
    expect((refused as SaveRefused).diagnostics).toEqual(findings);
  });

  it.each([
    ['no answer', 0],
    ['a server error', 500],
  ])('turns %s to a save into a lost answer', async (_, status) => {
    const failure = new ApiError('The server did not answer.', status);
    const api = fakeApi({ saveWorkflow: vi.fn().mockRejectedValue(failure) });
    const result = await loadWorkflow(api, 'code-1', freshMemory());
    if (!result.ok || !result.workflow) throw new Error('The load failed.');

    const lost = result.workflow.edits.save('text', HELLO_HASH);

    await expect(lost).rejects.toBeInstanceOf(SaveLost);
    await expect(lost).rejects.toThrow('The server did not answer.');
  });

  it('turns a 200 whose body cannot be read, for a save, into a lost answer', async () => {
    const failure = new ApiError('Bad reply.', 200);
    const api = fakeApi({ saveWorkflow: vi.fn().mockRejectedValue(failure) });
    const result = await loadWorkflow(api, 'code-1', freshMemory());
    if (!result.ok || !result.workflow) throw new Error('The load failed.');

    const lost = result.workflow.edits.save('text', HELLO_HASH);

    await expect(lost).rejects.toBeInstanceOf(SaveLost);
  });

  const LOST_SESSION =
    'The server no longer knows this session. It may have been started again. Start `flow view` again and open the address it prints. An address works once.';
  const CHANGES_LOST =
    'The changes you made on this page are lost when you open a fresh address; copy them first.';

  it.each([
    ['the API', new ApiError('The session is not valid.', 401, 'unauthorized')],
    ['a proxy', new ApiError('The server answered 401.', 401)],
  ])(
    'forgets the session and warns that the draft is lost when a save is refused by %s',
    async (_, failure) => {
      const { memory } = memoryWith(STORED);
      const api = fakeApi({
        saveWorkflow: vi.fn().mockRejectedValue(failure),
      });
      const result = await loadWorkflow(api, undefined, memory);
      if (!result.ok || !result.workflow) throw new Error('The load failed.');

      const refused = result.workflow.edits.save('text', HELLO_HASH);

      await expect(refused).rejects.toThrow(`${LOST_SESSION} ${CHANGES_LOST}`);
      expect(memory.recall()).toBeUndefined();
    },
  );

  it.each([
    ['the API', new ApiError('The session is not valid.', 401, 'unauthorized')],
    ['a proxy', new ApiError('The server answered 401.', 401)],
  ])(
    'forgets the session and tells the core it is lost when a check is refused by %s',
    async (_, failure) => {
      const { memory } = memoryWith(STORED);
      const api = fakeApi({
        checkWorkflow: vi.fn().mockRejectedValue(failure),
      });
      const result = await loadWorkflow(api, undefined, memory);
      if (!result.ok || !result.workflow) throw new Error('The load failed.');

      const checked = result.workflow.edits.check('text');

      await expect(checked).rejects.toMatchObject({
        name: 'SessionLost',
        message: `${LOST_SESSION} ${CHANGES_LOST}`,
      });
      expect(memory.recall()).toBeUndefined();
    },
  );

  it('forgets the session when the reload of the workflow is refused', async () => {
    const { memory } = memoryWith(STORED);
    const api = fakeApi();
    const result = await loadWorkflow(api, undefined, memory);
    if (!result.ok || !result.workflow) throw new Error('The load failed.');
    api.getWorkflow = vi.fn().mockRejectedValue(new ApiError('No.', 401));

    await expect(result.workflow.edits.reload()).rejects.toThrow(LOST_SESSION);
    expect(memory.recall()).toBeUndefined();
  });

  it('leaves another failure of a check as it is', async () => {
    const failure = new ApiError('Down.', 502);
    const api = fakeApi({ checkWorkflow: vi.fn().mockRejectedValue(failure) });
    const result = await loadWorkflow(api, 'code-1', freshMemory());
    if (!result.ok || !result.workflow) throw new Error('The load failed.');

    await expect(result.workflow.edits.check('text')).rejects.toBe(failure);
  });

  it('gives the hash of the file in the conflict', async () => {
    const failure = new ApiError(
      'The file changed on disk.',
      409,
      'conflict',
      undefined,
      [],
      'c'.repeat(64),
    );
    const api = fakeApi({ saveWorkflow: vi.fn().mockRejectedValue(failure) });
    const result = await loadWorkflow(api, 'code-1', freshMemory());
    if (!result.ok || !result.workflow) throw new Error('The load failed.');

    const conflict = await result.workflow.edits
      .save('text', HELLO_HASH)
      .catch((caught: unknown) => caught);

    expect((conflict as SaveConflict).currentHash).toBe('c'.repeat(64));
  });

  it('tells a person what to do next in the message of a lost save', async () => {
    const failure = new ApiError('The server answered 502.', 502);
    const api = fakeApi({ saveWorkflow: vi.fn().mockRejectedValue(failure) });
    const result = await loadWorkflow(api, 'code-1', freshMemory());
    if (!result.ok || !result.workflow) throw new Error('The load failed.');

    const lost = result.workflow.edits.save('text', HELLO_HASH);

    await expect(lost).rejects.toThrow(
      'The server answered 502. If it stopped, start `flow view` again and open the address it prints.',
    );
  });

  it('lets any other failure of a save through as it is', async () => {
    const failure = new ApiError('Not allowed.', 403, 'read_only_workflow');
    const api = fakeApi({ saveWorkflow: vi.fn().mockRejectedValue(failure) });
    const result = await loadWorkflow(api, 'code-1', freshMemory());
    if (!result.ok || !result.workflow) throw new Error('The load failed.');

    const refused = result.workflow.edits.save('text', HELLO_HASH);

    await expect(refused).rejects.toBe(failure);
  });

  it('fails without calling the API when there is no launch code', async () => {
    const api = fakeApi();

    const result = await loadWorkflow(api, undefined, freshMemory());

    expect(result).toMatchObject({ ok: false });
    expect(result.ok === false && result.message).toContain('launch code');
    expect(result.ok === false && result.message).toContain(
      'Start `flow view` again and open the address it prints',
    );
    expect(result.ok === false && result.message).toContain('works once');
    expect(api.createSession).not.toHaveBeenCalled();
  });

  it('fails with the message of a refused session', async () => {
    const api = fakeApi({
      createSession: vi
        .fn()
        .mockRejectedValue(new ApiError('The launch code is not valid.', 401)),
    });

    expect(await loadWorkflow(api, 'bad', freshMemory())).toEqual({
      ok: false,
      message: 'The launch code is not valid.',
    });
    expect(api.getWorkflow).not.toHaveBeenCalled();
  });

  it('fails without loading when the server speaks another API version', async () => {
    const api = fakeApi({
      createSession: vi
        .fn()
        .mockResolvedValue({ ...HELLO_SESSION, apiVersion: 2 }),
    });

    const result = await loadWorkflow(api, 'code-1', freshMemory());

    expect(result).toEqual({
      ok: false,
      message:
        'The server speaks a version of the API that this page does not understand.',
    });
    expect(api.getWorkflow).not.toHaveBeenCalled();
  });

  it('fails with the message of a refused load', async () => {
    const api = fakeApi({
      getWorkflow: vi.fn().mockRejectedValue(new ApiError('Gone.', 404)),
    });

    expect(await loadWorkflow(api, 'code-1', freshMemory())).toEqual({
      ok: false,
      message: 'Gone.',
    });
  });

  it('fails with a plain message for something that is not an Error', async () => {
    const api = fakeApi({
      getWorkflow: vi.fn().mockRejectedValue('boom'),
    });

    expect(await loadWorkflow(api, 'code-1', freshMemory())).toEqual({
      ok: false,
      message: 'The recipe did not load.',
    });
  });
});

const STORED: SessionRecord = { token: 'stored-token', harness: 'claude' };

function memoryWith(record?: typeof STORED) {
  const sessionStorage = memoryStorage();
  const memory = sessionStorageMemory({ sessionStorage });
  if (record) memory.remember(record);
  return { memory, sessionStorage };
}

describe('loadWorkflow with a launch code', () => {
  it('keeps the earlier session until the page shows the workflow', async () => {
    const { memory } = memoryWith(STORED);

    await loadWorkflow(fakeApi(), 'code-1', memory);

    expect(memory.recall()).toEqual(STORED);
  });

  it('keeps the session at once when none is kept, so a failed load does not lose it', async () => {
    const api = fakeApi({
      getWorkflow: vi
        .fn()
        .mockRejectedValue(new ApiError('Server error.', 500)),
    });
    const { memory } = memoryWith();

    const result = await loadWorkflow(api, 'code-1', memory);

    expect(result).toMatchObject({ ok: false });
    expect(memory.recall()).toEqual({ token: 'token-1', harness: 'kiro-cli' });
  });

  it('does not replace the kept session when the load of a new code fails', async () => {
    const api = fakeApi({
      getWorkflow: vi
        .fn()
        .mockRejectedValue(new ApiError('Server error.', 500)),
    });
    const { memory } = memoryWith(STORED);

    await loadWorkflow(api, 'code-1', memory);

    expect(memory.recall()).toEqual(STORED);
  });

  it('keeps nothing when the server speaks another API version', async () => {
    const api = fakeApi({
      createSession: vi
        .fn()
        .mockResolvedValue({ ...HELLO_SESSION, apiVersion: 2 }),
    });
    const { memory } = memoryWith();

    await loadWorkflow(api, 'code-1', memory);

    expect(memory.recall()).toBeUndefined();
  });

  it('forgets the session when the load that follows the code answers 401', async () => {
    const api = fakeApi({
      getWorkflow: vi.fn().mockRejectedValue(new ApiError('Wrong.', 401)),
    });
    const { memory } = memoryWith();

    const result = await loadWorkflow(api, 'code-1', memory);

    expect(memory.recall()).toBeUndefined();
    expect(result.ok === false && result.message).toMatch(
      /server no longer knows this session.*An address works once\./s,
    );
  });

  it('keeps the token and the harness of the session once told to', async () => {
    const { memory } = memoryWith();
    const result = await loadWorkflow(fakeApi(), 'code-1', memory);
    if (!result.ok || !result.workflow) throw new Error('The load failed.');

    result.remember();

    expect(memory.recall()).toEqual({
      token: 'token-1',
      harness: 'kiro-cli',
    });
  });

  it('never writes the launch code to the storage', async () => {
    const { memory, sessionStorage } = memoryWith();
    const result = await loadWorkflow(fakeApi(), 'code-1', memory);
    if (!result.ok || !result.workflow) throw new Error('The load failed.');

    result.remember();

    expect([...sessionStorage.entries.values()].join('')).not.toContain(
      'code-1',
    );
  });

  it('uses the code, not the kept session, when the address has one', async () => {
    const api = fakeApi();
    const { memory } = memoryWith(STORED);

    await loadWorkflow(api, 'code-1', memory);

    expect(api.createSession).toHaveBeenCalledWith('code-1', undefined);
    expect(api.getWorkflow).toHaveBeenCalledOnce();
    expect(api.getWorkflow).toHaveBeenCalledWith('token-1');
  });

  it('leaves the kept session alone when the code is refused', async () => {
    const api = fakeApi({
      createSession: vi
        .fn()
        .mockRejectedValue(new ApiError('The launch code is not valid.', 401)),
    });
    const { memory } = memoryWith(STORED);

    await loadWorkflow(api, 'used-already', memory);

    expect(memory.recall()).toEqual(STORED);
  });
});

describe('loadWorkflow with a kept session', () => {
  it('loads the workflow with the kept token, and asks for no session', async () => {
    const api = fakeApi();
    const { memory } = memoryWith(STORED);

    const result = await loadWorkflow(api, undefined, memory);

    expect(api.createSession).not.toHaveBeenCalled();
    expect(api.getWorkflow).toHaveBeenCalledWith('stored-token');
    expect(result).toMatchObject({
      ok: true,
      workflow: { harness: 'claude', document: HELLO_DOCUMENT },
    });
  });

  it('forgets a token that the server answers 401 to, and says what to do', async () => {
    const api = fakeApi({
      getWorkflow: vi
        .fn()
        .mockRejectedValue(
          new ApiError('The session token is missing or wrong.', 401),
        ),
    });
    const { memory } = memoryWith(STORED);

    const result = await loadWorkflow(api, undefined, memory);

    expect(memory.recall()).toBeUndefined();
    expect(result).toMatchObject({ ok: false });
    expect(result.ok === false && result.message).toMatch(
      /server no longer knows this session.*Start `flow view` again/s,
    );
  });

  it('keeps the token when the server does not answer', async () => {
    const api = fakeApi({
      getWorkflow: vi.fn().mockRejectedValue(new ApiError('Not reached.', 0)),
    });
    const { memory } = memoryWith(STORED);

    const result = await loadWorkflow(api, undefined, memory);

    expect(memory.recall()).toEqual(STORED);
    expect(result).toEqual({
      ok: false,
      message:
        'Not reached. If it stopped, start `flow view` again and open the address it prints.',
    });
  });

  it('does not forget a newer session when an older token is refused late', async () => {
    let refuse!: () => void;
    const api = fakeApi({
      getWorkflow: vi.fn().mockImplementation(
        () =>
          new Promise((_, reject) => {
            refuse = () => reject(new ApiError('Wrong.', 401));
          }),
      ),
    });
    const { memory } = memoryWith(STORED);
    const loading = loadWorkflow(api, undefined, memory);
    memory.remember({ token: 'newer-token', harness: STORED.harness });

    refuse();
    await loading;

    expect(memory.recall()).toEqual({
      token: 'newer-token',
      harness: STORED.harness,
    });
  });
});

describe('withDocument', () => {
  const document = { ...HELLO_DOCUMENT, hash: 'd'.repeat(64) };

  it('swaps the document and retargets file-bound calls', async () => {
    const result = await loadWorkflow(fakeApi(), 'code-1', freshMemory());
    if (!result.ok || !result.workflow) throw new Error('The load failed.');

    const swapped = withDocument(result, document);
    if (!swapped?.ok || !swapped.workflow) throw new Error('The swap failed.');

    expect(swapped.workflow.document).toBe(document);
    expect(swapped.workflow.harness).toBe(result.workflow.harness);
    expect(swapped.workflow.edits).not.toBe(result.workflow.edits);
    expect(swapped.remember).toBe(result.remember);
  });

  it('leaves a failed load and no load as they are', () => {
    const failed = { ok: false, message: 'No.' } as const;

    expect(withDocument(failed, document)).toBe(failed);
    expect(withDocument(undefined, document)).toBeUndefined();
  });
});

describe('loadOnOpen', () => {
  const refusedCode = () =>
    vi
      .fn()
      .mockRejectedValue(new ApiError('The launch code is not valid.', 401));

  it('resumes the kept session when the code in the address is spent', async () => {
    const api = fakeApi({ createSession: refusedCode() });
    const { memory } = memoryWith(STORED);

    const result = await loadOnOpen(api, 'spent', memory);

    expect(result).toMatchObject({
      ok: true,
      workflow: { harness: 'claude' },
    });
    expect(api.getWorkflow).toHaveBeenCalledWith('stored-token');
    expect(memory.recall()).toEqual(STORED);
  });

  it('tells why the code was not opened when it resumes the kept session', async () => {
    const api = fakeApi({ createSession: refusedCode() });

    const result = await loadOnOpen(api, 'spent', memoryWith(STORED).memory);

    expect(result).toMatchObject({
      ok: true,
      refused: 'The launch code is not valid.',
    });
  });

  it('tells nothing when the code opens the workflow', async () => {
    const result = await loadOnOpen(
      fakeApi(),
      'code-1',
      memoryWith(STORED).memory,
    );

    expect(result).not.toHaveProperty('refused');
  });

  it('shows the error of the code when the kept session fails too', async () => {
    const api = fakeApi({
      createSession: refusedCode(),
      getWorkflow: vi.fn().mockRejectedValue(new ApiError('Wrong.', 401)),
    });
    const { memory } = memoryWith(STORED);

    const result = await loadOnOpen(api, 'spent', memory);

    expect(result).toEqual({
      ok: false,
      message: 'The launch code is not valid.',
    });
    expect(memory.recall()).toBeUndefined();
  });

  it('shows the error of the code when no session is kept', async () => {
    const result = await loadOnOpen(
      fakeApi({ createSession: refusedCode() }),
      'spent',
      memoryWith().memory,
    );

    expect(result).toEqual({
      ok: false,
      message: 'The launch code is not valid.',
    });
  });

  it('does not touch the kept session when the code works', async () => {
    const api = fakeApi();
    const { memory } = memoryWith(STORED);

    await loadOnOpen(api, 'code-1', memory);

    expect(api.getWorkflow).toHaveBeenCalledExactlyOnceWith('token-1');
  });

  it('keeps the session of the code when its first load fails and the kept session is dead', async () => {
    const api = fakeApi({
      getWorkflow: vi.fn((token: string) =>
        Promise.reject(
          token === 'stored-token'
            ? new ApiError('Wrong.', 401)
            : new ApiError('Server error.', 500),
        ),
      ),
    });
    const { memory } = memoryWith(STORED);

    const result = await loadOnOpen(api, 'code-1', memory);

    expect(result).toMatchObject({ ok: false });
    expect(memory.recall()).toEqual({ token: 'token-1', harness: 'kiro-cli' });
  });

  it('resumes the kept session when there is no code', async () => {
    const api = fakeApi();

    await loadOnOpen(api, undefined, memoryWith(STORED).memory);

    expect(api.getWorkflow).toHaveBeenCalledWith('stored-token');
  });
});

const PASTED: SessionRecord = { token: 'token-1', harness: 'kiro-cli' };
const PENDING: SessionRecord = { token: 'pending-token', harness: 'fake' };

const serverError = () => new ApiError('Server error.', 500);
const unknownSession = () => new ApiError('Wrong.', 401);

function apiByToken(failures: Record<string, ApiError>): WorkflowApi {
  return fakeApi({
    getWorkflow: vi.fn((token: string) =>
      failures[token]
        ? Promise.reject(failures[token])
        : Promise.resolve(HELLO_DOCUMENT),
    ),
  });
}

function memoryWithPending(kept?: typeof STORED) {
  const { memory } = memoryWith(kept);
  memory.holdPending(PENDING);
  return memory;
}

describe('loadWorkflow with a pasted code over a kept session', () => {
  it('holds the session of the code as pending at once, so a failed load does not lose it', async () => {
    const { memory } = memoryWith(STORED);

    const result = await loadWorkflow(
      apiByToken({ 'token-1': serverError() }),
      'code-1',
      memory,
    );

    expect(result).toMatchObject({ ok: false });
    expect(memory.recall()).toEqual(STORED);
    expect(memory.recallPending()).toEqual(PASTED);
  });

  it('holds nothing when the code is refused', async () => {
    const api = fakeApi({
      createSession: vi.fn().mockRejectedValue(unknownSession()),
    });
    const { memory } = memoryWith(STORED);

    await loadWorkflow(api, 'spent', memory);

    expect(memory.recallPending()).toBeUndefined();
  });

  it('keeps the session and holds nothing once told to', async () => {
    const { memory } = memoryWith(STORED);
    const result = await loadWorkflow(fakeApi(), 'code-1', memory);
    if (!result.ok || !result.workflow) throw new Error('The load failed.');

    result.remember();

    expect(memory.recall()).toEqual(PASTED);
    expect(memory.recallPending()).toBeUndefined();
  });

  it('holds the newest of two failed pastes as pending and keeps the shown session', async () => {
    const memory = memoryWithPending(STORED);

    const result = await loadWorkflow(
      apiByToken({ 'token-1': serverError() }),
      'code-2',
      memory,
    );

    expect(result).toMatchObject({ ok: false });
    expect(memory.recall()).toEqual(STORED);
    expect(memory.recallPending()).toEqual(PASTED);
  });

  it('drops the pending session when its load answers 401', async () => {
    const { memory } = memoryWith(STORED);

    await loadWorkflow(
      apiByToken({ 'token-1': unknownSession() }),
      'code-1',
      memory,
    );

    expect(memory.recallPending()).toBeUndefined();
    expect(memory.recall()).toEqual(STORED);
  });
});

describe('loadWorkflow with a pending session', () => {
  it('opens the pending session before the kept one', async () => {
    const api = fakeApi();

    const result = await loadWorkflow(
      api,
      undefined,
      memoryWithPending(STORED),
    );

    expect(api.getWorkflow).toHaveBeenCalledExactlyOnceWith('pending-token');
    expect(result).toMatchObject({
      ok: true,
      workflow: { harness: 'fake' },
    });
    expect(result).not.toHaveProperty('refused');
  });

  it('keeps it in place of the kept session once told to', async () => {
    const memory = memoryWithPending(STORED);
    const result = await loadWorkflow(fakeApi(), undefined, memory);
    if (!result.ok || !result.workflow) throw new Error('The load failed.');

    result.remember();

    expect(memory.recall()).toEqual(PENDING);
    expect(memory.recallPending()).toBeUndefined();
  });

  it('opens it when no session is kept', async () => {
    const result = await loadWorkflow(
      fakeApi(),
      undefined,
      memoryWithPending(),
    );

    expect(result).toMatchObject({
      ok: true,
      workflow: { harness: 'fake' },
    });
  });

  it('opens the kept session and tells why when the server refuses the pending one', async () => {
    const memory = memoryWithPending(STORED);

    const result = await loadWorkflow(
      apiByToken({ 'pending-token': unknownSession() }),
      undefined,
      memory,
    );

    expect(result).toMatchObject({
      ok: true,
      workflow: { harness: 'claude' },
    });
    expect(result).not.toHaveProperty('refused');
    expect(memory.recallPending()).toBeUndefined();
  });

  it('opens the kept session when the pending one fails to load, and holds the pending one', async () => {
    const memory = memoryWithPending(STORED);

    const result = await loadWorkflow(
      apiByToken({ 'pending-token': serverError() }),
      undefined,
      memory,
    );

    expect(result).toMatchObject({
      ok: true,
      workflow: { harness: 'claude' },
    });
    expect(result).not.toHaveProperty('refused');
    expect(memory.recallPending()).toEqual(PENDING);
  });

  it('holds the pending session after the kept one is shown in its place', async () => {
    const memory = memoryWithPending(STORED);
    const result = await loadWorkflow(
      apiByToken({ 'pending-token': serverError() }),
      undefined,
      memory,
    );
    if (!result.ok || !result.workflow) throw new Error('The load failed.');

    result.remember();

    expect(memory.recall()).toEqual(STORED);
    expect(memory.recallPending()).toEqual(PENDING);
  });

  it('keeps the kept session when only the pending one is refused, though both have one harness', async () => {
    const { memory } = memoryWith(STORED);
    memory.holdPending({ token: 'pending-token', harness: STORED.harness });

    await loadWorkflow(
      apiByToken({ 'pending-token': unknownSession() }),
      undefined,
      memory,
    );

    expect(memory.recall()).toEqual(STORED);
    expect(memory.recallPending()).toBeUndefined();
  });

  it('holds the pending session when only the kept one is refused, though both have one harness', async () => {
    const { memory } = memoryWith(STORED);
    const pending = { token: 'pending-token', harness: STORED.harness };
    memory.holdPending(pending);

    const result = await loadWorkflow(
      apiByToken({
        'pending-token': serverError(),
        'stored-token': unknownSession(),
      }),
      undefined,
      memory,
    );

    expect(result).toEqual({
      ok: false,
      message: expect.stringMatching(/^Server error\./),
    });
    expect(memory.recall()).toBeUndefined();
    expect(memory.recallPending()).toEqual(pending);
  });

  it('shows the error of the pending session when the kept one fails too, and holds the pending one', async () => {
    const memory = memoryWithPending(STORED);

    const result = await loadWorkflow(
      apiByToken({
        'pending-token': serverError(),
        'stored-token': unknownSession(),
      }),
      undefined,
      memory,
    );

    expect(result).toEqual({
      ok: false,
      message: expect.stringMatching(/^Server error\./),
    });
    expect(memory.recall()).toBeUndefined();
    expect(memory.recallPending()).toEqual(PENDING);
  });
});

describe('loadOnOpen after a pasted code whose first load failed', () => {
  it('resumes the pasted session on a reload, though the kept session is dead', async () => {
    const { memory } = memoryWith(STORED);
    const api = fakeApi({
      getWorkflow: vi
        .fn()
        .mockRejectedValueOnce(serverError())
        .mockResolvedValue(HELLO_DOCUMENT),
    });
    await loadWorkflow(api, 'code-1', memory);
    vi.mocked(api.getWorkflow).mockImplementation((token) =>
      token === 'stored-token'
        ? Promise.reject(unknownSession())
        : Promise.resolve(HELLO_DOCUMENT),
    );

    const result = await loadOnOpen(api, undefined, memory);

    expect(result).toMatchObject({
      ok: true,
      workflow: { harness: 'kiro-cli' },
    });
    expect(api.getWorkflow).toHaveBeenLastCalledWith('token-1');
  });
});

describe('loadOnOpen sessions', () => {
  it('resumes the session kept when the open began, not the one the open just made', async () => {
    const api = apiByToken({ 'token-1': serverError() });
    const { memory } = memoryWith(STORED);

    const result = await loadOnOpen(api, 'code-1', memory);

    expect(vi.mocked(api.getWorkflow).mock.calls).toEqual([
      ['token-1'],
      ['stored-token'],
    ]);
    expect(result).toMatchObject({
      ok: true,
      workflow: { harness: 'claude' },
      refused: expect.stringMatching(/^Server error\./),
    });
    if (!result.ok || !result.workflow) throw new Error('The load failed.');
    result.remember();
    expect(memory.recall()).toEqual(STORED);
  });

  it('drops a pending session when the session of the address is kept', async () => {
    const memory = memoryWithPending(STORED);

    await loadOnOpen(fakeApi(), 'code-1', memory);

    expect(memory.recall()).toEqual(PASTED);
    expect(memory.recallPending()).toBeUndefined();
  });

  it('opens the pending session when the code of the address is refused', async () => {
    const api = fakeApi({
      createSession: vi.fn().mockRejectedValue(unknownSession()),
    });

    const result = await loadOnOpen(api, 'spent', memoryWithPending(STORED));

    expect(result).toMatchObject({
      ok: true,
      workflow: { harness: 'fake' },
      refused: 'Wrong.',
    });
  });

  it('does not overwrite a newer session that has the same harness, nor hold the session of the address', async () => {
    let open!: () => void;
    const api = fakeApi({
      createSession: vi.fn().mockImplementation(
        () =>
          new Promise((resolve) => {
            open = () => resolve({ ...HELLO_SESSION, harness: STORED.harness });
          }),
      ),
    });
    const { memory } = memoryWith(STORED);
    const loading = loadOnOpen(api, 'code-1', memory);
    const newer = { token: 'newer-token', harness: STORED.harness };
    memory.remember(newer);

    open();
    await loading;

    expect(memory.recall()).toEqual(newer);
    expect(memory.recallPending()).toBeUndefined();
  });
});

function slowSession() {
  let answer!: (harness: string) => void;
  const api = fakeApi({
    createSession: vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = (harness) => resolve({ ...HELLO_SESSION, harness });
        }),
    ),
  });
  return { api, answer: (harness: string) => answer(harness) };
}

describe('a session that answers after a newer one was kept', () => {
  const newer: SessionRecord = { token: 'newer-token', harness: 'kiro-cli' };

  it('is not held as pending when a paste over a kept session answers late', async () => {
    const { api, answer } = slowSession();
    const { memory } = memoryWith(STORED);
    const loading = loadWorkflow(api, 'slow', memory);
    memory.remember(newer);

    answer('kiro-cli');
    await loading;

    expect(memory.recall()).toEqual(newer);
    expect(memory.recallPending()).toBeUndefined();
  });

  it('does not replace a pending session that a newer paste held meanwhile', async () => {
    const { api, answer } = slowSession();
    const { memory } = memoryWith(STORED);
    const loading = loadWorkflow(api, 'slow', memory);
    memory.remember(newer);
    memory.holdPending(PENDING);

    answer('kiro-cli');
    await loading;

    expect(memory.recall()).toEqual(newer);
    expect(memory.recallPending()).toEqual(PENDING);
  });

  it('is not held or kept when a paste with nothing kept answers late', async () => {
    const { api, answer } = slowSession();
    const { memory } = memoryWith();
    const loading = loadWorkflow(api, 'slow', memory);
    memory.remember(newer);

    answer('kiro-cli');
    await loading;

    expect(memory.recall()).toEqual(newer);
    expect(memory.recallPending()).toBeUndefined();
  });

  it('is not held as pending when an open with nothing kept answers late', async () => {
    const { api, answer } = slowSession();
    const { memory } = memoryWith();
    const loading = loadOnOpen(api, 'slow', memory);
    memory.remember(newer);

    answer('kiro-cli');
    await loading;

    expect(memory.recall()).toEqual(newer);
    expect(memory.recallPending()).toBeUndefined();
  });

  it('is still held as pending when nothing was kept meanwhile', async () => {
    const { api, answer } = slowSession();
    const { memory } = memoryWith(STORED);
    const loading = loadWorkflow(api, 'slow', memory);

    answer('kiro-cli');
    await loading;

    expect(memory.recall()).toEqual(STORED);
    expect(memory.recallPending()).toEqual(PASTED);
  });
});

describe('a 401 on a call after the load', () => {
  const lost = () =>
    vi
      .fn()
      .mockRejectedValue(
        new ApiError('The session token is missing or wrong.', 401),
      );

  async function editsOf(api: WorkflowApi, memory = memoryWith(STORED).memory) {
    const result = await loadWorkflow(api, undefined, memory);
    if (!result.ok || !result.workflow) throw new Error('The load failed.');
    return { edits: result.workflow.edits, memory };
  }

  it('keeps the session on a failure that is not a 401', async () => {
    const { edits, memory } = await editsOf(
      fakeApi({
        checkWorkflow: vi
          .fn()
          .mockRejectedValue(new ApiError('Not reached.', 0)),
      }),
    );

    await expect(edits.check('text')).rejects.toThrow('Not reached.');
    expect(memory.recall()).toEqual(STORED);
  });

  it('does not forget a newer session', async () => {
    const { edits, memory } = await editsOf(fakeApi({ checkWorkflow: lost() }));
    memory.remember({ token: 'newer-token', harness: 'kiro-cli' });

    await expect(edits.check('text')).rejects.toThrow();
    expect(memory.recall()?.token).toBe('newer-token');
  });
});

describe('a server with no workflow open', () => {
  const NOTHING_OPEN = new ApiError(
    'No workflow is open.',
    409,
    'no_workflow_open',
    undefined,
    [],
    undefined,
    'Open one of your workflows, copy one from the Library, or make a new one.',
  );
  // A session with no `root`, as a server with nothing open sends it.
  const WITHOUT_ROOT: Session = {
    token: HELLO_SESSION.token,
    harness: HELLO_SESSION.harness,
    apiVersion: HELLO_SESSION.apiVersion,
  };

  function nothingOpenApi(overrides: Partial<WorkflowApi> = {}): WorkflowApi {
    return fakeApi({
      createSession: vi.fn().mockResolvedValue(WITHOUT_ROOT),
      getWorkflow: vi.fn().mockRejectedValue(NOTHING_OPEN),
      ...overrides,
    });
  }

  it('loads as nothing open, with no document and the session to keep, on the first load', async () => {
    const memory = freshMemory();

    const result = await loadWorkflow(nothingOpenApi(), 'code-1', memory);

    if (!result.ok || !result.nothingOpen) throw new Error('Not nothing open.');
    expect(result.workflow).toBeUndefined();
    expect(result.nothingOpen.harness).toBe('kiro-cli');
    // The session is kept, so a reload does not need the spent code.
    result.remember();
    expect(memory.recall()?.token).toBe('token-1');
  });

  it('loads as nothing open on a resume from the kept session', async () => {
    const { memory } = memoryWith(STORED);

    const result = await loadWorkflow(nothingOpenApi(), undefined, memory);

    if (!result.ok || !result.nothingOpen) throw new Error('Not nothing open.');
    expect(result.nothingOpen.harness).toBe('claude');
  });

  it('carries the capabilities and the project folder of the session', async () => {
    const api = nothingOpenApi({
      createSession: vi.fn().mockResolvedValue({
        ...WITHOUT_ROOT,
        capabilities: ['listWorkflows'],
        projectRoot: '~/work/app',
      }),
    });

    const result = await loadWorkflow(api, 'code-1', freshMemory());

    if (!result.ok || !result.nothingOpen) throw new Error('Not nothing open.');
    expect(result.nothingOpen.capabilities).toEqual(['listWorkflows']);
    expect(result.nothingOpen.projectRoot).toBe('~/work/app');
  });

  it('gives the token through withToken, and the result has no token field', async () => {
    const result = await loadWorkflow(
      nothingOpenApi(),
      'code-1',
      freshMemory(),
    );

    if (!result.ok || !result.nothingOpen) throw new Error('Not nothing open.');
    expect(result.nothingOpen.withToken((token) => token)).toBe('token-1');
    expect(JSON.stringify(result.nothingOpen)).not.toContain('token-1');
  });

  it('becomes the loaded workflow of the document that an open, a copy or a create made the root', async () => {
    const memory = freshMemory();
    const api = nothingOpenApi();
    const result = await loadWorkflow(api, 'code-1', memory);

    const opened = withDocument(result, HELLO_DOCUMENT);

    if (!opened?.ok || !opened.workflow) throw new Error('Not opened.');
    expect(opened.nothingOpen).toBeUndefined();
    expect(opened.workflow.document).toBe(HELLO_DOCUMENT);
    // The calls of the workflow are the calls of the same session, and name the document.
    await opened.workflow.edits.save('text', HELLO_HASH);
    expect(api.saveWorkflow).toHaveBeenCalledWith(
      'token-1',
      'text',
      HELLO_HASH,
      HELLO_DOCUMENT.name,
    );
  });

  it('is not a failure for a 409 of another code, or for another status', async () => {
    for (const error of [
      new ApiError('Busy.', 409, 'already_running'),
      new ApiError('No.', 403, 'no_workflow_open'),
      new ApiError('Gone.', 500),
    ]) {
      const api = nothingOpenApi({
        getWorkflow: vi.fn().mockRejectedValue(error),
      });
      const result = await loadWorkflow(api, 'code-1', freshMemory());
      expect(result.ok, error.message).toBe(false);
    }
  });

  it('forgets the session on a 401, as a load with a workflow does', async () => {
    const { memory } = memoryWith(STORED);
    const api = nothingOpenApi({
      getWorkflow: vi.fn().mockRejectedValue(new ApiError('No.', 401)),
    });

    const result = await loadWorkflow(api, undefined, memory);

    expect(result.ok).toBe(false);
    expect(memory.recall()).toBeUndefined();
  });

  it('does not name a workflow, so nothing can send an empty name', async () => {
    const result = await loadWorkflow(
      nothingOpenApi(),
      'code-1',
      freshMemory(),
    );

    expect(openWorkflowName(result)).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('"name":""');
  });

  it('reads the workflow of a reload after it as the server answers it', async () => {
    const api = fakeApi();
    const loadedResult = await loadWorkflow(api, 'code-1', freshMemory());
    if (!loadedResult.ok || !loadedResult.workflow) throw new Error('Failed.');
    api.getWorkflow = vi.fn().mockRejectedValue(NOTHING_OPEN);

    await expect(loadedResult.workflow.edits.reload()).rejects.toBe(
      NOTHING_OPEN,
    );
  });
});
