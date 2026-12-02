import { describe, expect, test } from 'vitest';

import * as repositories from './repositories.js';

/**
 * AC-2 of FIX-OPS-001: a repository call outside a transaction is refused. The test walks every
 * method of every exported repository, so a method added later without the check fails here.
 */
describe('FIX-OPS-001: every repository method refuses a call outside a transaction', () => {
  const entries = Object.entries(repositories).flatMap(([repositoryName, repository]) =>
    Object.entries(repository).map(([method, call]) => ({
      name: `${repositoryName}.${method}`,
      call: call as (...args: unknown[]) => Promise<unknown>,
    })),
  );

  test('the walk covers the six repositories and every method', () => {
    expect(Object.keys(repositories).sort()).toEqual([
      'manualActionRepository',
      'opsCaseRepository',
      'opsQueueRepository',
      'runbookReferenceRepository',
      'slaRepository',
      'timelineRepository',
    ]);
    // FIX-OPS-002 D-2, D-5: lockCaseSubject, listOpenCasesForQueue, openCaseCountsByQueue
    // FIX-OPS-004 D-5 to D-9: findWorkingCase, recordSignal, hasSignal, listSignals
    // FIX-OPS-004 Part A2: recordEntries, listForSubject
    expect(entries).toHaveLength(16 + 6 + 4 + 5 + 1 + 4 + 2);
  });

  test.each(entries)('$name', async ({ call }) => {
    const notATransaction = {};
    await expect(call(notATransaction, 'x', 'x', 'x', 'x')).rejects.toThrow(
      /tx must be a Transaction/,
    );
  });
});
