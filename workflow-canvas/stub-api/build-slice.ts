// SPDX-License-Identifier: Apache-2.0
import { BUILD_SLICE, SLICES, type Slice } from './core/keys.ts';

/**
 * The slice the stub's checks read: `KONDUCTOR_BUILD_SLICE` when it is set,
 * or the build's own. Only the test harnesses set it: the HTTP suite and the
 * stub that Playwright starts. A real server reads the slice its binary was
 * built with.
 */
export function buildSliceOf(env: NodeJS.ProcessEnv): Slice {
  const given = env.KONDUCTOR_BUILD_SLICE;
  if (!given) return BUILD_SLICE;
  if (!(SLICES as readonly string[]).includes(given)) {
    throw new Error(`KONDUCTOR_BUILD_SLICE is not a slice: ${given}`);
  }
  return given as Slice;
}
