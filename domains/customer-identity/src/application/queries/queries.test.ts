import {
  DATABASE_UNAVAILABLE,
  type Database,
  type QueryResult,
  type QueryRow,
  type Transaction,
} from '@fixora/platform-database';
import { AppError, isAppError } from '@fixora/platform-errors';
import { describe, expect, test } from 'vitest';

import { getCommunicationPreferences } from './communication-preferences.js';
import { getCurrentUserContext, resolveActor } from './current-user.js';
import { findPropertyAccessGrantHolder } from './property-access.js';
import { createCustomerIdentityFacade } from '../../contracts/public.js';
import { SELECT_PERMISSION_FOR_AUTHORIZATION_SQL } from '../../infrastructure/repositories/authorization-repository.js';
import {
  SELECT_EFFECTIVE_PERMISSION_KEYS_SQL,
  SELECT_ACTIVE_MEMBERSHIPS_OF_USER_SQL,
} from '../../infrastructure/repositories/application-repository.js';
import {
  SELECT_IDENTITIES_SQL,
  SELECT_MAPPING_SQL,
  SELECT_PREFERENCES_SQL,
  SELECT_PROFILE_SQL,
  SELECT_USER_SQL,
} from '../../infrastructure/repositories/user-account-repository.js';

/**
 * FIX-ID-002 queries over a fake database (decisions D4, D5 and D16): `resolveActor` mapped,
 * unmapped, closed and erased, a failed lookup that rejects rather than degrading to unregistered,
 * `GetCurrentUserContext` for an unregistered principal, and the facade's shape. Each query opens
 * its own transaction; the integration suites prove the SQL against PostgreSQL.
 */

const USER_ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
const HOUSEHOLD_ID = '2c5f39cb-3fb2-42e3-994f-0127e4ddb538';
const IDENTITY = Object.freeze({ provider: 'test-provider', subject: 'subject-q1' });
const AT = new Date('2026-11-02T10:00:00.000Z');

type Rows = Readonly<Record<string, readonly QueryRow[]>>;

/** A database whose transactions answer each known statement with the given rows, and count. */
function fakeDatabase(rows: Rows, failure?: Error) {
  const statements: string[] = [];
  let transactions = 0;
  const tx: Transaction = {
    query<Row extends QueryRow = QueryRow>(sql: string) {
      statements.push(sql);
      if (failure !== undefined) return Promise.reject(failure);
      const answer = rows[sql];
      if (answer === undefined) return Promise.reject(new Error(`unexpected statement ${sql}`));
      return Promise.resolve({
        rows: answer,
        rowCount: answer.length,
      } as unknown as QueryResult<Row>);
    },
  };
  const database = {
    transaction: <T>(fn: (t: Transaction) => Promise<T>) => {
      transactions += 1;
      return fn(tx);
    },
  } as unknown as Database;
  return { database, statements, transactions: () => transactions };
}

function userRows(status: string, erasedAt: Date | null = null): Rows {
  return {
    [SELECT_MAPPING_SQL]: [{ id: HOUSEHOLD_ID, user_id: USER_ID }],
    [SELECT_USER_SQL]: [
      {
        id: USER_ID,
        status,
        status_changed_at: AT,
        erased_at: erasedAt,
        version: 3,
        created_at: AT,
        updated_at: AT,
      },
    ],
    [SELECT_PROFILE_SQL]:
      erasedAt === null ? [{ user_id: USER_ID, created_at: AT, updated_at: AT }] : [],
    [SELECT_IDENTITIES_SQL]: [],
    [SELECT_PREFERENCES_SQL]: [
      {
        id: HOUSEHOLD_ID,
        user_id: USER_ID,
        channel: 'sms',
        topic: 'marketing',
        enabled: false,
        created_at: AT,
        updated_at: AT,
      },
      {
        id: USER_ID,
        user_id: USER_ID,
        channel: 'email',
        topic: 'marketing',
        enabled: true,
        created_at: AT,
        updated_at: AT,
      },
    ],
    [SELECT_ACTIVE_MEMBERSHIPS_OF_USER_SQL]: [
      { household_id: HOUSEHOLD_ID, household_role: 'owner' },
    ],
    [SELECT_EFFECTIVE_PERMISSION_KEYS_SQL]: [{ key: 'consent.grant' }, { key: 'household.create' }],
    // FIX-HO-017 Part 2 review MINOR-1: the update key is unknown here, so step 1 refuses
    [SELECT_PERMISSION_FOR_AUTHORIZATION_SQL]: [],
  };
}

describe('FIX-ID-002 queries (D4, D16)', () => {
  test('resolveActor: a mapped user resolves with its status, closed and suspended included', async () => {
    for (const status of ['ACTIVE', 'PENDING_VERIFICATION', 'SUSPENDED', 'CLOSED']) {
      const { database, transactions } = fakeDatabase(userRows(status));
      expect(await resolveActor(database, IDENTITY)).toEqual({ kind: 'user', id: USER_ID, status });
      expect(transactions()).toBe(1);
    }
  });

  test('resolveActor: an unmapped principal and an erased user are unregistered', async () => {
    const unmapped = fakeDatabase({ [SELECT_MAPPING_SQL]: [] });
    expect(await resolveActor(unmapped.database, IDENTITY)).toEqual({ kind: 'unregistered' });
    expect(unmapped.statements).toEqual([SELECT_MAPPING_SQL]);
    const erased = fakeDatabase(userRows('CLOSED', AT));
    expect(await resolveActor(erased.database, IDENTITY)).toEqual({ kind: 'unregistered' });
  });

  test('resolveActor: a failed lookup rejects with its code and never resolves as unregistered', async () => {
    const { database } = fakeDatabase({}, new AppError(DATABASE_UNAVAILABLE));
    const error: unknown = await resolveActor(database, IDENTITY).catch(
      (thrown: unknown) => thrown,
    );
    expect(isAppError(error) && error.code).toBe(DATABASE_UNAVAILABLE.code);
    await expect(resolveActor(database, { provider: '', subject: 'x' })).rejects.toThrow(TypeError);
  });

  test('GetCurrentUserContext: unregistered, then the registered context with households and permissions', async () => {
    const unmapped = fakeDatabase({ [SELECT_MAPPING_SQL]: [] });
    expect(await getCurrentUserContext(unmapped.database, IDENTITY)).toEqual({ registered: false });
    const mapped = fakeDatabase(userRows('ACTIVE'));
    expect(await getCurrentUserContext(mapped.database, IDENTITY)).toEqual({
      registered: true,
      user_id: USER_ID,
      account_status: 'ACTIVE',
      version: 3,
      households: [{ household_id: HOUSEHOLD_ID, household_role: 'owner' }],
      permissions: ['consent.grant', 'household.create'],
    });
    expect(mapped.transactions()).toBe(1);
  });

  test('GetCommunicationPreferences sorts by channel then topic, bytewise', async () => {
    const { database, transactions } = fakeDatabase(userRows('ACTIVE'));
    expect(await getCommunicationPreferences(database, USER_ID)).toEqual({
      preferences: [
        { channel: 'email', topic: 'marketing', enabled: true },
        { channel: 'sms', topic: 'marketing', enabled: false },
      ],
      // FIX-HO-017 Part 2 D-13 to D-16: one choice per switched-on channel and topic, none set, and
      // without communication-preference.update (step 1) nothing can be switched on
      choices: [
        { channel: 'in_app', topic: 'account_notices', enabled: false, can_enable: false },
        { channel: 'in_app', topic: 'marketing', enabled: false, can_enable: false },
        { channel: 'in_app', topic: 'service_updates', enabled: false, can_enable: false },
      ],
    });
    expect(transactions()).toBe(1);
  });

  test('the grant holder lookup refuses a malformed id with the request code', async () => {
    const { database, statements } = fakeDatabase({});
    const error: unknown = await findPropertyAccessGrantHolder(database, 'nope').catch(
      (thrown: unknown) => thrown,
    );
    expect(isAppError(error) && [error.code, error.details]).toEqual([
      'IDENTITY_REQUEST_INVALID',
      { fields: ['property_access_grant_id'] },
    ]);
    expect(statements).toEqual([]);
  });

  test('the facade: ten queries, camelCase views, no transaction parameter (AC-11; FIX-ID-005 D9; FIX-ENG-002 D-5; FIX-ID-008 D-5)', async () => {
    expect(() => createCustomerIdentityFacade({ database: {} as Database })).toThrow(TypeError);
    const { database } = fakeDatabase(userRows('SUSPENDED'));
    const facade = createCustomerIdentityFacade({ database });
    expect(Object.keys(facade).sort()).toEqual([
      'getContactFacts', // FIX-ENG-002: consent and preference for one channel and topic
      'getDeliveryAddress', // FIX-ID-008: the verified address, Engagement delivery actors only
      'getEffectiveConsent',
      'getOrganizationMemberships', // FIX-ID-007: organization ids only, no role key
      'getPropertyAccess',
      'isSoleActivePlatformHolder',
      'listOrganizationAdministrators', // FIX-CON-013 Part 3: user ids only, no role key
      'mayUseVoiceInput', // FIX-ID-010 D-7: asked before every send of a person's speech
      'resolveActor',
      'userExists', // FIX-RISK-005, 2027-01-02: whether an account has this id, a boolean only
    ]);
    expect(facade.getOrganizationMemberships.length).toBe(1);
    expect(facade.isSoleActivePlatformHolder.length).toBe(2);
    expect(facade.userExists.length).toBe(1);
    expect(facade.resolveActor.length).toBe(2);
    expect(facade.getPropertyAccess.length).toBe(1);
    expect(facade.getEffectiveConsent.length).toBe(1);
    expect(facade.getContactFacts.length).toBe(2);
    expect(facade.getDeliveryAddress.length).toBe(3);
    expect(await facade.resolveActor(IDENTITY.provider, IDENTITY.subject)).toEqual({
      kind: 'user',
      id: USER_ID,
      status: 'SUSPENDED',
    });
    expect(Object.isFrozen(facade)).toBe(true);
  });
});
