import { describe, expect, test } from 'vitest';

import {
  CREDENTIAL_STATUSES,
  TECHNICIAN_STATUSES,
  isCredentialKind,
  isCredentialStatus,
  isOperationAggregate,
  isTechnicianStatus,
} from './vocabulary.js';

describe('the closed vocabularies (FIX-SUP-001 D-4, D-5)', () => {
  test('the technician states are the thirteen of specification section 5', () => {
    expect(TECHNICIAN_STATUSES).toHaveLength(13);
    expect(isTechnicianStatus('SANDBOX_TEST')).toBe(true);
    expect(isTechnicianStatus('active')).toBe(false);
    expect(isTechnicianStatus(undefined)).toBe(false);
  });

  test('the credential states are the six of specification section 5, with no revoked state', () => {
    expect([...CREDENTIAL_STATUSES].sort()).toEqual([
      'EXPIRED',
      'EXPIRING',
      'REJECTED',
      'SUBMITTED',
      'VERIFIED',
      'VERIFYING',
    ]);
    expect(isCredentialStatus('REVOKED')).toBe(false);
  });

  test('kinds and operation aggregates refuse an unknown value', () => {
    expect(isCredentialKind('LICENSE')).toBe(true);
    expect(isCredentialKind('CERTIFICATE')).toBe(false);
    expect(isOperationAggregate('Technician')).toBe(true);
    expect(isOperationAggregate('ServiceZone')).toBe(false);
  });
});
