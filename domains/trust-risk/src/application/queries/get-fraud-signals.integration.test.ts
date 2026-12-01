import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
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
  type TrustRiskApplication,
  createTrustRiskApplication,
} from '../../contracts/application.js';
import type { NewPaymentFact, PaymentFactKind } from '../../domain/aggregates/fraud-signal.js';
import { createDeclaredPolicies } from '../../domain/value-objects/declared-policies.js';
import { fraudSignalRepository } from '../../infrastructure/repositories/fraud-signal-repository.js';
import { connectTestDatabase } from '../../infrastructure/repositories/risk.test-support.js';
import { inUnitOfWork } from '../commands/application.integration.test-support.js';
import {
  journalingAudit,
  observed,
  repositoryOutbox,
} from '../commands/operations.test-support.js';
import { FRAUD_SIGNALS_LIMIT } from './get-fraud-signals.js';

/**
 * FIX-RISK-011 acceptance "Reads are staff-only and audited with a count" at the application entry
 * against a real PostgreSQL (decision D-9; Trust & Risk section 18): `getFraudSignals` answers one
 * work order's signals newest first, at most fifty with a truncated flag, never the recording actor,
 * and writes one audit row `risk.fraud-signal.read` naming the work order with the count, in the
 * read's own transaction. That only a holder of `risk.fraud-signal.read` reaches it is the route's
 * (the apps/api route suite); here the reader is the audited person.
 */

const ACTOR = Object.freeze({
  type: 'system' as const,
  id: systemActorId('trust-risk.fraud-signals', SYSTEM_ACTORS),
});

describe('FIX-RISK-011 GetFraudSignals against a real PostgreSQL', () => {
  let database: Database | undefined;
  let admin: DatabaseTestAdmin | undefined;
  const view = observed();
  const db = (): Database => {
    if (database === undefined) throw new Error('database not initialised');
    return database;
  };
  const app = (): TrustRiskApplication =>
    createTrustRiskApplication({
      database: db(),
      declared: createDeclaredPolicies([]),
      logger: view.logger,
      telemetry: view.telemetry,
      outbox: repositoryOutbox(),
      audit: journalingAudit,
    });

  // detection instants a second apart, so newest-first has no tie to break
  let tick = 0;
  /** Records one fact and its own signal (the two failure kinds), as the evaluation would. */
  async function signal(workOrderId: string, kind: PaymentFactKind = 'AUTHORIZATION_FAILED') {
    const fact: NewPaymentFact = {
      kind,
      workOrderId,
      paymentId: randomUUID(),
      sourceEventId: randomUUID(),
      occurredAt: new Date(),
      recordedBy: ACTOR,
    };
    return db().transaction(async (tx) => {
      await fraudSignalRepository.recordFact(tx, fact);
      return (
        await fraudSignalRepository.recordSignal(tx, {
          kind: kind === 'CAPTURE_DECLINED' ? 'CAPTURE_DECLINED' : 'AUTHORIZATION_FAILED',
          source: fact,
          detectedAt: new Date(Date.UTC(2026, 11, 1) + (tick += 1) * 1000),
          createdBy: ACTOR,
        })
      ).signal;
    });
  }

  const read = (workOrderId: string, reader = { type: 'user' as const, id: randomUUID() }) =>
    inUnitOfWork(() => app().queries.getFraudSignals({ workOrderId, actor: reader }));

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

  test('answers one work order’s signals newest first, without the recording actor', async () => {
    const workOrderId = randomUUID();
    const first = await signal(workOrderId);
    const second = await signal(workOrderId, 'CAPTURE_DECLINED');
    await signal(randomUUID());
    const answer = await read(workOrderId.toUpperCase());
    expect(answer.truncated).toBe(false);
    expect(answer.signals.map((s) => s.fraud_signal_id)).toEqual([second.id, first.id]);
    expect(answer.signals[0]).toEqual({
      fraud_signal_id: second.id,
      kind: 'CAPTURE_DECLINED',
      work_order_id: workOrderId,
      payment_id: second.paymentId,
      source_event_id: second.sourceEventId,
      detected_at: second.detectedAt.toISOString(),
    });
    expect(JSON.stringify(answer)).not.toContain(ACTOR.id);
  });

  test('audits every read with the work order and the count, in the read’s own transaction', async () => {
    const workOrderId = randomUUID();
    await signal(workOrderId);
    await signal(workOrderId);
    await signal(workOrderId);
    const reader = { type: 'user' as const, id: randomUUID() };
    await read(workOrderId, reader);
    await read(randomUUID(), reader);
    const audit = await readAuditEvents(db(), { actorId: reader.id });
    expect(
      audit.map((row) => [row.action, row.resource_type, row.resource_id, row.after_summary]),
    ).toEqual([
      ['risk.fraud-signal.read', 'work_order', workOrderId, { count: 3, truncated: false }],
      ['risk.fraud-signal.read', 'work_order', expect.any(String), { count: 0, truncated: false }],
    ]);
  });

  test('is bounded at fifty with a truncated flag', async () => {
    const workOrderId = randomUUID();
    for (let i = 0; i < FRAUD_SIGNALS_LIMIT + 1; i += 1) await signal(workOrderId);
    const reader = { type: 'user' as const, id: randomUUID() };
    const answer = await read(workOrderId, reader);
    expect(answer.signals).toHaveLength(50);
    expect(answer.truncated).toBe(true);
    const [row] = await readAuditEvents(db(), { actorId: reader.id });
    expect(row?.after_summary).toEqual({ count: 50, truncated: true });
  });

  test('a malformed work order id is refused before any read or audit row', async () => {
    const reader = { type: 'user' as const, id: randomUUID() };
    await expect(read('not-a-uuid', reader)).rejects.toBeInstanceOf(TypeError);
    expect(await readAuditEvents(db(), { actorId: reader.id })).toEqual([]);
  });
});
