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

  test('the walk covers the ten repositories and every method', () => {
    expect(Object.keys(repositories).sort()).toEqual([
      'emailSendClaimRepository',
      'erasureRepository',
      'marketingOptOutRepository',
      'notificationRepository',
      'operationRepository',
      'preferenceProjectionRepository',
      'referralRepository',
      'reviewRepository',
      'suppressionRepository',
      'templateRepository',
    ]);
    // FIX-ENG-002 adds listInbox, countUnread and markNotificationRead (23 -> 26); FIX-ENG-004 adds
    // markNotificationWithheld, listNotificationsInState, listStaleOpenAttempts, loadSuppression,
    // expireOperations, oldestOverdueOperation and the eight of the erasure repository (26 -> 40);
    // its review adds markStaleFlagged, isErasureUnderway and listRecentlyErased (40 -> 43)
    // FIX-ENG-006 adds recordProviderReference, findEmailAttemptsByProviderReference and the
    // spend guard's claim (43 -> 46); G-ENG-005-3 adds readNotificationHealth (46 -> 47)
    // FIX-ENG-007 D-11 adds the five of the marketing opt-out repository (47 -> 52)
    // FIX-ENG-008 adds the six of the referral repository (52 -> 58)
    // FIX-VS-010 plan section 12 adds findWaitingNotices (58 -> 59)
    expect(entries).toHaveLength(59);
  });

  test.each(entries)('$name', async ({ call }) => {
    const notATransaction = {};
    await expect(call(notATransaction, 'x', 'x', 'x', 'x')).rejects.toThrow(
      /tx must be a Transaction/,
    );
  });
});
