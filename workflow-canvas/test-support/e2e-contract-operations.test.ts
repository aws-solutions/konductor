// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node
/**
 * Checks that the operation list the e2e session hands the page is the one
 * api/openapi.yaml documents. A fourteenth operation added to the contract
 * would otherwise leave the e2e page seeing it as unserved, and the greyed
 * control that followed would read as a UI bug.
 */
import { describe, expect, it } from 'vitest';
import { CONTRACT_OPERATIONS } from '../e2e/support/contract-operations.ts';
import { contractOperations } from '../stub-api/test-support/contract.ts';

describe('the e2e session and api/openapi.yaml', () => {
  it('name the same operations', () => {
    const documented = contractOperations().map((operation) => operation.id);

    expect([...CONTRACT_OPERATIONS].sort()).toEqual([...documented].sort());
  });

  it('name each operation once', () => {
    expect(new Set(CONTRACT_OPERATIONS).size).toBe(CONTRACT_OPERATIONS.length);
  });
});
