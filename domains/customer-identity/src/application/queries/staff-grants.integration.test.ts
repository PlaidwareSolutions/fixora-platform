import { definePermission } from '@fixora/platform-auth';
import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type Harness,
  createHarness,
  userAt,
} from '../commands/application-integration.test-support.js';
import { connectTestDatabase } from '../../infrastructure/repositories/identity.test-support.js';

/**
 * FIX-PLAT-010 D-16 (re-review item 2) against a real PostgreSQL: `application.staffGrants
 * .lockActiveStaffGrant` answers true only for an ACTIVE account holding the permission through an
 * active platform staff role assignment, in the caller's transaction.
 */

const declared = (key: string) =>
  definePermission({
    key,
    owner: 'FIX-PLAT-010',
    description: 'A key the staff-grant suite asks about.',
  });
const PROPOSE = declared('feature-flag.propose');
const DECIDE = declared('feature-flag.decide');

describe('FIX-PLAT-010 the Customer & Identity staff-grant check', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let harness: Harness | undefined;
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const sql = <Row extends Record<string, unknown>>(
    text: string,
    params: readonly unknown[] = [],
  ) => db().transaction(async (tx) => [...(await tx.query<Row>(text, params as never)).rows]);
  const holds = (userId: string, permission = PROPOSE) =>
    db().transaction((tx) => h().app.staffGrants.lockActiveStaffGrant(tx, userId, permission));
  const assign = async (userId: string, roleKey: string): Promise<string> => {
    const rows = await sql<{ id: string }>(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, id, 'platform' FROM identity.roles WHERE key = $2 RETURNING id",
      [userId, roleKey],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`no role ${roleKey}`);
    return id;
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
    harness = createHarness(recordTransactionWrites(database));
  });
  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('an ACTIVE platform_admin holds both flag keys; a key the role lacks is false', async () => {
    const user = (await userAt(h(), 'ACTIVE')).userId;
    expect(await holds(user)).toBe(false);
    await assign(user, 'platform_admin');
    expect(await holds(user, PROPOSE)).toBe(true);
    expect(await holds(user, DECIDE)).toBe(true);
    expect(await holds(user, declared('feature-flag.unknown'))).toBe(false);
  });

  test('a revoked assignment no longer counts', async () => {
    const user = (await userAt(h(), 'ACTIVE')).userId;
    const assignment = await assign(user, 'platform_admin');
    expect(await holds(user)).toBe(true);
    await sql('UPDATE identity.role_assignments SET revoked_at = now() WHERE id = $1', [
      assignment,
    ]);
    expect(await holds(user)).toBe(false);
  });

  test('a suspended or unverified account holding the role is false', async () => {
    const active = await userAt(h(), 'ACTIVE');
    await assign(active.userId, 'platform_admin');
    await sql("UPDATE identity.users SET status = 'SUSPENDED' WHERE id = $1", [active.userId]);
    expect(await holds(active.userId)).toBe(false);
    const pending = (await userAt(h(), 'PENDING_VERIFICATION')).userId;
    await assign(pending, 'platform_admin');
    expect(await holds(pending)).toBe(false);
  });

  test('a non-staff role is never a staff grant, even for a key it holds', async () => {
    const user = (await userAt(h(), 'ACTIVE')).userId;
    // registration already gives the user the homeowner role (a customer role); make sure of it
    await sql(
      "INSERT INTO identity.role_assignments (user_id, role_id, scope_type) SELECT $1, r.id, 'platform' FROM identity.roles r WHERE r.key = 'homeowner' AND NOT EXISTS (SELECT 1 FROM identity.role_assignments x WHERE x.user_id = $1 AND x.role_id = r.id AND x.revoked_at IS NULL)",
      [user],
    );
    const keys = await sql<{ key: string }>(
      "SELECT p.key FROM identity.role_permissions rp JOIN identity.roles r ON r.id = rp.role_id JOIN identity.permissions p ON p.id = rp.permission_id WHERE r.key = 'homeowner' ORDER BY p.key LIMIT 1",
    );
    const key = keys[0]?.key;
    if (key === undefined) throw new Error('homeowner holds no permission');
    expect(await holds(user, declared(key))).toBe(false);
  });

  test('a malformed user id or an undeclared permission is a TypeError before any statement', async () => {
    await expect(holds('not-a-uuid')).rejects.toThrow(TypeError);
    const user = (await userAt(h(), 'ACTIVE')).userId;
    await expect(
      holds(user, { key: 'feature-flag.propose', owner: 'x', description: 'y' }),
    ).rejects.toThrow(TypeError);
  });
});
