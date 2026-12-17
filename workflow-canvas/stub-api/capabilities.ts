// SPDX-License-Identifier: Apache-2.0
import { ConfigError } from './config-error.ts';

/** The variable that takes operations out of the stub's `capabilities`. */
export const WITHOUT_VARIABLE = 'STUB_WITHOUT';

/** The shape of an `operationId` in the contract. */
const OPERATION_ID = /^[A-Za-z][A-Za-z0-9_]*$/;

/** A `STUB_WITHOUT` value that holds something that is not an `operationId`. */
export class StubWithoutError extends ConfigError {
  constructor(value: string) {
    super(
      `${WITHOUT_VARIABLE}=${JSON.stringify(value)} is not usable: ` +
        'use a comma separated list of operationIds, such as ' +
        'listLibrary,createWorkflow, or unset it to serve them all.',
    );
    this.name = 'StubWithoutError';
  }
}

/**
 * The operations that `STUB_WITHOUT` takes out of the session's
 * `capabilities`, so the page can be driven against a server that serves
 * less than this contract does. An empty value takes out nothing. Throws
 * `StubWithoutError` for a value that is not a list of `operationId`s.
 *
 * The routes themselves stay: the stub goes on answering them, and a page
 * that reads `capabilities` never calls them.
 */
export function withoutCapabilities(
  env: NodeJS.ProcessEnv = process.env,
): readonly string[] {
  const value = env[WITHOUT_VARIABLE];
  if (!value) return [];
  const named = value
    .split(',')
    .map((one) => one.trim())
    .filter((one) => one !== '');
  if (named.length === 0 || !named.every((one) => OPERATION_ID.test(one))) {
    throw new StubWithoutError(value);
  }
  return named;
}
