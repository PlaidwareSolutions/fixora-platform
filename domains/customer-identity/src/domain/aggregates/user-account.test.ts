import { describe, expect, test } from 'vitest';

import { INVITATION_STATUSES, isInvitationStatus } from './household.js';
import { GRANTEE_TYPES } from './property-access.js';
import { USER_STATUSES, isUserStatus } from './user-account.js';

describe('AC-02: the closed status sets of specification section 5', () => {
  test('account statuses, with no other value accepted', () => {
    expect(USER_STATUSES).toEqual(['PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'CLOSED']);
    for (const value of ['DELETED', 'ERASED', 'active', ''])
      expect(isUserStatus(value)).toBe(false);
  });

  test('invitation statuses, with no other value accepted', () => {
    expect(INVITATION_STATUSES).toEqual(['CREATED', 'SENT', 'ACCEPTED', 'EXPIRED', 'REVOKED']);
    for (const value of ['PENDING', 'DECLINED', 'sent']) {
      expect(isInvitationStatus(value)).toBe(false);
    }
  });

  test('a property access grantee is a household or a user (ADR-0012 R14)', () => {
    expect(GRANTEE_TYPES).toEqual(['household', 'user']);
  });
});
