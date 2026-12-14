// SPDX-License-Identifier: Apache-2.0
import createWrapper from '@cloudscape-design/components/test-utils/dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BLANK_OUTCOME } from '../designer/core/outcome-text';
import { IntentPanel } from './IntentPanel';

function outcomeBox(outcome: string, onOutcomeChange = vi.fn()) {
  render(
    <IntentPanel
      intent={{ outcome, checkCount: 0, paramCount: 1 }}
      onOutcomeChange={onOutcomeChange}
    />,
  );
  return screen.getByRole('textbox', { name: 'outcome' }) as HTMLInputElement;
}

describe('IntentPanel', () => {
  it('shows the blank ask as a placeholder, with nothing to select first', () => {
    const box = outcomeBox(BLANK_OUTCOME);

    expect(box.value).toBe('');
    expect(box.placeholder).toBe(BLANK_OUTCOME);
    expect(box.getAttribute('aria-invalid')).not.toBe('true');
  });

  it('takes the first word typed as the whole outcome', () => {
    const change = vi.fn();
    const box = outcomeBox(BLANK_OUTCOME, change);

    fireEvent.change(box, { target: { value: 'W' } });

    expect(change).toHaveBeenCalledWith('W');
  });

  it('marks the blank ask wrong once the person leaves the field', () => {
    const box = outcomeBox(BLANK_OUTCOME);

    fireEvent.blur(box);

    expect(box.getAttribute('aria-invalid')).toBe('true');
    expect(
      createWrapper(document.body).findFormField()?.findError()?.getElement()
        .textContent,
    ).toBe(BLANK_OUTCOME);
  });

  it('shows any other outcome as its value', () => {
    expect(outcomeBox('Write a greeting').value).toBe('Write a greeting');
  });
});
