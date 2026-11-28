import { describe, expect, test } from 'vitest';

import * as repositories from './repositories.js';

/**
 * AC-2 of FIX-COM-001: a repository call outside a transaction is refused. The test walks every
 * method of every exported repository, so a method added later without the check fails here.
 */
describe('FIX-COM-001: every repository method refuses a call outside a transaction', () => {
  const entries = Object.entries(repositories).flatMap(([repositoryName, repository]) =>
    Object.entries(repository).map(([method, call]) => ({
      name: `${repositoryName}.${method}`,
      call: call as (...args: unknown[]) => Promise<unknown>,
    })),
  );

  // FIX-COM-002: the intent repository (six methods, the lock since review M2) and the items of a payment (one)
  test('the walk covers the seven repositories and every method', () => {
    expect(Object.keys(repositories).sort()).toEqual([
      'customerPaymentProfileRepository',
      'intentRepository',
      'operationRepository',
      'paymentRepository',
      'payoutRepository',
      'providerEventRepository',
      'reconciliationRepository',
    ]);
    expect(entries).toHaveLength(40);
  });

  test.each(entries)('$name', async ({ call }) => {
    const notATransaction = {};
    await expect(call(notATransaction, 'x', 'x', 'x', 'x')).rejects.toThrow(
      /tx must be a Transaction/,
    );
  });
});
