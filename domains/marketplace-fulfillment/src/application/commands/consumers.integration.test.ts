import { randomUUID } from 'node:crypto';

import type { EventEnvelope } from '@fixora/event-types';
import * as testing from '@fixora/platform-database/testing';
import { type EventConsumer, consumeOnce } from '@fixora/platform-idempotency';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import {
  SYSTEM_ACTORS,
  findRepositoryRoot,
  loadEventContracts,
  systemActorId,
} from '@fixora/platform-events';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { matchCandidateRepository } from '../../infrastructure/repositories/match-candidate-repository.js';
import { serviceRequestRepository } from '../../infrastructure/repositories/service-request-repository.js';
import { useTestDatabase } from '../../infrastructure/repositories/fulfillment.test-support.js';
import { NO_WORK } from './application.test-support.js';
import { createWorld } from './part-b.test-support.js';
import {
  DIAGNOSTIC_RESULT_READY_CONSUMER,
  ELIGIBILITY_BLOCK_CREATED_CONSUMER,
  FULFILLMENT_CONSUMER_NAMES,
  TECHNICIAN_AVAILABILITY_CHANGED_CONSUMER,
  TECHNICIAN_SUSPENDED_CONSUMER,
  WORK_COMPLETED_CONSUMER,
} from './consumers.js';
import { assignmentRepository } from '../../infrastructure/repositories/assignment-repository.js';

/**
 * FIX-FUL-004 AC-02 and AC-03 (decisions D-7, D-8, D-9) on PostgreSQL: each consumer, run the way the
 * runner runs it (`consumeOnce` in one transaction), does its work once; a duplicate delivery, a
 * concurrent one and one whose marker is gone change nothing; a suspension withdraws the open offers
 * of that technician and only theirs; a stale event only removes.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });

function envelope(
  eventType: string,
  payload: Record<string, unknown>,
  aggregate: { type?: string; id?: string } = {},
): EventEnvelope {
  return {
    event_id: randomUUID(),
    event_type: eventType,
    event_version: 1,
    aggregate_type: aggregate.type ?? 'Fixture',
    aggregate_id: aggregate.id ?? randomUUID(),
    occurred_at: '2026-11-14T12:00:00.000Z',
    recorded_at: '2026-11-14T12:00:00.100Z',
    actor_type: 'user',
    actor_id: randomUUID(),
    market_id: null,
    correlation_id: randomUUID(),
    causation_id: null,
    payload,
    metadata: { producer: 'fixture', schema: `${eventType}.v1` },
  };
}

const suspended = (technicianId: string) =>
  envelope('fixora.marketplace_supply.technician_suspended', {
    technician_id: technicianId,
    contractor_id: randomUUID(),
    previous_status: 'ACTIVE',
    status: 'SUSPENDED',
    reason_code: 'POLICY_VIOLATION',
    technician_version: 3,
  });
const availability = (technicianId: string, windowCount: number) =>
  envelope('fixora.marketplace_supply.technician_availability_changed', {
    technician_id: technicianId,
    contractor_id: randomUUID(),
    window_count: windowCount,
    technician_version: 4,
  });
const blockCreated = (subjectType: 'technician' | 'contractor', subjectId: string) =>
  envelope('fixora.trust_risk.eligibility_block_created', {
    eligibility_block_id: randomUUID(),
    subject_type: subjectType,
    subject_id: subjectId,
    reason_code: 'CREDENTIAL_EXPIRED',
    status: 'ACTIVE',
    cause_id: null,
    source_event_id: null,
  });
const diagnosticResult = (caseId: string) =>
  envelope('fixora.diagnosis_ai.diagnostic_result_ready', {
    diagnostic_case_id: caseId,
    case_version: 2,
    status: 'CUSTOMER_DECISION',
    recommendation_id: randomUUID(),
    source_type: 'AI_INFERRED',
    analysis_id: null,
    review_id: null,
    finality: 'NON_FINAL',
  });

describe('FIX-FUL-004: the Fulfillment event consumers', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = createWorld({ db, bare, outbox, readOutbox: readOutboxEvents });
  const { inTx } = world;
  const worker = () => world.buildWorker();
  const byName = (name: string): EventConsumer => {
    const found = worker().consumers.find((consumer) => consumer.name === name);
    if (found === undefined) throw new Error(`no consumer ${name}`);
    return found;
  };
  const deliver = (consumer: EventConsumer, event: EventEnvelope) =>
    db().transaction((tx) =>
      consumeOnce(tx, { consumer: consumer.name, event }, (inner) => consumer.handle(inner, event)),
    );
  /** The handler alone, as a delivery whose marker is long gone would reach it. */
  const redeliverWithoutMarker = (consumer: EventConsumer, event: EventEnvelope) =>
    db().transaction((tx) => consumer.handle(tx, event));

  const countRows = async (sql: string, params: unknown[] = []): Promise<number> =>
    Number(
      (await db().transaction((tx) => tx.query<{ n: string }>(sql, params as never[]))).rows[0]?.n,
    );
  const offerStates = async (requestId: string): Promise<Record<string, string>> => {
    const offers = await world.offersOf(requestId);
    return Object.fromEntries(offers.map((o) => [o.technicianId, o.state]));
  };
  const decisionCount = (requestId: string, code: string) =>
    countRows(
      'SELECT count(*) AS n FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1 AND decision_code = $2',
      [requestId, code],
    );
  const outboxCount = async (requestId: string) => (await world.eventsOfRequest(requestId)).length;

  test('the consumers are declared for version 1, each under a registered consumer actor of the same name', () => {
    const consumers = worker().consumers;
    expect(consumers.map((c) => [c.name, c.eventType, c.versions])).toEqual([
      [TECHNICIAN_SUSPENDED_CONSUMER, 'fixora.marketplace_supply.technician_suspended', [1]],
      [ELIGIBILITY_BLOCK_CREATED_CONSUMER, 'fixora.trust_risk.eligibility_block_created', [1]],
      [
        TECHNICIAN_AVAILABILITY_CHANGED_CONSUMER,
        'fixora.marketplace_supply.technician_availability_changed',
        [1],
      ],
      [DIAGNOSTIC_RESULT_READY_CONSUMER, 'fixora.diagnosis_ai.diagnostic_result_ready', [1]],
      // FIX-SVC-004 D-10 (OD-W5-11 option A)
      [WORK_COMPLETED_CONSUMER, 'fixora.service_execution.work_completed', [1]],
      // G-FUL-DEL-1: the held report (erasure-held-report.integration.test.ts)
      [
        'marketplace-fulfillment.erasure-held-report',
        'fixora.customer_identity.account_erasure_requested',
        [1],
      ],
    ]);
    expect(consumers.map((c) => c.name)).toEqual([...FULFILLMENT_CONSUMER_NAMES]);
    for (const name of FULFILLMENT_CONSUMER_NAMES) {
      const entry = SYSTEM_ACTORS.entries.find((e) => e.key === name);
      expect(entry?.kind, name).toBe('consumer');
    }
    // ELIGIBILITY_BLOCK_CLEARED is deliberately not consumed (A-4, D-4)
    expect(consumers.some((c) => c.eventType.endsWith('eligibility_block_cleared'))).toBe(false);
  });

  test('AC-03: a suspension withdraws the open offers and admission of that technician, and only theirs', async () => {
    const a = world.technician();
    const b = world.technician();
    const seeded = await world.seedOffering([a.technicianId, b.technicianId]);
    const event = suspended(a.technicianId);
    const consumer = byName(TECHNICIAN_SUSPENDED_CONSUMER);
    const before = await outboxCount(seeded.requestId);

    expect((await deliver(consumer, event)).outcome).toBe('applied');
    expect(await offerStates(seeded.requestId)).toEqual({
      [a.technicianId]: 'WITHDRAWN',
      [b.technicianId]: 'OFFERED',
    });
    const admissions = await inTx((tx) =>
      import('../../infrastructure/repositories/match-candidate-repository.js').then((m) =>
        m.matchCandidateRepository.listCandidates(tx, seeded.requestId),
      ),
    );
    expect(admissions.find((c) => c.technicianId === a.technicianId)?.withdrawnAt).not.toBeNull();
    expect(admissions.find((c) => c.technicianId === b.technicianId)?.withdrawnAt).toBeNull();
    // a withdrawal publishes nothing (section 9 names no event for it)
    expect(await outboxCount(seeded.requestId)).toBe(before);
  });

  test('AC-02: a duplicate delivery, a concurrent one and one whose marker is gone change nothing', async () => {
    const a = world.technician();
    const seeded = await world.seedOffering([a.technicianId]);
    const event = suspended(a.technicianId);
    const consumer = byName(TECHNICIAN_SUSPENDED_CONSUMER);
    const results = await Promise.all([deliver(consumer, event), deliver(consumer, event)]);
    expect(results.map((r) => r.outcome).sort()).toEqual(['applied', 'duplicate']);
    const decisions = await decisionCount(seeded.requestId, 'ADMISSION_WITHDRAWN');
    expect(decisions).toBe(1);
    expect((await deliver(consumer, event)).outcome).toBe('duplicate');
    // the marker gone: the durable operation key still absorbs it
    expect(await redeliverWithoutMarker(consumer, event)).toBe('skipped');
    expect(await decisionCount(seeded.requestId, 'ADMISSION_WITHDRAWN')).toBe(1);
    expect(await offerStates(seeded.requestId)).toEqual({ [a.technicianId]: 'WITHDRAWN' });
  });

  test('D-9: an assigned technician is flagged for a person, never reassigned, and listed as a dispatch exception', async () => {
    const a = world.technician();
    const seeded = await world.seedAssigned(a.technicianId);
    const event = suspended(a.technicianId);
    const consumer = byName(TECHNICIAN_SUSPENDED_CONSUMER);
    expect((await deliver(consumer, event)).outcome).toBe('applied');
    expect(await decisionCount(seeded.requestId, 'ASSIGNED_TECHNICIAN_UNAVAILABLE')).toBe(1);
    // the request keeps its state and its active assignment: no automatic reassignment (A-9)
    expect((await world.loadRequest(seeded.requestId)).state).toBe('ASSIGNED');
    expect(await redeliverWithoutMarker(consumer, event)).toBe('skipped');
    expect(await decisionCount(seeded.requestId, 'ASSIGNED_TECHNICIAN_UNAVAILABLE')).toBe(1);
    const { app } = world.build();
    const listed = await app.queries.listOpenDispatchExceptions();
    expect(listed.find((e) => e.service_request_id === seeded.requestId)).toMatchObject({
      state: 'ASSIGNED',
      reason: 'TECHNICIAN_SUSPENDED',
    });
    // review item 1: later decision rows (a schedule flushes policy decisions) never hide the flag
    await inTx((tx) =>
      app.commands.scheduleAppointment(tx, {
        actor: world.user(seeded.userId),
        operationId: randomUUID(),
        requestId: seeded.requestId,
        windowStartsAt: new Date('2026-11-12T10:00:00Z'),
        windowEndsAt: new Date('2026-11-12T12:00:00Z'),
      }),
    ).catch(() => undefined);
    const after = await app.queries.listOpenDispatchExceptions();
    expect(after.some((e) => e.service_request_id === seeded.requestId)).toBe(true);
    // a policy decision certainly lands after the flag, whether or not the schedule was allowed
    await inTx((tx) =>
      tx.query(
        `INSERT INTO fulfillment.fulfillment_decisions (service_request_id, decision_code, reason_codes, evaluated_at)
         VALUES ($1, 'SCHEDULING_CHECKED', ARRAY['ALLOW'], now())`,
        [seeded.requestId],
      ),
    );
    expect(
      (await app.queries.listOpenDispatchExceptions()).some(
        (e) => e.service_request_id === seeded.requestId,
      ),
    ).toBe(true);
    // a reassignment clears it: the old assignment ends, so the flag no longer names the active technician
    await inTx((tx) =>
      tx.query(
        "UPDATE fulfillment.assignments SET ended_at = now(), end_reason = 'STAFF_TAKEOVER' WHERE service_request_id = $1 AND ended_at IS NULL",
        [seeded.requestId],
      ),
    );
    expect(
      (await app.queries.listOpenDispatchExceptions()).some(
        (e) => e.service_request_id === seeded.requestId,
      ),
    ).toBe(false);
  });

  test('only the three removal consumers may withdraw an admission: the diagnostic consumer and a job cannot', async () => {
    const a = world.technician();
    const seeded = await world.seedOffering([a.technicianId]);
    const { app } = world.build();
    const candidate = (
      await inTx((tx) => matchCandidateRepository.listCandidates(tx, seeded.requestId))
    )[0];
    const as = (key: string) => ({ type: 'system' as const, id: systemActorId(key) });
    for (const key of ['fulfillment.diagnostic-result-ready', 'fulfillment.offer-expiry-job']) {
      await expect(
        inTx((tx) =>
          app.commands.withdrawAdmission(tx, {
            actor: as(key),
            operationId: randomUUID(),
            requestId: seeded.requestId,
            candidateId: candidate?.id ?? '',
            reasonCode: 'TEST',
          }),
        ),
      ).rejects.toThrow(TypeError);
    }
  });

  test('a stale availability event only removes: windows left change nothing, none left withdraws, and a later stale event never re-adds', async () => {
    const a = world.technician();
    const seeded = await world.seedOffering([a.technicianId]);
    const consumer = byName(TECHNICIAN_AVAILABILITY_CHANGED_CONSUMER);
    expect(await deliver(consumer, availability(a.technicianId, 2))).toMatchObject({
      outcome: 'applied',
      result: 'skipped',
    });
    expect(await offerStates(seeded.requestId)).toEqual({ [a.technicianId]: 'OFFERED' });
    await deliver(consumer, availability(a.technicianId, 0));
    expect(await offerStates(seeded.requestId)).toEqual({ [a.technicianId]: 'WITHDRAWN' });
    // an older event that still carries windows arrives afterwards: candidacy is not restored
    await deliver(consumer, availability(a.technicianId, 3));
    expect(await offerStates(seeded.requestId)).toEqual({ [a.technicianId]: 'WITHDRAWN' });
    expect(
      await countRows(
        'SELECT count(*) AS n FROM fulfillment.match_candidates WHERE service_request_id = $1 AND technician_id = $2',
        [seeded.requestId, a.technicianId],
      ),
    ).toBe(1);
  });

  test('a technician block withdraws candidacy; a contractor block names no technician and changes nothing here', async () => {
    const a = world.technician();
    const b = world.technician();
    const seeded = await world.seedOffering([a.technicianId, b.technicianId]);
    const consumer = byName(ELIGIBILITY_BLOCK_CREATED_CONSUMER);
    expect(await deliver(consumer, blockCreated('contractor', randomUUID()))).toMatchObject({
      result: 'skipped',
    });
    expect(await offerStates(seeded.requestId)).toEqual({
      [a.technicianId]: 'OFFERED',
      [b.technicianId]: 'OFFERED',
    });
    await deliver(consumer, blockCreated('technician', b.technicianId));
    expect(await offerStates(seeded.requestId)).toEqual({
      [a.technicianId]: 'OFFERED',
      [b.technicianId]: 'WITHDRAWN',
    });
  });

  test('a diagnostic result records one decision on each open request of the case and changes nothing else', async () => {
    const a = world.technician();
    const open = await world.seedOffering([a.technicianId]);
    const caseId = await inTx(async (tx) => {
      const found = await serviceRequestRepository.loadServiceRequest(tx, open.requestId);
      return found?.diagnosticCaseId ?? '';
    });
    const event = diagnosticResult(caseId);
    const consumer = byName(DIAGNOSTIC_RESULT_READY_CONSUMER);
    expect((await deliver(consumer, event)).outcome).toBe('applied');
    expect(await decisionCount(open.requestId, 'DIAGNOSIS_RESULT_UPDATED')).toBe(1);
    expect((await world.loadRequest(open.requestId)).state).toBe('OFFERING');
    expect(await offerStates(open.requestId)).toEqual({ [a.technicianId]: 'OFFERED' });
    expect(await redeliverWithoutMarker(consumer, event)).toBe('skipped');
    expect(await decisionCount(open.requestId, 'DIAGNOSIS_RESULT_UPDATED')).toBe(1);
    // an unknown case changes nothing
    expect(await redeliverWithoutMarker(consumer, diagnosticResult(randomUUID()))).toBe('skipped');
  });

  test('AC-02 (withdrawals): a redelivery without the marker acts once per admission; a reinstated admission is removed again, never twice', async () => {
    const a = world.technician();
    const seeded = await world.seedOffering([a.technicianId]);
    const event = suspended(a.technicianId);
    const consumer = byName(TECHNICIAN_SUSPENDED_CONSUMER);
    await deliver(consumer, event);
    expect(await decisionCount(seeded.requestId, 'ADMISSION_WITHDRAWN')).toBe(1);
    // the clock must be past the new admission's creation (the database stamps it)
    world.setNow(new Date(Date.now() + 60_000));
    // the technician is admitted AGAIN (a fresh Supply query would do this), then the old event is redelivered
    await inTx(async (tx) => {
      const request = await serviceRequestRepository.loadServiceRequest(tx, seeded.requestId);
      if (request === undefined) throw new Error('request');
      await matchCandidateRepository.addCandidates(tx, seeded.requestId, request.version, [
        {
          technicianId: a.technicianId,
          eligibilityResult: 'ELIGIBLE',
          eligibilityEvaluatedAt: new Date(),
          rank: 2,
        },
      ]);
    });
    // the old admission's key is claimed: it is not withdrawn twice; the NEW admission is removed (removal direction)
    expect(await redeliverWithoutMarker(consumer, event)).toBe('applied');
    expect(await decisionCount(seeded.requestId, 'ADMISSION_WITHDRAWN')).toBe(2);
    // and now every admission of the event is claimed: a further redelivery changes nothing
    expect(await redeliverWithoutMarker(consumer, event)).toBe('skipped');
    expect(await decisionCount(seeded.requestId, 'ADMISSION_WITHDRAWN')).toBe(2);
    world.resetClock();
  });

  test('a withdrawal publishes no event: section 9 names none, and the consumers append nothing to the outbox', async () => {
    const a = world.technician();
    const seeded = await world.seedOffering([a.technicianId]);
    const before = await outboxCount(seeded.requestId);
    await deliver(byName(TECHNICIAN_SUSPENDED_CONSUMER), suspended(a.technicianId));
    expect(await outboxCount(seeded.requestId)).toBe(before);
  });

  describe('FIX-SVC-004 D-10: WORK_COMPLETED ends the assignment (OD-W5-11 option A; outline G-9)', () => {
    const completed = (fields: {
      readonly assignmentId: string;
      readonly requestId: string;
      readonly technicianId: string;
    }) =>
      envelope(
        'fixora.service_execution.work_completed',
        {
          work_order_id: randomUUID(),
          service_request_id: fields.requestId,
          assignment_id: fields.assignmentId,
          technician_id: fields.technicianId,
          technician_completion_id: randomUUID(),
          policy_decision_id: randomUUID(),
          evidence_ids: [randomUUID()],
          completed_at: '2026-11-24T12:00:00.000Z',
        },
        { type: 'WorkOrder' },
      );
    const activeOf = (requestId: string) =>
      inTx((tx) => assignmentRepository.loadActiveAssignment(tx, requestId));
    const assignmentOf = (id: string) => inTx((tx) => assignmentRepository.loadAssignment(tx, id));

    test('the live assignment ends with the reason WORK_COMPLETED; the request stays where it was; nothing is published', async () => {
      const a = world.technician();
      const seeded = await world.seedAssigned(a.technicianId);
      const active = await activeOf(seeded.requestId);
      if (active === undefined) throw new Error('seed');
      const before = await world.loadRequest(seeded.requestId);
      const events = await outboxCount(seeded.requestId);
      const consumer = byName(WORK_COMPLETED_CONSUMER);
      const event = completed({
        assignmentId: active.id,
        requestId: seeded.requestId,
        technicianId: a.technicianId,
      });
      expect(await deliver(consumer, event)).toEqual({ outcome: 'applied', result: 'applied' });
      const ended = await assignmentOf(active.id);
      expect(ended?.endedAt).toBeInstanceOf(Date);
      expect(ended?.endReason).toBe('WORK_COMPLETED');
      expect(await activeOf(seeded.requestId)).toBeUndefined();
      const after = await world.loadRequest(seeded.requestId);
      expect(after.state).toBe(before.state);
      // the end publishes nothing (section 9 names no event for it)
      expect(await outboxCount(seeded.requestId)).toBe(events);
    });

    test('AC duplicate delivery: a second delivery, a concurrent one and one whose marker is gone change nothing', async () => {
      const a = world.technician();
      const seeded = await world.seedAssigned(a.technicianId);
      const active = await activeOf(seeded.requestId);
      if (active === undefined) throw new Error('seed');
      const consumer = byName(WORK_COMPLETED_CONSUMER);
      const event = completed({
        assignmentId: active.id,
        requestId: seeded.requestId,
        technicianId: a.technicianId,
      });
      const results = await Promise.allSettled([
        deliver(consumer, event),
        deliver(consumer, event),
      ]);
      const outcomes = results.map((r) =>
        r.status === 'fulfilled' ? r.value.outcome : 'rejected',
      );
      expect(outcomes).toContain('applied');
      const first = await assignmentOf(active.id);
      expect((await deliver(consumer, event)).outcome).toBe('duplicate');
      expect(await redeliverWithoutMarker(consumer, event)).toBe('skipped');
      const last = await assignmentOf(active.id);
      expect(last?.endedAt?.getTime()).toBe(first?.endedAt?.getTime());
      expect(last?.version).toBe(first?.version);
    });

    test('an assignment already ended (a takeover or a cancellation first), or an event naming another request or technician, changes nothing', async () => {
      const a = world.technician();
      const seeded = await world.seedAssigned(a.technicianId);
      const active = await activeOf(seeded.requestId);
      if (active === undefined) throw new Error('seed');
      const consumer = byName(WORK_COMPLETED_CONSUMER);
      for (const wrong of [
        { assignmentId: active.id, requestId: randomUUID(), technicianId: a.technicianId },
        { assignmentId: active.id, requestId: seeded.requestId, technicianId: randomUUID() },
        { assignmentId: randomUUID(), requestId: seeded.requestId, technicianId: a.technicianId },
      ]) {
        expect(await deliver(consumer, completed(wrong))).toEqual({
          outcome: 'applied',
          result: 'skipped',
        });
      }
      expect((await assignmentOf(active.id))?.endedAt).toBeNull();
      // the homeowner cancels first: the assignment ends REQUEST_CANCELLED and the completion is late
      await inTx((tx) =>
        world.build().app.commands.cancelServiceRequest(tx, {
          actor: world.user(seeded.requester),
          operationId: randomUUID(),
          requestId: seeded.requestId,
          reasonCode: 'NO_LONGER_NEEDED',
          readWork: NO_WORK,
        }),
      );
      const event = completed({
        assignmentId: active.id,
        requestId: seeded.requestId,
        technicianId: a.technicianId,
      });
      expect(await deliver(consumer, event)).toEqual({ outcome: 'applied', result: 'skipped' });
      expect((await assignmentOf(active.id))?.endReason).toBe('REQUEST_CANCELLED');
    });
  });
});
