// SPDX-License-Identifier: Apache-2.0
import { ConfigError } from './config-error.ts';
import type { Slice } from './core/keys.ts';

/** A `STUB_BUILD` value that is not a build the stub has. */
export class StubBuildError extends ConfigError {
  constructor(value: string) {
    super(
      `STUB_BUILD=${JSON.stringify(value)} is not usable: ` +
        'use 7, or unset it for the slice of a release.',
    );
    this.name = 'StubBuildError';
  }
}

/**
 * The newest slice the stub reads: `'7'` for `STUB_BUILD=7`, as the engine's
 * `preview-slice-7` feature does, else `undefined`, which is the slice of a
 * release. An empty value counts as unset. Throws `StubBuildError` for any
 * other value.
 */
export function stubBuild(
  env: NodeJS.ProcessEnv = process.env,
): Slice | undefined {
  const value = env.STUB_BUILD;
  if (!value) return undefined;
  if (value === '7') return value;
  throw new StubBuildError(value);
}
