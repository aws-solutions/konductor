// SPDX-License-Identifier: Apache-2.0
/** The build a stub reads: a release, or slice 7 when it is started with `build: '7'`. */
import { describe, expect, it } from 'vitest';
import { BUILD_SLICE } from '../core/keys.ts';
import { expectContract } from '../test-support/contract.ts';
import { useStub, type TestStub } from '../test-support/harness.ts';

const stage = (key: string) => `format: konductor/1
name: hello
version: 0.1.0
intent:
  outcome: Say hello.
stages:
  - name: write
    agent: k-developer
    ${key}
`;

async function diagnosticsOf(
  stub: TestStub,
  text: string,
): Promise<{ code: string; message: string }[]> {
  const reply = await stub.client.post('/api/validate', { text });
  expectContract(reply, 'POST', '/api/validate');
  return (reply.body as { diagnostics: { code: string; message: string }[] })
    .diagnostics;
}

describe('the build of a stub', () => {
  describe('of a release', () => {
    const stub = useStub({ build: BUILD_SLICE });

    it('names `with` as a key of a later slice', async () => {
      const found = await diagnosticsOf(stub(), stage('with: { p: x }'));
      expect(found.map((d) => d.code)).toEqual(['NOT_SUPPORTED_BY_THIS_BUILD']);
    });
  });

  describe('at slice 7', () => {
    const stub = useStub({ build: '7' });

    it('reads `with`', async () => {
      const found = await diagnosticsOf(stub(), stage('with: { p: x }'));
      expect(found.map((d) => d.code)).not.toContain(
        'NOT_SUPPORTED_BY_THIS_BUILD',
      );
    });

    it('names `parallel` as a key of slice 6, which it skips', async () => {
      const found = await diagnosticsOf(stub(), stage('parallel: true'));
      expect(found).toEqual([
        expect.objectContaining({
          code: 'NOT_SUPPORTED_BY_THIS_BUILD',
          message: expect.stringContaining('Slice 6 adds it.'),
        }),
      ]);
    });
  });
});
