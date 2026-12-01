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

  test('the walk covers the seven repositories and every method', () => {
    expect(Object.keys(repositories).sort()).toEqual([
      'attributionRepository',
      'audienceRepository',
      'campaignRepository',
      'campaignRunRepository',
      'lifecycleRepository',
      'operationRepository',
      'recipientRepository',
    ]);
    // 33 FIX-GROW-001 methods, plus the six FIX-GROW-002 adds (decisions, validation, approval,
    // drafters, recipient counts and the campaign share lock of review m-3)
    expect(entries).toHaveLength(39);
  });

  test.each(entries)('$name', async ({ call }) => {
    const notATransaction = {};
    await expect(call(notATransaction, 'x', 'x', 'x', 'x')).rejects.toThrow(
      /tx must be a Transaction/,
    );
  });
});
