import { describe, expect, test } from 'vitest';

import * as repositories from './repositories.js';

/**
 * AC-2 of FIX-ECO-001: a repository call outside a transaction is refused. The test walks every
 * method of every exported repository, so a method added later without the check fails here.
 */
describe('FIX-ECO-001: every repository method refuses a call outside a transaction', () => {
  const entries = Object.entries(repositories).flatMap(([repositoryName, repository]) =>
    Object.entries(repository).map(([method, call]) => ({
      name: `${repositoryName}.${method}`,
      call: call as (...args: unknown[]) => Promise<unknown>,
    })),
  );

  test('the walk covers the nine repositories and every method', () => {
    expect(Object.keys(repositories).sort()).toEqual([
      'attentionItemRepository',
      'catalogReferenceRepository',
      'entitlementRepository',
      'externalIdentifierRepository',
      'integrationRepository',
      'operationRepository',
      'partnerRepository',
      'syncCheckpointRepository',
      'webhookDeliveryRepository',
    ]);
    // FIX-ECO-002 adds seven: two list pages, the test record, endpoint retirement, the entitlement
    // list and the retention pair; FIX-ECO-004 adds eight: the attention pair, the operating list,
    // the duplicate mappings, the identifier load, the checkpoint list, the attempt and the due list;
    // FIX-ECO-005 adds one: the attention item's resolution
    expect(entries).toHaveLength(46);
  });

  test.each(entries)('$name', async ({ call }) => {
    const notATransaction = {};
    await expect(call(notATransaction, 'x', 'x', 'x', 'x')).rejects.toThrow(
      /tx must be a Transaction/,
    );
  });
});
