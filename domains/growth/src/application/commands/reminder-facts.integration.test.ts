import { randomUUID } from 'node:crypto';

import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, systemActorId, validateEvent } from '@fixora/platform-events';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { createGrowthWorker } from '../../contracts/application.js';
import { CONSUMED_EVENT_TYPES } from '../../contracts/events.js';
import { useTestDatabase } from '../../infrastructure/repositories/growth.test-support.js';
import { erasureRepository } from '../../infrastructure/repositories/erasure-repository.js';
import {
  type Scheduled,
  type Staff,
  type WorkerHarness,
  composeWorkerFor,
  consumerNamed,
  contracts,
  deliver,
  envelope,
  newStaff,
  running,
  withContext,
} from './application.test-support.js';
import { FACT_CONSUMERS } from './consumers.js';

/**
 * FIX-VS-011 plan section 10 (OD-W9-10 A) on a real PostgreSQL: after a reminder was sent, the same
 * home's later service request or completed job is recorded as a fact, once per event, and nothing
 * else changes: the recipient stays `SENT` and no event is published. What must NOT be recorded is
 * tested case by case: another home, an earlier event, a reminder that was not sent, a person whose
 * marketing consent ended or whose account is being erased, and an answer nobody could read.
 */
const APPLIED = { outcome: 'applied', result: 'applied' };
const SKIPPED = { outcome: 'applied', result: 'skipped' };
const HOUR = 3_600_000;

describe('FIX-VS-011: what followed a reminder, recorded as facts (OD-W9-10 A)', () => {
  const handle = useTestDatabase(testing, { beforeAll, afterAll });
  const inTx = <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
    withContext(() => handle.inTx(work));
  let w: WorkerHarness;
  let people: Staff;
  let run: Scheduled;
  /** Somebody else of the home, who consents: the person who asks unless a test says otherwise. */
  let housemate: string;
  beforeEach(async () => {
    w = composeWorkerFor(handle.db());
    people = newStaff(w.scripted);
    run = await running(w.app, inTx, people);
    housemate = randomUUID();
    w.scripted.reachable(housemate, randomUUID());
  });

  const requested = () => consumerNamed(w.worker.factConsumers, FACT_CONSUMERS.serviceRequested);
  const completed = () => consumerNamed(w.worker.factConsumers, FACT_CONSUMERS.workCompleted);
  const actorOf = (name: string) => systemActorId(name, SYSTEM_ACTORS);
  const later = (offsetMs = HOUR) => new Date(Date.now() + offsetMs).toISOString();

  const requestEvent = (propertyId: string, occurredAt = later(), requester = housemate) => {
    const id = randomUUID();
    return envelope(
      CONSUMED_EVENT_TYPES.SERVICE_REQUESTED,
      {
        service_request_id: id,
        requester_user_id: requester,
        property_id: propertyId,
        diagnostic_case_id: randomUUID(),
        trade_code: 'HVAC',
        service_region_id: null,
        state: 'CREATED',
        requested_at: occurredAt,
      },
      {
        aggregate_type: 'ServiceRequest',
        aggregate_id: id,
        occurred_at: occurredAt,
        metadata: {
          producer: 'marketplace-fulfillment',
          schema: `${CONSUMED_EVENT_TYPES.SERVICE_REQUESTED}.v1`,
        },
      },
    );
  };
  const completedEvent = (serviceRequestId: string, occurredAt = later()) => {
    const id = randomUUID();
    return envelope(
      CONSUMED_EVENT_TYPES.WORK_COMPLETED,
      {
        work_order_id: id,
        service_request_id: serviceRequestId,
        assignment_id: randomUUID(),
        technician_id: randomUUID(),
        technician_completion_id: randomUUID(),
        policy_decision_id: null,
        evidence_ids: [],
        completed_at: occurredAt,
      },
      {
        aggregate_type: 'WorkOrder',
        aggregate_id: id,
        occurred_at: occurredAt,
        metadata: {
          producer: 'service-execution',
          schema: `${CONSUMED_EVENT_TYPES.WORK_COMPLETED}.v1`,
        },
      },
    );
  };

  interface Reminded {
    readonly id: string;
    readonly person: string;
    readonly home: string;
  }
  /** A recipient in `state`, inserted as the send leaves it (how it gets there has its own suite). */
  async function reminded(
    options: { readonly home?: string | null; readonly state?: string } = {},
  ): Promise<Reminded> {
    const id = randomUUID();
    const person = randomUUID();
    const home = options.home === undefined ? randomUUID() : options.home;
    const state = options.state ?? 'SENT';
    const refused = state === 'SUPPRESSED' || state === 'FAILED';
    await handle.inTx((tx) =>
      tx.query(
        `INSERT INTO growth.campaign_recipients
           (id, campaign_run_id, recipient_user_id, property_id, state, reason_code, consent_checked_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())`,
        [id, run.runId, person, home, state, refused ? 'TEST_REASON' : null],
      ),
    );
    w.scripted.reachable(person, home ?? randomUUID());
    return { id, person, home: home ?? '' };
  }
  /** Marketplace Fulfillment's answer about a request: its home and who asked. */
  const asked = (propertyId: string, requesterUserId = housemate) => ({
    propertyId,
    requesterUserId,
  });
  const contactOf = (person: string, consent: string) =>
    w.scripted.contact.set(`${person}/in_app`, { consent, preference: 'ENABLED' } as never);
  const tombstone = (userId: string) =>
    inTx((tx) =>
      erasureRepository.openIntent(tx, {
        userId,
        accountIntentId: null,
        generation: 1,
        requestedAt: new Date(),
      }),
    );
  const factsOf = async (id: string) =>
    (await w.app.queries.getAttribution(id)).attributions.map((a) => [
      a.source_event_id,
      a.source_event_type,
      a.occurred_at,
    ]);
  const auditOf = async (consumer: string, id: string) =>
    (await readAuditEvents(handle.db(), { actorId: actorOf(consumer) })).filter(
      (row) => row.resource_id === id,
    );

  test('the fixtures are valid registered events', () => {
    for (const event of [requestEvent(randomUUID()), completedEvent(randomUUID())]) {
      expect(validateEvent(contracts, event)).toMatchObject({ ok: true });
    }
  });

  test('a later service request of the same home is one fact with one audit row; the recipient stays SENT, nothing is published, and a duplicate, a concurrent and a marker-less delivery add nothing', async () => {
    const r = await reminded();
    const event = requestEvent(r.home);
    const pair = await Promise.all([
      deliver(handle.db(), requested(), event),
      deliver(handle.db(), requested(), event),
    ]);
    expect(pair.map((x) => x.outcome).sort()).toEqual(['applied', 'duplicate']);
    expect(pair.find((x) => x.outcome === 'applied')).toEqual(APPLIED);
    // past the marker's horizon the handler runs again: the fact already exists
    expect(await inTx((tx) => requested().handle(tx, event))).toBe('skipped');
    expect(await factsOf(r.id)).toEqual([[event.event_id, 'SERVICE_REQUESTED', event.occurred_at]]);
    expect(await w.app.queries.getRecipientStatus(r.id)).toMatchObject({ state: 'SENT' });
    expect(await readOutboxEvents(handle.db(), { aggregateId: r.id })).toEqual([]);
    const audit = await auditOf(FACT_CONSUMERS.serviceRequested, r.id);
    expect(audit.map((x) => [x.action, x.before_summary, x.after_summary])).toEqual([
      ['growth.recipient.record_later_event', null, { source_event_type: 'SERVICE_REQUESTED' }],
    ]);
    for (const personal of [r.person, housemate, r.home, event.aggregate_id]) {
      expect(JSON.stringify([audit, w.sink.records])).not.toContain(personal);
    }
  });

  test('a later completed job of the same home is one fact; a second job is a second fact', async () => {
    const r = await reminded();
    const requests = [randomUUID(), randomUUID()] as const;
    for (const id of requests) w.scripted.requestFacts.set(id, asked(r.home));
    const events = [
      completedEvent(requests[0], later(HOUR)),
      completedEvent(requests[1], later(2 * HOUR)),
    ];
    for (const event of events) {
      expect(await deliver(handle.db(), completed(), event)).toEqual(APPLIED);
    }
    expect(await factsOf(r.id)).toEqual(
      events.map((e) => [e.event_id, 'WORK_COMPLETED', e.occurred_at]),
    );
    expect(await w.app.queries.getRecipientStatus(r.id)).toMatchObject({ state: 'SENT' });
    expect(await auditOf(FACT_CONSUMERS.workCompleted, r.id)).toHaveLength(2);
  });

  test('another home, a reminder about no home, an earlier event and a reminder not SENT record nothing', async () => {
    const r = await reminded();
    const noHome = await reminded({ home: null });
    expect(await deliver(handle.db(), requested(), requestEvent(randomUUID()))).toEqual(SKIPPED);
    expect(await deliver(handle.db(), requested(), requestEvent(r.home, later(-HOUR)))).toEqual(
      SKIPPED,
    );
    for (const state of ['CANDIDATE', 'ELIGIBLE', 'SEND_REQUESTED', 'SUPPRESSED', 'FAILED']) {
      const other = await reminded({ state });
      expect(await deliver(handle.db(), requested(), requestEvent(other.home)), state).toEqual(
        SKIPPED,
      );
      expect(await factsOf(other.id), state).toEqual([]);
    }
    expect(await factsOf(r.id)).toEqual([]);
    expect(await factsOf(noHome.id)).toEqual([]);
  });

  test('a withdrawn marketing consent and an erasure tombstone each stop the fact, and only for that person', async () => {
    const home = randomUUID();
    const withdrawn = await reminded({ home });
    const erased = await reminded({ home });
    const kept = await reminded({ home });
    contactOf(withdrawn.person, 'NOT_GRANTED');
    await tombstone(erased.person);
    expect(await deliver(handle.db(), requested(), requestEvent(home))).toEqual(APPLIED);
    expect(await factsOf(withdrawn.id)).toEqual([]);
    expect(await factsOf(erased.id)).toEqual([]);
    expect(await factsOf(kept.id)).toHaveLength(1);
  });

  test('a person who consented but may not list notices (UNDECIDED) gets no fact, and the others of the home still do (F-5)', async () => {
    const home = randomUUID();
    const people = [];
    for (let index = 0; index < 4; index += 1) people.push(await reminded({ home }));
    // recipients are read by id: the first and one in the middle are the people skipped
    const inOrder = people.sort((a, b) => (a.id < b.id ? -1 : 1));
    for (const index of [0, 2]) contactOf(inOrder[index]?.person ?? '', 'UNDECIDED');
    expect(await deliver(handle.db(), requested(), requestEvent(home))).toEqual(APPLIED);
    const counts = await Promise.all(inOrder.map(async (r) => (await factsOf(r.id)).length));
    expect(counts).toEqual([0, 1, 0, 1]);
  });

  test('when another person asked for the service, nothing is recorded unless they consent and are not being erased; both events (F-8)', async () => {
    for (const refuse of [
      (person: string) => contactOf(person, 'NOT_GRANTED'),
      (person: string) => contactOf(person, 'UNDECIDED'),
      (person: string) => tombstone(person),
    ]) {
      const r = await reminded();
      const requester = randomUUID();
      w.scripted.reachable(requester, r.home);
      await refuse(requester);
      const id = randomUUID();
      w.scripted.requestFacts.set(id, asked(r.home, requester));
      for (const [consumer, event] of [
        [requested(), requestEvent(r.home, later(), requester)],
        [completed(), completedEvent(id)],
      ] as const) {
        expect(await deliver(handle.db(), consumer, event)).toEqual(SKIPPED);
      }
      expect(await factsOf(r.id)).toEqual([]);
    }
  });

  test('the reminded person who asks for themselves is one check; a requester nobody could read fails the delivery with nothing written, and a redelivery records it; both events (F-8)', async () => {
    const r = await reminded();
    w.scripted.calls.length = 0;
    const own = requestEvent(r.home, later(), r.person);
    expect(await deliver(handle.db(), requested(), own)).toEqual(APPLIED);
    expect(w.scripted.calls).toEqual(['contact:in_app']);
    const id = randomUUID();
    let kept = 1;
    for (const [consumer, eventBy] of [
      [requested(), (requester: string) => requestEvent(r.home, later(), requester)],
      [completed(), () => completedEvent(id)],
    ] as const) {
      const requester = randomUUID();
      w.scripted.requestFacts.set(id, asked(r.home, requester));
      const event = eventBy(requester);
      w.scripted.contact.set(`${requester}/in_app`, new Error('identity is away'));
      await expect(deliver(handle.db(), consumer, event)).rejects.toThrow('identity is away');
      expect(await factsOf(r.id)).toHaveLength(kept);
      w.scripted.reachable(requester, r.home);
      expect(await deliver(handle.db(), consumer, event)).toEqual(APPLIED);
      kept += 1;
      expect(await factsOf(r.id)).toHaveLength(kept);
    }
  });

  test('an unreadable or unknown consent answer fails the delivery with nothing written, and a redelivery records the fact', async () => {
    const r = await reminded();
    const event = requestEvent(r.home);
    for (const answer of [
      new Error('identity is away'),
      { consent: 'NOT_REQUIRED', preference: 'ENABLED' } as never,
    ]) {
      w.scripted.contact.set(`${r.person}/in_app`, answer);
      await expect(deliver(handle.db(), requested(), event)).rejects.toThrow();
      expect(await factsOf(r.id)).toEqual([]);
    }
    w.scripted.reachable(r.person, r.home);
    expect(await deliver(handle.db(), requested(), event)).toEqual(APPLIED);
    expect(await factsOf(r.id)).toHaveLength(1);
  });

  test('an unknown request records nothing; a failed read of the request fails the delivery and is retried', async () => {
    const r = await reminded();
    expect(await deliver(handle.db(), completed(), completedEvent(randomUUID()))).toEqual(SKIPPED);
    const id = randomUUID();
    const event = completedEvent(id);
    w.scripted.requestFacts.set(id, new Error('fulfillment is away'));
    await expect(deliver(handle.db(), completed(), event)).rejects.toThrow('fulfillment is away');
    expect(await factsOf(r.id)).toEqual([]);
    w.scripted.requestFacts.set(id, asked(r.home));
    expect(await deliver(handle.db(), completed(), event)).toEqual(APPLIED);
    expect(await factsOf(r.id)).toHaveLength(1);
  });

  test('every reminded recipient of a home is read, past one page', async () => {
    const home = randomUUID();
    const all: Reminded[] = [];
    for (let index = 0; index < 101; index += 1) all.push(await reminded({ home }));
    expect(await deliver(handle.db(), requested(), requestEvent(home))).toEqual(APPLIED);
    const counts = await Promise.all(all.map(async (r) => (await factsOf(r.id)).length));
    expect(counts).toEqual(all.map(() => 1));
  });

  test('an event that names no home, no requester or an invalid one is a contract fault, and a worker without the request read is refused', async () => {
    const good = requestEvent(randomUUID());
    for (const field of ['property_id', 'requester_user_id']) {
      for (const value of [undefined, 'not-a-uuid']) {
        const bad = { ...good, payload: { ...good.payload, [field]: value } } as typeof good;
        await expect(deliver(handle.db(), requested(), bad)).rejects.toThrow(TypeError);
      }
    }
    expect(() => createGrowthWorker({ serviceRequests: undefined } as never)).toThrow(
      /serviceRequests is required/,
    );
  });
});
