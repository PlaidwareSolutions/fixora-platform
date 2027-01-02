import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import type { Database, QueryParam } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { NewEligibilityBlock } from '../../domain/aggregates/eligibility-block.js';
import {
  ELIGIBILITY_BLOCK_NOT_FOUND,
  ELIGIBILITY_BLOCK_TRANSITION_INVALID,
  RISK_WRITE_REJECTED,
} from '../../domain/errors/risk-errors.js';
import {
  OPERATION_ID_CONSTRAINT,
  eligibilityBlockRepository as blocks,
} from './eligibility-block-repository.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  newId,
  rejection,
} from './risk.test-support.js';

/**
 * FIX-RISK-010 decisions D-1 to D-5 against a real PostgreSQL: the repository stores one `ACTIVE`
 * block, answers a retry (same operation id, or the same live subject, reason code and cause) with
 * the stored one, refuses an operation id reused for another block, clears under a row lock once,
 * answers the same clear again as a replay and refuses any other; the table refuses a value outside
 * each closed set with its own named constraint, keeps the content of a block fixed, lets only
 * `ACTIVE -> CLEARED` through, and never deletes a row. Each test uses fresh subjects and asserts
 * only over them.
 */

const CONSUMER = {
  type: 'system' as const,
  id: systemActorId('trust-risk.credential-expired', SYSTEM_ACTORS),
};
const STAFF = { type: 'user' as const, id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' };

function block(change: Partial<NewEligibilityBlock> = {}): NewEligibilityBlock {
  return {
    subject: { type: 'technician', id: newId() },
    reasonCode: 'CREDENTIAL_EXPIRED',
    sourceEvent: { id: newId(), type: 'fixora.marketplace_supply.credential_expired' },
    causeId: newId(),
    operationId: newId(),
    createdBy: CONSUMER,
    ...change,
  };
}

describe('FIX-RISK-010 the eligibility block table and repository against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const create = (input: NewEligibilityBlock) => db().transaction((tx) => blocks.create(tx, input));
  const clear = (blockId: string, reasonCode = 'CREDENTIAL_RENEWED', operationId = newId()) =>
    db().transaction((tx) =>
      blocks.clear(tx, {
        blockId,
        reasonCode: reasonCode as 'CREDENTIAL_RENEWED',
        operationId,
        clearedBy: STAFF,
        at: new Date('2026-11-09T09:30:00.000Z'),
      }),
    );
  const run = (sql: string, params: readonly QueryParam[] = []) =>
    db().transaction((tx) => tx.query(sql, params));

  /** A raw INSERT with every column bound, so a constraint can be provoked one at a time. */
  const rawInsert = (values: Record<string, QueryParam>) => {
    const row: Record<string, QueryParam> = {
      subject_type: 'technician',
      subject_id: newId(),
      reason_code: 'CREDENTIAL_EXPIRED',
      operation_id: newId(),
      created_by_actor_type: 'system',
      created_by_actor_id: CONSUMER.id,
      ...values,
    };
    const columns = Object.keys(row);
    return run(
      `INSERT INTO risk.eligibility_blocks (${columns.join(', ')}) VALUES (${columns.map((_c, i) => `$${String(i + 1)}`).join(', ')})`,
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

  describe('create', () => {
    test('stores an ACTIVE, version 1 block with no clear and reads it back', async () => {
      const input = block();
      const { block: stored, replayed } = await create(input);
      expect(replayed).toBe(false);
      expect(stored).toMatchObject({
        subject: input.subject,
        reasonCode: 'CREDENTIAL_EXPIRED',
        sourceEvent: input.sourceEvent,
        causeId: input.causeId,
        operationId: input.operationId,
        status: 'ACTIVE',
        createdBy: CONSUMER,
        clear: null,
        version: 1,
      });
      expect(await db().transaction((tx) => blocks.load(tx, stored.id))).toEqual(stored);
      expect(await db().transaction((tx) => blocks.load(tx, newId()))).toBeUndefined();
    });

    test('the same operation id for the same block answers the stored one and writes no row', async () => {
      const input = block();
      const first = await create(input);
      const again = await create(input);
      expect(again.replayed).toBe(true);
      expect(again.block).toEqual(first.block);
      const count = await run(
        'SELECT count(*)::int AS n FROM risk.eligibility_blocks WHERE subject_id = $1',
        [input.subject.id],
      );
      expect(count.rows[0]).toEqual({ n: 1 });
    });

    test('a new operation id for a live block of the same subject, reason code and cause answers it', async () => {
      const input = block();
      const first = await create(input);
      const again = await create({ ...input, operationId: newId(), sourceEvent: null });
      expect(again.replayed).toBe(true);
      expect(again.block.id).toBe(first.block.id);
    });

    test('once cleared, the same cause may block again (the key covers ACTIVE blocks only)', async () => {
      const input = block();
      const first = await create(input);
      await clear(first.block.id);
      const later = await create({ ...input, operationId: newId() });
      expect(later.replayed).toBe(false);
      expect(later.block.id).not.toBe(first.block.id);
    });

    test('a new cause, or another reason code, for the same subject is a new block', async () => {
      const input = block();
      const first = await create(input);
      const newCause = await create({ ...input, operationId: newId(), causeId: newId() });
      const manual = await create({
        ...input,
        operationId: newId(),
        reasonCode: 'MANUAL_STAFF_BLOCK',
        sourceEvent: null,
        causeId: null,
        createdBy: STAFF,
      });
      expect(new Set([first.block.id, newCause.block.id, manual.block.id]).size).toBe(3);
    });

    test('FIX-RISK-014 review item 2: a second ACTIVE manual block of a subject is ELIGIBILITY_BLOCK_ALREADY_ACTIVE (0086), not merged', async () => {
      const subject = { type: 'contractor' as const, id: newId() };
      const make = () =>
        create(
          block({
            subject,
            reasonCode: 'MANUAL_STAFF_BLOCK',
            sourceEvent: null,
            causeId: null,
            createdBy: STAFF,
          }),
        );
      await make();
      expect((await appRejection(make())).code).toBe('ELIGIBILITY_BLOCK_ALREADY_ACTIVE');
    });

    test('an operation id reused for a different block is RISK_WRITE_REJECTED naming the key', async () => {
      const input = block();
      await create(input);
      const error = await appRejection(
        create({ ...input, subject: { type: 'technician', id: newId() }, causeId: newId() }),
      );
      expect(error.code).toBe(RISK_WRITE_REJECTED.code);
      expect(constraintOf(error)).toBe(OPERATION_ID_CONSTRAINT);
    });

    test('an actor outside the registry, or an unknown reason code, is a TypeError before any statement', async () => {
      const subject = { type: 'technician' as const, id: newId() };
      for (const change of [
        { createdBy: { type: 'system' as const, id: newId() } },
        { reasonCode: 'CREDENTIAL_REVOKED' as never },
      ]) {
        expect(await rejection(create(block({ subject, ...change })))).toBeInstanceOf(TypeError);
      }
      expect(
        (await run('SELECT 1 FROM risk.eligibility_blocks WHERE subject_id = $1', [subject.id]))
          .rows,
      ).toEqual([]);
    });
  });

  describe('clear', () => {
    test('moves an ACTIVE block to CLEARED once, with its clear columns and version 2', async () => {
      const { block: made } = await create(block());
      const operationId = newId();
      const { block: cleared, replayed } = await clear(made.id, 'CREDENTIAL_RENEWED', operationId);
      expect(replayed).toBe(false);
      expect(cleared).toMatchObject({
        id: made.id,
        status: 'CLEARED',
        version: 2,
        clear: {
          reasonCode: 'CREDENTIAL_RENEWED',
          operationId,
          by: STAFF,
          at: new Date('2026-11-09T09:30:00.000Z'),
        },
      });
      expect(cleared.updatedAt.getTime()).toBeGreaterThanOrEqual(made.updatedAt.getTime());
    });

    test('the same clear operation again is a replay that changes nothing', async () => {
      const { block: made } = await create(block());
      const operationId = newId();
      const first = await clear(made.id, 'ISSUED_IN_ERROR', operationId);
      const again = await clear(made.id, 'ISSUED_IN_ERROR', operationId);
      expect(again.replayed).toBe(true);
      expect(again.block).toEqual(first.block);
      expect(again.block.version).toBe(2);
    });

    test('another clear of a CLEARED block, or the same operation with another reason, is refused', async () => {
      const { block: made } = await create(block());
      const operationId = newId();
      await clear(made.id, 'CREDENTIAL_RENEWED', operationId);
      // one after the other: a clear started early can be refused before anybody waits for it
      for (const attempt of [
        () => clear(made.id, 'CREDENTIAL_RENEWED', newId()),
        () => clear(made.id, 'ISSUED_IN_ERROR', operationId),
      ]) {
        const error = await appRejection(attempt());
        expect(error.code).toBe(ELIGIBILITY_BLOCK_TRANSITION_INVALID.code);
        expect(error.details).toEqual({ from: 'CLEARED', operation: 'clear' });
      }
    });

    test('an unknown block is ELIGIBILITY_BLOCK_NOT_FOUND', async () => {
      const error = await appRejection(clear(newId()));
      expect(error.code).toBe(ELIGIBILITY_BLOCK_NOT_FOUND.code);
    });

    test('an unknown clear reason is a TypeError before any statement and the block stays ACTIVE', async () => {
      const { block: made } = await create(block());
      expect(await rejection(clear(made.id, 'BECAUSE'))).toBeInstanceOf(TypeError);
      expect((await db().transaction((tx) => blocks.load(tx, made.id)))?.status).toBe('ACTIVE');
    });

    test('two clears racing on one block clear it once and refuse or replay the other', async () => {
      const { block: made } = await create(block());
      const [a, b] = await Promise.allSettled([clear(made.id), clear(made.id)]);
      const outcomes = [a, b];
      expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
      const failed = outcomes.find((o): o is PromiseRejectedResult => o.status === 'rejected');
      expect(failed?.reason).toMatchObject({ code: ELIGIBILITY_BLOCK_TRANSITION_INVALID.code });
      expect((await db().transaction((tx) => blocks.load(tx, made.id)))?.version).toBe(2);
    });
  });

  describe('reads', () => {
    test('listForSubject returns the blocks of one subject, newest first, bounded', async () => {
      const subject = { type: 'technician' as const, id: newId() };
      const one = await create(block({ subject }));
      const two = await create(block({ subject }));
      await create(block());
      const listed = await db().transaction((tx) => blocks.listForSubject(tx, subject, 10));
      // created_at is the database's clock: two quick inserts can share a tick, and the id
      // tiebreak is a random UUID, so creation order is not observable on a tie
      expect(new Set(listed.map((b) => b.id))).toEqual(new Set([one.block.id, two.block.id]));
      const times = listed.map((b) => b.createdAt.getTime());
      expect([...times].sort((a, b) => b - a)).toEqual(times);
      expect(await db().transaction((tx) => blocks.listForSubject(tx, subject, 1))).toHaveLength(1);
      await expect(
        db().transaction((tx) => blocks.listForSubject(tx, subject, 0)),
      ).rejects.toBeInstanceOf(TypeError);
    });

    test('activeReasonCodes lists the distinct ACTIVE reasons of any named subject and no cleared one', async () => {
      const technician = { type: 'technician' as const, id: newId() };
      const contractor = { type: 'contractor' as const, id: newId() };
      const other = { type: 'technician' as const, id: newId() };
      const reasons = (subjects: readonly (typeof technician | typeof contractor)[]) =>
        db().transaction((tx) => blocks.activeReasonCodes(tx, subjects));
      expect(await reasons([technician, contractor])).toEqual([]);
      const expired = await create(block({ subject: technician }));
      await create(block({ subject: technician, causeId: newId() }));
      await create(
        block({ subject: contractor, reasonCode: 'INSURANCE_EXPIRED', causeId: newId() }),
      );
      await create(block({ subject: other }));
      expect(await reasons([technician, contractor])).toEqual([
        'CREDENTIAL_EXPIRED',
        'INSURANCE_EXPIRED',
      ]);
      expect(await reasons([technician])).toEqual(['CREDENTIAL_EXPIRED']);
      await clear(expired.block.id);
      // the second technician block is still ACTIVE
      expect(await reasons([technician])).toEqual(['CREDENTIAL_EXPIRED']);
      const fresh = { type: 'contractor' as const, id: newId() };
      expect(await reasons([fresh])).toEqual([]);
    });

    test('activeReasonCodes refuses no, too many or malformed subjects before any statement', async () => {
      const call = (subjects: never) =>
        db().transaction((tx) => blocks.activeReasonCodes(tx, subjects));
      await expect(call([] as never)).rejects.toBeInstanceOf(TypeError);
      await expect(
        call(Array.from({ length: 5 }, () => ({ type: 'technician', id: newId() })) as never),
      ).rejects.toBeInstanceOf(TypeError);
      await expect(call([{ type: 'technician', id: 'x' }] as never)).rejects.toBeInstanceOf(
        TypeError,
      );
    });
  });

  describe('closed columns and guards: each refused value names its constraint', () => {
    test.each([
      [
        'a subject type outside the set',
        { subject_type: 'household' },
        'eligibility_blocks_subject_type_check',
      ],
      [
        'a reason code outside the set',
        { reason_code: 'CREDENTIAL_REVOKED' },
        'eligibility_blocks_reason_code_check',
      ],
      [
        'free text as a reason code',
        { reason_code: 'licence lapsed' },
        'eligibility_blocks_reason_code_check',
      ],
      [
        'a status outside the set (the insert guard fires first)',
        { status: 'RELEASED' },
        'eligibility_blocks_born_active',
      ],
      ['a block born CLEARED', { status: 'CLEARED' }, 'eligibility_blocks_born_active'],
      ['a block born EXPIRED', { status: 'EXPIRED' }, 'eligibility_blocks_born_active'],
      [
        'an actor type outside the set',
        { created_by_actor_type: 'anonymous' },
        'eligibility_blocks_created_by_actor_type_check',
      ],
      ['a version below one', { version: 0 }, 'eligibility_blocks_version_check'],
      [
        'a source event id with no type',
        { source_event_id: newId() },
        'eligibility_blocks_source_event_check',
      ],
      [
        'a source event type that is not an event type',
        { source_event_id: newId(), source_event_type: 'Credential' },
        'eligibility_blocks_source_event_type_check',
      ],
      [
        'clear columns on an ACTIVE block',
        { clear_reason_code: 'CREDENTIAL_RENEWED' },
        'eligibility_blocks_clear_columns_check',
      ],
    ])('%s', async (_name, values, constraint) => {
      expect(constraintOf(await rejection(rawInsert(values)))).toBe(constraint);
    });

    test('the table has no expiry or duration column (D-5)', async () => {
      const columns = await run(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'risk' AND table_name = 'eligibility_blocks'",
      );
      const names = columns.rows.map((row) => (row as { column_name: string }).column_name);
      expect(names.filter((name) => /expir|until|duration|ends|valid_to/i.test(name))).toEqual([]);
    });

    test('the content of a block is fixed once recorded', async () => {
      const { block: made } = await create(block());
      for (const [column, value] of [
        ['reason_code', 'MANUAL_STAFF_BLOCK'],
        ['subject_id', newId()],
        ['cause_id', newId()],
        ['created_by_actor_id', newId()],
      ] as const) {
        const error = await rejection(
          run(`UPDATE risk.eligibility_blocks SET ${column} = $1 WHERE id = $2`, [value, made.id]),
        );
        expect(constraintOf(error), column).toBe('eligibility_blocks_immutable');
      }
    });

    test('the only change of an ACTIVE block is to CLEARED, and a CLEARED block never changes', async () => {
      const { block: made } = await create(block());
      expect(
        constraintOf(
          await rejection(
            run("UPDATE risk.eligibility_blocks SET status = 'EXPIRED' WHERE id = $1", [made.id]),
          ),
        ),
      ).toBe('eligibility_blocks_transition');
      await clear(made.id);
      expect(
        constraintOf(
          await rejection(
            run('UPDATE risk.eligibility_blocks SET version = 9 WHERE id = $1', [made.id]),
          ),
        ),
      ).toBe('eligibility_blocks_terminal');
    });

    test('no row is ever deleted or truncated', async () => {
      const { block: made } = await create(block());
      expect(
        await rejection(run('DELETE FROM risk.eligibility_blocks WHERE id = $1', [made.id])),
      ).toBeDefined();
      expect(await rejection(run('TRUNCATE risk.eligibility_blocks'))).toBeDefined();
      expect(await db().transaction((tx) => blocks.load(tx, made.id))).toBeDefined();
    });
  });
});
