// SPDX-License-Identifier: Apache-2.0
import { ConfigError } from './config-error.ts';
import { SLICES, type Slice } from './core/keys.ts';

/** A `STUB_BUILD` value that is not a slice. */
export class StubBuildError extends ConfigError {
  constructor(value: string) {
    super(
      `STUB_BUILD=${JSON.stringify(value)} is not usable: ` +
        `use one of ${SLICES.join(', ')}, or unset it for the slice of a release.`,
    );
    this.name = 'StubBuildError';
  }
}

/**
 * The newest slice the stub reads: `STUB_BUILD` if it is set, else `undefined`,
 * which is the slice of a release. `5` reads the gate keys. An empty value
 * counts as unset. Throws `StubBuildError` for a value that is not a slice.
 */
export function stubBuild(
  env: NodeJS.ProcessEnv = process.env,
): Slice | undefined {
  const value = env.STUB_BUILD;
  if (!value) return undefined;
  const slice = SLICES.find((candidate) => candidate === value);
  if (slice === undefined) throw new StubBuildError(value);
  return slice;
}
