import { describe, expect, test } from 'vitest';

import * as repositories from './repositories.js';

/**
 * AC-2 of FIX-SVC-001: a repository call outside a transaction is refused. The test walks every
 * method of every exported repository, so a method added later without the check fails here.
 */
describe('FIX-SVC-001: every repository method refuses a call outside a transaction', () => {
  const entries = Object.entries(repositories).flatMap(([repositoryName, repository]) =>
    Object.entries(repository).map(([method, call]) => ({
      name: `${repositoryName}.${method}`,
      call: call as (...args: unknown[]) => Promise<unknown>,
    })),
  );

  test('the walk covers the six repositories and every method', () => {
    expect(Object.keys(repositories).sort()).toEqual([
      'completionEvidenceRepository',
      // FIX-HO-014 Part 3: the homeowner's statements of a problem
      'customerConcernRepository',
      // FIX-SVC-007: the needs-person records and the refused completions
      'exceptionRecordRepository',
      'operationRepository',
      'scopeChangeRepository',
      'workOrderRepository',
    ]);
    // FIX-SVC-004 D-12: + expireOperations and oldestOverdueOperation (36 -> 38)
    // FIX-SVC-005 F-4: + listPendingScopeChanges (38 -> 39)
    // G-TECH-009-1: + listUnconfirmedRejectionPaths (39 -> 40)
    // OD-SVC-003-02: + listRejectedWorkOrders (40 -> 41)
    // FIX-SVC-007: + recordNeedsPerson, recordRefusedCompletion, listNeedsPerson,
    // listRefusedCompletions (41 -> 45)
    // FIX-HO-014 Part 3: + appendCustomerConcern, listOpenCustomerConcerns (45 -> 47)
    expect(entries).toHaveLength(47);
  });

  test.each(entries)('$name', async ({ call }) => {
    const notATransaction = {};
    await expect(call(notATransaction, 'x', 'x', 'x', 'x')).rejects.toThrow(
      /tx must be a Transaction/,
    );
  });
});
