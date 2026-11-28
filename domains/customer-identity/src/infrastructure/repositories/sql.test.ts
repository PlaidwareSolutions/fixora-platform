import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { DATABASE_CONSTRAINT_VIOLATION } from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { toConsent } from './consent-ledger-repository.js';
import { toInvitation, toMember } from './household-repository.js';
import { toGrant } from './property-access-repository.js';
import { toAssignment } from './role-catalog-repository.js';
import { IDENTITY_CONSTRAINT_ERRORS, translateWriteFailure } from './sql.js';
import { toUser } from './user-account-repository.js';

/**
 * FIX-ID-003 decision D10, hermetic: the constraint-name map, the translation of a database
 * violation and the fail-closed row mappers. The integration suites prove the same against a real
 * PostgreSQL.
 */

const MIGRATIONS = fileURLToPath(
  new URL('../../../../../platform/database/migrations/', import.meta.url),
);

/**
 * The constraint names a migration raises or adds, read from the file. 0030 (FIX-ID-007) drops
 * `role_assignments_scope_type_organization_check` of 0012, so that name leaves the set.
 */
function backstopNames(suffix = '_identity-invariants.sql'): Set<string> {
  const file = readdirSync(MIGRATIONS).find((name) => name.endsWith(suffix));
  if (file === undefined) throw new Error(`the ${suffix} migration was not found`);
  const sql = readFileSync(`${MIGRATIONS}${file}`, 'utf8');
  const names = new Set<string>();
  for (const match of sql.matchAll(/CONSTRAINT = '([a-z_]+)'/g)) names.add(match[1] ?? '');
  for (const match of sql.matchAll(/'([a-z_]+_lifecycle_check)'/g)) names.add(match[1] ?? '');
  for (const match of sql.matchAll(/ADD CONSTRAINT ([a-z_]+)/g)) names.add(match[1] ?? '');
  return names;
}

const violation = (constraint: string | undefined): AppError =>
  new AppError(DATABASE_CONSTRAINT_VIOLATION, {
    cause: Object.assign(new Error('driver error'), { constraint }),
  });

describe('FIX-ID-003 D10 constraint translation', () => {
  test('the map holds every backstop constraint of migrations 0012 and 0030, plus role_assignments_scope_id_check, and nothing else', () => {
    const names = backstopNames();
    expect(names.size).toBe(10);
    // 0030 replaces the 0012 blanket refusal of an organization scope with the rule of R8
    names.delete('role_assignments_scope_type_organization_check');
    const organization = backstopNames('_identity-organization-membership.sql');
    // the CHECKs of 0030 that are named constraints but never raised by a trigger carry no domain code
    for (const unmapped of [
      'organization_memberships_version_check',
      'organization_memberships_ended_at_check',
      'organization_invitations_role_keys_check',
      'organization_invitations_secret_hash_check',
      'organization_invitations_version_check',
    ]) {
      organization.delete(unmapped);
    }
    // 0040 (FIX-CON-011) retires the single-administrator trigger check; no code maps to it any more
    organization.delete('organization_admin_unique_check');
    expect([...organization].sort()).toEqual([
      'organization_admin_last_check',
      'organization_invitations_status_transition_check',
      'organization_invitations_timestamps_check',
      'organization_memberships_assignment_check',
      'organization_memberships_lifecycle_check',
      'role_assignments_organization_membership_check',
    ]);
    expect([...IDENTITY_CONSTRAINT_ERRORS.keys()].sort()).toEqual(
      [
        ...names,
        ...organization,
        'role_assignments_scope_id_check',
        'organization_memberships_organization_id_user_id_key',
        // FIX-ID-009: a second open proposal of the same staff role change
        'role_change_requests_open_key',
      ].sort(),
    );
  });

  test.each([...IDENTITY_CONSTRAINT_ERRORS])(
    '%s becomes its domain code with the driver error as cause and no details',
    (name, definition) => {
      const original = violation(name);
      const translated = translateWriteFailure(original);
      expect(isAppError(translated) && translated.code).toBe(definition.code);
      expect(isAppError(translated) && translated.details).toBeUndefined();
      expect((translated as Error).cause).toBe(original);
    },
  );

  test('any other violation stays IDENTITY_WRITE_REJECTED; a domain error passes unchanged', () => {
    for (const name of ['users_status_check', 'consents_seq_key', undefined]) {
      const translated = translateWriteFailure(violation(name));
      expect(isAppError(translated) && translated.code).toBe('IDENTITY_WRITE_REJECTED');
    }
    const domain = translateWriteFailure(violation('users_status_transition_check'));
    expect(translateWriteFailure(domain)).toBe(domain);
  });
});

describe('FIX-ID-003 D10 row mappers fail closed', () => {
  const at = new Date(0);
  const ID = '00000000-0000-4000-8000-000000000001';
  const stateInvalid = (map: () => unknown): void => {
    let thrown: unknown;
    try {
      map();
    } catch (error) {
      thrown = error;
    }
    expect(isAppError(thrown) && [thrown.code, thrown.details]).toEqual([
      'IDENTITY_STATE_INVALID',
      undefined,
    ]);
  };

  test('an unknown account or invitation status', () => {
    const user = {
      id: ID,
      status: 'ACTIVE',
      status_changed_at: at,
      erased_at: null,
      version: 1,
      created_at: at,
      updated_at: at,
    } as const;
    expect(toUser(user).status).toBe('ACTIVE');
    stateInvalid(() => toUser({ ...user, status: 'DELETED' as 'ACTIVE' }));
    const invitation = {
      id: ID,
      household_id: ID,
      invited_by_user_id: ID,
      status: 'PENDING' as 'SENT',
      expires_at: null,
      sent_at: null,
      accepted_at: null,
      accepted_by_user_id: null,
      revoked_at: null,
      created_at: at,
      updated_at: at,
    };
    stateInvalid(() => toInvitation(invitation));
  });

  test('an unknown household role, grantee type, scope type or consent status', () => {
    stateInvalid(() =>
      toMember({
        id: ID,
        household_id: ID,
        user_id: ID,
        household_role: 'admin' as 'owner',
        started_at: at,
        ended_at: null,
        created_at: at,
        updated_at: at,
      }),
    );
    const grant = {
      id: ID,
      property_id: ID,
      grantee_type: 'organization' as 'user',
      household_id: null,
      user_id: ID,
      granted_at: at,
      revoked_at: null,
      created_at: at,
      updated_at: at,
    };
    stateInvalid(() => toGrant(grant));
    stateInvalid(() => toGrant({ ...grant, grantee_type: 'household' }));
    const assignment = {
      id: ID,
      user_id: ID,
      role_id: ID,
      scope_type: 'household',
      scope_id: ID,
      assigned_at: at,
      revoked_at: null,
      created_at: at,
      updated_at: at,
    };
    stateInvalid(() => toAssignment(assignment));
    stateInvalid(() => toAssignment({ ...assignment, scope_type: 'market', scope_id: null }));
    const consent = {
      id: ID,
      seq: '1',
      user_id: ID,
      consent_type: 'marketing' as const,
      scope: 'homeowner_account',
      household_id: null,
      status: 'PAUSED' as 'GRANTED',
      policy_or_terms_version: null,
      effective_at: at,
      recorded_at: at,
    };
    stateInvalid(() => toConsent(consent));
    stateInvalid(() =>
      toConsent({ ...consent, status: 'GRANTED', consent_type: 'sms' as 'marketing' }),
    );
  });
});
