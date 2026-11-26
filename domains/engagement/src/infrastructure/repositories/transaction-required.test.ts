import { describe, expect, test } from 'vitest';

import * as repositories from './repositories.js';

/**
 * AC-2 of FIX-ENG-001: a repository call outside a transaction is refused. The test walks every
 * method of every exported repository, so a method added later without the check fails here.
 */
describe('FIX-ENG-001: every repository method refuses a call outside a transaction', () => {
  const entries = Object.entries(repositories).flatMap(([repositoryName, repository]) =>
    Object.entries(repository).map(([method, call]) => ({
      name: `${repositoryName}.${method}`,
      call: call as (...args: unknown[]) => Promise<unknown>,
    })),
  );

  test('the walk covers the seven repositories and every method', () => {
    expect(Object.keys(repositories).sort()).toEqual([
      'erasureRepository',
      'notificationRepository',
      'operationRepository',
      'preferenceProjectionRepository',
      'reviewRepository',
      'suppressionRepository',
      'templateRepository',
    ]);
    // FIX-ENG-002 adds listInbox, countUnread and markNotificationRead (23 -> 26); FIX-ENG-004 adds
    // markNotificationWithheld, listNotificationsInState, listStaleOpenAttempts, loadSuppression,
    // expireOperations, oldestOverdueOperation and the eight of the erasure repository (26 -> 40);
    // its review adds markStaleFlagged, isErasureUnderway and listRecentlyErased (40 -> 43)
    expect(entries).toHaveLength(43);
  });

  test.each(entries)('$name', async ({ call }) => {
    const notATransaction = {};
    await expect(call(notATransaction, 'x', 'x', 'x', 'x')).rejects.toThrow(
      /tx must be a Transaction/,
    );
  });
});
