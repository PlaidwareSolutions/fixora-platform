import { describe, expect, test } from 'vitest';

import * as repositories from './repositories.js';

/**
 * AC-2 of FIX-INT-001: a repository call outside a transaction is refused. The test walks every
 * method of every exported repository, so a method added later without the check fails here.
 */
describe('FIX-INT-001: every repository method refuses a call outside a transaction', () => {
  const entries = Object.entries(repositories).flatMap(([repositoryName, repository]) =>
    Object.entries(repository).map(([method, call]) => ({
      name: `${repositoryName}.${method}`,
      call: call as (...args: unknown[]) => Promise<unknown>,
    })),
  );

  test('the walk covers the seven repositories and every method', () => {
    expect(Object.keys(repositories).sort()).toEqual([
      'erasureRepository',
      'evaluationLinkRepository',
      'evaluationRepository',
      'experimentRepository',
      'metricRepository',
      'operationRepository',
      'projectionRepository',
    ]);
    // FIX-INT-002 (plan D-7): +1, metricRepository.listValueSummaries
    // FIX-INT-004: +19 (projection 4, metric 2, evaluation 1, the link repository 5, erasure 7)
    // FIX-INT-006: +1, evaluationRepository.countAgreement
    expect(entries).toHaveLength(52);
  });

  test.each(entries)('$name', async ({ call }) => {
    const notATransaction = {};
    await expect(call(notATransaction, 'x', 'x', 'x', 'x')).rejects.toThrow(
      /tx must be a Transaction/,
    );
  });
});
