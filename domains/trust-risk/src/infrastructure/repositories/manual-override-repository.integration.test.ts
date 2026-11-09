import type { Database, QueryParam } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { NewManualOverride } from '../../domain/aggregates/manual-override.js';
import { RISK_WRITE_REJECTED } from '../../domain/errors/risk-errors.js';
import { eligibilityBlockRepository as blocks } from './eligibility-block-repository.js';
import {
  OPERATION_ID_CONSTRAINT,
  manualOverrideRepository as overrides,
} from './manual-override-repository.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  newId,
  rejection,
} from './risk.test-support.js';

/**
 * FIX-RISK-012 decision D-1 against a real PostgreSQL: the repository stores one override, answers a
 * retry (same operation id and the same decision) with the stored one, refuses an operation id
 * reused for another decision, keeps the free-text reason and the closed summaries; the table
 * refuses a value outside each closed set with its own named constraint, ties the block and clear
 * reason to a clear override, refuses a contractor reinstatement, allows at most one override per
 * block, and never updates or deletes a row. Each test uses fresh subjects.
 */

const STAFF = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };
const SIGNED_IN = new Date('2026-11-09T09:25:00.000Z');

describe('FIX-RISK-012 the manual override table and repository against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const run = (sql: string, params: readonly QueryParam[] = []) =>
    db().transaction((tx) => tx.query(sql, params));
  const create = (input: NewManualOverride) =>
    db().transaction((tx) => overrides.create(tx, input));

  async function aBlock(technicianId = newId()): Promise<string> {
    const { block } = await db().transaction((tx) =>
      blocks.create(tx, {
        subject: { type: 'technician', id: technicianId },
        reasonCode: 'MANUAL_STAFF_BLOCK',
        sourceEvent: null,
        causeId: null,
        operationId: newId(),
        createdBy: STAFF,
      }),
    );
    return block.id;
  }

  function override(change: Partial<NewManualOverride> = {}): NewManualOverride {
    return {
      kind: 'TECHNICIAN_REINSTATEMENT',
      subject: { type: 'technician', id: newId() },
      contractorId: newId(),
      blockId: null,
      clearReasonCode: null,
      reason: 'Reinstated after the review',
      before: { technicianStatus: 'SUSPENDED' },
      after: { decision: 'REINSTATEMENT_AUTHORISED' },
      policyName: 'trust-risk.technician-compliance',
      policyVersionLabel: null,
      actor: STAFF,
      permissionKey: 'risk.manual-override.create',
      signedInAt: SIGNED_IN,
      operationId: newId(),
      ...change,
    };
  }

  /** A raw INSERT with every column bound, so a constraint can be provoked one at a time. */
  const rawInsert = (values: Record<string, QueryParam>) => {
    const row: Record<string, QueryParam> = {
      kind: 'TECHNICIAN_REINSTATEMENT',
      subject_type: 'technician',
      subject_id: newId(),
      contractor_id: newId(),
      reason: 'a reason',
      before_summary: '{}',
      after_summary: '{}',
      policy_name: 'trust-risk.technician-compliance',
      actor_type: 'user',
      actor_id: STAFF.id,
      permission_key: 'risk.manual-override.create',
      signed_in_at: SIGNED_IN,
      operation_id: newId(),
      ...values,
    };
    const columns = Object.keys(row);
    return run(
      `INSERT INTO risk.manual_overrides (${columns.join(', ')}) VALUES (${columns.map((_c, i) => (columns[i]?.endsWith('_summary') ? `$${String(i + 1)}::jsonb` : `$${String(i + 1)}`)).join(', ')})`,
      columns.map((c) => row[c] ?? null),
    );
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
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  test('stores an override whole and reads it back, summaries frozen', async () => {
    const input = override({ policyVersionLabel: 'v3' });
    const { override: stored, replayed } = await create(input);
    expect(replayed).toBe(false);
    expect(stored).toMatchObject({
      kind: 'TECHNICIAN_REINSTATEMENT',
      subject: input.subject,
      contractorId: input.contractorId,
      blockId: null,
      clearReasonCode: null,
      reason: input.reason,
      before: input.before,
      after: input.after,
      policyVersionLabel: 'v3',
      actor: STAFF,
      permissionKey: 'risk.manual-override.create',
      operationId: input.operationId,
    });
    expect(stored.signedInAt.toISOString()).toBe(SIGNED_IN.toISOString());
    expect(Object.isFrozen(stored.before)).toBe(true);
  });

  test('the same operation and decision is a replay; another decision under it is refused', async () => {
    const input = override();
    await create(input);
    const again = await create(input);
    expect(again.replayed).toBe(true);
    const other = await appRejection(
      create(
        override({ operationId: input.operationId, subject: { type: 'technician', id: newId() } }),
      ),
    );
    expect(other.code).toBe(RISK_WRITE_REJECTED.code);
    expect(constraintOf(other)).toBe(OPERATION_ID_CONSTRAINT);
  });

  test('N-1: the same operation id with another contractor or clear reason is refused, not replayed', async () => {
    const technicianId = newId();
    const blockId = await aBlock(technicianId);
    const input = override({
      kind: 'ELIGIBILITY_BLOCK_CLEAR',
      subject: { type: 'technician', id: technicianId },
      blockId,
      clearReasonCode: 'MANUAL_STAFF_CLEAR',
    });
    await create(input);
    for (const change of [
      { contractorId: newId() },
      { clearReasonCode: 'ISSUED_IN_ERROR' as const },
    ]) {
      const refused = await appRejection(create({ ...input, ...change }));
      expect(refused.code).toBe(RISK_WRITE_REJECTED.code);
    }
    expect((await create(input)).replayed).toBe(true);
  });

  test('a block has one override: a second under another operation is refused', async () => {
    const technicianId = newId();
    const blockId = await aBlock(technicianId);
    const clearing = (): NewManualOverride =>
      override({
        kind: 'ELIGIBILITY_BLOCK_CLEAR',
        subject: { type: 'technician', id: technicianId },
        blockId,
        clearReasonCode: 'MANUAL_STAFF_CLEAR',
        operationId: newId(),
      });
    await create(clearing());
    const second = await appRejection(create(clearing()));
    expect(second.code).toBe(RISK_WRITE_REJECTED.code);
    expect(constraintOf(second)).toBe('manual_overrides_block_key');
  });

  test('lists the overrides of a subject, newest first, bounded', async () => {
    const subject = { type: 'technician' as const, id: newId() };
    await create(override({ subject }));
    await create(override({ subject }));
    const listed = await db().transaction((tx) => overrides.listForSubject(tx, subject, 1));
    expect(listed).toHaveLength(1);
    await expect(
      db().transaction((tx) => overrides.listForSubject(tx, subject, 0)),
    ).rejects.toThrow(TypeError);
    expect(await db().transaction((tx) => overrides.listForSubject(tx, subject, 10))).toHaveLength(
      2,
    );
  });

  describe('each closed column and rule refuses with its own constraint', () => {
    const blockCase = async () => ({
      block_id: await aBlock(),
      clear_reason_code: 'MANUAL_STAFF_CLEAR',
    });
    test.each([
      ['manual_overrides_kind_check', { kind: 'SOMETHING' }],
      ['manual_overrides_reason_check', { reason: '   ' }],
      ['manual_overrides_reason_check', { reason: 'x'.repeat(1001) }],
      ['manual_overrides_before_check', { before_summary: '[]' }],
      ['manual_overrides_after_check', { after_summary: '1' }],
      ['manual_overrides_policy_name_check', { policy_name: '' }],
      ['manual_overrides_policy_version_label_check', { policy_version_label: 'v0' }],
      ['manual_overrides_actor_type_check', { actor_type: 'system' }],
      ['manual_overrides_permission_key_check', { permission_key: '' }],
      ['manual_overrides_clear_columns_check', { clear_reason_code: 'MANUAL_STAFF_CLEAR' }],
      ['manual_overrides_reinstatement_subject_check', { subject_type: 'contractor' }],
    ])('%s', async (constraint, values) => {
      const error = await rejection(rawInsert(values));
      expect(constraintOf(error)).toBe(constraint);
    });

    test('manual_overrides_subject_type_check', async () => {
      // a clear override, so the reinstatement rule does not answer first
      const ok = await blockCase();
      expect(
        constraintOf(
          await rejection(
            rawInsert({ kind: 'ELIGIBILITY_BLOCK_CLEAR', ...ok, subject_type: 'homeowner' }),
          ),
        ),
      ).toBe('manual_overrides_subject_type_check');
    });

    test('a clear override names its block and a known clear reason', async () => {
      const ok = await blockCase();
      await rawInsert({ kind: 'ELIGIBILITY_BLOCK_CLEAR', ...ok });
      expect(
        constraintOf(
          await rejection(rawInsert({ kind: 'ELIGIBILITY_BLOCK_CLEAR', block_id: ok.block_id })),
        ),
      ).toBe('manual_overrides_clear_columns_check');
      expect(
        constraintOf(
          await rejection(
            rawInsert({
              kind: 'ELIGIBILITY_BLOCK_CLEAR',
              block_id: await aBlock(),
              clear_reason_code: 'OTHER',
            }),
          ),
        ),
      ).toBe('manual_overrides_clear_reason_code_check');
      expect(
        constraintOf(
          await rejection(
            rawInsert({
              kind: 'ELIGIBILITY_BLOCK_CLEAR',
              block_id: newId(),
              clear_reason_code: 'MANUAL_STAFF_CLEAR',
            }),
          ),
        ),
      ).toBe('manual_overrides_block_id_fkey');
    });
  });

  test('a row is never updated, deleted or truncated', async () => {
    const { override: stored } = await create(override());
    for (const sql of [
      "UPDATE risk.manual_overrides SET reason = 'changed' WHERE id = $1",
      'DELETE FROM risk.manual_overrides WHERE id = $1',
    ]) {
      await expect(run(sql, [stored.id])).rejects.toThrow();
    }
    await expect(run('TRUNCATE risk.manual_overrides')).rejects.toThrow();
    const row = await run('SELECT reason FROM risk.manual_overrides WHERE id = $1', [stored.id]);
    expect(row.rows[0]).toMatchObject({ reason: stored.reason });
  });

  test('the factory runs before any statement: a system actor is refused', async () => {
    await expect(
      create(override({ actor: { type: 'system', id: newId() } as never })),
    ).rejects.toThrow(TypeError);
  });
});
