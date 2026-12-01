import type { Database, QueryParam, QueryRow } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { NewPaymentFact } from '../../domain/aggregates/fraud-signal.js';
import { RISK_WRITE_REJECTED } from '../../domain/errors/risk-errors.js';
import {
  PAYMENT_FACT_SOURCE_EVENT_CONSTRAINT,
  fraudSignalRepository,
} from './fraud-signal-repository.js';
import {
  appRejection,
  connectTestDatabase,
  constraintOf,
  newId,
  rejection,
} from './risk.test-support.js';

/**
 * FIX-RISK-011 decisions D-1, D-4 and D-5 against a real PostgreSQL: the repository records a fact
 * once per source event and a signal once per kind and source event; the tables refuse a kind outside
 * the closed sets, a fact kind paired with another event type, a signal with no recorded fact or
 * derived from the wrong fact kind, a person as the recorder, and every UPDATE, DELETE and TRUNCATE,
 * each with its own named constraint; they hold no amount, count, threshold or free-text column.
 */

const ACTOR = Object.freeze({
  type: 'system' as const,
  id: systemActorId('trust-risk.fraud-signals', SYSTEM_ACTORS),
});

describe('FIX-RISK-011 the fraud signal tables and repository against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const run = (sql: string, params: readonly QueryParam[] = []) =>
    db().transaction((tx) => tx.query(sql, params));
  const fact = (change: Partial<NewPaymentFact> = {}): NewPaymentFact => ({
    kind: 'AUTHORIZATION_FAILED',
    workOrderId: newId(),
    paymentId: newId(),
    sourceEventId: newId(),
    occurredAt: new Date('2026-12-01T10:00:00.000Z'),
    recordedBy: ACTOR,
    ...change,
  });
  const record = (input: NewPaymentFact) =>
    db().transaction((tx) => fraudSignalRepository.recordFact(tx, input));
  const recordSignal = (input: NewPaymentFact, kind = input.kind as 'AUTHORIZATION_FAILED') =>
    db().transaction((tx) =>
      fraudSignalRepository.recordSignal(tx, {
        kind,
        source: input,
        detectedAt: new Date(),
        createdBy: ACTOR,
      }),
    );
  /** A raw signal INSERT with every column bound, so a constraint can be provoked one at a time. */
  const rawSignal = (source: NewPaymentFact, values: Record<string, QueryParam>) => {
    const row: Record<string, QueryParam> = {
      kind: source.kind,
      work_order_id: source.workOrderId,
      payment_id: source.paymentId,
      source_event_id: source.sourceEventId,
      source_fact_kind: source.kind,
      detected_at: new Date(),
      created_by_actor_type: 'system',
      created_by_actor_id: ACTOR.id,
      ...values,
    };
    const columns = Object.keys(row);
    return run(
      `INSERT INTO risk.fraud_signals (${columns.join(', ')}) VALUES (${columns.map((_c, i) => `$${String(i + 1)}`).join(', ')})`,
      columns.map((c) => row[c] ?? null),
    );
  };
  const rawFact = (values: Record<string, QueryParam>) => {
    const row: Record<string, QueryParam> = {
      kind: 'CAPTURED',
      work_order_id: newId(),
      payment_id: newId(),
      source_event_id: newId(),
      source_event_type: 'fixora.commerce.payment_captured',
      occurred_at: new Date(),
      recorded_by_actor_type: 'system',
      recorded_by_actor_id: ACTOR.id,
      ...values,
    };
    const columns = Object.keys(row);
    return run(
      `INSERT INTO risk.payment_facts (${columns.join(', ')}) VALUES (${columns.map((_c, i) => `$${String(i + 1)}`).join(', ')})`,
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

  describe('the repository', () => {
    test('records a fact once per source event; the same fact again is not recorded', async () => {
      const input = fact();
      expect((await record(input)).recorded).toBe(true);
      const again = await record(input);
      expect(again.recorded).toBe(false);
      expect(again.fact).toMatchObject({ kind: input.kind, sourceEventId: input.sourceEventId });
    });

    test('a source event already recorded for another fact is RISK_WRITE_REJECTED', async () => {
      const input = fact();
      await record(input);
      const error = await appRejection(record({ ...input, paymentId: newId() }));
      expect(error.code).toBe(RISK_WRITE_REJECTED.code);
      expect(constraintOf(error)).toBe(PAYMENT_FACT_SOURCE_EVENT_CONSTRAINT);
    });

    test('records a signal once per kind and source event', async () => {
      const input = fact();
      await record(input);
      const first = await recordSignal(input);
      expect(first.recorded).toBe(true);
      const second = await recordSignal(input);
      expect(second).toEqual({ signal: first.signal, recorded: false });
    });

    test('lists one work order’s signals newest first, bounded', async () => {
      const workOrderId = newId();
      const facts = [fact({ workOrderId }), fact({ workOrderId }), fact({ workOrderId })];
      for (const input of facts) {
        await record(input);
        await recordSignal(input);
      }
      const listed = await db().transaction((tx) =>
        fraudSignalRepository.listByWorkOrder(tx, workOrderId, 2),
      );
      expect(listed).toHaveLength(2);
      const all = await db().transaction((tx) =>
        fraudSignalRepository.listByWorkOrder(tx, workOrderId, 10),
      );
      const times = all.map((signal) => signal.detectedAt.getTime());
      expect([...times].sort((a, b) => b - a)).toEqual(times);
    });

    test('refuses a person as the recorder before any statement', async () => {
      await expect(
        record(fact({ recordedBy: { type: 'user', id: newId() } as never })),
      ).rejects.toBeInstanceOf(TypeError);
    });
  });

  describe('the tables', () => {
    test.each([
      [{ kind: 'AUTHORIZED' }, 'payment_facts_kind_check'],
      [
        { source_event_type: 'fixora.commerce.payment_authorized' },
        'payment_facts_source_event_type_check',
      ],
      [{ recorded_by_actor_type: 'user' }, 'payment_facts_recorded_by_actor_type_check'],
    ])('a fact %o is refused by %s', async (values, constraint) => {
      expect(constraintOf(await rejection(rawFact(values)))).toBe(constraint);
    });

    test('a signal with no recorded fact is refused by the foreign key (derived from recorded facts only)', async () => {
      expect(constraintOf(await rejection(rawSignal(fact(), {})))).toBe(
        'fraud_signals_source_fact_fkey',
      );
    });

    test('a signal naming another work order or payment than its fact is refused by the foreign key', async () => {
      const input = fact();
      await record(input);
      for (const change of [{ work_order_id: newId() }, { payment_id: newId() }]) {
        expect(constraintOf(await rejection(rawSignal(input, change)))).toBe(
          'fraud_signals_source_fact_fkey',
        );
      }
    });

    test.each([
      [{ kind: 'REPEATED_AUTHORIZATION_FAILURES' }, 'fraud_signals_kind_check'],
      [{ kind: 'CAPTURED_AFTER_AUTHORIZATION_FAILURE' }, 'fraud_signals_source_fact_kind_check'],
      [{ created_by_actor_type: 'user' }, 'fraud_signals_created_by_actor_type_check'],
    ])('a signal %o is refused by %s', async (values, constraint) => {
      const input = fact();
      await record(input);
      expect(constraintOf(await rejection(rawSignal(input, values)))).toBe(constraint);
    });

    test('a second signal of one kind for one source event is refused by the unique key', async () => {
      const input = fact();
      await record(input);
      await rawSignal(input, {});
      expect(constraintOf(await rejection(rawSignal(input, {})))).toBe(
        'fraud_signals_kind_source_event_key',
      );
    });

    test.each(['payment_facts', 'fraud_signals'])(
      'risk.%s refuses every UPDATE, DELETE and TRUNCATE',
      async (table) => {
        const input = fact();
        await record(input);
        await recordSignal(input);
        const column = table === 'payment_facts' ? 'occurred_at' : 'detected_at';
        expect(
          constraintOf(
            await rejection(
              run(`UPDATE risk.${table} SET ${column} = now() WHERE source_event_id = $1`, [
                input.sourceEventId,
              ]),
            ),
          ),
        ).toBe(`${table}_append_only`);
        expect(
          constraintOf(
            await rejection(
              run(`DELETE FROM risk.${table} WHERE source_event_id = $1`, [input.sourceEventId]),
            ),
          ),
        ).toBe(`${table}_no_delete`);
        expect(await rejection(run(`TRUNCATE risk.${table} CASCADE`))).toBeDefined();
      },
    );

    test('hold identifiers, closed codes, instants and actors only: no amount, count or text column', async () => {
      const columns = await db().transaction(async (tx) =>
        (
          await tx.query<{ table_name: string; column_name: string } & QueryRow>(
            "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'risk' AND table_name IN ('payment_facts', 'fraud_signals') ORDER BY table_name, ordinal_position",
          )
        ).rows.map((row) => `${row.table_name}.${row.column_name}`),
      );
      expect(columns).toEqual([
        'fraud_signals.id',
        'fraud_signals.kind',
        'fraud_signals.work_order_id',
        'fraud_signals.payment_id',
        'fraud_signals.source_event_id',
        'fraud_signals.source_fact_kind',
        'fraud_signals.detected_at',
        'fraud_signals.created_by_actor_type',
        'fraud_signals.created_by_actor_id',
        'fraud_signals.created_at',
        'payment_facts.id',
        'payment_facts.kind',
        'payment_facts.work_order_id',
        'payment_facts.payment_id',
        'payment_facts.source_event_id',
        'payment_facts.source_event_type',
        'payment_facts.occurred_at',
        'payment_facts.recorded_by_actor_type',
        'payment_facts.recorded_by_actor_id',
        'payment_facts.recorded_at',
      ]);
    });
  });
});
