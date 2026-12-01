import type { Database, QueryParam } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { NewIncident } from '../../domain/aggregates/incident.js';
import { RISK_WRITE_REJECTED } from '../../domain/errors/risk-errors.js';
import { INCIDENT_OPERATION_ID_CONSTRAINT, incidentRepository } from './incident-repository.js';
import { createDraft, registerPolicy } from './policy-fixtures.test-support.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  newId,
  rejection,
} from './risk.test-support.js';

/**
 * FIX-RISK-007 decisions D-1, D-4 and D-12 against a real PostgreSQL: the repository stores one
 * `OPEN` incident, answers a retry with the same operation id with the stored one, and refuses an
 * operation id reused for another incident; the table refuses a reason code outside the token
 * grammar, a system opener, an incident born in another state or version and a policy version that
 * does not exist, each with its own named constraint; it refuses every UPDATE (no transition
 * exists), every DELETE and TRUNCATE; it holds no free-text, severity or party column. Each test uses
 * fresh work orders and asserts only over them.
 */

const STAFF = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };

describe('FIX-RISK-007 the incident table and repository against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let policyVersionId = '';
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const incident = (change: Partial<NewIncident> = {}): NewIncident => ({
    workOrderId: newId(),
    serviceRequestId: newId(),
    reasonCode: 'TEST_REASON_A',
    reasonPolicyVersionId: policyVersionId,
    occurredAt: new Date('2026-11-27T14:30:00.000Z'),
    openedBy: STAFF,
    operationId: newId(),
    ...change,
  });
  const open = (input: NewIncident) => db().transaction((tx) => incidentRepository.open(tx, input));
  const run = (sql: string, params: readonly QueryParam[] = []) =>
    db().transaction((tx) => tx.query(sql, params));

  /** A raw INSERT with every column bound, so a constraint can be provoked one at a time. */
  const rawInsert = (values: Record<string, QueryParam>) => {
    const row: Record<string, QueryParam> = {
      work_order_id: newId(),
      service_request_id: newId(),
      reason_code: 'TEST_REASON_A',
      reason_policy_version_id: policyVersionId,
      occurred_at: new Date(),
      opened_by_actor_type: 'user',
      opened_by_actor_id: STAFF.id,
      operation_id: newId(),
      ...values,
    };
    const columns = Object.keys(row);
    return run(
      `INSERT INTO risk.incidents (${columns.join(', ')}) VALUES (${columns.map((_c, i) => `$${String(i + 1)}`).join(', ')})`,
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
    const definition = await registerPolicy(database);
    policyVersionId = (await createDraft(database, definition.id)).id;
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  describe('open', () => {
    test('stores an OPEN, version 1 incident and reads it back', async () => {
      const input = incident();
      const { incident: stored, replayed } = await open(input);
      expect(replayed).toBe(false);
      expect(stored).toMatchObject({
        workOrderId: input.workOrderId,
        serviceRequestId: input.serviceRequestId,
        reasonCode: 'TEST_REASON_A',
        reasonPolicyVersionId: policyVersionId,
        status: 'OPEN',
        openedBy: STAFF,
        operationId: input.operationId,
        version: 1,
      });
      expect(stored.occurredAt.toISOString()).toBe('2026-11-27T14:30:00.000Z');
      expect(await db().transaction((tx) => incidentRepository.load(tx, stored.id))).toEqual(
        stored,
      );
    });

    test('the same operation id for the same incident answers the stored one and writes no row', async () => {
      const input = incident();
      const first = await open(input);
      const again = await open({ ...input, workOrderId: input.workOrderId.toUpperCase() });
      expect(again).toEqual({ incident: first.incident, replayed: true });
      const rows = await run('SELECT id FROM risk.incidents WHERE work_order_id = $1', [
        input.workOrderId,
      ]);
      expect(rows.rows).toHaveLength(1);
    });

    test('an operation id reused for a different incident is RISK_WRITE_REJECTED naming the key', async () => {
      const input = incident();
      await open(input);
      const error = await appRejection(open({ ...input, reasonCode: 'TEST_REASON_B' }));
      expect(error.code).toBe(RISK_WRITE_REJECTED.code);
      expect(constraintOf(error)).toBe(INCIDENT_OPERATION_ID_CONSTRAINT);
    });

    test('a system opener, free text as a reason or a malformed id is a TypeError before any statement', async () => {
      for (const change of [
        { openedBy: { type: 'system', id: newId() } },
        { reasonCode: 'water on the floor' },
        { workOrderId: 'wo-1' },
        { occurredAt: new Date('not a date') },
      ]) {
        await expect(open(incident(change as Partial<NewIncident>))).rejects.toBeInstanceOf(
          TypeError,
        );
      }
    });

    test('listByWorkOrder returns one work order’s incidents, newest first, bounded', async () => {
      const workOrderId = newId();
      const made = [];
      for (let index = 0; index < 3; index += 1) {
        made.push((await open(incident({ workOrderId }))).incident);
      }
      await open(incident());
      const listed = await db().transaction((tx) =>
        incidentRepository.listByWorkOrder(tx, workOrderId, 2),
      );
      // created_at is the database clock to the millisecond: quick inserts can share a tick, and
      // the id tiebreak is a random UUID, so the expected order is the documented key (created_at
      // descending, then id descending), not the insertion order (CI flake of 2026-11-28)
      const newestFirst = [...made].sort(
        (x, y) =>
          y.createdAt.getTime() - x.createdAt.getTime() || (y.id < x.id ? -1 : y.id > x.id ? 1 : 0),
      );
      expect(listed.map((row) => row.id)).toEqual(newestFirst.slice(0, 2).map((row) => row.id));
    });
  });

  describe('closed columns and guards: each refused value names its constraint', () => {
    test.each([
      [
        'free text as a reason code',
        { reason_code: 'water on the floor' },
        'incidents_reason_code_check',
      ],
      ['a lower-case reason code', { reason_code: 'water_damage' }, 'incidents_reason_code_check'],
      ['an over-long reason code', { reason_code: 'A'.repeat(65) }, 'incidents_reason_code_check'],
      [
        'a status outside the set (the insert guard fires first)',
        { status: 'CLOSED' },
        'incidents_born_open',
      ],
      ['an incident born at version 2', { version: 2 }, 'incidents_born_open'],
      [
        'a system opener (nothing opens an incident by itself)',
        { opened_by_actor_type: 'system' },
        'incidents_opened_by_actor_type_check',
      ],
      [
        'a reason list version that does not exist',
        { reason_policy_version_id: '00000000-0000-4000-8000-000000000000' },
        'incidents_reason_policy_version_fkey',
      ],
    ])('%s', async (_name, values, constraint) => {
      expect(constraintOf(await rejection(rawInsert(values)))).toBe(constraint);
    });

    test('the table holds no free-text, severity or party column (D-1, D-12)', async () => {
      const columns = await run(
        "SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'risk' AND table_name = 'incidents'",
      );
      const rows = columns.rows as { column_name: string; data_type: string }[];
      expect(
        rows.filter((row) =>
          /descr|note|text|comment|severity|technician|homeowner|property|contractor|user_id|media|evidence/i.test(
            row.column_name,
          ),
        ),
      ).toEqual([]);
      // the only text columns are the closed code, the status and the opener type
      expect(
        rows
          .filter((row) => row.data_type === 'text')
          .map((row) => row.column_name)
          .sort(),
      ).toEqual(['opened_by_actor_type', 'reason_code', 'status']);
    });

    test('no UPDATE is allowed: an incident never changes', async () => {
      const { incident: made } = await open(incident());
      for (const [column, value] of [
        ['reason_code', 'TEST_REASON_B'],
        ['work_order_id', newId()],
        ['status', 'OPEN'],
        ['version', 2],
      ] as const) {
        const error = await rejection(
          run(`UPDATE risk.incidents SET ${column} = $1 WHERE id = $2`, [value, made.id]),
        );
        expect(constraintOf(error), column).toBe('incidents_append_only');
      }
    });

    test('no row is ever deleted or truncated', async () => {
      const { incident: made } = await open(incident());
      expect(
        constraintOf(await rejection(run('DELETE FROM risk.incidents WHERE id = $1', [made.id]))),
      ).toBe('incidents_no_delete');
      expect(await rejection(run('TRUNCATE risk.incidents'))).toBeDefined();
      expect(await db().transaction((tx) => incidentRepository.load(tx, made.id))).toBeDefined();
    });
  });
});
