// SPDX-License-Identifier: Apache-2.0

import { MAX_SERVED_OUTPUTS, MAX_SERVED_PATH_BYTES } from './contract.ts';

/**
 * The paths a passed stage is shown with, as the real server serves them: a
 * path of more than MAX_SERVED_PATH_BYTES bytes is left out, and the list is
 * cut to its first MAX_SERVED_OUTPUTS.
 */
export function servedOutputs(paths: readonly string[]): string[] {
  return paths
    .filter((path) => Buffer.byteLength(path, 'utf8') <= MAX_SERVED_PATH_BYTES)
    .slice(0, MAX_SERVED_OUTPUTS);
}
