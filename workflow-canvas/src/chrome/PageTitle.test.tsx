// SPDX-License-Identifier: Apache-2.0
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BLANK_OUTCOME } from '../designer/core/outcome-text';
import { PageTitle } from './PageTitle';

const title = (outcome: string) =>
  render(<PageTitle outcome={outcome} file="greet-check" />).container
    .textContent;

describe('PageTitle', () => {
  it('shows the outcome with the file name beside it', () => {
    expect(title('Write a greeting')).toBe('Write a greetinggreet-check');
  });

  it('shows the file name alone while the outcome is the blank ask', () => {
    expect(title(BLANK_OUTCOME)).toBe('greet-check');
  });

  it('shows the file name alone when the outcome is empty', () => {
    expect(title('  ')).toBe('greet-check');
  });
});
