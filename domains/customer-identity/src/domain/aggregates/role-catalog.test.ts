import { describe, expect, test } from 'vitest';

import { HOUSEHOLD_ROLES, isHouseholdRole } from './household.js';
import {
  ROLE_KINDS,
  SCOPE_TYPES,
  isPermissionKey,
  isRoleKind,
  isScopeType,
} from './role-catalog.js';

describe('AC-06: the role catalog vocabulary (ADR-0012 R8, R13, R17, R20)', () => {
  test('role kinds are customer, partner and staff', () => {
    expect(ROLE_KINDS).toEqual(['customer', 'partner', 'staff']);
    expect(isRoleKind('staff')).toBe(true);
    for (const value of ['admin', 'Customer', '', null]) expect(isRoleKind(value)).toBe(false);
  });

  test('scope types are platform, market and organization', () => {
    expect(SCOPE_TYPES).toEqual(['platform', 'market', 'organization']);
    expect(isScopeType('market')).toBe(true);
    for (const value of ['household', 'property', 'global', '']) {
      expect(isScopeType(value)).toBe(false);
    }
  });

  test('household roles are exactly owner and member, a vocabulary of their own', () => {
    expect(HOUSEHOLD_ROLES).toEqual(['owner', 'member']);
    expect(isHouseholdRole('member')).toBe(true);
    // a role key is never a household role (R13), and no household role implies payment authority (R15)
    for (const value of ['homeowner', 'platform_admin', 'payer', 'admin']) {
      expect(isHouseholdRole(value)).toBe(false);
    }
  });

  test('a permission key follows the platform/auth grammar of at most 128 characters', () => {
    for (const value of ['household.member.invite', 'trust-risk.policy.publish']) {
      expect(isPermissionKey(value)).toBe(true);
    }
    for (const value of [
      'household',
      'Household.invite',
      'household..invite',
      `a.${'b'.repeat(127)}`,
    ]) {
      expect(isPermissionKey(value)).toBe(false);
    }
  });
});
