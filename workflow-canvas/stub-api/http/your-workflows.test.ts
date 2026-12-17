// SPDX-License-Identifier: Apache-2.0
/** Calls the list and open routes of the project and user workflows over HTTP. */
import { describe, expect, it } from 'vitest';
import { DEFAULT_STAGE_MS } from '../core/runs.ts';
import { LAUNCH_CODE } from '../test-support/harness.ts';
import { expectContract, expectError } from '../test-support/contract.ts';
import { useStub } from '../test-support/harness.ts';

const LIST = '/api/workflows';
const OPEN = '/api/workflow/open';

const oneStage = (name: string, outcome = 'The change is reviewed') =>
  `format: konductor/1
name: ${name}
version: 0.1.0
intent:
  outcome: ${outcome}
stages:
  - name: agent-1
    agent: k-developer
`;

const FOLDERS = {
  files: {
    hello: oneStage('hello'),
    both: oneStage('both', 'From the project'),
  },
  userFiles: { both: oneStage('both', 'From home'), mine: oneStage('mine') },
  projectRoot: '~/work/app',
};

describe('GET /api/workflows', () => {
  const stub = useStub(FOLDERS);

  it('lists each workflow of the two folders once, in name order, the project file first', async () => {
    const reply = await stub().client.get(LIST);
    expectContract(reply, 'GET', LIST);
    expect(reply.body).toEqual({
      workflows: [
        {
          name: 'both',
          scope: 'project',
          path: '~/work/app/.konductor/workflows/both.yml',
        },
        {
          name: 'hello',
          scope: 'project',
          path: '~/work/app/.konductor/workflows/hello.yml',
        },
        {
          name: 'mine',
          scope: 'user',
          path: '~/.konductor/workflows/mine.yml',
        },
      ],
    });
  });
});

describe('POST /api/workflow/open', () => {
  const stub = useStub(FOLDERS);

  it('makes a user workflow the root, and a save writes the user file', async () => {
    const opened = await stub().client.post(OPEN, { name: 'mine' });
    expectContract(opened, 'POST', OPEN);
    expect(opened.body).toMatchObject({
      name: 'mine',
      text: oneStage('mine'),
      read_only: false,
      view: { name: 'mine' },
    });
    const { hash } = opened.body as { hash: string };
    const saved = await stub().client.put('/api/workflow', {
      text: oneStage('mine', 'Edited'),
      base_hash: hash,
    });
    expect(saved.status).toBe(200);
    expect(await stub().client.get('/api/workflow')).toMatchObject({
      body: { name: 'mine', text: oneStage('mine', 'Edited') },
    });
    const listed = await stub().client.get(LIST);
    expect(listed.body).toMatchObject({
      workflows: expect.arrayContaining([
        expect.objectContaining({ name: 'mine', scope: 'user' }),
      ]),
    });
  });

  it('opens the project file of a name both folders have', async () => {
    const opened = await stub().client.post(OPEN, { name: 'both' });
    expect(opened.body).toMatchObject({
      text: oneStage('both', 'From the project'),
    });
  });

  it('leaves an opened workflow untrusted', async () => {
    await stub().client.post(OPEN, { name: 'mine' });
    const run = await stub().client.post('/api/run', {
      params: { goal: 'Run it' },
    });
    expectError(run, 409, 'trust_required');
  });

  it('keeps the trust of the start root after a create and an open back to it', async () => {
    await stub().client.post('/api/workflows', {
      name: 'fresh',
      text: oneStage('fresh'),
    });
    await stub().client.post(OPEN, { name: 'hello' });
    const run = await stub().client.post('/api/run', {
      params: { goal: 'Run it' },
    });
    expect(run.status).toBe(202);
  });

  it.each([
    [{}, 400, 'bad_request'],
    [{ name: 'mine', text: 'x' }, 400, 'bad_request'],
    [{ name: 7 }, 400, 'bad_request'],
    [{ name: 'library/k-codebase-analysis' }, 400, 'bad_name'],
    [{ name: '../mine' }, 400, 'bad_name'],
    [{ name: 'absent' }, 404, 'not_found'],
    [{ name: 'k-codebase-analysis' }, 404, 'not_found'],
  ])('refuses %j with %i %s and keeps the root', async (body, status, code) => {
    const reply = await stub().client.post(OPEN, body);
    expectError(reply, status, code);
    expect(await stub().client.get('/api/workflow')).toMatchObject({
      body: { name: 'hello' },
    });
  });

  it('refuses while a run is active, then opens after it', async () => {
    const started = await stub().client.post('/api/run', {
      params: { goal: 'Keep the root active' },
    });
    expect(started.status).toBe(202);
    const runId = (started.body as { run_id: string }).run_id;
    const refused = await stub().client.post(OPEN, { name: 'mine' });
    expectError(refused, 409, 'already_running');
    expect(refused.body).toMatchObject({ run_id: runId });
    expect(await stub().client.get('/api/workflow')).toMatchObject({
      body: { name: 'hello' },
    });
    stub().clock.advance(2 * DEFAULT_STAGE_MS);
    expect(await stub().client.post(OPEN, { name: 'mine' })).toMatchObject({
      status: 200,
      body: { name: 'mine' },
    });
  });
});

describe('POST /api/session with no project folder', () => {
  const stub = useStub({ ...FOLDERS, projectRoot: null }, false);

  it('names no project root', async () => {
    const reply = await stub().client.post('/api/session', {
      code: LAUNCH_CODE,
    });
    expect(reply.status).toBe(200);
    expect(reply.body).not.toHaveProperty('project_root');
  });
});

describe('your workflows with no project folder', () => {
  const stub = useStub({ ...FOLDERS, projectRoot: null });

  it('lists and opens the user folder only', async () => {
    expect((await stub().client.get(LIST)).body).toEqual({
      workflows: [
        {
          name: 'both',
          scope: 'user',
          path: '~/.konductor/workflows/both.yml',
        },
        {
          name: 'mine',
          scope: 'user',
          path: '~/.konductor/workflows/mine.yml',
        },
      ],
    });
    expectError(
      await stub().client.post(OPEN, { name: 'hello' }),
      404,
      'not_found',
    );
    expect(
      (await stub().client.post(OPEN, { name: 'both' })).body,
    ).toMatchObject({ name: 'both', text: oneStage('both', 'From home') });
  });
});

describe('a create with no project folder', () => {
  const stub = useStub({ ...FOLDERS, projectRoot: null });

  it('answers 409 no_project and writes nothing, as a list and an open see', async () => {
    const reply = await stub().client.post('/api/workflows', {
      name: 'fresh',
      text: oneStage('fresh'),
    });
    expectContract(reply, 'POST', '/api/workflows');
    expectError(reply, 409, 'no_project');
    expect(reply.body).toHaveProperty('fix');
    expectError(
      await stub().client.post(OPEN, { name: 'fresh' }),
      404,
      'not_found',
    );
  });
});
