// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/api';
import { keptOutputFailure } from './use-kept-output';

describe('keptOutputFailure', () => {
  it('reads a 404 no_output as a stage that kept none', () => {
    expect(
      keptOutputFailure(new ApiError('No output.', 404, 'no_output')),
    ).toEqual({ kind: 'none' });
  });

  it('says why any other failure could not be read', () => {
    expect(
      keptOutputFailure(
        new ApiError('There is no stage with this name.', 404, 'not_found'),
      ),
    ).toEqual({ kind: 'failed', message: 'There is no stage with this name.' });
  });
});
