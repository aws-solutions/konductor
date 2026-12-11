// SPDX-License-Identifier: Apache-2.0
/**
 * A session that starts with no workflow open (`flow view` with no name): the
 * session has no `root`, the calls that need a root are 409 `no_workflow_open`,
 * and the run list is empty. Opening a workflow makes it the root.
 */
import { describe, expect, it } from 'vitest';
import { LAUNCH_CODE, useStub } from '../test-support/harness.ts';
import { expectContract, expectError } from '../test-support/contract.ts';

const SESSION = '/api/session';
const WORKFLOW = '/api/workflow';
const OPEN = '/api/workflow/open';

const TEXT = `format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Say hello
stages:
  - name: agent-1
    agent: k-developer
`;

describe('a session with no workflow open, before sign in', () => {
  const stub = useStub({ root: null }, false);

  it('leaves root out of the session, and does not send null', async () => {
    const reply = await stub().client.post(SESSION, { code: LAUNCH_CODE });
    expectContract(reply, 'POST', SESSION);
    expect(reply.status).toBe(200);
    expect(reply.body).not.toHaveProperty('root');
    expect(reply.body).toHaveProperty('token');
  });
});

describe('a session with no workflow open', () => {
  const stub = useStub({ root: null });

  it('refuses the four calls that need a root with 409 and a fix', async () => {
    const { client } = stub();
    const replies = [
      ['GET', WORKFLOW, await client.get(WORKFLOW)],
      [
        'PUT',
        WORKFLOW,
        await client.put(WORKFLOW, { text: TEXT, base_hash: null }),
      ],
      [
        'POST',
        '/api/validate',
        await client.post('/api/validate', { text: TEXT }),
      ],
      [
        'POST',
        '/api/run',
        await client.post('/api/run', { params: { goal: 'Say hello' } }),
      ],
    ] as const;
    for (const [method, path, reply] of replies) {
      expectContract(reply, method, path);
      expectError(reply, 409, 'no_workflow_open');
      expect(reply.body, `${method} ${path}`).toHaveProperty('fix');
    }
  });

  it('refuses a name that is not a name with 400 before it says nothing is open', async () => {
    const reply = await stub().client.put(WORKFLOW, {
      name: 'Not A Name',
      text: TEXT,
      base_hash: null,
    });
    expectError(reply, 400, 'bad_name');
  });

  it('refuses a read of a name that is not a name, or is given twice, with 400 before the 409', async () => {
    const { client } = stub();
    for (const query of ['?name=Not%20A%20Name', '?name=hello&name=hello']) {
      const reply = await client.get(`${WORKFLOW}${query}`);
      expectError(reply, 400, 'bad_name');
    }
  });

  it('answers 409 before the hash, the text and the name are looked at', async () => {
    const { client } = stub();
    const tooLarge = 'a'.repeat(262_145);
    const saves = [
      { text: TEXT, base_hash: 'zz' },
      { text: tooLarge, base_hash: null },
      { text: 'a: [', base_hash: null },
      { name: 'other', text: TEXT, base_hash: null },
    ];
    for (const body of saves) {
      expectError(await client.put(WORKFLOW, body), 409, 'no_workflow_open');
    }
    for (const text of [tooLarge, 'a: [']) {
      const reply = await client.post('/api/validate', { text });
      expectError(reply, 409, 'no_workflow_open');
    }
    const other = await client.get(`${WORKFLOW}?name=other`);
    expectError(other, 409, 'no_workflow_open');
  });

  it('lists no runs, and does not refuse the list', async () => {
    const reply = await stub().client.get('/api/runs');
    expectContract(reply, 'GET', '/api/runs');
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ runs: [] });
  });

  it('makes a workflow that is opened the root', async () => {
    const { client } = stub();
    const opened = await client.post(OPEN, { name: 'hello' });
    expect(opened.status).toBe(200);
    const loaded = await client.get(WORKFLOW);
    expect(loaded.status).toBe(200);
    expect(loaded.body).toMatchObject({ name: 'hello' });
  });
});
