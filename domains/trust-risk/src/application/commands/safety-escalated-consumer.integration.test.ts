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
import {
  journalingAudit,
  observed,
  repositoryEventContracts,
  repositoryOutbox,
} from './operations.test-support.js';
import { SAFETY_ESCALATED_CONSUMER } from './safety-escalated-consumer.js';

/**
 * FIX-RISK-006 AC-01, AC-02 and the failure flows against a real PostgreSQL (decisions D-3, D-7):
 * a `SAFETY_ESCALATED` envelope that validates against the registered Diagnosis contract is applied
 * through `consumeOnce` exactly as the worker's router applies it, in one transaction that stores
 * the finding, one audit row and one `RISK_FINDING_CREATED` row. Rows are read back from the real
 * tables. Each test uses fresh case, analysis and event ids and asserts only over them.
 */

const contracts = repositoryEventContracts();
const CONSUMER_ID = systemActorId('trust-risk.safety-escalated', SYSTEM_ACTORS);

interface FindingRow extends QueryRow {
  readonly id: string;
  readonly subject_type: string;
  readonly subject_id: string;
  readonly kind: string;
  readonly severity: string;
  readonly policy_version_id: string | null;
  readonly source_event_id: string | null;
  readonly source_event_type: string | null;
  readonly cause_id: string | null;
  readonly operation_id: string;
  readonly status: string;
  readonly created_by_actor_type: string;
  readonly created_by_actor_id: string;
  readonly version: number;
}

/** A valid `SAFETY_ESCALATED` v1 envelope, validated against the registered contract (E1). */
function escalation(
  change: {
    readonly caseId?: string;
    readonly analysisId?: string;
    readonly eventId?: string;
    readonly payload?: Record<string, unknown>;
  } = {},
): EventEnvelope {
  const caseId = change.caseId ?? randomUUID();
  const envelope = {
    event_id: change.eventId ?? randomUUID(),
    event_type: 'fixora.diagnosis_ai.safety_escalated',
    event_version: 1,
    aggregate_type: 'DiagnosticCase',
    aggregate_id: caseId,
    occurred_at: new Date().toISOString(),
    recorded_at: new Date().toISOString(),
    actor_type: 'system',
    actor_id: systemActorId('diagnosis.ai-worker', SYSTEM_ACTORS),
    market_id: null,
    correlation_id: randomUUID(),
    causation_id: null,
    payload: {
      diagnostic_case_id: caseId,
      case_version: 2,
      analysis_id: change.analysisId ?? randomUUID(),
      case_status: 'REVIEW_REQUIRED',
      model_version_id: randomUUID(),
      prompt_version_id: randomUUID(),
      rule_version_id: randomUUID(),
      safety_finding_ids: [randomUUID()],
      safety_check_id: null,
      ...change.payload,
    },
    metadata: { producer: 'diagnosis-ai', schema: 'fixora.diagnosis_ai.safety_escalated.v1' },
  };
  return assertValidEvent(contracts, envelope);
}

describe('FIX-RISK-006 the trust-risk.safety-escalated consumer against a real PostgreSQL', () => {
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
    }).consumers[0];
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

  const findingsOf = (caseId: string) =>
    db().transaction(
      async (tx) =>
        (
          await tx.query<FindingRow>(
            "SELECT id, subject_type, subject_id, kind, severity, policy_version_id, source_event_id, source_event_type, cause_id, operation_id, status, created_by_actor_type, created_by_actor_id, version FROM risk.risk_findings WHERE subject_type = 'diagnostic_case' AND subject_id = $1 ORDER BY created_at, id",
            [caseId],
          )
        ).rows,
    );
  const outboxOf = (findingId: string) => readOutboxEvents(db(), { aggregateId: findingId });
  const auditOf = async (findingId: string) =>
    (await readAuditEvents(db(), { actorId: CONSUMER_ID })).filter(
      (row) => row.resource_id === findingId,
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
    expect(consumer.name).toBe(SAFETY_ESCALATED_CONSUMER);
    expect(consumer.name).toBe('trust-risk.safety-escalated');
    expect(consumer.eventType).toBe('fixora.diagnosis_ai.safety_escalated');
    expect(consumer.versions).toEqual([1]);
  });

  describe('AC-01: an escalation creates exactly one finding, one audit row and one event', () => {
    test('stores an OPEN unclassified finding that references the case, the analysis and the event', async () => {
      const consumer = consumerOver();
      const event = escalation();
      const analysisId = (event.payload as { analysis_id: string }).analysis_id;
      const outcome = await deliver(consumer, event);
      expect(outcome).toEqual({ outcome: 'applied', result: 'applied' });
      const rows = await findingsOf(event.aggregate_id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        subject_type: 'diagnostic_case',
        subject_id: event.aggregate_id,
        kind: 'SAFETY_ESCALATION',
        severity: 'unclassified',
        policy_version_id: null,
        source_event_id: event.event_id,
        source_event_type: 'fixora.diagnosis_ai.safety_escalated',
        cause_id: analysisId,
        operation_id: event.event_id,
        status: 'OPEN',
        created_by_actor_type: 'system',
        created_by_actor_id: CONSUMER_ID,
        version: 1,
      });
      expect(await processed(consumer, event)).toBe(true);
    });

    test('writes one RISK_FINDING_CREATED row under the event correlation, caused by the escalation', async () => {
      const consumer = consumerOver();
      const event = escalation();
      await deliver(consumer, event);
      const [finding] = await findingsOf(event.aggregate_id);
      if (finding === undefined) throw new Error('no finding');
      const rows = await outboxOf(finding.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        event_type: 'fixora.trust_risk.risk_finding_created',
        event_version: 1,
        aggregate_type: 'RiskFinding',
        aggregate_id: finding.id,
        actor_type: 'system',
        actor_id: CONSUMER_ID,
        market_id: null,
        correlation_id: event.correlation_id,
        causation_id: event.event_id,
        published_at: null,
      });
      expect(rows[0]?.payload_json).toEqual({
        risk_finding_id: finding.id,
        subject_type: 'diagnostic_case',
        subject_id: event.aggregate_id,
        kind: 'SAFETY_ESCALATION',
        severity: 'unclassified',
        status: 'OPEN',
        policy_version_id: null,
        source_event_id: event.event_id,
      });
    });

    test('writes one audit row by the consumer actor with the closed summary and no reason', async () => {
      const consumer = consumerOver();
      const event = escalation();
      await deliver(consumer, event);
      const [finding] = await findingsOf(event.aggregate_id);
      if (finding === undefined) throw new Error('no finding');
      const rows = await auditOf(finding.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actor_type: 'system',
        actor_id: CONSUMER_ID,
        action: 'risk.finding.record',
        resource_type: 'risk_finding',
        resource_id: finding.id,
        correlation_id: event.correlation_id,
      });
      expect(rows[0]?.after_summary).toEqual({
        status: 'OPEN',
        kind: 'SAFETY_ESCALATION',
        severity: 'unclassified',
      });
      expect(rows[0]?.reason).toBeNull();
    });

    test('an upper-case id in the payload is stored lower-case', async () => {
      const consumer = consumerOver();
      const caseId = randomUUID();
      const event = escalation({
        caseId,
        payload: { diagnostic_case_id: caseId.toUpperCase() },
      });
      await deliver(consumer, event);
      expect(await findingsOf(caseId)).toHaveLength(1);
    });

    test('a log line, an audit row and an event hold no case content or payload value', async () => {
      view.clear();
      const consumer = consumerOver();
      const event = escalation();
      const payload = event.payload as { analysis_id: string; model_version_id: string };
      await deliver(consumer, event);
      const [finding] = await findingsOf(event.aggregate_id);
      if (finding === undefined) throw new Error('no finding');
      const lines = JSON.stringify(view.sink.records);
      for (const hidden of [event.aggregate_id, payload.analysis_id, payload.model_version_id]) {
        expect(lines).not.toContain(hidden);
      }
      const row = (await outboxOf(finding.id))[0];
      expect(JSON.stringify(row?.payload_json)).not.toContain(payload.model_version_id);
      expect(JSON.stringify(row?.payload_json)).not.toContain(payload.analysis_id);
    });
  });

  describe('AC-02: a duplicate delivery creates nothing new', () => {
    test('the same event twice stores one finding, one event and one audit row', async () => {
      const consumer = consumerOver();
      const event = escalation();
      expect(await deliver(consumer, event)).toEqual({ outcome: 'applied', result: 'applied' });
      expect(await deliver(consumer, event)).toEqual({ outcome: 'duplicate' });
      const rows = await findingsOf(event.aggregate_id);
      expect(rows).toHaveLength(1);
      const [finding] = rows;
      if (finding === undefined) throw new Error('no finding');
      expect(await outboxOf(finding.id)).toHaveLength(1);
      expect(await auditOf(finding.id)).toHaveLength(1);
    });

    test('a second event for the same case and analysis is skipped: the cause is recorded', async () => {
      const consumer = consumerOver();
      const caseId = randomUUID();
      const analysisId = randomUUID();
      const first = escalation({ caseId, analysisId });
      const again = escalation({ caseId, analysisId });
      expect(await deliver(consumer, first)).toEqual({ outcome: 'applied', result: 'applied' });
      expect(await deliver(consumer, again)).toEqual({ outcome: 'applied', result: 'skipped' });
      const rows = await findingsOf(caseId);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.source_event_id).toBe(first.event_id);
      const [finding] = rows;
      if (finding === undefined) throw new Error('no finding');
      expect(await outboxOf(finding.id)).toHaveLength(1);
      expect(await auditOf(finding.id)).toHaveLength(1);
      // the second delivery is itself recorded as processed, so a redelivery is a duplicate
      expect(await processed(consumer, again)).toBe(true);
    });

    test('an escalation by a later analysis of the same case is a new cause and a new finding', async () => {
      const consumer = consumerOver();
      const caseId = randomUUID();
      await deliver(consumer, escalation({ caseId }));
      await deliver(consumer, escalation({ caseId }));
      const rows = await findingsOf(caseId);
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((row) => row.cause_id)).size).toBe(2);
    });

    test('two deliveries racing on one event store one finding', async () => {
      const consumer = consumerOver();
      const event = escalation();
      const outcomes = await Promise.all([deliver(consumer, event), deliver(consumer, event)]);
      expect(outcomes.map((o) => o.outcome).sort()).toEqual(['applied', 'duplicate']);
      expect(await findingsOf(event.aggregate_id)).toHaveLength(1);
    });
  });

  describe('failure flows: nothing is half written', () => {
    test('a failing outbox append rolls back the finding, the audit row and the processed marker', async () => {
      const failing: Outbox = {
        append: () => Promise.reject(new Error('fixture: the outbox insert failed')),
      };
      const consumer = consumerOver(failing);
      const event = escalation();
      await expect(deliver(consumer, event)).rejects.toThrow('fixture: the outbox insert failed');
      expect(await findingsOf(event.aggregate_id)).toEqual([]);
      expect(await processed(consumer, event)).toBe(false);
      // the retry (a redelivery) then applies it
      expect(await deliver(consumerOver(), event)).toEqual({
        outcome: 'applied',
        result: 'applied',
      });
      expect(await findingsOf(event.aggregate_id)).toHaveLength(1);
    });

    test('a failing audit write rolls back the finding and appends no event', async () => {
      const consumer = consumerOver(repositoryOutbox(), () =>
        Promise.reject(new Error('fixture: the audit insert failed')),
      );
      const event = escalation();
      await expect(deliver(consumer, event)).rejects.toThrow('fixture: the audit insert failed');
      expect(await findingsOf(event.aggregate_id)).toEqual([]);
      expect(await processed(consumer, event)).toBe(false);
      const events = await readOutboxEvents(db(), { aggregateId: event.aggregate_id });
      expect(events).toEqual([]);
    });

    test.each([
      ['a missing case id', { diagnostic_case_id: undefined }],
      ['a case id that is not a uuid', { diagnostic_case_id: 'case-1' }],
      ['a missing analysis id', { analysis_id: undefined }],
      ['an analysis id that is not a uuid', { analysis_id: 'analysis-1' }],
    ])('a payload with %s throws before any write (fail closed)', async (_name, change) => {
      const consumer = consumerOver();
      const caseId = randomUUID();
      // build the envelope valid, then damage the payload as a corrupt delivery would
      const valid = escalation({ caseId });
      const event: EventEnvelope = {
        ...valid,
        payload: { ...valid.payload, ...change },
      };
      await expect(deliver(consumer, event)).rejects.toThrow(TypeError);
      expect(await findingsOf(caseId)).toEqual([]);
      expect(await processed(consumer, event)).toBe(false);
    });

    test('the registered contract refuses a malformed escalation before the handler is reached', () => {
      const valid = escalation();
      expect(() =>
        assertValidEvent(contracts, {
          ...valid,
          payload: { ...valid.payload, diagnostic_case_id: 'not-a-uuid' },
        }),
      ).toThrow();
      expect(() =>
        assertValidEvent(contracts, { ...valid, payload: { ...valid.payload, extra: 'x' } }),
      ).toThrow();
    });
  });
});
