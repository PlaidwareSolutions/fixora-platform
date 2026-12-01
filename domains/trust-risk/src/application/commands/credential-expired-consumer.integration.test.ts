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
import { connectTestDatabase } from '../../infrastructure/repositories/risk.test-support.js';
import { CREDENTIAL_EXPIRED_CONSUMER } from './credential-expired-consumer.js';
import {
  journalingAudit,
  observed,
  repositoryEventContracts,
  repositoryOutbox,
} from './operations.test-support.js';

/**
 * FIX-RISK-010 acceptance "An expired credential creates a block" and the failure flows against a
 * real PostgreSQL (decisions D-3, D-4, D-8): a `CREDENTIAL_EXPIRED` envelope that validates against
 * the registered Supply contract is applied through `consumeOnce` exactly as the worker's router
 * applies it, in one transaction that stores the block, one audit row and one
 * `ELIGIBILITY_BLOCK_CREATED` row. Rows are read back from the real tables. Each test uses fresh
 * holder, credential and event ids and asserts only over them.
 */

const contracts = repositoryEventContracts();
const CONSUMER_ID = systemActorId('trust-risk.credential-expired', SYSTEM_ACTORS);

interface BlockRow extends QueryRow {
  readonly id: string;
  readonly subject_type: string;
  readonly subject_id: string;
  readonly reason_code: string;
  readonly source_event_id: string | null;
  readonly source_event_type: string | null;
  readonly cause_id: string | null;
  readonly operation_id: string;
  readonly status: string;
  readonly created_by_actor_type: string;
  readonly created_by_actor_id: string;
  readonly version: number;
}

/** A valid `CREDENTIAL_EXPIRED` v1 envelope, validated against the registered contract (E1). */
function expiry(
  change: {
    readonly technicianId?: string | null;
    readonly contractorId?: string;
    readonly credentialId?: string;
    readonly eventId?: string;
    readonly kind?: string;
    readonly payload?: Record<string, unknown>;
  } = {},
): EventEnvelope {
  const credentialId = change.credentialId ?? randomUUID();
  const envelope = {
    event_id: change.eventId ?? randomUUID(),
    event_type: 'fixora.marketplace_supply.credential_expired',
    event_version: 1,
    aggregate_type: 'Credential',
    aggregate_id: credentialId,
    occurred_at: new Date().toISOString(),
    recorded_at: new Date().toISOString(),
    actor_type: 'system',
    actor_id: 'bb920083-3971-4c53-a211-613f47f5d035',
    market_id: null,
    correlation_id: randomUUID(),
    causation_id: null,
    payload: {
      credential_id: credentialId,
      contractor_id: change.contractorId ?? randomUUID(),
      technician_id: change.technicianId === undefined ? randomUUID() : change.technicianId,
      kind: change.kind ?? 'LICENSE',
      credential_code: 'SENTINEL_CREDENTIAL_CODE',
      status: 'EXPIRED',
      credential_version: 3,
      expires_at: '2026-11-01T00:00:00.000Z',
      ...change.payload,
    },
    metadata: {
      producer: 'marketplace-supply',
      schema: 'fixora.marketplace_supply.credential_expired.v1',
    },
  };
  return assertValidEvent(contracts, envelope);
}

describe('FIX-RISK-010 the trust-risk.credential-expired consumer against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const view = observed();
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };

  const consumerOver = (
    outbox: Outbox = repositoryOutbox(),
    audit = journalingAudit,
  ): EventConsumer => {
    const consumer = createTrustRiskWorker({
      logger: view.logger,
      telemetry: view.telemetry,
      outbox,
      audit,
    }).consumers.find((c) => c.name === CREDENTIAL_EXPIRED_CONSUMER);
    if (consumer === undefined) throw new Error('no consumer');
    return consumer;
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

  const blocksOf = (subjectId: string) =>
    db().transaction(
      async (tx) =>
        (
          await tx.query<BlockRow>(
            'SELECT id, subject_type, subject_id, reason_code, source_event_id, source_event_type, cause_id, operation_id, status, created_by_actor_type, created_by_actor_id, version FROM risk.eligibility_blocks WHERE subject_id = $1 ORDER BY created_at, id',
            [subjectId],
          )
        ).rows,
    );
  const outboxOf = (blockId: string) => readOutboxEvents(db(), { aggregateId: blockId });
  const auditOf = async (blockId: string) =>
    (await readAuditEvents(db(), { actorId: CONSUMER_ID })).filter(
      (row) => row.resource_id === blockId,
    );
  const processed = (consumer: EventConsumer, event: EventEnvelope) =>
    db().transaction((tx) => isEventProcessed(tx, { consumer: consumer.name, event }));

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

  test('the consumer is named after its registered system actor and reads version 1 only', () => {
    const consumer = consumerOver();
    expect(consumer.name).toBe('trust-risk.credential-expired');
    expect(consumer.eventType).toBe('fixora.marketplace_supply.credential_expired');
    expect(consumer.versions).toEqual([1]);
    // the worker composes it beside the safety consumer, which keeps its position
    const all = createTrustRiskWorker({
      logger: view.logger,
      telemetry: view.telemetry,
      outbox: repositoryOutbox(),
    }).consumers;
    expect(all.map((c) => c.name)).toEqual([
      'trust-risk.safety-escalated',
      'trust-risk.credential-expired',
      // FIX-RISK-011: the three Commerce payment consumers follow
      'trust-risk.payment-authorization-failed',
      'trust-risk.payment-capture-failed',
      'trust-risk.payment-captured',
    ]);
  });

  describe('an expired credential creates exactly one block, one audit row and one event', () => {
    test('a technician credential blocks the technician with CREDENTIAL_EXPIRED', async () => {
      const consumer = consumerOver();
      const technicianId = randomUUID();
      const event = expiry({ technicianId });
      expect(await deliver(consumer, event)).toEqual({ outcome: 'applied', result: 'applied' });
      const rows = await blocksOf(technicianId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        subject_type: 'technician',
        subject_id: technicianId,
        reason_code: 'CREDENTIAL_EXPIRED',
        source_event_id: event.event_id,
        source_event_type: 'fixora.marketplace_supply.credential_expired',
        cause_id: event.aggregate_id,
        operation_id: event.event_id,
        status: 'ACTIVE',
        created_by_actor_type: 'system',
        created_by_actor_id: CONSUMER_ID,
        version: 1,
      });
      expect(await processed(consumer, event)).toBe(true);
    });

    test('a contractor-held insurance expiry blocks the contractor with INSURANCE_EXPIRED', async () => {
      const contractorId = randomUUID();
      const event = expiry({ technicianId: null, contractorId, kind: 'INSURANCE' });
      await deliver(consumerOver(), event);
      const rows = await blocksOf(contractorId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        subject_type: 'contractor',
        reason_code: 'INSURANCE_EXPIRED',
        cause_id: event.aggregate_id,
      });
    });

    test('a contractor-held credential of another kind blocks the contractor with CREDENTIAL_EXPIRED', async () => {
      const contractorId = randomUUID();
      await deliver(consumerOver(), expiry({ technicianId: null, contractorId, kind: 'OTHER' }));
      expect((await blocksOf(contractorId))[0]).toMatchObject({
        subject_type: 'contractor',
        reason_code: 'CREDENTIAL_EXPIRED',
      });
    });

    test('writes one ELIGIBILITY_BLOCK_CREATED row under the event correlation, caused by the expiry', async () => {
      const technicianId = randomUUID();
      const event = expiry({ technicianId });
      await deliver(consumerOver(), event);
      const [block] = await blocksOf(technicianId);
      if (block === undefined) throw new Error('no block');
      const rows = await outboxOf(block.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        event_type: 'fixora.trust_risk.eligibility_block_created',
        event_version: 1,
        aggregate_type: 'EligibilityBlock',
        aggregate_id: block.id,
        actor_type: 'system',
        actor_id: CONSUMER_ID,
        market_id: null,
        correlation_id: event.correlation_id,
        causation_id: event.event_id,
        published_at: null,
      });
      expect(rows[0]?.payload_json).toEqual({
        eligibility_block_id: block.id,
        subject_type: 'technician',
        subject_id: technicianId,
        reason_code: 'CREDENTIAL_EXPIRED',
        status: 'ACTIVE',
        cause_id: event.aggregate_id,
        source_event_id: event.event_id,
      });
    });

    test('writes one audit row by the consumer actor with the closed summary', async () => {
      const technicianId = randomUUID();
      const event = expiry({ technicianId });
      await deliver(consumerOver(), event);
      const [block] = await blocksOf(technicianId);
      if (block === undefined) throw new Error('no block');
      const rows = await auditOf(block.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actor_type: 'system',
        actor_id: CONSUMER_ID,
        action: 'risk.eligibility-block.create',
        resource_type: 'eligibility_block',
        resource_id: block.id,
        correlation_id: event.correlation_id,
      });
      expect(rows[0]?.after_summary).toEqual({
        status: 'ACTIVE',
        reasonCode: 'CREDENTIAL_EXPIRED',
        subjectType: 'technician',
      });
    });

    test('an upper-case id in the payload is stored lower-case', async () => {
      const technicianId = randomUUID();
      const valid = expiry({ technicianId });
      const event: EventEnvelope = {
        ...valid,
        payload: { ...valid.payload, technician_id: technicianId.toUpperCase() },
      };
      await deliver(consumerOver(), event);
      expect(await blocksOf(technicianId)).toHaveLength(1);
    });

    test('the credential code never reaches a log line, an audit row, a block or an event', async () => {
      view.clear();
      const technicianId = randomUUID();
      const event = expiry({ technicianId });
      await deliver(consumerOver(), event);
      const [block] = await blocksOf(technicianId);
      if (block === undefined) throw new Error('no block');
      const everything = JSON.stringify([
        view.sink.records,
        block,
        await outboxOf(block.id),
        await auditOf(block.id),
      ]);
      expect(everything).not.toContain('SENTINEL_CREDENTIAL_CODE');
      expect(everything).not.toContain('2026-11-01');
    });
  });

  describe('a duplicate delivery creates nothing new', () => {
    test('the same event twice stores one block, one event and one audit row', async () => {
      const consumer = consumerOver();
      const technicianId = randomUUID();
      const event = expiry({ technicianId });
      expect(await deliver(consumer, event)).toEqual({ outcome: 'applied', result: 'applied' });
      expect(await deliver(consumer, event)).toEqual({ outcome: 'duplicate' });
      const rows = await blocksOf(technicianId);
      expect(rows).toHaveLength(1);
      const [block] = rows;
      if (block === undefined) throw new Error('no block');
      expect(await outboxOf(block.id)).toHaveLength(1);
      expect(await auditOf(block.id)).toHaveLength(1);
    });

    test('a second event for the same live credential block is skipped: the cause is recorded', async () => {
      const consumer = consumerOver();
      const technicianId = randomUUID();
      const credentialId = randomUUID();
      const first = expiry({ technicianId, credentialId });
      const again = expiry({ technicianId, credentialId });
      expect(await deliver(consumer, first)).toEqual({ outcome: 'applied', result: 'applied' });
      expect(await deliver(consumer, again)).toEqual({ outcome: 'applied', result: 'skipped' });
      const rows = await blocksOf(technicianId);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.source_event_id).toBe(first.event_id);
      const [block] = rows;
      if (block === undefined) throw new Error('no block');
      expect(await outboxOf(block.id)).toHaveLength(1);
      expect(await auditOf(block.id)).toHaveLength(1);
      // the second delivery is itself recorded as processed, so a redelivery is a duplicate
      expect(await processed(consumer, again)).toBe(true);
    });

    test('another credential of the same technician is a new cause and a new block', async () => {
      const consumer = consumerOver();
      const technicianId = randomUUID();
      await deliver(consumer, expiry({ technicianId }));
      await deliver(consumer, expiry({ technicianId }));
      const rows = await blocksOf(technicianId);
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((row) => row.cause_id)).size).toBe(2);
    });

    test('two deliveries racing on one event store one block', async () => {
      const consumer = consumerOver();
      const technicianId = randomUUID();
      const event = expiry({ technicianId });
      const outcomes = await Promise.all([deliver(consumer, event), deliver(consumer, event)]);
      expect(outcomes.map((o) => o.outcome).sort()).toEqual(['applied', 'duplicate']);
      expect(await blocksOf(technicianId)).toHaveLength(1);
    });

    test('two different events for one live credential racing store one block', async () => {
      const consumer = consumerOver();
      const technicianId = randomUUID();
      const credentialId = randomUUID();
      const results = await Promise.allSettled([
        deliver(consumer, expiry({ technicianId, credentialId })),
        deliver(consumer, expiry({ technicianId, credentialId })),
      ]);
      // the loser either skips or fails on the unique key and is retried by the runner
      expect(results.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
      expect(await blocksOf(technicianId)).toHaveLength(1);
    });
  });

  describe('failure flows: nothing is half written', () => {
    test('a failing outbox append rolls back the block, the audit row and the processed marker', async () => {
      const failing: Outbox = {
        append: () => Promise.reject(new Error('fixture: the outbox insert failed')),
      };
      const consumer = consumerOver(failing);
      const technicianId = randomUUID();
      const event = expiry({ technicianId });
      await expect(deliver(consumer, event)).rejects.toThrow('fixture: the outbox insert failed');
      expect(await blocksOf(technicianId)).toEqual([]);
      expect(await processed(consumer, event)).toBe(false);
      // the retry (a redelivery) then applies it
      expect(await deliver(consumerOver(), event)).toEqual({
        outcome: 'applied',
        result: 'applied',
      });
      expect(await blocksOf(technicianId)).toHaveLength(1);
    });

    test('a failing audit write rolls back the block and appends no event', async () => {
      const consumer = consumerOver(repositoryOutbox(), () =>
        Promise.reject(new Error('fixture: the audit insert failed')),
      );
      const technicianId = randomUUID();
      const event = expiry({ technicianId });
      await expect(deliver(consumer, event)).rejects.toThrow('fixture: the audit insert failed');
      expect(await blocksOf(technicianId)).toEqual([]);
      expect(await processed(consumer, event)).toBe(false);
      expect(await readOutboxEvents(db(), { aggregateId: event.aggregate_id })).toEqual([]);
    });

    test.each([
      ['a missing credential id', { credential_id: undefined }],
      ['a credential id that is not a uuid', { credential_id: 'cred-1' }],
      ['a missing contractor id', { contractor_id: undefined }],
      ['a contractor id that is not a uuid', { contractor_id: 'contractor-1' }],
      ['a technician id that is neither null nor a uuid', { technician_id: 'tech-1' }],
      ['a kind outside the three', { kind: 'PASSPORT' }],
    ])('a payload with %s throws before any write (fail closed)', async (_name, change) => {
      const consumer = consumerOver();
      const technicianId = randomUUID();
      // build the envelope valid, then damage the payload as a corrupt delivery would
      const valid = expiry({ technicianId });
      const event: EventEnvelope = { ...valid, payload: { ...valid.payload, ...change } };
      await expect(deliver(consumer, event)).rejects.toThrow(TypeError);
      expect(await blocksOf(technicianId)).toEqual([]);
      expect(await processed(consumer, event)).toBe(false);
    });

    test('the registered contract refuses a malformed expiry before the handler is reached', () => {
      const valid = expiry();
      expect(() =>
        assertValidEvent(contracts, {
          ...valid,
          payload: { ...valid.payload, technician_id: 'not-a-uuid' },
        }),
      ).toThrow();
      expect(() =>
        assertValidEvent(contracts, { ...valid, payload: { ...valid.payload, extra: 'x' } }),
      ).toThrow();
    });
  });
});
