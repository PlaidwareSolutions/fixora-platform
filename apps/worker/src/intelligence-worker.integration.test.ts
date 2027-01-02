import { randomUUID } from 'node:crypto';

import { createCustomerIdentityFacade } from '@fixora/domain-customer-identity';
import { createCustomerIdentityApplication } from '@fixora/domain-customer-identity/application';
import type { EventEnvelope } from '@fixora/event-types';
import { SecretValue } from '@fixora/platform-config';
import { type Database, createDatabase } from '@fixora/platform-database';
import {
  BUNDLED_MIGRATION_FUNCTIONS,
  BUNDLED_MIGRATION_TABLES,
  type DatabaseTestAdmin,
  createDatabaseTestAdmin,
} from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import {
  NOOP_TELEMETRY,
  createLogger,
  createMemorySink,
  runWithContext,
} from '@fixora/platform-observability';
import { type Outbox, createOutbox } from '@fixora/platform-outbox';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  AI_TRAINING_EVALUATION_CONSENT,
  composeIntelligenceWorker,
  createEvaluationConsentReader,
  outboxEventSource,
} from './intelligence-composition.js';

/**
 * FIX-INT-004 as the worker composes it (plan D-6, D-8, D-15), against a real PostgreSQL: the
 * consent reader over Customer & Identity's real ledger, the consumers and jobs over the real
 * outbox, and the rebuild's canonical event source over the recorded outbox rows.
 */
const MODEL_EVALUATION_RECORDED = 'fixora.intelligence.model_evaluation_recorded';
const sink = createMemorySink();
const logger = createLogger({
  identity: { service_name: 'fixora-worker', service_version: 'test', environment: 'development' },
  sink,
  level: 'debug',
});
const inContext = <T>(fn: () => Promise<T>): Promise<T> =>
  runWithContext({ correlation_id: randomUUID(), request_id: `request-${randomUUID()}` }, fn);

function envelopeOf(eventType: string, payload: Record<string, unknown>): EventEnvelope {
  const at = new Date().toISOString();
  return {
    event_id: randomUUID(),
    event_type: eventType,
    event_version: 1,
    aggregate_type: 'Test',
    aggregate_id: randomUUID(),
    occurred_at: at,
    recorded_at: at,
    actor_type: 'user',
    actor_id: randomUUID(),
    market_id: null,
    correlation_id: randomUUID(),
    causation_id: null,
    payload,
    metadata: { producer: 'test', schema: `${eventType}.v1` },
  };
}

describe('FIX-INT-004: Intelligence in fixora-worker', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  let outbox: Outbox;
  let identity: ReturnType<typeof createCustomerIdentityApplication>;
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };

  beforeAll(async () => {
    const url = process.env.DATABASE_URL;
    if (url === undefined || url === '') throw new Error('DATABASE_URL must be set');
    database = createDatabase({
      lockWaitMs: 'none',
      config: { DATABASE_URL: new SecretValue(url) },
      logger,
    });
    admin = createDatabaseTestAdmin(database, {
      applyBundledMigrations: true,
      tables: BUNDLED_MIGRATION_TABLES,
      functions: BUNDLED_MIGRATION_FUNCTIONS,
    });
    await admin.assertDedicated();
    await admin.tearDown();
    await admin.setUp();
    const contracts = loadEventContracts({
      repositoryRoot: findRepositoryRoot(process.cwd()) ?? '',
    });
    outbox = createOutbox({ contracts });
    identity = createCustomerIdentityApplication({
      database,
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
    });
  });

  afterAll(async () => {
    try {
      await admin?.tearDown();
    } finally {
      await database?.close();
    }
  });

  const worker = () =>
    composeIntelligenceWorker({
      database: db(),
      decisionDatabase: db(),
      logger,
      telemetry: NOOP_TELEMETRY,
      outbox,
    });
  const deliver = (consumers: readonly EventConsumer[], name: string, event: EventEnvelope) => {
    const consumer = consumers.find((c) => c.name === name);
    if (consumer === undefined) throw new Error(`no consumer ${name}`);
    return inContext(() =>
      db().transaction((tx) =>
        consumeOnce(tx, { consumer: consumer.name, event }, (handlerTx) =>
          consumer.handle(handlerTx, event),
        ),
      ),
    );
  };
  async function registered(): Promise<string> {
    const user = await inContext(() =>
      db().transaction((tx) =>
        identity.commands.registerUser(tx, {
          identity: { provider: 'test-provider', subject: `subject-${randomUUID()}` },
        }),
      ),
    );
    return user.data.user_id;
  }
  const consent = (command: 'grantConsent' | 'withdrawConsent', userId: string, type: string) =>
    inContext(() =>
      db().transaction((tx) =>
        identity.commands[command](tx, {
          actor: { type: 'user', userId },
          consentType: type,
        }),
      ),
    );
  const outboxRowsOf = async (eventType: string) =>
    db().transaction(async (tx) =>
      outboxEventSource.readAfter(tx, { eventTypes: [eventType], after: null, limit: 100 }),
    );

  test('the consent reader answers from the live ledger: granted, withdrawn, never granted, another type', async () => {
    const read = createEvaluationConsentReader(createCustomerIdentityFacade({ database: db() }));
    const userId = await registered();
    expect(await read(userId)).toBe('NOT_GRANTED');
    await consent('grantConsent', userId, 'marketing');
    expect(await read(userId)).toBe('NOT_GRANTED');
    await consent('grantConsent', userId, AI_TRAINING_EVALUATION_CONSENT);
    expect(await read(userId)).toBe('GRANTED');
    await consent('withdrawConsent', userId, AI_TRAINING_EVALUATION_CONSENT);
    expect(await read(userId)).toBe('NOT_GRANTED');
  });

  test('a case is evaluated only for a person whose consent the ledger holds; the announcement lands in the outbox and the source reads it back', async () => {
    const w = worker();
    const consenting = await registered();
    const other = await registered();
    await consent('grantConsent', consenting, AI_TRAINING_EVALUATION_CONSENT);
    const before = (await outboxRowsOf(MODEL_EVALUATION_RECORDED)).length;

    const run = async (userId: string) => {
      const diagnosticCaseId = randomUUID();
      const created = await deliver(
        w.evaluationConsumers,
        'intelligence.evaluation-case-created',
        envelopeOf('fixora.diagnosis_ai.diagnostic_case_created', {
          diagnostic_case_id: diagnosticCaseId,
          created_by_user_id: userId,
        }),
      );
      const predicted = await deliver(
        w.evaluationConsumers,
        'intelligence.evaluation-prediction',
        envelopeOf('fixora.diagnosis_ai.ai_analysis_completed', {
          diagnostic_case_id: diagnosticCaseId,
          analysis_id: randomUUID(),
          outcome: 'RESULT_READY',
          model_version_id: randomUUID(),
          prompt_version_id: null,
          rule_version_id: null,
        }),
      );
      return [created, predicted].map((o) => (o.outcome === 'applied' ? o.result : o.outcome));
    };
    expect(await run(other)).toEqual(['skipped', 'skipped']);
    expect(await outboxRowsOf(MODEL_EVALUATION_RECORDED)).toHaveLength(before);
    expect(await run(consenting)).toEqual(['applied', 'applied']);

    // the canonical event source of the rebuild: recorded rows in source order, by reference
    const rows = await outboxRowsOf(MODEL_EVALUATION_RECORDED);
    expect(rows).toHaveLength(before + 1);
    const row = rows.at(-1);
    expect(row).toMatchObject({ eventType: MODEL_EVALUATION_RECORDED, marketId: null });
    expect(Object.keys(row ?? {}).sort()).toEqual([
      'eventId',
      'eventType',
      'marketId',
      'occurredAt',
    ]);
    const newest = await db().transaction((tx) =>
      outboxEventSource.readNewest(tx, { eventTypes: [MODEL_EVALUATION_RECORDED] }),
    );
    expect(newest).toEqual({ sourceEventId: row?.eventId, occurredAt: row?.occurredAt });
    expect(
      await db().transaction((tx) =>
        outboxEventSource.readAfter(tx, {
          eventTypes: [MODEL_EVALUATION_RECORDED],
          after: newest,
          limit: 100,
        }),
      ),
    ).toEqual([]);
    expect(
      await db().transaction((tx) =>
        outboxEventSource.readNewest(tx, { eventTypes: ['fixora.growth.never_recorded'] }),
      ),
    ).toBeNull();
    // the withdrawal deletes at once: a second case of the person is not evaluated
    await consent('withdrawConsent', consenting, AI_TRAINING_EVALUATION_CONSENT);
    expect(await run(consenting)).toEqual(['skipped', 'skipped']);
  });

  test('the first build over the real outbox completes at its head, and both jobs then run clean', async () => {
    const w = worker();
    const context = () => ({
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: w.rebuildProjectionJob.runBoundMs,
      boundReached: () => false,
    });
    const built = await inContext(() => w.rebuildProjectionJob.run(context()));
    expect(built).toMatchObject({
      outcome: 'succeeded',
      summary: { completed: 1, failed: 0, error_codes: [] },
    });
    expect(await inContext(() => w.computeMetricsJob.run(context()))).toMatchObject({
      outcome: 'succeeded',
      summary: { failed: 0, marked_stale: 0 },
    });
    expect(await inContext(() => w.rebuildProjectionJob.run(context()))).toMatchObject({
      outcome: 'succeeded',
      summary: { completed: 0, events_replayed: 0 },
    });
    // the pass is exposed and runs with nothing due
    expect(await inContext(() => w.runErasureHardDeletePass({ batchSize: 50 }))).toEqual({
      erased: 0,
      retained: 0,
      swept: 0,
      resweepFailed: 0,
    });
  });

  test('no log line carries a consent status of a person', () => {
    expect(JSON.stringify(sink.records)).not.toContain('"GRANTED"');
  });
});
