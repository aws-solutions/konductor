// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
/**
 * Holds the "about 12 seconds" the trust dialog says to the time `flow view`
 * really waits for an answer, `TRUST_ASK_LIMIT` in `trust_ask.rs`, so a change
 * on either side fails here instead of leaving a dialog that promises the
 * wrong wait.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TRUST_QUESTION_SECONDS } from '../src/execution/core/trust.ts';

// The CLI source sits outside this package, so this test needs the whole
// repository checked out, with `cli/` next to `workflow-canvas/`.
const TRUST_ASK_SOURCE = new URL(
  '../../cli/konductor-rs/src/cli/flow/trust_ask.rs',
  import.meta.url,
);

describe('the wait the trust dialog names', () => {
  it('is the TRUST_ASK_LIMIT of flow view', () => {
    expect(
      existsSync(TRUST_ASK_SOURCE),
      `${fileURLToPath(TRUST_ASK_SOURCE)} is missing: run this test from a full checkout of the repository`,
    ).toBe(true);
    const source = readFileSync(TRUST_ASK_SOURCE, 'utf8');
    const seconds =
      /const\s+TRUST_ASK_LIMIT:\s*Duration\s*=\s*Duration::from_secs\((\d+)\)/.exec(
        source,
      )?.[1];

    expect(seconds).toBeDefined();
    expect(TRUST_QUESTION_SECONDS).toBe(Number(seconds));
  });
});
