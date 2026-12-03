// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AttentionNotice } from './AttentionNotice';
import { attentionFor } from './core/attention';

describe('AttentionNotice', () => {
  it('says what the run is waiting for and offers what answers it', () => {
    const onAct = vi.fn();
    render(
      <AttentionNotice
        attention={attentionFor('draft', 'trust_required')}
        onAct={onAct}
      />,
    );

    expect(screen.getByTestId('attention-notice').textContent).toContain(
      'This recipe is waiting for you: trust it to run',
    );
    fireEvent.click(screen.getByTestId('attention-action'));
    expect(onAct).toHaveBeenCalledTimes(1);
  });

  it('names the reason on the notice, so the pattern is one piece per reason', () => {
    render(
      <AttentionNotice
        attention={attentionFor('draft', 'trust_required')}
        onAct={vi.fn()}
      />,
    );

    expect(
      screen.getByTestId('attention-notice').getAttribute('data-reason'),
    ).toBe('trust_required');
  });

  it('draws nothing when nothing is waiting', () => {
    const { container } = render(
      <AttentionNotice attention={undefined} onAct={vi.fn()} />,
    );

    expect(container.firstChild).toBeNull();
  });

  it('adds no live region: the sentence is announced once, elsewhere', () => {
    const { container } = render(
      <AttentionNotice
        attention={attentionFor('draft', 'trust_required')}
        onAct={vi.fn()}
      />,
    );

    expect(
      container.querySelector('[aria-live], [role="status"], [role="alert"]'),
    ).toBeNull();
  });
});
