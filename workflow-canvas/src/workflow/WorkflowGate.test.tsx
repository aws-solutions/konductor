// SPDX-License-Identifier: Apache-2.0
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HELLO_DOCUMENT, loaded } from '../test-support/fixtures';
import type { LoadResult } from './load-workflow';
import { WorkflowGate } from './WorkflowGate';

function gate(result: LoadResult) {
  return (
    <WorkflowGate result={result}>
      {() => <div role="region" aria-label="Recipe graph" />}
    </WorkflowGate>
  );
}

describe('WorkflowGate', () => {
  it('draws a new canvas when the workflow is replaced, so it is fitted again', () => {
    const { rerender } = render(gate(loaded(HELLO_DOCUMENT)));
    const before = screen.getByRole('region', { name: 'Recipe graph' });

    rerender(gate(loaded(HELLO_DOCUMENT)));

    expect(screen.getByRole('region', { name: 'Recipe graph' })).not.toBe(
      before,
    );
  });

  it('keeps the canvas while the same result is drawn again', () => {
    const result = loaded(HELLO_DOCUMENT);
    const { rerender } = render(gate(result));
    const before = screen.getByRole('region', { name: 'Recipe graph' });

    rerender(gate(result));

    expect(screen.getByRole('region', { name: 'Recipe graph' })).toBe(before);
  });

  it('says that no recipe is open, and draws nothing, for a server with none open', () => {
    render(
      gate({
        ok: true,
        nothingOpen: {
          harness: 'kiro-cli',
          withToken: (use) => use('token-1'),
          retarget: (document) => loaded(document).workflow,
        },
        remember: () => undefined,
      }),
    );

    expect(screen.getByText('No recipe is open')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Recipe graph' })).toBeNull();
  });
});
