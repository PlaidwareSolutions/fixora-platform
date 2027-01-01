import { AppError, createErrorCatalog } from '@fixora/platform-errors';
import { describeError } from '@fixora/platform-observability';
import { describe, expect, test } from 'vitest';

import {
  IDENTITY_ACCOUNT_RESTRICTED,
  IDENTITY_ALREADY_MAPPED,
  IDENTITY_ALREADY_MEMBER,
  IDENTITY_ERRORS,
  IDENTITY_HOUSEHOLD_OWNER_REQUIRED,
  IDENTITY_INVITATIONS_UNAVAILABLE,
  IDENTITY_INVITATION_NOT_EXPIRED,
  IDENTITY_INVITATION_NOT_VALID,
  IDENTITY_MARKETING_CONSENT_REQUIRED,
  IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND,
  IDENTITY_REASON_REQUIRED,
  IDENTITY_REQUEST_INVALID,
  IDENTITY_ROLE_NOT_FOUND,
  IDENTITY_ROLE_SCOPE_NOT_ALLOWED,
  IDENTITY_STATE_INVALID,
  IDENTITY_TRANSITION_NOT_ALLOWED,
  IDENTITY_HOUSEHOLD_NOT_FOUND,
  IDENTITY_HOUSEHOLD_VERSION_CONFLICT,
  IDENTITY_USER_ERASED,
  IDENTITY_USER_NOT_FOUND,
  IDENTITY_USER_VERSION_CONFLICT,
  IDENTITY_WRITE_REJECTED,
} from './identity-errors.js';

describe('FIX-ID-001 identity errors', () => {
  test('the forty definitions compose into one catalog: seven of FIX-ID-001, ten of FIX-ID-003, four of FIX-ID-002, eight of FIX-ID-007, four of FIX-ID-006, five of FIX-ID-009, two of FIX-ID-010', () => {
    const catalog = createErrorCatalog(IDENTITY_ERRORS);
    expect(IDENTITY_ERRORS.map((definition) => definition.code)).toEqual([
      'IDENTITY_ALREADY_MAPPED',
      'IDENTITY_USER_ERASED',
      'IDENTITY_USER_NOT_FOUND',
      'IDENTITY_HOUSEHOLD_NOT_FOUND',
      'IDENTITY_USER_VERSION_CONFLICT',
      'IDENTITY_HOUSEHOLD_VERSION_CONFLICT',
      'IDENTITY_WRITE_REJECTED',
      'IDENTITY_TRANSITION_NOT_ALLOWED',
      'IDENTITY_ACCOUNT_RESTRICTED',
      'IDENTITY_HOUSEHOLD_OWNER_REQUIRED',
      'IDENTITY_ALREADY_MEMBER',
      'IDENTITY_INVITATION_NOT_VALID',
      'IDENTITY_INVITATION_NOT_EXPIRED',
      'IDENTITY_MARKETING_CONSENT_REQUIRED',
      'IDENTITY_ROLE_SCOPE_NOT_ALLOWED',
      'IDENTITY_REASON_REQUIRED',
      'IDENTITY_STATE_INVALID',
      'IDENTITY_REQUEST_INVALID',
      'IDENTITY_INVITATIONS_UNAVAILABLE',
      'IDENTITY_ROLE_NOT_FOUND',
      'IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND',
      'IDENTITY_ORGANIZATION_INVITATIONS_UNAVAILABLE',
      'IDENTITY_ORGANIZATION_ALREADY_MEMBER',
      'IDENTITY_ORGANIZATION_MEMBERSHIP_REQUIRED',
      'IDENTITY_ORGANIZATION_ADMIN_EXISTS',
      'IDENTITY_ORGANIZATION_ADMIN_REQUIRED',
      'IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND',
      'IDENTITY_ORGANIZATION_MEMBER_ROLES_CHANGED',
      'IDENTITY_ORGANIZATION_INVITATION_NOT_FOUND',
      'IDENTITY_DELETION_REQUEST_NOT_FOUND',
      'IDENTITY_DELETION_REQUEST_NOT_CANCELLABLE',
      'IDENTITY_EXPORT_UNAVAILABLE',
      'IDENTITY_EXPORT_NOT_FOUND',
      'IDENTITY_SECOND_PERSON_REQUIRED',
      'IDENTITY_ROLE_CHANGE_REQUEST_NOT_FOUND',
      'IDENTITY_ROLE_CHANGE_ALREADY_PROPOSED',
      'IDENTITY_ROLE_CHANGE_PROPOSER_INELIGIBLE',
      'IDENTITY_LAST_ROLE_CHANGE_DECIDER',
      'IDENTITY_CONSENT_NOT_OFFERED', // FIX-ID-010
      'IDENTITY_CONSENT_WORDING_NOT_CURRENT',
    ]);
    IDENTITY_ERRORS.forEach((definition, index) => {
      expect(catalog.get(definition.code)).toBe(definition);
      expect(definition.owner).toBe(
        index < 7
          ? 'FIX-ID-001'
          : index < 17
            ? 'FIX-ID-003'
            : index < 21
              ? 'FIX-ID-002'
              : index < 29
                ? 'FIX-ID-007'
                : index < 33
                  ? 'FIX-ID-006'
                  : index < 38
                    ? 'FIX-ID-009'
                    : 'FIX-ID-010',
      );
      expect(definition.retryable).toBe(false);
    });
  });

  test('FIX-ID-003 D5: a refused transition is 409, a broken invariant 422, an unknown state 500', () => {
    const expected = [
      [IDENTITY_TRANSITION_NOT_ALLOWED, 'CONFLICT', 409],
      [IDENTITY_ACCOUNT_RESTRICTED, 'CONFLICT', 422],
      [IDENTITY_HOUSEHOLD_OWNER_REQUIRED, 'CONFLICT', 422],
      [IDENTITY_ALREADY_MEMBER, 'CONFLICT', 422],
      [IDENTITY_INVITATION_NOT_VALID, 'CONFLICT', 422],
      [IDENTITY_INVITATION_NOT_EXPIRED, 'CONFLICT', 409],
      [IDENTITY_MARKETING_CONSENT_REQUIRED, 'CONFLICT', 422],
      [IDENTITY_ROLE_SCOPE_NOT_ALLOWED, 'VALIDATION', 422],
      [IDENTITY_REASON_REQUIRED, 'VALIDATION', 422],
      [IDENTITY_STATE_INVALID, 'INTERNAL', 500],
    ] as const;
    for (const [definition, category, status] of expected) {
      expect([definition.code, definition.category, definition.status]).toEqual([
        definition.code,
        category,
        status,
      ]);
      // fixed text naming no account, provider, subject or id
      expect(definition.message).not.toMatch(/[0-9a-f]{8}-|provider|subject|@/i);
    }
  });

  test('FIX-ID-003: a refusal serialises with state names and ids only', () => {
    const error = new AppError(IDENTITY_TRANSITION_NOT_ALLOWED, {
      details: { machine: 'account', operation: 'SuspendUser', current_state: 'CLOSED' },
    });
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: 'IDENTITY_TRANSITION_NOT_ALLOWED',
      message: IDENTITY_TRANSITION_NOT_ALLOWED.message,
      retryable: false,
      details: { machine: 'account', operation: 'SuspendUser', current_state: 'CLOSED' },
    });
    expect(JSON.parse(JSON.stringify(new AppError(IDENTITY_STATE_INVALID)))).not.toHaveProperty(
      'details',
    );
  });

  test('categories and statuses: conflicts 409, absences 404, a rejected write 500', () => {
    for (const definition of [
      IDENTITY_ALREADY_MAPPED,
      IDENTITY_USER_ERASED,
      IDENTITY_USER_VERSION_CONFLICT,
      IDENTITY_HOUSEHOLD_VERSION_CONFLICT,
    ]) {
      expect([definition.category, definition.status]).toEqual(['CONFLICT', 409]);
    }
    for (const definition of [IDENTITY_USER_NOT_FOUND, IDENTITY_HOUSEHOLD_NOT_FOUND]) {
      expect([definition.category, definition.status]).toEqual(['NOT_FOUND', 404]);
    }
    expect([IDENTITY_WRITE_REJECTED.category, IDENTITY_WRITE_REJECTED.status]).toEqual([
      'INTERNAL',
      500,
    ]);
  });

  test('D9: IDENTITY_ALREADY_MAPPED and IDENTITY_USER_ERASED serialise and log as fixed text with no details', () => {
    for (const definition of [IDENTITY_ALREADY_MAPPED, IDENTITY_USER_ERASED]) {
      const error = new AppError(definition);
      expect(JSON.parse(JSON.stringify(error))).toEqual({
        code: definition.code,
        message: definition.message,
        retryable: false,
      });
      const described = describeError(error);
      expect(described.error).not.toHaveProperty('details');
      expect(described.error.message).toBe(definition.message);
      // the messages name no account, provider or subject
      expect(definition.message).not.toMatch(/[0-9a-f]{8}-|provider|subject/i);
    }
  });

  test('FIX-ID-002 D13: the application codes, their statuses and fixed messages', () => {
    expect(
      [
        IDENTITY_REQUEST_INVALID,
        IDENTITY_INVITATIONS_UNAVAILABLE,
        IDENTITY_ROLE_NOT_FOUND,
        IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND,
      ].map((definition) => [definition.code, definition.category, definition.status]),
    ).toEqual([
      ['IDENTITY_REQUEST_INVALID', 'VALIDATION', 400],
      ['IDENTITY_INVITATIONS_UNAVAILABLE', 'CONFLICT', 422],
      ['IDENTITY_ROLE_NOT_FOUND', 'VALIDATION', 422],
      ['IDENTITY_PROPERTY_ACCESS_GRANT_NOT_FOUND', 'NOT_FOUND', 404],
    ]);
    expect(JSON.parse(JSON.stringify(new AppError(IDENTITY_INVITATIONS_UNAVAILABLE)))).toEqual({
      code: 'IDENTITY_INVITATIONS_UNAVAILABLE',
      message: IDENTITY_INVITATIONS_UNAVAILABLE.message,
      retryable: false,
    });
  });
});
