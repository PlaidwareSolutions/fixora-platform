import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  type RecordingDatabase,
  createDatabaseTestAdmin,
  recordTransactionWrites,
} from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  type Harness,
  type Ran,
  TEST_SYSTEM,
  createHarness,
  newIdentity,
  userAt,
  valueOf,
} from './application-integration.test-support.js';
import { TEST_SYSTEM_ACTOR_ID } from './application.test-support.js';
import { connectTestDatabase } from '../../infrastructure/repositories/identity.test-support.js';

/**
 * FIX-ID-005 AC-10 (audit coverage; ADR-0011 S7; FD-14 statement 3): every Customer & Identity
 * command except the two refused invitation commands runs once against a real PostgreSQL, and each
 * writes exactly one audit row per change (two for registration, reading R-C: the registration and
 * the automatic homeowner assignment) whose actor is a `user` or a registered `system` id, with an
 * action, a resource, request and correlation ids, a reason on every privileged change, and no
 * provider subject or e-mail-shaped value anywhere in the row.
 */

interface AuditRow extends Record<string, unknown> {
  readonly audit_id: string;
  readonly actor_type: string;
  readonly actor_id: string;
  readonly action: string;
  readonly resource_type: string;
  readonly resource_id: string;
  readonly reason: string | null;
  readonly request_id: string | null;
  readonly correlation_id: string | null;
}

const PRIVILEGED = new Set([
  'identity.user.suspend',
  'identity.user.reinstate',
  'identity.role_assignment.assign',
  'identity.role_assignment.revoke',
]);

describe('FIX-ID-005 AC-10: audit coverage of every identity command', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let recording: RecordingDatabase | undefined;
  let harness: Harness | undefined;
  const h = (): Harness => {
    if (harness === undefined) throw new Error('harness not initialised');
    return harness;
  };
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  /** The actors whose rows are read (a domain suite reads audit rows by actor only). */
  const actors = new Set<string>([
    TEST_SYSTEM_ACTOR_ID,
    systemActorId('customer-identity.registration', SYSTEM_ACTORS),
  ]);
  const auditRows = async (): Promise<readonly AuditRow[]> =>
    (
      await Promise.all([...actors].map((actorId) => readAuditEvents(db(), { actorId })))
    ).flat() as unknown as readonly AuditRow[];
  const registeredSystemIds = new Set([
    ...SYSTEM_ACTORS.entries.map((entry) => entry.actor_id),
    TEST_SYSTEM_ACTOR_ID,
  ]);
  const subjects: string[] = [];

  /** Runs one command and returns the audit rows it wrote. */
  const audited = async <T>(run: () => Promise<Ran<T>>): Promise<readonly AuditRow[]> => {
    const before = new Set((await auditRows()).map((row) => row.audit_id));
    valueOf(await run());
    return (await auditRows()).filter((row) => !before.has(row.audit_id));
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
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('one audit row per change, with a registered actor, ids, a reason where privileged and no personal identifier', async () => {
    const { app, run } = h();
    const as = (userId: string) => ({ type: 'user' as const, userId });
    const written: [string, number][] = [];
    const check = (command: string, rows: readonly AuditRow[]): void => {
      written.push([command, rows.length]);
      for (const row of rows) {
        expect(['user', 'system'], command).toContain(row.actor_type);
        if (row.actor_type === 'system') {
          expect(registeredSystemIds.has(row.actor_id), command).toBe(true);
        }
        expect(row.action, command).toMatch(/^identity\./);
        expect(row.resource_type, command).not.toBe('');
        expect(row.resource_id, command).not.toBe('');
        expect(row.request_id, command).not.toBeNull();
        expect(row.correlation_id, command).not.toBeNull();
        // a privileged change carries its reason; closing another user's account is privileged
        const privileged =
          PRIVILEGED.has(row.action) ||
          (row.action === 'identity.user.close' && row.actor_id !== row.resource_id);
        if (privileged) expect(row.reason, command).toBeTruthy();
        const text = JSON.stringify(row);
        expect(text, command).not.toContain('@');
        for (const subject of subjects) expect(text, command).not.toContain(subject);
      }
    };

    // RegisterUser: the registration and the automatic assignment (R-C)
    const identity = newIdentity();
    subjects.push(identity.subject);
    let registered = { userId: '', version: 0 };
    check(
      'RegisterUser',
      await audited(async () => {
        const ran = await run((tx) => app.commands.registerUser(tx, { identity }));
        if (ran.ok) {
          registered = { userId: ran.value.data.user_id, version: ran.value.data.version };
          actors.add(registered.userId);
        }
        return ran;
      }),
    );
    const userId = registered.userId;
    check(
      'VerifyUser',
      await audited(() =>
        run((tx) =>
          app.commands.verifyUser(tx, {
            actor: TEST_SYSTEM,
            userId,
            expectedVersion: registered.version,
          }),
        ),
      ),
    );
    const operator = (await userAt(h(), 'ACTIVE')).userId;
    actors.add(operator);
    check(
      'GrantConsent',
      await audited(() =>
        run((tx) =>
          app.commands.grantConsent(tx, {
            actor: as(userId),
            consentType: 'marketing',
            body: { policy_or_terms_version: 'privacy-2026-11' },
          }),
        ),
      ),
    );
    check(
      'UpdateCommunicationPreference',
      await audited(() =>
        run((tx) =>
          app.commands.updateCommunicationPreference(tx, {
            actor: as(userId),
            channel: 'email',
            topic: 'marketing',
            body: { enabled: true },
          }),
        ),
      ),
    );
    check(
      'WithdrawConsent',
      await audited(() =>
        run((tx) =>
          app.commands.withdrawConsent(tx, { actor: as(userId), consentType: 'marketing' }),
        ),
      ),
    );
    check(
      'AcceptTerms',
      await audited(() =>
        run((tx) =>
          app.commands.acceptTerms(tx, {
            actor: as(userId),
            body: { document_type: 'privacy_policy', version: '2026-11-01' },
          }),
        ),
      ),
    );
    let householdId = '';
    check(
      'CreateHousehold',
      await audited(async () => {
        const ran = await run((tx) =>
          app.commands.createHousehold(tx, { actor: as(userId), body: {} }),
        );
        if (ran.ok) householdId = ran.value.data.household_id;
        return ran;
      }),
    );
    let grantId = '';
    check(
      'GrantPropertyAccess',
      await audited(async () => {
        const ran = await run((tx) =>
          app.commands.grantPropertyAccess(tx, {
            actor: as(operator),
            body: { property_id: randomUUID(), grantee_type: 'household', grantee_id: householdId },
          }),
        );
        if (ran.ok) grantId = ran.value.data.property_access_grant_id;
        return ran;
      }),
    );
    check(
      'GrantPropertyAccessAsSystem',
      await audited(() =>
        run((tx) =>
          app.commands.grantPropertyAccessAsSystem(tx, {
            actor: TEST_SYSTEM,
            propertyId: randomUUID(),
            grantee: { type: 'household', householdId },
          }),
        ),
      ),
    );
    check(
      'RevokePropertyAccess',
      await audited(() =>
        run((tx) => app.commands.revokePropertyAccess(tx, { actor: as(userId), grantId })),
      ),
    );
    const target = await userAt(h(), 'ACTIVE');
    // a fixture platform role with no permission, so the assignment changes no decision
    const roleKey = await db().transaction(async (tx) => {
      const key = `fixture_audit_${randomUUID().slice(0, 8)}`;
      await tx.query(
        "INSERT INTO identity.roles (key, kind, scope_type) VALUES ($1, 'customer', 'platform')",
        [key],
      );
      return key;
    });
    let assignmentId = '';
    check(
      'AssignRole',
      await audited(async () => {
        const ran = await run((tx) =>
          app.commands.assignRole(tx, {
            actor: as(operator),
            userId: target.userId,
            body: { role_key: roleKey, scope: { type: 'platform' }, reason: 'Audit coverage' },
          }),
        );
        if (ran.ok) assignmentId = ran.value.data.role_assignment_id;
        return ran;
      }),
    );
    check(
      'RevokeRole',
      await audited(() =>
        run((tx) =>
          app.commands.revokeRole(tx, {
            actor: as(operator),
            assignmentId,
            body: { reason: 'Audit coverage done' },
          }),
        ),
      ),
    );
    let version = target.version;
    check(
      'SuspendUser',
      await audited(async () => {
        const ran = await run((tx) =>
          app.commands.suspendUser(tx, {
            actor: as(operator),
            userId: target.userId,
            body: { expected_version: version, reason: 'Audit coverage' },
          }),
        );
        if (ran.ok) version = ran.value.data.version;
        return ran;
      }),
    );
    check(
      'ReinstateUser',
      await audited(async () => {
        const ran = await run((tx) =>
          app.commands.reinstateUser(tx, {
            actor: as(operator),
            userId: target.userId,
            body: { expected_version: version, reason: 'Audit coverage' },
          }),
        );
        if (ran.ok) version = ran.value.data.version;
        return ran;
      }),
    );
    check(
      'CloseUserAccount',
      await audited(() =>
        run((tx) =>
          app.commands.closeUserAccount(tx, {
            actor: as(operator),
            userId: target.userId,
            body: { expected_version: version, reason: 'Audit coverage' },
          }),
        ),
      ),
    );
    const leaver = await userAt(h(), 'ACTIVE');
    actors.add(leaver.userId);
    check(
      'CloseOwnAccount',
      await audited(() =>
        run((tx) =>
          app.commands.closeOwnAccount(tx, {
            actor: as(leaver.userId),
            body: { expected_version: leaver.version },
          }),
        ),
      ),
    );

    expect(written).toEqual([
      ['RegisterUser', 2],
      ['VerifyUser', 1],
      ['GrantConsent', 1],
      ['UpdateCommunicationPreference', 1],
      ['WithdrawConsent', 1],
      ['AcceptTerms', 1],
      ['CreateHousehold', 1],
      ['GrantPropertyAccess', 1],
      ['GrantPropertyAccessAsSystem', 1],
      ['RevokePropertyAccess', 1],
      ['AssignRole', 1],
      ['RevokeRole', 1],
      ['SuspendUser', 1],
      ['ReinstateUser', 1],
      ['CloseUserAccount', 2],
      ['CloseOwnAccount', 2],
    ]);
  });
});
