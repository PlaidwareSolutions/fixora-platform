import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Database, QueryRow, Transaction } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, assertValidEvent, systemActorId } from '@fixora/platform-events';
import { type EventConsumer, consumeOnce, isEventProcessed } from '@fixora/platform-idempotency';
import { continueCorrelation, runWithContext } from '@fixora/platform-observability';
import type { Outbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { createTrustRiskWorker } from '../../contracts/application.js';
import type { FraudSignalRepository } from '../../domain/aggregates/fraud-signal-repository.js';
import { fraudSignalRepository } from '../../infrastructure/repositories/fraud-signal-repository.js';
import { connectTestDatabase } from '../../infrastructure/repositories/risk.test-support.js';
import {
  PAYMENT_AUTHORIZATION_FAILED_CONSUMER,
  PAYMENT_CAPTURED_CONSUMER,
  PAYMENT_CAPTURE_FAILED_CONSUMER,
  createFraudSignalConsumers,
} from './fraud-signal-consumers.js';
import { journalingAudit, observed, repositoryEventContracts } from './operations.test-support.js';
import { createRiskSignalEvaluation } from './risk-signal-evaluation.js';

/**
 * FIX-RISK-011 against a real PostgreSQL (decisions D-1 to D-8; OD-W6-22 option A): Commerce
 * payment envelopes that validate against the registered contracts are applied through `consumeOnce`
 * exactly as the worker's router applies them. Acceptance: (1) each signal kind is recorded once per
 * source event and a duplicate delivery records nothing new; (2) no signal causes any hold, block,
 * refusal or event. Also: the derived signal whatever the arrival order, the per-work-order lock
 * under concurrent deliveries, fail-closed payloads and the append-only tables. Each test uses fresh
 * work order, payment and event ids and asserts only over them.
 */

const contracts = repositoryEventContracts();
const ACTOR_ID = systemActorId('trust-risk.fraud-signals', SYSTEM_ACTORS);

type Kind = 'failure' | 'declined' | 'capture';

const TYPES: Readonly<Record<Kind, string>> = {
  failure: 'fixora.commerce.payment_authorization_failed',
  declined: 'fixora.commerce.payment_capture_failed',
  capture: 'fixora.commerce.payment_captured',
};

const CONSUMERS: Readonly<Record<Kind, string>> = {
  failure: PAYMENT_AUTHORIZATION_FAILED_CONSUMER,
  declined: PAYMENT_CAPTURE_FAILED_CONSUMER,
  capture: PAYMENT_CAPTURED_CONSUMER,
};

function payloadOf(kind: Kind, workOrderId: string, paymentId: string): Record<string, unknown> {
  switch (kind) {
    case 'failure':
      return { payment_id: paymentId, work_order_id: workOrderId, payment_state: 'AUTH_FAILED' };
    case 'declined':
      return {
        payment_id: paymentId,
        work_order_id: workOrderId,
        reconciliation_item_id: randomUUID(),
        payment_state: 'CAPTURE_PENDING',
      };
    case 'capture':
      return {
        payment_id: paymentId,
        work_order_id: workOrderId,
        payment_capture_id: randomUUID(),
        amount: { amount_minor: 18_517, currency: 'USD' },
        payment_state: 'CAPTURED',
      };
  }
}

/** A valid Commerce payment envelope of `kind`, validated against the registered contract (E1). */
function paymentEvent(
  kind: Kind,
  workOrderId: string,
  paymentId = randomUUID(),
  occurredAt = new Date(),
): EventEnvelope {
  const type = TYPES[kind];
  return assertValidEvent(contracts, {
    event_id: randomUUID(),
    event_type: type,
    event_version: 1,
    aggregate_type: 'Payment',
    aggregate_id: paymentId,
    occurred_at: occurredAt.toISOString(),
    recorded_at: occurredAt.toISOString(),
    actor_type: 'system',
    actor_id: 'b2a30da1-30d7-4ba0-bdf2-5978b6237203',
    market_id: null,
    correlation_id: randomUUID(),
    causation_id: null,
    payload: payloadOf(kind, workOrderId, paymentId),
    metadata: { producer: 'commerce', schema: `${type}.v1` },
  });
}

interface SignalRow extends QueryRow {
  readonly id: string;
  readonly kind: string;
  readonly work_order_id: string;
  readonly payment_id: string;
  readonly source_event_id: string;
  readonly source_fact_kind: string;
  readonly created_by_actor_type: string;
  readonly created_by_actor_id: string;
}

interface FactRow extends QueryRow {
  readonly kind: string;
  readonly payment_id: string;
  readonly source_event_id: string;
  readonly source_event_type: string;
  readonly recorded_by_actor_id: string;
}

/** An outbox that records every append and refuses it: a signal must never append. */
function capturingOutbox(): { outbox: Outbox; appended: unknown[] } {
  const appended: unknown[] = [];
  const outbox: Outbox = {
    append: (_tx, event) => {
      appended.push(event);
      return Promise.reject(new Error('fixture: a fraud signal appended to the outbox'));
    },
  };
  return { appended, outbox };
}

const OTHER_RISK_TABLES = [
  'risk.eligibility_blocks',
  'risk.claims',
  'risk.incidents',
  'risk.complaints',
  'risk.manual_overrides',
  'risk.retention_holds',
  'risk.risk_findings',
  'risk.deletion_decisions',
  'risk.policy_decisions',
];

describe('FIX-RISK-011 the fraud signal consumers against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const view = observed();
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const capture = capturingOutbox();

  const workerConsumers = (): readonly EventConsumer[] =>
    createTrustRiskWorker({
      logger: view.logger,
      telemetry: view.telemetry,
      outbox: capture.outbox,
      audit: journalingAudit,
    }).consumers;

  const consumerFor = (kind: Kind, consumers = workerConsumers()): EventConsumer => {
    const found = consumers.find((c) => c.name === CONSUMERS[kind]);
    if (found === undefined) throw new Error(`no consumer for ${kind}`);
    return found;
  };

  /** Applies one delivery the way the router does: its own transaction, the event's correlation. */
  function deliver(consumer: EventConsumer, event: EventEnvelope) {
    const context = continueCorrelation(
      { correlation_id: event.correlation_id },
      { causation_id: event.event_id },
    );
    return runWithContext(context, () =>
      db().transaction((tx: Transaction) =>
        consumeOnce(tx, { consumer: consumer.name, event }, (handlerTx) =>
          consumer.handle(handlerTx, event),
        ),
      ),
    );
  }

  const send = (event: EventEnvelope, consumers = workerConsumers()) => {
    const kind = (Object.keys(TYPES) as Kind[]).find((k) => TYPES[k] === event.event_type);
    if (kind === undefined) throw new Error('unknown type');
    return deliver(consumerFor(kind, consumers), event);
  };

  const signalsOf = (workOrderId: string) =>
    db().transaction(
      async (tx) =>
        (
          await tx.query<SignalRow>(
            'SELECT id, kind, work_order_id, payment_id, source_event_id, source_fact_kind, created_by_actor_type, created_by_actor_id FROM risk.fraud_signals WHERE work_order_id = $1 ORDER BY kind, source_event_id',
            [workOrderId],
          )
        ).rows,
    );
  const factsOf = (workOrderId: string) =>
    db().transaction(
      async (tx) =>
        (
          await tx.query<FactRow>(
            'SELECT kind, payment_id, source_event_id, source_event_type, recorded_by_actor_id FROM risk.payment_facts WHERE work_order_id = $1 ORDER BY kind, source_event_id',
            [workOrderId],
          )
        ).rows,
    );
  const keysOf = async (workOrderId: string) =>
    (await signalsOf(workOrderId)).map((row) => `${row.kind}:${row.source_event_id}`).sort();
  const auditOf = async (signalId: string) =>
    (await readAuditEvents(db(), { actorId: ACTOR_ID })).filter(
      (row) => row.resource_id === signalId,
    );
  const otherRiskRows = () =>
    db().transaction(async (tx) => {
      const counts: Record<string, string> = {};
      for (const table of OTHER_RISK_TABLES) {
        const row = (
          await tx.query<{ n: string } & QueryRow>(`SELECT count(*)::text AS n FROM ${table}`)
        ).rows[0];
        counts[table] = row?.n ?? '';
      }
      return counts;
    });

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

  test('the worker composes the three payment consumers after the two earlier ones', () => {
    expect(workerConsumers().map((c) => [c.name, c.eventType, c.versions])).toEqual([
      ['trust-risk.safety-escalated', 'fixora.diagnosis_ai.safety_escalated', [1]],
      ['trust-risk.credential-expired', 'fixora.marketplace_supply.credential_expired', [1]],
      ['trust-risk.payment-authorization-failed', TYPES.failure, [1]],
      ['trust-risk.payment-capture-failed', TYPES.declined, [1]],
      ['trust-risk.payment-captured', TYPES.capture, [1]],
    ]);
  });

  describe('AC-1: each signal kind is recorded once per source event', () => {
    test('an authorization failure records one fact, one AUTHORIZATION_FAILED and one audit row', async () => {
      const workOrderId = randomUUID();
      const event = paymentEvent('failure', workOrderId);
      expect(await send(event)).toEqual({ outcome: 'applied', result: 'applied' });
      const facts = await factsOf(workOrderId);
      expect(facts).toEqual([
        {
          kind: 'AUTHORIZATION_FAILED',
          payment_id: event.aggregate_id,
          source_event_id: event.event_id,
          source_event_type: TYPES.failure,
          recorded_by_actor_id: ACTOR_ID,
        },
      ]);
      const signals = await signalsOf(workOrderId);
      expect(signals).toHaveLength(1);
      expect(signals[0]).toMatchObject({
        kind: 'AUTHORIZATION_FAILED',
        payment_id: event.aggregate_id,
        source_event_id: event.event_id,
        source_fact_kind: 'AUTHORIZATION_FAILED',
        created_by_actor_type: 'system',
        created_by_actor_id: ACTOR_ID,
      });
      const audit = await auditOf(signals[0]?.id ?? '');
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        action: 'risk.fraud-signal.record',
        resource_type: 'fraud_signal',
        correlation_id: event.correlation_id,
      });
      expect(audit[0]?.after_summary).toEqual({ kind: 'AUTHORIZATION_FAILED' });
    });

    test('a declined capture records one CAPTURE_DECLINED', async () => {
      const workOrderId = randomUUID();
      const event = paymentEvent('declined', workOrderId);
      await send(event);
      expect(await keysOf(workOrderId)).toEqual([`CAPTURE_DECLINED:${event.event_id}`]);
    });

    test('a capture alone records the fact and no signal', async () => {
      const workOrderId = randomUUID();
      await send(paymentEvent('capture', workOrderId));
      expect((await factsOf(workOrderId)).map((row) => row.kind)).toEqual(['CAPTURED']);
      expect(await signalsOf(workOrderId)).toEqual([]);
    });

    test('nothing of the amount, the capture or the reconciliation item is stored, logged or audited', async () => {
      view.clear();
      const workOrderId = randomUUID();
      const failure = paymentEvent('failure', workOrderId);
      const captured = paymentEvent('capture', workOrderId);
      const declined = paymentEvent('declined', workOrderId);
      for (const event of [failure, captured, declined]) await send(event);
      const signals = await signalsOf(workOrderId);
      const audits = await Promise.all(signals.map((row) => auditOf(row.id)));
      const everything = JSON.stringify([
        view.sink.records,
        signals,
        await factsOf(workOrderId),
        audits,
      ]);
      // a random identifier can hold the same five digits by chance, so identifiers are taken out first
      expect(
        everything.replace(
          /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32,}/gi,
          '<id>',
        ),
      ).not.toContain('18517');
      expect(everything).not.toContain('USD');
      expect(everything).not.toContain(String(captured.payload.payment_capture_id));
      expect(everything).not.toContain(String(declined.payload.reconciliation_item_id));
    });
  });

  describe('AC-1: a duplicate delivery records nothing new', () => {
    test.each(['failure', 'declined', 'capture'] as const)(
      'the same %s event twice: the runner reports a duplicate and the rows are unchanged',
      async (kind) => {
        const workOrderId = randomUUID();
        if (kind === 'capture') await send(paymentEvent('failure', workOrderId));
        const event = paymentEvent(kind, workOrderId);
        expect(await send(event)).toEqual({ outcome: 'applied', result: 'applied' });
        const before = await keysOf(workOrderId);
        expect(await send(event)).toEqual({ outcome: 'duplicate' });
        expect(await keysOf(workOrderId)).toEqual(before);
        expect(await factsOf(workOrderId)).toHaveLength(kind === 'capture' ? 2 : 1);
        for (const row of await signalsOf(workOrderId))
          expect(await auditOf(row.id)).toHaveLength(1);
      },
    );

    test('the same event handled again past the runner marker is skipped: the fact is recorded', async () => {
      const workOrderId = randomUUID();
      const failure = paymentEvent('failure', workOrderId);
      const consumer = consumerFor('failure');
      expect(await send(failure)).toEqual({ outcome: 'applied', result: 'applied' });
      // a handler run without the runner's marker, as a second consumer run of the same event would be
      const again = await db().transaction((tx) => consumer.handle(tx, failure));
      expect(again).toBe('skipped');
      expect(await keysOf(workOrderId)).toEqual([`AUTHORIZATION_FAILED:${failure.event_id}`]);
      const [row] = await signalsOf(workOrderId);
      expect(await auditOf(row?.id ?? '')).toHaveLength(1);
    });

    test('an event id reused for another work order is refused and writes nothing', async () => {
      const first = paymentEvent('failure', randomUUID());
      await send(first);
      const otherOrder = randomUUID();
      const reused: EventEnvelope = {
        ...paymentEvent('failure', otherOrder),
        event_id: first.event_id,
      };
      const consumer = consumerFor('failure');
      await expect(db().transaction((tx) => consumer.handle(tx, reused))).rejects.toMatchObject({
        code: 'RISK_WRITE_REJECTED',
      });
      expect(await factsOf(otherOrder)).toEqual([]);
    });

    test('two deliveries racing on one event store one fact and one signal', async () => {
      const workOrderId = randomUUID();
      const event = paymentEvent('failure', workOrderId);
      const outcomes = await Promise.all([send(event), send(event)]);
      expect(outcomes.map((o) => o.outcome).sort()).toEqual(['applied', 'duplicate']);
      expect(await factsOf(workOrderId)).toHaveLength(1);
      expect(await keysOf(workOrderId)).toEqual([`AUTHORIZATION_FAILED:${event.event_id}`]);
    });
  });

  describe('CAPTURED_AFTER_AUTHORIZATION_FAILURE is derived whatever the arrival order (D-3)', () => {
    test('a failure then a capture: one derived signal on the captured payment', async () => {
      const workOrderId = randomUUID();
      const failure = paymentEvent('failure', workOrderId);
      const captured = paymentEvent('capture', workOrderId);
      await send(failure);
      await send(captured);
      expect(await keysOf(workOrderId)).toEqual(
        [
          `AUTHORIZATION_FAILED:${failure.event_id}`,
          `CAPTURED_AFTER_AUTHORIZATION_FAILURE:${captured.event_id}`,
        ].sort(),
      );
      const derived = (await signalsOf(workOrderId)).find(
        (row) => row.kind === 'CAPTURED_AFTER_AUTHORIZATION_FAILURE',
      );
      expect(derived).toMatchObject({
        payment_id: captured.aggregate_id,
        source_fact_kind: 'CAPTURED',
      });
    });

    test('a capture then a failure: the same signals as the other order', async () => {
      const workOrderId = randomUUID();
      const failure = paymentEvent('failure', workOrderId);
      const captured = paymentEvent('capture', workOrderId);
      await send(captured);
      expect(await signalsOf(workOrderId)).toEqual([]);
      await send(failure);
      expect(await keysOf(workOrderId)).toEqual(
        [
          `AUTHORIZATION_FAILED:${failure.event_id}`,
          `CAPTURED_AFTER_AUTHORIZATION_FAILURE:${captured.event_id}`,
        ].sort(),
      );
    });

    test('two failures around one capture derive one signal for the capture, not two', async () => {
      // explicit instants: the signal follows `occurred_at`, not construction or arrival order
      // (review MINOR-2), so "around" must be stated, never left to the clock's millisecond
      const workOrderId = randomUUID();
      const at = (offsetMs: number) => new Date(Date.parse('2026-12-01T10:00:00.000Z') + offsetMs);
      const captured = paymentEvent('capture', workOrderId, randomUUID(), at(0));
      await send(paymentEvent('failure', workOrderId, randomUUID(), at(-2_000)));
      await send(captured);
      await send(paymentEvent('failure', workOrderId, randomUUID(), at(2_000)));
      const derived = (await keysOf(workOrderId)).filter((key) =>
        key.startsWith('CAPTURED_AFTER_AUTHORIZATION_FAILURE'),
      );
      expect(derived).toEqual([`CAPTURED_AFTER_AUTHORIZATION_FAILURE:${captured.event_id}`]);
      expect(await signalsOf(workOrderId)).toHaveLength(3);
    });

    test('a failure on another work order derives nothing for this capture', async () => {
      const workOrderId = randomUUID();
      await send(paymentEvent('failure', randomUUID()));
      await send(paymentEvent('capture', workOrderId));
      expect(await signalsOf(workOrderId)).toEqual([]);
    });

    test('a declined capture never derives a signal on a capture', async () => {
      const workOrderId = randomUUID();
      await send(paymentEvent('declined', workOrderId));
      await send(paymentEvent('capture', workOrderId));
      expect((await signalsOf(workOrderId)).map((row) => row.kind)).toEqual(['CAPTURE_DECLINED']);
    });
  });

  describe('the per-work-order lock (D-4)', () => {
    /**
     * Consumers over a repository that, after recording a fact, waits up to `windowMs` for the other
     * delivery to record its fact before reading the work order's facts. Without the lock both
     * deliveries record, both read before either commits, and both miss each other; with the lock
     * the second waits at the lock, the first times out of the window and commits, and the second
     * then reads the first's fact.
     */
    function interleavingConsumers(windowMs = 400): readonly EventConsumer[] {
      let recordedCount = 0;
      const waiters: (() => void)[] = [];
      const signals: FraudSignalRepository = {
        ...fraudSignalRepository,
        recordFact: async (tx, input) => {
          const result = await fraudSignalRepository.recordFact(tx, input);
          recordedCount += 1;
          for (const wake of waiters.splice(0)) wake();
          return result;
        },
        factsOfWorkOrder: async (tx, workOrderId) => {
          if (recordedCount < 2) {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, windowMs);
              waiters.push(() => {
                clearTimeout(timer);
                resolve();
              });
            });
          }
          return fraudSignalRepository.factsOfWorkOrder(tx, workOrderId);
        },
      };
      return createFraudSignalConsumers(
        createRiskSignalEvaluation({
          logger: view.logger,
          telemetry: view.telemetry,
          audit: journalingAudit,
          signals,
        }),
      );
    }

    test('a failure and a capture delivered concurrently still derive the signal, exactly once', async () => {
      const workOrderId = randomUUID();
      const failure = paymentEvent('failure', workOrderId);
      const captured = paymentEvent('capture', workOrderId);
      const consumers = interleavingConsumers();
      const outcomes = await Promise.all([send(failure, consumers), send(captured, consumers)]);
      expect(outcomes.map((o) => o.outcome)).toEqual(['applied', 'applied']);
      expect(await keysOf(workOrderId)).toEqual(
        [
          `AUTHORIZATION_FAILED:${failure.event_id}`,
          `CAPTURED_AFTER_AUTHORIZATION_FAILURE:${captured.event_id}`,
        ].sort(),
      );
    });

    test('many deliveries for one work order at once leave each signal once', async () => {
      const workOrderId = randomUUID();
      const events = [
        paymentEvent('failure', workOrderId),
        paymentEvent('capture', workOrderId),
        paymentEvent('failure', workOrderId),
        paymentEvent('capture', workOrderId),
        paymentEvent('declined', workOrderId),
      ];
      await Promise.all(events.map((event) => send(event)));
      const keys = await keysOf(workOrderId);
      expect(keys).toHaveLength(5);
      expect(new Set(keys).size).toBe(5);
      expect(keys.filter((key) => key.startsWith('CAPTURED_AFTER'))).toHaveLength(2);
    });
  });

  describe('AC-2: no signal causes any hold, block, refusal or event (invariant 6)', () => {
    test('a burst of every kind appends no event and writes no row of any other risk table', async () => {
      const before = await otherRiskRows();
      const appendsBefore = capture.appended.length;
      const workOrderId = randomUUID();
      const events = [
        paymentEvent('failure', workOrderId),
        paymentEvent('failure', workOrderId),
        paymentEvent('declined', workOrderId),
        paymentEvent('capture', workOrderId),
      ];
      for (const event of events) {
        // every delivery is applied: nothing refuses a payment fact or what follows it
        expect(await send(event)).toEqual({ outcome: 'applied', result: 'applied' });
      }
      expect(await signalsOf(workOrderId)).toHaveLength(4);
      expect(capture.appended.length).toBe(appendsBefore);
      for (const row of await signalsOf(workOrderId)) {
        expect(await readOutboxEvents(db(), { aggregateId: row.id })).toEqual([]);
      }
      for (const id of [workOrderId, ...events.map((event) => event.aggregate_id)]) {
        expect(await readOutboxEvents(db(), { aggregateId: id })).toEqual([]);
      }
      expect(await otherRiskRows()).toEqual(before);
    });
  });

  describe('fail closed: nothing is half written', () => {
    test('a payload without a work order throws before any write, and the event stays unprocessed', async () => {
      const valid = paymentEvent('failure', randomUUID());
      const consumer = consumerFor('failure');
      const broken: EventEnvelope = {
        ...valid,
        payload: { payment_id: valid.aggregate_id, payment_state: 'AUTH_FAILED' },
      };
      await expect(deliver(consumer, broken)).rejects.toThrow(TypeError);
      expect(
        await db().transaction((tx) =>
          isEventProcessed(tx, { consumer: consumer.name, event: broken }),
        ),
      ).toBe(false);
      expect(await factsOf(String(valid.payload.work_order_id))).toEqual([]);
    });

    test('a failing audit write rolls back the fact and the signal', async () => {
      const failing = createTrustRiskWorker({
        logger: view.logger,
        telemetry: view.telemetry,
        outbox: capture.outbox,
        audit: () => Promise.reject(new Error('fixture: the audit insert failed')),
      }).consumers;
      const workOrderId = randomUUID();
      const event = paymentEvent('failure', workOrderId);
      await expect(send(event, failing)).rejects.toThrow('fixture: the audit insert failed');
      expect(await factsOf(workOrderId)).toEqual([]);
      expect(await signalsOf(workOrderId)).toEqual([]);
      // the redelivery then applies it
      expect(await send(event)).toEqual({ outcome: 'applied', result: 'applied' });
      expect(await signalsOf(workOrderId)).toHaveLength(1);
    });
  });
});
