import { describe, expect, test } from 'vitest';

import * as repositories from './repositories.js';

/**
 * AC-2 of FIX-GROW-001: a repository call outside a transaction is refused. The test walks every
 * method of every exported repository, so a method added later without the check fails here.
 */
describe('FIX-GROW-001: every repository method refuses a call outside a transaction', () => {
  const entries = Object.entries(repositories).flatMap(([repositoryName, repository]) =>
    Object.entries(repository).map(([method, call]) => ({
      name: `${repositoryName}.${method}`,
      call: call as (...args: unknown[]) => Promise<unknown>,
    })),
  );

  test('the walk covers the eight repositories and every method', () => {
    expect(Object.keys(repositories).sort()).toEqual([
      'attributionRepository',
      'audienceRepository',
      'campaignRepository',
      'campaignRunRepository',
      'erasureRepository',
      'lifecycleRepository',
      'operationRepository',
      'recipientRepository',
    ]);
    // 33 FIX-GROW-001 methods, plus the six FIX-GROW-002 adds (decisions, validation, approval,
    // drafters, recipient counts and the campaign share lock of review m-3), and the twelve
    // FIX-GROW-004 adds (running campaigns, a person's pending recipients, the key expiry and its
    // oldest key, and the eight methods of the erasure repository), and the two staff lists of
    // FIX-MGMT-010 (campaigns, audience definitions)
    expect(entries).toHaveLength(53);
  });

  test.each(entries)('$name', async ({ call }) => {
    const notATransaction = {};
    await expect(call(notATransaction, 'x', 'x', 'x', 'x')).rejects.toThrow(
      /tx must be a Transaction/,
    );
  });
});
