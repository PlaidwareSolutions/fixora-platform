import { randomUUID } from 'node:crypto';

import {
  AUTH_AUTHORIZER_UNAVAILABLE,
  type AuthIdentity,
  type AuthorizationDecision,
  type AuthorizationRequest,
  type AuthorizationResource,
  type Authorizer,
  authenticatedPrincipal,
  definePermission,
  requireStaffGrantStrength,
} from '@fixora/platform-auth';
import { authorizerPortContractCases } from '@fixora/platform-auth/testing';
import type { Database, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  type RecordingDatabase,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { createTelemetry } from '@fixora/platform-observability';
import { createMemoryExporter } from '@fixora/platform-observability/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  AUTHORIZER_NAME,
  OWN_CONTEXT_PERMISSION_KEYS,
  createIdentityAuthorizer,
} from './authorizer.js';
import {
  type Harness,
  TEST_SYSTEM,
  createHarness,
  newIdentity,
  userAt,
  valueOf,
} from '../commands/application-integration.test-support.js';
import { IDENTITY } from '../commands/application.test-support.js';
import { createCustomerIdentityFacade } from '../../contracts/public.js';
import { connectTestDatabase } from '../../infrastructure/repositories/identity.test-support.js';
import { roleCatalogRepository } from '../../infrastructure/repositories/role-catalog-repository.js';

/**
 * FIX-ID-005 against a real PostgreSQL: the Customer & Identity `Authorizer` decided directly
 * (decisions D2 to D4; AC-03, AC-05, AC-08, AC-09, AC-15, AC-16), the `Authorizer` port contract
 * cases of `@fixora/platform-auth/testing` (D13), the sole-holder facade query (D9; AC-18) and the
 * shape of migration `0019` (D6; AC-12). Actors are set up through grants: registration (which
 * assigns the registration role, OD-ID-002-03), a platform role found by the permission it holds,
 * household creation, a household role found by the permissions it holds and the system property
 * grant. No role key is written here.
 */

const perm = (key: string) =>
  definePermission({ key, owner: 'fix-id-005-test', description: 'A permission under test.' });
const user = (id: string): AuthorizationResource => ({ type: 'user', id });
const household = (id: string): AuthorizationResource => ({ type: 'household', id });
const property = (id: string): AuthorizationResource => ({ type: 'property', id });

describe('FIX-ID-005 the Customer & Identity Authorizer against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let recording: RecordingDatabase | undefined;
  let harness: Harness | undefined;
  let authorizer: Authorizer | undefined;
  const exporter = createMemoryExporter();
  /** When set, every transaction of the authoriser's handle rejects with it (AC-09). */
  let outage: Error | undefined;
  let administrator = '';
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const az = (): Authorizer => {
    if (authorizer === undefined) throw new Error('authorizer not initialised');
    return authorizer;
  };
  const sql = <Row extends Record<string, unknown>>(
    text: string,
    params: readonly (string | null)[] = [],
  ) => db().transaction(async (tx) => (await tx.query<Row>(text, params)).rows);
  const decide = async (
    identity: AuthIdentity,
    key: string,
    resource?: AuthorizationResource,
  ): Promise<string> => {
    const request: AuthorizationRequest =
      resource === undefined
        ? { principal: authenticatedPrincipal(identity), permission: perm(key) }
        : { principal: authenticatedPrincipal(identity), permission: perm(key), resource };
    return (await az().decide(request)).kind;
  };

  /** The whole decision, to read the grant it names. */
  const decision = async (
    identity: AuthIdentity,
    key: string,
    resource?: AuthorizationResource,
  ): Promise<AuthorizationDecision> =>
    az().decide(
      resource === undefined
        ? { principal: authenticatedPrincipal(identity), permission: perm(key) }
        : { principal: authenticatedPrincipal(identity), permission: perm(key), resource },
    );

  /** The platform-scope role that holds `key`, assigned to `userId` by a direct insert. */
  const assignPlatformRoleHolding = async (userId: string, key: string): Promise<string> => {
    const [row] = await sql<{ id: string }>(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r JOIN identity.role_permissions rp ON rp.role_id = r.id JOIN identity.permissions p ON p.id = rp.permission_id WHERE p.key = $2 AND r.scope_type = 'platform' AND r.kind = 'staff' RETURNING id",
      [userId, key],
    );
    if (row === undefined) throw new Error(`no platform staff role holds ${key}`);
    return row.id;
  };
  /** The household role holding every key of `holds` and none of `lacks`. */
  const householdRoleWith = async (
    holds: readonly string[],
    lacks: readonly string[],
  ): Promise<string> => {
    const rows = await sql<{ household_role: string }>(
      'SELECT h.key AS household_role FROM identity.household_roles h WHERE (SELECT count(*) FROM identity.household_role_permissions hrp JOIN identity.permissions p ON p.id = hrp.permission_id WHERE hrp.household_role = h.key AND p.key = ANY($1::text[])) = cardinality($1::text[]) AND NOT EXISTS (SELECT 1 FROM identity.household_role_permissions hrp JOIN identity.permissions p ON p.id = hrp.permission_id WHERE hrp.household_role = h.key AND p.key = ANY($2::text[]))',
      [`{${holds.join(',')}}`, `{${lacks.join(',')}}`],
    );
    const [row] = rows;
    if (rows.length !== 1 || row === undefined) throw new Error('no unique household role');
    return row.household_role;
  };
  /** A household created by a fresh owner, a second member and a property granted to it. */
  const householdWithProperty = async () => {
    const owner = await userAt(h(), 'ACTIVE');
    const member = await userAt(h(), 'ACTIVE');
    const householdId = valueOf(
      await h().run((tx) =>
        h().app.commands.createHousehold(tx, {
          actor: { type: 'user', userId: owner.userId },
          body: {},
        }),
      ),
    ).data.household_id;
    const memberRole = await householdRoleWith(['household.read'], ['household.invite']);
    await sql(
      'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3)',
      [householdId, member.userId, memberRole],
    );
    const propertyId = randomUUID();
    valueOf(
      await h().run((tx) =>
        h().app.commands.grantPropertyAccessAsSystem(tx, {
          actor: TEST_SYSTEM,
          propertyId,
          grantee: { type: 'household', householdId },
        }),
      ),
    );
    return { owner, member, householdId, propertyId };
  };

  beforeAll(async () => {
    database = connectTestDatabase();
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    recording = recordTransactionWrites(database);
    harness = createHarness(recording);
    const handle = database;
    const switchable: Database = {
      ...handle,
      transaction: <T>(fn: (tx: Transaction) => Promise<T>) =>
        outage === undefined ? handle.transaction(fn) : Promise.reject(outage),
    };
    authorizer = createIdentityAuthorizer({
      database: switchable,
      telemetry: createTelemetry({ identity: IDENTITY, exporter }),
    });
    administrator = (await userAt(harness, 'ACTIVE')).userId;
    await assignPlatformRoleHolding(administrator, 'user.reinstate');
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  describe('the Authorizer port contract cases (D13)', () => {
    const registered = newIdentity();
    beforeAll(async () => {
      valueOf(await h().run((tx) => h().app.commands.registerUser(tx, { identity: registered })));
    });
    // the real authoriser is built in beforeAll; the cases are collected before it, so they hold
    // a delegate with the same name
    const delegate: Authorizer = Object.freeze({
      name: AUTHORIZER_NAME,
      decide: (request: AuthorizationRequest) => az().decide(request),
    });
    const cases = authorizerPortContractCases({
      authorizer: delegate,
      allowed: { principal: authenticatedPrincipal(registered), permission: perm('consent.read') },
      denied: { principal: authenticatedPrincipal(registered), permission: perm('user.suspend') },
      unavailable: {
        fail: () => {
          outage = new Error('fixture outage');
        },
        restore: () => {
          outage = undefined;
        },
      },
    });
    test('the full set of cases runs, the outage pair included', () => {
      expect(cases).toHaveLength(10);
    });
    for (const contractCase of cases) {
      test(contractCase.name, contractCase.run);
    }
  });

  test('D2: the name, and an outage is AUTH_AUTHORIZER_UNAVAILABLE with its count (AC-09)', async () => {
    expect(az().name).toBe(AUTHORIZER_NAME);
    const ann = await userAt(h(), 'ACTIVE');
    exporter.clear();
    outage = new Error('fixture outage');
    try {
      const failure = await az()
        .decide({
          principal: authenticatedPrincipal(ann.identity),
          permission: perm('consent.read'),
        })
        .catch((error: unknown) => error);
      expect(isAppError(failure) && failure.code).toBe(AUTH_AUTHORIZER_UNAVAILABLE.code);
    } finally {
      outage = undefined;
    }
    expect(await decide(ann.identity, 'consent.read')).toBe('allow');
    const counted = exporter.records
      .filter(
        (record) => record.kind === 'metric' && record.name === 'identity.authorization.decisions',
      )
      .map((record) => (record as { labels?: Record<string, string> }).labels);
    expect(counted).toEqual([
      { permission: 'consent.read', result: 'unavailable' },
      { permission: 'consent.read', result: 'allow' },
    ]);
    // a closed handle answers the same way
    const closed = connectTestDatabase();
    await closed.close();
    const offline = createIdentityAuthorizer({
      database: closed,
      telemetry: createTelemetry({ identity: IDENTITY, exporter }),
    });
    const offlineFailure = await offline
      .decide({ principal: authenticatedPrincipal(ann.identity), permission: perm('consent.read') })
      .catch((error: unknown) => error);
    expect(isAppError(offlineFailure) && offlineFailure.code).toBe(
      AUTH_AUTHORIZER_UNAVAILABLE.code,
    );
  });

  test('D3: own context for every principal; an unmapped principal gets nothing else (AC-08)', async () => {
    const stranger = newIdentity();
    expect(await decide(stranger, 'account.register')).toBe('allow');
    expect(await decide(stranger, 'account.read')).toBe('allow');
    expect(await decide(stranger, 'account.read', user(administrator))).toBe('deny');
    expect(await decide(stranger, 'consent.read')).toBe('deny');
    const pending = await userAt(h(), 'PENDING_VERIFICATION');
    expect(await decide(pending.identity, 'account.read', user(pending.userId))).toBe('allow');
    expect(await decide(pending.identity, 'account.read', user(administrator))).toBe('deny');
    // PENDING_VERIFICATION is treated like ACTIVE here; the commands keep the pending limits
    expect(await decide(pending.identity, 'consent.read')).toBe('allow');
  });

  test('FIX-ID-010, Z-131: a person who lost every role still reads and withdraws an own consent, and nothing more', async () => {
    const person = await userAt(h(), 'ACTIVE');
    await db().transaction((tx) =>
      tx.query('UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1', [
        person.userId,
      ]),
    );
    for (const key of ['consent.withdraw', 'consent.read']) {
      // allowed as one's own, and no role is named
      expect(await decision(person.identity, key), key).toEqual({ kind: 'allow' });
      expect(await decide(person.identity, key, user(person.userId)), key).toBe('allow');
      // somebody else, known or not, is the same answer
      expect(await decide(person.identity, key, user(administrator)), key).toBe('deny');
      expect(await decide(person.identity, key, user(randomUUID())), key).toBe('deny');
      for (const type of ['property', 'household', 'market', 'organization']) {
        expect(await decide(person.identity, key, { type, id: randomUUID() }), key).toBe('deny');
      }
      const inOrganization = {
        principal: authenticatedPrincipal(person.identity),
        permission: perm(key),
        organizationId: randomUUID(),
      };
      expect((await az().decide(inOrganization)).kind, key).toBe('deny');
      expect(await decide(newIdentity(), key), key).toBe('deny'); // nobody registered
    }
    for (const key of ['consent.grant', 'account.close', 'household.create', 'permission.list']) {
      expect(await decide(person.identity, key), key).toBe('deny');
    }
  });

  test('Z-131: a suspended or closed account without a role reads no consent', async () => {
    const closed = await userAt(h(), 'CLOSED');
    const suspended = await userAt(h(), 'SUSPENDED', administrator);
    await sql(
      'UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id IN ($1, $2) AND revoked_at IS NULL',
      [closed.userId, suspended.userId],
    );
    for (const person of [closed, suspended]) {
      expect(await decide(person.identity, 'consent.read')).toBe('deny');
      expect(await decide(person.identity, 'consent.read', user(person.userId))).toBe('deny');
    }
    expect(await decide(suspended.identity, 'consent.withdraw')).toBe('allow');
  });

  test('D3, R18: CLOSED keeps only its own context; SUSPENDED keeps the recovery keys (AC-08)', async () => {
    const closed = await userAt(h(), 'CLOSED');
    expect(await decide(closed.identity, 'account.read')).toBe('allow');
    expect(await decide(closed.identity, 'account.register')).toBe('allow');
    for (const key of ['consent.read', 'account.close', 'consent.withdraw']) {
      expect(await decide(closed.identity, key)).toBe('deny');
    }
    const suspended = await userAt(h(), 'SUSPENDED', administrator);
    expect(await decide(suspended.identity, 'account.read')).toBe('allow');
    expect(await decide(suspended.identity, 'account.close')).toBe('allow');
    expect(await decide(suspended.identity, 'consent.withdraw')).toBe('allow');
    for (const key of ['consent.read', 'permission.list', 'household.create', 'property.list']) {
      expect(await decide(suspended.identity, key)).toBe('deny');
    }
    // a suspended household owner and a suspended administrator lose their keys too
    const { owner, householdId, propertyId } = await householdWithProperty();
    const suspendedAdmin = await userAt(h(), 'ACTIVE');
    await assignPlatformRoleHolding(suspendedAdmin.userId, 'user.reinstate');
    expect(await decide(suspendedAdmin.identity, 'user.suspend', user(owner.userId))).toBe('allow');
    for (const subject of [owner, suspendedAdmin]) {
      valueOf(
        await h().run((tx) =>
          h().app.commands.suspendUser(tx, {
            actor: { type: 'user', userId: administrator },
            userId: subject.userId,
            body: { expected_version: subject.version, reason: 'Fixture suspension' },
          }),
        ),
      );
    }
    expect(await decide(owner.identity, 'household.read', household(householdId))).toBe('deny');
    expect(await decide(owner.identity, 'property.read', property(propertyId))).toBe('deny');
    expect(await decide(suspendedAdmin.identity, 'user.suspend', user(owner.userId))).toBe('deny');
  });

  test('D4: an undeclared key, another account, a market resource or a malformed id deny', async () => {
    const ann = await userAt(h(), 'ACTIVE');
    expect(await decide(ann.identity, 'ghost.permission')).toBe('deny');
    expect(await decide(ann.identity, 'consent.read', user(ann.userId))).toBe('allow');
    expect(await decide(ann.identity, 'consent.read', user(administrator))).toBe('deny');
    expect(await decide(ann.identity, 'consent.read', { type: 'market', id: randomUUID() })).toBe(
      'deny',
    );
    expect(await decide(ann.identity, 'household.read')).toBe('deny');
    expect(
      await decide(ann.identity, 'household.read', { type: 'household', id: 'not-a-uuid' }),
    ).toBe('deny');
  });

  test('D4, R17: owner and member cells on the household and its granted property (AC-15, AC-16, AC-04)', async () => {
    const { owner, member, householdId, propertyId } = await householdWithProperty();
    const other = await householdWithProperty();
    for (const key of [
      'household.read',
      'household-member.list',
      'household.invite',
      'property-access.revoke',
      'property.create',
    ]) {
      expect([key, await decide(owner.identity, key, household(householdId))]).toEqual([
        key,
        'allow',
      ]);
    }
    for (const key of [
      'property.read',
      'property.update',
      'property.activate',
      'property.archive',
      'equipment.write',
      'fact.dispute',
    ]) {
      expect([key, await decide(owner.identity, key, property(propertyId))]).toEqual([
        key,
        'allow',
      ]);
    }
    for (const key of ['household.read', 'household-member.list']) {
      expect([key, await decide(member.identity, key, household(householdId))]).toEqual([
        key,
        'allow',
      ]);
    }
    for (const key of ['household.invite', 'property-access.revoke', 'property.create']) {
      expect([key, await decide(member.identity, key, household(householdId))]).toEqual([
        key,
        'deny',
      ]);
    }
    for (const key of ['property.read', 'property.update', 'equipment.write', 'fact.dispute']) {
      expect([key, await decide(member.identity, key, property(propertyId))]).toEqual([
        key,
        'allow',
      ]);
    }
    for (const key of ['property.activate', 'property.archive']) {
      expect([key, await decide(member.identity, key, property(propertyId))]).toEqual([
        key,
        'deny',
      ]);
    }
    // AC-04: nothing on another household or its property; a wrong resource type denies
    expect(await decide(owner.identity, 'household.read', household(other.householdId))).toBe(
      'deny',
    );
    expect(await decide(member.identity, 'property.read', property(other.propertyId))).toBe('deny');
    expect(await decide(owner.identity, 'household.read', property(propertyId))).toBe('deny');
    expect(await decide(owner.identity, 'property.read', household(householdId))).toBe('deny');
    expect(await decide(owner.identity, 'household.read')).toBe('deny');
    // a household role grants nothing on a self-service or user-typed key
    expect(await decide(member.identity, 'user.suspend', user(owner.userId))).toBe('deny');
  });

  test('R-D: a grant to a user directly, inserted by hand, grants nothing (AC-15)', async () => {
    const ann = await userAt(h(), 'ACTIVE');
    const propertyId = randomUUID();
    await sql(
      "INSERT INTO identity.property_access_grants (property_id, grantee_type, user_id) VALUES ($1, 'user', $2)",
      [propertyId, ann.userId],
    );
    for (const key of ['property.read', 'property.update']) {
      expect(await decide(ann.identity, key, property(propertyId))).toBe('deny');
    }
  });

  test('R17 (b), R9: the platform role decides on any resource; a market scope and a customer link grant nothing; no organization assignment can exist (AC-03, AC-17)', async () => {
    const adminIdentity = (
      await sql<{ provider: string; subject: string }>(
        'SELECT provider, subject FROM identity.auth_identity_references WHERE user_id = $1',
        [administrator],
      )
    )[0];
    if (adminIdentity === undefined) throw new Error('administrator has no identity');
    const { owner, householdId, propertyId } = await householdWithProperty();
    expect(await decide(adminIdentity, 'user.suspend', user(owner.userId))).toBe('allow');
    expect(await decide(adminIdentity, 'user.reinstate', user(owner.userId))).toBe('allow');
    expect(await decide(adminIdentity, 'property-access.grant', property(randomUUID()))).toBe(
      'allow',
    );
    // the interim withholding of the property write keys (FIX-SEC-004 HIGH review M-C, 2026-11-07) is
    // retired (ADR-0012 note of 2026-11-09): R17 (b) reaches them again, and every such allow names
    // the staff grant, so the pipeline asks for the staff factors and session whatever the route
    expect(await decide(adminIdentity, 'property.read', property(propertyId))).toBe('allow');
    for (const key of [
      'property.update',
      'property.activate',
      'property.archive',
      'equipment.write',
      'fact.dispute',
    ]) {
      expect(await decide(adminIdentity, key, property(propertyId)), key).toBe('allow');
    }
    for (const key of ['property.create', 'property-access.revoke']) {
      expect(await decide(adminIdentity, key, household(householdId)), key).toBe('allow');
    }
    // the owner keeps every write through R17 (a)
    expect(await decide(owner.identity, 'property.archive', property(propertyId))).toBe('allow');
    expect(await decide(adminIdentity, 'role.assign')).toBe('allow');
    expect(await decide(adminIdentity, 'role.assign', { type: 'market', id: randomUUID() })).toBe(
      'deny',
    );
    // OD-ID-005-02 (decided 2026-11-03): no support view of a household in Wave 1
    expect(await decide(adminIdentity, 'household.read', household(householdId))).toBe('deny');
    expect(await decide(adminIdentity, 'household-member.list', household(householdId))).toBe(
      'deny',
    );
    // a homeowner holds no privileged key
    expect(await decide(owner.identity, 'user.reinstate', user(owner.userId))).toBe('deny');
    expect(await decide(owner.identity, 'role.assign')).toBe('deny');

    // throwaway roles: a market-scope role linked to user.suspend, and a customer role
    // in platform scope linked to household.read (R17 forbids it; the link is ignored)
    const ann = await userAt(h(), 'ACTIVE');
    await db().transaction(async (tx) => {
      const suspendKey = await roleCatalogRepository.findPermissionByKey(tx, 'user.suspend');
      const readKey = await roleCatalogRepository.findPermissionByKey(tx, 'household.read');
      if (suspendKey === undefined || readKey === undefined) throw new Error('keys missing');
      // an organization assignment cannot exist in Wave 1 (role_assignments_scope_type_organization_check)
      for (const scopeType of ['market'] as const) {
        const role = await roleCatalogRepository.addRole(tx, {
          key: `fixture_${scopeType}_${randomUUID().slice(0, 8)}`,
          kind: 'staff',
          scopeType,
        });
        await roleCatalogRepository.linkPermission(tx, role.id, suspendKey.id);
        await tx.query(
          'INSERT INTO identity.role_assignments (user_id, role_id, scope_type, scope_id) VALUES ($1, $2, $3, $4)',
          [ann.userId, role.id, scopeType, randomUUID()],
        );
      }
      const customer = await roleCatalogRepository.addRole(tx, {
        key: `fixture_customer_${randomUUID().slice(0, 8)}`,
        kind: 'customer',
        scopeType: 'platform',
      });
      await roleCatalogRepository.linkPermission(tx, customer.id, readKey.id);
      await tx.query(
        "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) VALUES ($1, $2, 'platform')",
        [ann.userId, customer.id],
      );
    });
    expect(await decide(ann.identity, 'user.suspend', user(owner.userId))).toBe('deny');
    expect(await decide(ann.identity, 'household.read', household(householdId))).toBe('deny');
  });

  test('H-S1: every allow names the grant that allowed it; a staff grant is named only when it is what allowed', async () => {
    const adminIdentity = (
      await sql<{ provider: string; subject: string }>(
        'SELECT provider, subject FROM identity.auth_identity_references WHERE user_id = $1',
        [administrator],
      )
    )[0];
    if (adminIdentity === undefined) throw new Error('administrator has no identity');
    const { owner, householdId, propertyId } = await householdWithProperty();
    const staff = { role: 'platform_admin', roleKind: 'staff', scopeType: 'platform' };
    // staff through R17 (b), on a key the staff role shares with the household owner
    for (const [key, resource] of [
      ['property.read', property(propertyId)],
      ['property.update', property(propertyId)],
      ['property-access.revoke', household(householdId)],
      ['user.suspend', user(owner.userId)],
    ] as const) {
      expect(await decision(adminIdentity, key, resource), key).toEqual({
        kind: 'allow',
        allowedBy: staff,
      });
    }
    // the household owner through the relationship: a customer grant at household scope
    for (const [key, resource] of [
      ['property.read', property(propertyId)],
      ['property.update', property(propertyId)],
      ['property-access.revoke', household(householdId)],
    ] as const) {
      expect(await decision(owner.identity, key, resource), key).toEqual({
        kind: 'allow',
        allowedBy: { role: 'owner', roleKind: 'customer', scopeType: 'household' },
      });
    }
    // a staff member who is also a member of the household acts as a member there (not as staff),
    // and as staff on every other household
    const own = await householdWithProperty();
    await sql(
      'INSERT INTO identity.household_members (household_id, user_id, household_role) VALUES ($1, $2, $3)',
      [own.householdId, administrator, 'owner'],
    );
    expect(await decision(adminIdentity, 'property.update', property(own.propertyId))).toEqual({
      kind: 'allow',
      allowedBy: { role: 'owner', roleKind: 'customer', scopeType: 'household' },
    });
    expect(await decision(adminIdentity, 'property.update', property(propertyId))).toEqual({
      kind: 'allow',
      allowedBy: staff,
    });
    // own context names none; a deny names none
    expect(await decision(owner.identity, 'account.read', user(owner.userId))).toEqual({
      kind: 'allow',
    });
    expect(await decision(owner.identity, 'user.suspend', user(owner.userId))).toEqual({
      kind: 'deny',
    });
  });

  test('H-S1 review n-2: a bare allow (no allowedBy) is produced only for the own-context keys, whatever the key, actor or resource', async () => {
    const adminIdentity = (
      await sql<{ provider: string; subject: string }>(
        'SELECT provider, subject FROM identity.auth_identity_references WHERE user_id = $1',
        [administrator],
      )
    )[0];
    if (adminIdentity === undefined) throw new Error('administrator has no identity');
    const { owner, householdId, propertyId } = await householdWithProperty();
    const keys = await sql<{ key: string; resource_type: string | null }>(
      'SELECT key, resource_type FROM identity.permissions ORDER BY key',
    );
    expect(keys.length).toBeGreaterThan(80);
    const bare = new Set<string>();
    let allowed = 0;
    for (const who of [adminIdentity, owner.identity]) {
      for (const { key, resource_type: type } of keys) {
        const resource: AuthorizationResource | undefined =
          type === null
            ? undefined
            : type === 'household'
              ? household(householdId)
              : type === 'property'
                ? property(propertyId)
                : type === 'user'
                  ? user(owner.userId)
                  : { type, id: randomUUID() };
        const decided = await az().decide({
          principal: authenticatedPrincipal(who),
          permission: perm(key),
          ...(resource === undefined ? {} : { resource }),
          ...(type === 'organization' ? { organizationId: randomUUID() } : {}),
        });
        if (decided.kind !== 'allow') continue;
        allowed += 1;
        if (decided.allowedBy === undefined) bare.add(key);
      }
    }
    expect(allowed).toBeGreaterThan(30);
    // the full set: any future bare allow for another key fails here
    expect([...bare].sort()).toEqual([...OWN_CONTEXT_PERMISSION_KEYS].sort());
  });

  test('H-S1 review m-1: an allow the strength rule refuses is counted strength_refused, never allow', async () => {
    const adminIdentity = (
      await sql<{ provider: string; subject: string }>(
        'SELECT provider, subject FROM identity.auth_identity_references WHERE user_id = $1',
        [administrator],
      )
    )[0];
    if (adminIdentity === undefined) throw new Error('administrator has no identity');
    const { propertyId } = await householdWithProperty();
    const guarded = createIdentityAuthorizer({
      database: db(),
      telemetry: createTelemetry({ identity: IDENTITY, exporter }),
      staffStrength: (principal, decision) => {
        requireStaffGrantStrength(principal, decision, new Date());
      },
    });
    exporter.clear();
    const weak = authenticatedPrincipal(adminIdentity, {
      authenticatedAt: new Date().toISOString(),
      factors: ['email_code'],
      emailVerified: true,
      sessionStartedAt: new Date().toISOString(),
    });
    const refusal = await guarded
      .decide({
        principal: weak,
        permission: perm('property.update'),
        resource: property(propertyId),
      })
      .catch((error: unknown) => error);
    expect(isAppError(refusal) && refusal.code).toBe('AUTH_MULTI_FACTOR_REQUIRED');
    const strong = authenticatedPrincipal(adminIdentity, {
      authenticatedAt: new Date().toISOString(),
      factors: ['email_code', 'totp'],
      emailVerified: true,
      sessionStartedAt: new Date().toISOString(),
    });
    expect(
      (
        await guarded.decide({
          principal: strong,
          permission: perm('property.update'),
          resource: property(propertyId),
        })
      ).kind,
    ).toBe('allow');
    const counted = exporter.records
      .filter(
        (record) => record.kind === 'metric' && record.name === 'identity.authorization.decisions',
      )
      .map((record) => (record as { labels?: Record<string, string> }).labels);
    expect(counted).toEqual([
      { permission: 'property.update', result: 'strength_refused' },
      { permission: 'property.update', result: 'allow' },
    ]);
  });

  test('D2, R2: a revocation applies on the next decision; nothing is cached (AC-05, AC-19)', async () => {
    const { owner, member, householdId, propertyId } = await householdWithProperty();
    // R20: the owner's closure promotes the member in the same transaction; the next decision reads it
    expect(await decide(member.identity, 'household.invite', household(householdId))).toBe('deny');
    valueOf(
      await h().run((tx) =>
        h().app.commands.closeOwnAccount(tx, {
          actor: { type: 'user', userId: owner.userId },
          body: { expected_version: owner.version },
        }),
      ),
    );
    expect(await decide(owner.identity, 'household.read', household(householdId))).toBe('deny');
    expect(await decide(member.identity, 'household.invite', household(householdId))).toBe('allow');
    expect(await decide(member.identity, 'property.archive', property(propertyId))).toBe('allow');
    // a revoked household grant applies on the next decision
    await sql(
      'UPDATE identity.property_access_grants SET revoked_at = now() WHERE property_id = $1 AND revoked_at IS NULL',
      [propertyId],
    );
    expect(await decide(member.identity, 'property.read', property(propertyId))).toBe('deny');
    const holder = await userAt(h(), 'ACTIVE');
    const assignment = await assignPlatformRoleHolding(holder.userId, 'user.reinstate');
    expect(await decide(holder.identity, 'role.revoke')).toBe('allow');
    await sql('UPDATE identity.role_assignments SET revoked_at = now() WHERE id = $1', [
      assignment,
    ]);
    expect(await decide(holder.identity, 'role.revoke')).toBe('deny');
    // the registration assignment revoked: the self-service keys go too, the own context stays
    await sql(
      'UPDATE identity.role_assignments SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
      [holder.userId],
    );
    expect(await decide(holder.identity, 'consent.grant')).toBe('deny');
    expect(await decide(holder.identity, 'account.read')).toBe('allow');
  });

  test('AC-19, R20: a household left with no member gives no access to anyone through its grants', async () => {
    const owner = await userAt(h(), 'ACTIVE');
    const stranger = await userAt(h(), 'ACTIVE');
    const householdId = valueOf(
      await h().run((tx) =>
        h().app.commands.createHousehold(tx, {
          actor: { type: 'user', userId: owner.userId },
          body: {},
        }),
      ),
    ).data.household_id;
    const propertyId = randomUUID();
    valueOf(
      await h().run((tx) =>
        h().app.commands.grantPropertyAccessAsSystem(tx, {
          actor: TEST_SYSTEM,
          propertyId,
          grantee: { type: 'household', householdId },
        }),
      ),
    );
    expect(await decide(owner.identity, 'property.read', property(propertyId))).toBe('allow');
    valueOf(
      await h().run((tx) =>
        h().app.commands.closeOwnAccount(tx, {
          actor: { type: 'user', userId: owner.userId },
          body: { expected_version: owner.version },
        }),
      ),
    );
    expect(
      await sql(
        'SELECT id FROM identity.household_members WHERE household_id = $1 AND ended_at IS NULL',
        [householdId],
      ),
    ).toEqual([]);
    expect(
      await sql(
        'SELECT id FROM identity.property_access_grants WHERE property_id = $1 AND revoked_at IS NULL',
        [propertyId],
      ),
    ).toHaveLength(1);
    for (const identity of [owner.identity, stranger.identity]) {
      expect(await decide(identity, 'property.read', property(propertyId))).toBe('deny');
      expect(await decide(identity, 'household.read', household(householdId))).toBe('deny');
    }
  });

  test('D9: isSoleActivePlatformHolder counts ACTIVE platform holders of the key (AC-18)', async () => {
    const facade = createCustomerIdentityFacade({ database: db() });
    // a fixture key held by a fixture platform staff role, so no other holder counts
    const key = `fixture.sole-${randomUUID().slice(0, 8)}`;
    const roleId = await db().transaction(async (tx) => {
      const role = await roleCatalogRepository.addRole(tx, {
        key: `fixture_sole_${randomUUID().slice(0, 8)}`,
        kind: 'staff',
        scopeType: 'platform',
      });
      const permission = await roleCatalogRepository.addPermission(tx, { key });
      await roleCatalogRepository.linkPermission(tx, role.id, permission.id);
      return role.id;
    });
    const assign = async (userId: string): Promise<string> => {
      const [row] = await sql<{ id: string }>(
        "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) VALUES ($1, $2, 'platform') RETURNING id",
        [userId, roleId],
      );
      if (row === undefined) throw new Error('no assignment');
      return row.id;
    };
    const first = await userAt(h(), 'ACTIVE');
    const second = await userAt(h(), 'ACTIVE');
    const third = await userAt(h(), 'ACTIVE');
    expect(await facade.isSoleActivePlatformHolder(first.userId, key)).toBe(false);
    await assign(first.userId);
    expect(await facade.isSoleActivePlatformHolder(first.userId, key)).toBe(true);
    expect(await facade.isSoleActivePlatformHolder(second.userId, key)).toBe(false);
    await assign(second.userId);
    expect(await facade.isSoleActivePlatformHolder(first.userId, key)).toBe(false);
    // a SUSPENDED second holder is ignored, and is no sole holder itself
    valueOf(
      await h().run((tx) =>
        h().app.commands.suspendUser(tx, {
          actor: { type: 'user', userId: administrator },
          userId: second.userId,
          body: { expected_version: second.version, reason: 'Fixture suspension' },
        }),
      ),
    );
    expect(await facade.isSoleActivePlatformHolder(first.userId, key)).toBe(true);
    expect(await facade.isSoleActivePlatformHolder(second.userId, key)).toBe(false);
    // a revoked holder is ignored
    const third1 = await assign(third.userId);
    expect(await facade.isSoleActivePlatformHolder(first.userId, key)).toBe(false);
    await sql('UPDATE identity.role_assignments SET revoked_at = now() WHERE id = $1', [third1]);
    expect(await facade.isSoleActivePlatformHolder(first.userId, key)).toBe(true);
    // an unknown key, an unknown or malformed user answer false
    expect(await facade.isSoleActivePlatformHolder(first.userId, 'ghost.permission')).toBe(false);
    expect(await facade.isSoleActivePlatformHolder(randomUUID(), key)).toBe(false);
    expect(await facade.isSoleActivePlatformHolder('not-a-uuid', key)).toBe(false);
  });

  test('D6: migration 0019 adds household_role_permissions with its keys and its links (AC-12; seventeen of FIX-ID-005, eight more since FIX-DIAG-002)', async () => {
    expect(
      await sql(
        "SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'identity' AND table_name = 'household_role_permissions' ORDER BY ordinal_position",
      ),
    ).toEqual([
      { column_name: 'household_role', data_type: 'text', is_nullable: 'NO' },
      { column_name: 'permission_id', data_type: 'uuid', is_nullable: 'NO' },
      { column_name: 'created_at', data_type: 'timestamp with time zone', is_nullable: 'NO' },
    ]);
    expect(
      await sql(
        "SELECT indexname FROM pg_catalog.pg_indexes WHERE schemaname = 'identity' AND tablename = 'household_role_permissions' ORDER BY indexname COLLATE \"C\"",
      ),
    ).toEqual([
      { indexname: 'household_role_permissions_permission_id_idx' },
      { indexname: 'household_role_permissions_pkey' },
    ]);
    expect(
      await sql(
        'SELECT household_role, count(*)::int AS links FROM identity.household_role_permissions GROUP BY household_role ORDER BY household_role COLLATE "C"',
      ),
    ).toHaveLength(2);
    expect(
      await sql('SELECT count(*)::int AS links FROM identity.household_role_permissions'),
    ).toEqual([{ links: 36 }]); // 36 since FIX-HO-014 Part 3 (0097: work-order.concern.record for the owner). 35 since FIX-HO-014 Part 2 (0096: work-order.signoff for the owner). 34 since FIX-SVC-002 (0056; FIX-COM-002's 0072 adds no household link, ADR-0012 R15): work-order.read for both roles and scope-change.decide for the owner. Before that 31: 17 of FIX-ID-005 plus the four Diagnosis keys for both roles (FIX-DIAG-002 0023) plus four of FIX-FUL-002 Part A (owner: create, read, cancel; member: read) plus two of Part B (owner: reschedule, cancel an appointment)
  });
});
