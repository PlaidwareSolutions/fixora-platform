import { randomUUID } from 'node:crypto';

import type { Database } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  createEligibilityBlockStateReader as publicReader,
  isBlockClear,
} from '../../contracts/public.js';
import { USER } from '../../domain/value-objects/fixtures.test-support.js';
import { connectTestDatabase } from '../../infrastructure/repositories/risk.test-support.js';
import { inRequest } from '../commands/application.integration.test-support.js';
import { observed, operations } from '../commands/operations.test-support.js';
import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';

/**
 * FIX-RISK-010 decisions D-9 and D-14 against a real PostgreSQL, through the public entry Supply's
 * adapter uses: no block is CLEAR, an ACTIVE block on the technician or on its contractor is
 * BLOCKED, a cleared block is CLEAR again, an unrelated subject is unaffected, and a closed database
 * is UNKNOWN, never CLEAR and never a throw. The read runs in a transaction of its own: a block
 * written but not yet committed is not seen (ADR-0011 T2).
 */

describe('FIX-RISK-010 the block state reader against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const view = observed();
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const ops = () => operations(view, { declared: createDeclaredPolicies([]) });
  const reader = () => publicReader({ database: db(), logger: view.logger });
  const subjects = (technicianId: string, contractorId: string) => [
    { type: 'technician', id: technicianId },
    { type: 'contractor', id: contractorId },
  ];
  const block = (type: string, id: string) =>
    inRequest(db(), (tx) =>
      ops().createBlock.handle(tx, {
        subject: { type, id },
        reasonCode: 'MANUAL_STAFF_BLOCK',
        reason: 'Blocked by staff for this test',
        operationId: randomUUID(),
        actor: USER,
      }),
    );
  // FIX-RISK-014 review item 2: a second ACTIVE block on one subject is a credential block
  const credentialBlock = (type: string, id: string) =>
    inRequest(db(), (tx) =>
      ops().createBlock.handle(tx, {
        subject: { type, id },
        reasonCode: 'CREDENTIAL_EXPIRED',
        causeId: randomUUID(),
        operationId: randomUUID(),
        actor: {
          type: 'system',
          id: systemActorId('trust-risk.credential-expired', SYSTEM_ACTORS),
        },
      }),
    );
  const clear = (blockId: string) =>
    inRequest(db(), (tx) =>
      ops().clearBlock.handle(tx, {
        blockId,
        reasonCode: 'MANUAL_STAFF_CLEAR',
        operationId: randomUUID(),
        actor: USER,
      }),
    );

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
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('a subject with no block is CLEAR', async () => {
    const result = await reader().stateOf({ subjects: subjects(randomUUID(), randomUUID()) });
    expect(result).toEqual({ state: 'CLEAR', reasonCodes: [] });
    expect(isBlockClear(result.state)).toBe(true);
  });

  test('an ACTIVE block on the technician makes the pair BLOCKED', async () => {
    const technicianId = randomUUID();
    const contractorId = randomUUID();
    await block('technician', technicianId);
    const result = await reader().stateOf({ subjects: subjects(technicianId, contractorId) });
    expect(result).toEqual({ state: 'BLOCKED', reasonCodes: ['MANUAL_STAFF_BLOCK'] });
    expect(isBlockClear(result.state)).toBe(false);
  });

  test('an ACTIVE block on the contractor blocks every technician of that contractor', async () => {
    const contractorId = randomUUID();
    await block('contractor', contractorId);
    for (const technicianId of [randomUUID(), randomUUID()]) {
      expect(
        (await reader().stateOf({ subjects: subjects(technicianId, contractorId) })).state,
      ).toBe('BLOCKED');
    }
  });

  test('a block on one technician does not touch another, or the same id as another subject type', async () => {
    const technicianId = randomUUID();
    await block('technician', technicianId);
    expect((await reader().stateOf({ subjects: subjects(randomUUID(), randomUUID()) })).state).toBe(
      'CLEAR',
    );
    // the same uuid as a contractor is a different subject
    expect(
      (await reader().stateOf({ subjects: [{ type: 'contractor', id: technicianId }] })).state,
    ).toBe('CLEAR');
  });

  test('clearing the block makes the subject CLEAR again; a second block keeps it BLOCKED', async () => {
    const technicianId = randomUUID();
    const contractorId = randomUUID();
    const first = await block('technician', technicianId);
    const second = await credentialBlock('technician', technicianId);
    await clear(first.block.id);
    expect((await reader().stateOf({ subjects: subjects(technicianId, contractorId) })).state).toBe(
      'BLOCKED',
    );
    await clear(second.block.id);
    expect((await reader().stateOf({ subjects: subjects(technicianId, contractorId) })).state).toBe(
      'CLEAR',
    );
  });

  test('a block not yet committed is not seen: the read has a transaction of its own', async () => {
    const technicianId = randomUUID();
    await inRequest(db(), async (tx) => {
      await ops().createBlock.handle(tx, {
        subject: { type: 'technician', id: technicianId },
        reasonCode: 'MANUAL_STAFF_BLOCK',
        reason: 'Blocked by staff for this test',
        operationId: randomUUID(),
        actor: USER,
      });
      const during = await reader().stateOf({
        subjects: [{ type: 'technician', id: technicianId }],
      });
      expect(during.state).toBe('CLEAR');
    });
    expect(
      (await reader().stateOf({ subjects: [{ type: 'technician', id: technicianId }] })).state,
    ).toBe('BLOCKED');
  });

  test('an unreadable state is UNKNOWN: a closed database never answers CLEAR and never throws', async () => {
    const closed = connectTestDatabase();
    await closed.close();
    const result = await publicReader({ database: closed, logger: view.logger }).stateOf({
      subjects: subjects(randomUUID(), randomUUID()),
    });
    expect(result).toEqual({ state: 'UNKNOWN', reasonCodes: [] });
    expect(isBlockClear(result.state)).toBe(false);
  });
});
