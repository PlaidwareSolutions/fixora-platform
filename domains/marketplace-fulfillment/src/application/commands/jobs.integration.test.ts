import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { JsonValue, Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { SYSTEM_ACTORS, findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import { readAuditEvents } from '@fixora/platform-audit/testing';
import type { JobRunContext, ScheduledJob } from '@fixora/platform-scheduler';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { ETA_SOURCE, REMINDER_LEAD, UNFULFILLED_AFTER } from './deferred.js';
import {
  DISPATCH_RETRY_JOB_NAME,
  EXPIRE_JOB_OFFERS_JOB_NAME,
  MATCH_SERVICE_REQUEST_JOB_NAME,
  UNFULFILLED_REQUEST_ESCALATION_JOB_NAME,
} from './jobs.js';
import { useTestDatabase } from '../../infrastructure/repositories/fulfillment.test-support.js';
import { ALL, BOOKED_BLOCKS, FIXTURE_REGION, NOW, SCOPE } from './application.test-support.js';
import { SYSTEM_MATCHING, createWorld } from './part-b.test-support.js';

/**
 * FIX-FUL-004 AC-05 and AC-06 (decisions D-10 to D-13) on PostgreSQL: an offer left unanswered expires
 * on schedule and the request is re-offered, then escalated when the candidates run out; a step that
 * keeps failing backs off and ends as a dispatch exception a person sees; a repeat run changes
 * nothing; the jobs of founder values that do not exist yet stay deferred.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });
const MIN = 60_000;

const context = (): JobRunContext => ({
  signal: new AbortController().signal,
  correlationId: randomUUID(),
  runBoundMs: 30_000,
  boundReached: () => false,
});
/** As the scheduler runs a job: inside the run's correlation, which the outbox requires. */
const run = (job: ScheduledJob) => {
  const ctx = context();
  return runWithContext(
    { request_id: `job-${randomUUID()}`, correlation_id: ctx.correlationId },
    () => job.run(ctx),
  );
};
const summaryOf = (result: Awaited<ReturnType<typeof run>>): Record<string, JsonValue> =>
  result.summary as Record<string, JsonValue>;

describe('FIX-FUL-004: the time-driven Fulfillment jobs', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = createWorld({ db, bare, outbox, readOutbox: readOutboxEvents });
  const { inTx, user } = world;

  // the jobs scan every request: each test starts from a store with no open work of an earlier test
  beforeEach(async () => {
    await db().transaction(async (tx) => {
      await tx.query(
        "UPDATE fulfillment.job_offers SET state = 'WITHDRAWN' WHERE state IN ('CREATED', 'OFFERED')",
      );
      await tx.query(
        "UPDATE fulfillment.service_requests SET state = 'CANCELLED' WHERE state IN ('CREATED', 'MATCHING', 'OFFERING', 'MANUAL_DISPATCH')",
      );
    });
    world.poolCandidates.length = 0;
    world.resetClock();
  });

  const countRows = async (sql: string, params: unknown[] = []): Promise<number> =>
    Number(
      (await db().transaction((tx) => tx.query<{ n: string }>(sql, params as never[]))).rows[0]?.n,
    );
  const eventNames = async (requestId: string): Promise<string[]> =>
    (await world.eventsOfRequest(requestId))
      .map((r) => r.event_type.replace('fixora.marketplace_fulfillment.', ''))
      .sort();
  const attemptsOf = async (requestId: string): Promise<string[]> =>
    (
      await db().transaction((tx) =>
        tx.query<{ outcome_code: string }>(
          'SELECT outcome_code FROM fulfillment.dispatch_attempts WHERE service_request_id = $1 ORDER BY attempt_number',
          [requestId],
        ),
      )
    ).rows.map((r) => r.outcome_code);
  const stateOf = async (requestId: string) => (await world.loadRequest(requestId)).state;

  /** A request in OFFERING with the technicians admitted in rank order and no offer yet. */
  const readyToOffer = (technicians: readonly string[]) =>
    world.seedOffering(technicians, { offers: false });

  test('AC-05: an unanswered offer expires on schedule, the next candidate is offered, and when none is left a person is asked', async () => {
    const a = world.technician();
    const b = world.technician();
    const seeded = await readyToOffer([a.technicianId, b.technicianId]);
    const worker = world.buildWorker();
    const { app } = world.build();

    // one serial offer to the best-ranked candidate (the policy's rule; DispatchRetry makes it below)
    expect(summaryOf(await run(worker.dispatchRetry))).toMatchObject({ done: 1, failed: 0 });
    let offers = await world.offersOf(seeded.requestId);
    expect(offers.map((o) => [o.technicianId, o.state])).toEqual([[a.technicianId, 'OFFERED']]);
    // not yet due: nothing expires, and the request has a live offer so nothing is retried
    expect(summaryOf(await run(worker.expireJobOffers))).toMatchObject({ scanned: 0 });
    expect(summaryOf(await run(worker.dispatchRetry))).toMatchObject({ scanned: 0 });

    // the policy's 120 minutes pass: the offer expires on this run (as the offer-expiry actor)
    world.setNow(new Date(NOW.getTime() + 121 * MIN));
    expect(summaryOf(await run(worker.expireJobOffers))).toMatchObject({ scanned: 1, done: 1 });
    offers = await world.offersOf(seeded.requestId);
    expect(offers.find((o) => o.technicianId === a.technicianId)?.state).toBe('EXPIRED');
    expect(await eventNames(seeded.requestId)).toEqual(['job_offer_expired', 'job_offered']);
    // a repeat run changes nothing
    expect(summaryOf(await run(worker.expireJobOffers))).toMatchObject({ scanned: 0 });

    // the request is re-offered to the next candidate
    expect(summaryOf(await run(worker.dispatchRetry))).toMatchObject({ done: 1, failed: 0 });
    offers = await world.offersOf(seeded.requestId);
    expect(offers.find((o) => o.technicianId === b.technicianId)?.state).toBe('OFFERED');

    // the second also lapses: no untried candidate is left, so the request is escalated, never left to wait
    world.setNow(new Date(NOW.getTime() + 300 * MIN));
    await run(worker.expireJobOffers);
    expect(summaryOf(await run(worker.dispatchRetry))).toMatchObject({ done: 1 });
    expect(await stateOf(seeded.requestId)).toBe('MANUAL_DISPATCH');
    expect(await eventNames(seeded.requestId)).toEqual([
      'job_offer_expired',
      'job_offer_expired',
      'job_offered',
      'job_offered',
      'manual_dispatch_required',
    ]);
    const listed = await app.queries.listOpenDispatchExceptions();
    expect(listed.find((e) => e.service_request_id === seeded.requestId)).toMatchObject({
      state: 'MANUAL_DISPATCH',
      reason: 'CANDIDATES_EXHAUSTED',
    });
    // and a repeat of every job changes nothing
    const before = await eventNames(seeded.requestId);
    await run(worker.expireJobOffers);
    await run(worker.dispatchRetry);
    await run(worker.matchServiceRequest);
    expect(await eventNames(seeded.requestId)).toEqual(before);
    world.resetClock();
  });

  test('a suspended technician: the withdrawn offer is re-offered to the next candidate by DispatchRetry, never inline', async () => {
    const a = world.technician();
    const b = world.technician();
    const seeded = await readyToOffer([a.technicianId, b.technicianId]);
    const worker = world.buildWorker();
    await run(worker.dispatchRetry);
    const consumer = worker.consumers.find((c) => c.name === 'fulfillment.technician-suspended');
    if (consumer === undefined) throw new Error('consumer');
    const event = {
      event_id: randomUUID(),
      event_type: 'fixora.marketplace_supply.technician_suspended',
      event_version: 1,
      aggregate_type: 'Technician',
      aggregate_id: a.technicianId,
      occurred_at: '2026-11-14T12:00:00.000Z',
      recorded_at: '2026-11-14T12:00:00.100Z',
      actor_type: 'user' as const,
      actor_id: randomUUID(),
      market_id: null,
      correlation_id: randomUUID(),
      causation_id: null,
      payload: { technician_id: a.technicianId },
      metadata: { producer: 'marketplace-supply', schema: 'x.v1' },
    };
    await db().transaction((tx) => consumer.handle(tx, event));
    // withdrawn, and no new offer yet: the consumer never offers inline
    expect((await world.offersOf(seeded.requestId)).map((o) => o.state)).toEqual(['WITHDRAWN']);
    expect(summaryOf(await run(worker.dispatchRetry))).toMatchObject({ done: 1, failed: 0 });
    expect(
      (await world.offersOf(seeded.requestId)).find((o) => o.technicianId === b.technicianId)
        ?.state,
    ).toBe('OFFERED');
  });

  const book = async (): Promise<string> => {
    const { app } = world.build();
    const created = await inTx((tx) =>
      app.commands.createServiceRequest(tx, {
        actor: user(randomUUID()),
        operationId: randomUUID(),
        propertyId: randomUUID(),
        diagnosis: { caseId: randomUUID(), status: 'CUSTOMER_DECISION', tradeCode: 'PLUMBING' },
        urgency: 'STANDARD',
        windows: BOOKED_BLOCKS,
        postalCode: '77406',
        scope: SCOPE,
        serviceRegionId: FIXTURE_REGION,
      }),
    );
    return created.aggregateId;
  };

  test('MatchServiceRequest: a created request is started, given candidates, and offered in ONE run, as the matching job (FIX-FUL-009 D-5)', async () => {
    const a = world.technician();
    world.poolCandidates.splice(0, world.poolCandidates.length, a.technicianId);
    const id = await book();
    const worker = world.buildWorker();
    const first = summaryOf(await run(worker.matchServiceRequest));
    expect(first).toMatchObject({ scanned: 3, done: 3, failed: 0, superseded: 0 });
    expect(await stateOf(id)).toBe('OFFERING');
    expect((await world.offersOf(id)).map((o) => [o.technicianId, o.state])).toEqual([
      [a.technicianId, 'OFFERED'],
    ]);
    // DispatchRetry finds a live offer and leaves the request alone
    expect(summaryOf(await run(worker.dispatchRetry))).toMatchObject({ scanned: 0 });
    expect(await eventNames(id)).toEqual([
      'job_offered',
      'match_candidates_generated',
      'matching_started',
      'service_requested',
    ]);
    const actors = [
      ...new Set(
        (await world.eventsOfRequest(id))
          .filter((r) => !r.event_type.endsWith('service_requested'))
          .map((r) => r.actor_id),
      ),
    ];
    expect(actors).toEqual([SYSTEM_MATCHING().id]);
    // a repeat run starts nothing again
    expect(summaryOf(await run(worker.matchServiceRequest))).toMatchObject({ scanned: 0 });
    world.poolCandidates.length = 0;
  });

  test('FIX-FUL-009 D-5: a request routed to a person by candidate generation gets no offer step', async () => {
    world.poolCandidates.length = 0; // nobody eligible
    const id = await book();
    const worker = world.buildWorker();
    expect(summaryOf(await run(worker.matchServiceRequest))).toMatchObject({
      scanned: 2,
      done: 2,
      failed: 0,
    });
    expect(await stateOf(id)).toBe('MANUAL_DISPATCH');
    expect(await world.offersOf(id)).toEqual([]);
    const { app } = world.build();
    expect(
      (await app.queries.listOpenDispatchExceptions()).find((e) => e.service_request_id === id),
    ).toMatchObject({ state: 'MANUAL_DISPATCH', reason: 'NO_ELIGIBLE_CANDIDATE' });
  });

  test('FIX-FUL-009 D-4: with no active matching policy the jobs make no offer; the request reaches a person', async () => {
    const a = world.technician();
    world.poolCandidates.splice(0, world.poolCandidates.length, a.technicianId);
    const id = await book();
    const withoutMatching = { ...ALL };
    delete withoutMatching['fulfillment.matching'];
    const worker = world.buildWorker({ active: withoutMatching });
    expect(summaryOf(await run(worker.matchServiceRequest)).failed).toBe(0);
    expect(await world.offersOf(id)).toEqual([]);
    expect(await stateOf(id)).toBe('MANUAL_DISPATCH');
    const { app } = world.build();
    expect(
      (await app.queries.listOpenDispatchExceptions()).find((e) => e.service_request_id === id),
    ).toMatchObject({ state: 'MANUAL_DISPATCH', reason: 'NO_ACTIVE_POLICY' });
    world.poolCandidates.length = 0;
  });

  test('FIX-FUL-009 D-4: with no active freshness policy no offer is made either', async () => {
    const a = world.technician();
    const seeded = await readyToOffer([a.technicianId]);
    const withoutFreshness = { ...ALL };
    delete withoutFreshness['fulfillment.eligibility-freshness'];
    const worker = world.buildWorker({ active: withoutFreshness });
    await run(worker.dispatchRetry);
    expect(await world.offersOf(seeded.requestId)).toEqual([]);
    expect(await stateOf(seeded.requestId)).toBe('MANUAL_DISPATCH');
  });

  test('FIX-FUL-009 D-6: a step another actor overtook is superseded, not a failure: no JOB_ERROR, exactly one offer', async () => {
    const a = world.technician();
    const b = world.technician();
    const seeded = await readyToOffer([a.technicianId, b.technicianId]);
    const { app } = world.build();
    // the job selects the request, then a staff member offers it before the job's own step runs
    let calls = 0;
    const racing = {
      transaction: async <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
        calls += 1;
        if (calls === 3) {
          await inTx((tx) =>
            app.commands.offerJob(tx, {
              actor: SYSTEM_MATCHING(),
              operationId: randomUUID(),
              requestId: seeded.requestId,
            }),
          );
        }
        return db().transaction(work);
      },
    };
    const worker = world.buildWorker({ database: racing });
    expect(summaryOf(await run(worker.dispatchRetry))).toMatchObject({
      scanned: 1,
      done: 0,
      failed: 0,
      superseded: 1,
    });
    expect((await world.offersOf(seeded.requestId)).map((o) => o.state)).toEqual(['OFFERED']);
    expect(await attemptsOf(seeded.requestId)).toEqual(['OFFERED']);
  });

  test('FIX-FUL-009: two workers and a staff member offer the same request at once (5 rounds): exactly one offer, no JOB_ERROR', async () => {
    const { app } = world.build();
    for (let round = 0; round < 5; round += 1) {
      const a = world.technician();
      const b = world.technician();
      const seeded = await readyToOffer([a.technicianId, b.technicianId]);
      const one = world.buildWorker();
      const two = world.buildWorker();
      const [first, second, staffCall] = await Promise.allSettled([
        run(one.dispatchRetry),
        run(two.dispatchRetry),
        inTx((tx) =>
          app.commands.offerJob(tx, {
            actor: SYSTEM_MATCHING(),
            operationId: randomUUID(),
            requestId: seeded.requestId,
          }),
        ),
      ]);
      expect(['fulfilled', 'rejected']).toContain(staffCall.status);
      const live = (await world.offersOf(seeded.requestId)).filter(
        (o) => o.state === 'CREATED' || o.state === 'OFFERED',
      );
      expect(live, `round ${String(round)}`).toHaveLength(1);
      for (const result of [first, second]) {
        expect(result.status).toBe('fulfilled');
        if (result.status === 'fulfilled') expect(summaryOf(result.value).failed).toBe(0);
      }
      expect((await attemptsOf(seeded.requestId)).filter((c) => c.startsWith('JOB_ERROR'))).toEqual(
        [],
      );
      expect((await eventNames(seeded.requestId)).filter((e) => e === 'job_offered')).toHaveLength(
        1,
      );
      // close the round so the next one's jobs see only their own request
      await db().transaction((tx) =>
        tx.query("UPDATE fulfillment.service_requests SET state = 'CANCELLED' WHERE id = $1", [
          seeded.requestId,
        ]),
      );
    }
  });

  test('review m1: when the re-read that would classify a failed step fails twice, the step counts failed and writes no JOB_ERROR row', async () => {
    const a = world.technician();
    const seeded = await readyToOffer([a.technicianId]);
    // transactions of one DispatchRetry run: 1 the list, 2 the failure tail, 3 the step, 4 and 5 the re-reads
    let calls = 0;
    const flaky = {
      transaction: <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
        calls += 1;
        if (calls >= 3 && calls <= 5) return Promise.reject(new Error('the database is away'));
        return db().transaction(work);
      },
    };
    const worker = world.buildWorker({ database: flaky });
    expect(summaryOf(await run(worker.dispatchRetry))).toMatchObject({
      scanned: 1,
      failed: 1,
      superseded: 0,
    });
    expect(await attemptsOf(seeded.requestId)).toEqual([]);
    expect(await world.offersOf(seeded.requestId)).toEqual([]);
  });

  test('review m1 boundary: a re-read that fails once and then answers "moved" is superseded', async () => {
    const a = world.technician();
    const seeded = await readyToOffer([a.technicianId]);
    const { app } = world.build();
    let calls = 0;
    const flaky = {
      transaction: async <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
        calls += 1;
        if (calls === 3) {
          // a staff member offers first; the job's own step then fails on the open offer
          await inTx((tx) =>
            app.commands.offerJob(tx, {
              actor: user(randomUUID()),
              operationId: randomUUID(),
              requestId: seeded.requestId,
            }),
          );
        }
        if (calls === 4) throw new Error('the first re-read fails');
        return db().transaction(work);
      },
    };
    const worker = world.buildWorker({ database: flaky });
    expect(summaryOf(await run(worker.dispatchRetry))).toMatchObject({ failed: 0, superseded: 1 });
    expect(await attemptsOf(seeded.requestId)).toEqual(['OFFERED']);
  });

  test('review m2: a staff USER offering at the same time as the job (5 rounds): exactly one offer, no JOB_ERROR', async () => {
    const { app } = world.build();
    for (let round = 0; round < 5; round += 1) {
      const a = world.technician();
      const b = world.technician();
      const seeded = await readyToOffer([a.technicianId, b.technicianId]);
      const worker = world.buildWorker();
      const staff = randomUUID();
      const [jobRun, staffCall] = await Promise.allSettled([
        run(worker.dispatchRetry),
        inTx((tx) =>
          app.commands.offerJob(tx, {
            actor: user(staff),
            operationId: randomUUID(),
            requestId: seeded.requestId,
          }),
        ),
      ]);
      expect(jobRun.status).toBe('fulfilled');
      if (jobRun.status === 'fulfilled') expect(summaryOf(jobRun.value).failed).toBe(0);
      expect(['fulfilled', 'rejected']).toContain(staffCall.status);
      const live = (await world.offersOf(seeded.requestId)).filter(
        (o) => o.state === 'CREATED' || o.state === 'OFFERED',
      );
      expect(live, `round ${String(round)}`).toHaveLength(1);
      expect((await attemptsOf(seeded.requestId)).filter((c) => c.startsWith('JOB_ERROR'))).toEqual(
        [],
      );
      await db().transaction((tx) =>
        tx.query("UPDATE fulfillment.service_requests SET state = 'CANCELLED' WHERE id = $1", [
          seeded.requestId,
        ]),
      );
    }
  });

  test("review m4: the automatic steps are audited under the matching job, told apart from a person's offer", async () => {
    const a = world.technician();
    world.poolCandidates.splice(0, world.poolCandidates.length, a.technicianId);
    const id = await book();
    const worker = world.buildWorker();
    await run(worker.matchServiceRequest);
    const automatic = (await readAuditEvents(db(), { actorId: SYSTEM_MATCHING().id })).filter(
      (r) => r.resource_id === id,
    );
    expect(automatic.map((r) => [r.actor_type, r.action, r.reason])).toEqual([
      ['system', 'service_request.start_matching', 'AUTOMATIC_DISPATCH_STEP'],
      ['system', 'service_request.generate_candidates', 'AUTOMATIC_DISPATCH_STEP'],
      ['system', 'service_request.offer', 'AUTOMATIC_DISPATCH_STEP'],
    ]);
    expect(automatic.map((r) => [r.before_summary, r.after_summary])).toEqual([
      [
        expect.objectContaining({ state: 'CREATED' }),
        expect.objectContaining({ state: 'MATCHING', authority: 'fulfillment.matching-job' }),
      ],
      [
        expect.objectContaining({ state: 'MATCHING' }),
        expect.objectContaining({ state: 'OFFERING', authority: 'fulfillment.matching-job' }),
      ],
      [
        expect.objectContaining({ state: 'OFFERING' }),
        expect.objectContaining({ state: 'OFFERING', authority: 'fulfillment.matching-job' }),
      ],
    ]);
    // a person's offer on another request: actor type user, the route's authority, the staff reason
    const b = world.technician();
    const other = await readyToOffer([b.technicianId]);
    const staff = randomUUID();
    const { app } = world.build();
    await inTx((tx) =>
      app.commands.offerJob(tx, {
        actor: user(staff),
        operationId: randomUUID(),
        requestId: other.requestId,
      }),
    );
    const manual = await readAuditEvents(db(), { actorId: staff });
    expect(manual.map((r) => [r.actor_type, r.action, r.reason])).toEqual([
      ['user', 'service_request.offer', 'STAFF_DISPATCH_STEP'],
    ]);
    expect(manual[0]?.after_summary).toMatchObject({ authority: 'dispatch.match' });
    world.poolCandidates.length = 0;
  });

  test('an injected system-actor registry reaches the audited staff-run audit write too (the matching job under an id only the injected registry holds)', async () => {
    const entry = SYSTEM_ACTORS.entries.find((e) => e.key === 'fulfillment.matching-job');
    if (entry === undefined) throw new Error('the matching job actor is not registered');
    // the same key under an actor id the platform registry does not hold: only an injected registry
    // that reaches recordAuditEvent lets the dispatch steps' audit rows be written under it
    const injected = { ...entry, actor_id: randomUUID() };
    const registry = {
      version: SYSTEM_ACTORS.version,
      entries: [...SYSTEM_ACTORS.entries.filter((e) => e.key !== entry.key), injected],
    };
    // a world whose worker and outbox both hold the injected registry (the outbox checks the actor too)
    const injectedWorld = createWorld({
      db,
      bare,
      outbox: createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }), registry }),
      readOutbox: readOutboxEvents,
    });
    const a = injectedWorld.technician();
    injectedWorld.poolCandidates.push(a.technicianId);
    const id = await book();
    await run(injectedWorld.buildWorker({ systemActors: registry }).matchServiceRequest);
    const rows = (await readAuditEvents(db(), { actorId: injected.actor_id })).filter(
      (r) => r.resource_id === id,
    );
    expect(rows.map((r) => [r.actor_type, r.action, r.reason])).toEqual([
      ['system', 'service_request.start_matching', 'AUTOMATIC_DISPATCH_STEP'],
      ['system', 'service_request.generate_candidates', 'AUTOMATIC_DISPATCH_STEP'],
      ['system', 'service_request.offer', 'AUTOMATIC_DISPATCH_STEP'],
    ]);
    expect(await stateOf(id)).toBe('OFFERING');
  });

  test('review m7: a source that is down is a retried failed step, never an escalation; a definite answer still escalates', async () => {
    const a = world.technician();
    const seeded = await readyToOffer([a.technicianId]);
    const down = {
      assess: () => Promise.reject(new Error('the decision pool timed out')),
      assessOne: () => Promise.reject(new Error('the decision pool timed out')),
    };
    const worker = world.buildWorker({ pool: down });
    expect(summaryOf(await run(worker.dispatchRetry))).toMatchObject({ failed: 1, escalated: 0 });
    expect(await stateOf(seeded.requestId)).toBe('OFFERING');
    expect(await attemptsOf(seeded.requestId)).toEqual(['JOB_ERROR_OFFER']);
    // the policy port down on candidate generation: the same, the request stays MATCHING-bound
    const b = world.technician();
    world.poolCandidates.splice(0, world.poolCandidates.length, b.technicianId);
    const id = await book();
    const policyDown = world.buildWorker({
      policyOptions: { onEvaluate: () => Promise.reject(new Error('Trust & Risk is down')) },
    });
    await run(policyDown.matchServiceRequest);
    expect(await stateOf(id)).toBe('MATCHING');
    expect((await attemptsOf(id)).filter((c) => c.startsWith('JOB_ERROR'))).toEqual([
      'JOB_ERROR_GENERATE',
    ]);
    // a person running the same command with the source down still sees the request routed at once
    const { app } = world.build({ pool: down });
    const staffRun = await inTx((tx) =>
      app.commands.offerJob(tx, {
        actor: user(randomUUID()),
        operationId: randomUUID(),
        requestId: seeded.requestId,
      }),
    );
    expect(staffRun.data).toMatchObject({
      routedTo: 'MANUAL_DISPATCH',
      reason: 'ELIGIBILITY_UNDETERMINED',
    });
    // and a definite answer (nobody eligible) escalates through the job at once, as before
    world.poolCandidates.length = 0;
    const c = await book();
    await run(world.buildWorker().matchServiceRequest);
    expect(await stateOf(c)).toBe('MANUAL_DISPATCH');
  });

  test("second review item 2: the job asks the pool in its retry mode; a person's call does not", async () => {
    const a = world.technician();
    const seen: (boolean | undefined)[] = [];
    const spy = {
      assess: () => Promise.reject(new Error('unused')),
      assessOne: (request: { rejectUnavailable?: boolean }) => {
        seen.push(request.rejectUnavailable);
        return Promise.reject(new Error('eligibility source unavailable: block state'));
      },
    };
    const first = await readyToOffer([a.technicianId]);
    await run(world.buildWorker({ pool: spy }).dispatchRetry);
    expect(await stateOf(first.requestId)).toBe('OFFERING');
    const b = world.technician();
    const second = await readyToOffer([b.technicianId]);
    const { app } = world.build({ pool: spy });
    await inTx((tx) =>
      app.commands.offerJob(tx, {
        actor: user(randomUUID()),
        operationId: randomUUID(),
        requestId: second.requestId,
      }),
    );
    expect(seen).toEqual([true, undefined]);
    expect(await stateOf(second.requestId)).toBe('MANUAL_DISPATCH');
  });

  test('stack merge with FIX-FUL-008: after a staff takeover the matching and retry jobs never touch the request', async () => {
    const t = world.technician();
    const other = world.technician();
    world.poolCandidates.splice(0, world.poolCandidates.length, other.technicianId);
    const assigned = await world.seedAssigned(t.technicianId);
    const { app } = world.build();
    const before = await world.loadRequest(assigned.requestId);
    await inTx((tx) =>
      app.commands.takeOverServiceRequest(tx, {
        actor: user(randomUUID()),
        operationId: randomUUID(),
        requestId: assigned.requestId,
        expectedVersion: before.version,
        reasonCode: 'ASSIGNED_TECHNICIAN_SUSPENDED',
      }),
    );
    const taken = await world.loadRequest(assigned.requestId);
    expect(taken.state).toBe('MANUAL_DISPATCH');
    const events = await eventNames(assigned.requestId);
    const attempts = await attemptsOf(assigned.requestId);
    const offers = await world.offersOf(assigned.requestId);
    const worker = world.buildWorker();
    for (const job of [
      worker.matchServiceRequest,
      worker.dispatchRetry,
      worker.expireJobOffers,
      worker.matchServiceRequest,
      worker.dispatchRetry,
    ]) {
      await run(job);
    }
    const after = await world.loadRequest(assigned.requestId);
    expect([after.state, after.version]).toEqual(['MANUAL_DISPATCH', taken.version]);
    expect(await eventNames(assigned.requestId)).toEqual(events);
    expect(await attemptsOf(assigned.requestId)).toEqual(attempts);
    expect(await world.offersOf(assigned.requestId)).toEqual(offers);
    world.poolCandidates.length = 0;
  });

  test('FIX-FUL-009: a request in MANUAL_DISPATCH is left alone by every job', async () => {
    const a = world.technician();
    world.poolCandidates.splice(0, world.poolCandidates.length, a.technicianId);
    const seeded = await readyToOffer([a.technicianId]);
    const { app } = world.build();
    await inTx((tx) =>
      app.commands.escalateManualDispatch(tx, {
        actor: SYSTEM_MATCHING(),
        operationId: randomUUID(),
        requestId: seeded.requestId,
        reasonCode: 'JOB_FAILED',
      }),
    );
    const before = await eventNames(seeded.requestId);
    const worker = world.buildWorker();
    for (const job of [
      worker.matchServiceRequest,
      worker.dispatchRetry,
      worker.expireJobOffers,
      worker.matchServiceRequest,
    ]) {
      expect(summaryOf(await run(job))).toMatchObject({ scanned: 0 });
    }
    expect(await stateOf(seeded.requestId)).toBe('MANUAL_DISPATCH');
    expect(await eventNames(seeded.requestId)).toEqual(before);
    expect(await world.offersOf(seeded.requestId)).toEqual([]);
    world.poolCandidates.length = 0;
  });

  test('FIX-FUL-009: a worker switched off logs the reason it is given and moves nothing', async () => {
    const a = world.technician();
    const seeded = await readyToOffer([a.technicianId]);
    const worker = world.buildWorker({ wired: false, deferredReason: 'MATCHING_SWITCHED_OFF' });
    for (const job of [worker.matchServiceRequest, worker.dispatchRetry]) {
      expect((await run(job)).summary).toEqual({ deferred: 'MATCHING_SWITCHED_OFF' });
    }
    expect(await world.offersOf(seeded.requestId)).toEqual([]);
  });

  test('D-11 (FIX-FUL-009 second review): a worker that is not wired defers with MATCHING_SWITCHED_OFF by default, never the retired reason, and moves nothing', async () => {
    const a = world.technician();
    const seeded = await readyToOffer([a.technicianId]);
    const worker = world.buildWorker({ wired: false });
    for (const job of [worker.matchServiceRequest, worker.dispatchRetry]) {
      expect((await run(job)).summary).toEqual({ deferred: 'MATCHING_SWITCHED_OFF' });
    }
    expect(await world.offersOf(seeded.requestId)).toEqual([]);
    expect(await eventNames(seeded.requestId)).toEqual([]);
  });

  test('AC-06: a step that keeps failing backs off, is recorded as JOB_ERROR, and ends as a dispatch exception a person sees', async () => {
    const a = world.technician();
    const seeded = await readyToOffer([a.technicianId]);
    // the offer command evaluates policy; the unit of work then fails late, so it rolls back
    let armed = false;
    const failing = {
      transaction: <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
        db().transaction(async (tx) => {
          const result = await work(tx);
          if (armed) {
            armed = false;
            throw new Error('the unit of work failed after its statements');
          }
          return result;
        }),
    };
    const worker = world.buildWorker({
      database: failing,
      policyOptions: {
        onEvaluate: () => {
          armed = true;
        },
      },
    });
    const { app } = world.build();

    // failure 1: rolled back, the attempt is recorded; the offer was not made
    expect(summaryOf(await run(worker.dispatchRetry))).toMatchObject({ failed: 1 });
    expect(await attemptsOf(seeded.requestId)).toEqual(['JOB_ERROR_OFFER']);
    expect(await world.offersOf(seeded.requestId)).toEqual([]);
    // backoff: the next run, with no time passed, leaves the request alone
    expect(summaryOf(await run(worker.dispatchRetry))).toMatchObject({ scanned: 0, failed: 0 });
    expect(await attemptsOf(seeded.requestId)).toEqual(['JOB_ERROR_OFFER']);

    // the base delay (one minute) passes: failure 2
    world.setNow(new Date(NOW.getTime() + 2 * MIN));
    expect(summaryOf(await run(worker.dispatchRetry))).toMatchObject({ failed: 1 });
    expect(await attemptsOf(seeded.requestId)).toEqual(['JOB_ERROR_OFFER', 'JOB_ERROR_OFFER']);
    // twice the base (two minutes after failure 2) is not over yet
    world.setNow(new Date(NOW.getTime() + 3 * MIN));
    expect(summaryOf(await run(worker.dispatchRetry))).toMatchObject({ scanned: 0 });

    // failure 3 is terminal: the request goes to a person with the reason JOB_FAILED
    world.setNow(new Date(NOW.getTime() + 5 * MIN));
    expect(summaryOf(await run(worker.dispatchRetry))).toMatchObject({ failed: 1, escalated: 1 });
    expect(await stateOf(seeded.requestId)).toBe('MANUAL_DISPATCH');
    expect(await attemptsOf(seeded.requestId)).toEqual([
      'JOB_ERROR_OFFER',
      'JOB_ERROR_OFFER',
      'JOB_ERROR_OFFER',
      'ESCALATED_JOB_FAILED',
    ]);
    expect(await eventNames(seeded.requestId)).toEqual(['manual_dispatch_required']);
    const listed = await app.queries.listOpenDispatchExceptions();
    expect(listed.find((e) => e.service_request_id === seeded.requestId)).toMatchObject({
      state: 'MANUAL_DISPATCH',
      reason: 'JOB_FAILED',
    });
    // second review item 1: the job's escalation is audited under the matching job, as its other steps
    const escalated = (await readAuditEvents(db(), { actorId: SYSTEM_MATCHING().id })).filter(
      (r) => r.resource_id === seeded.requestId && r.action === 'service_request.escalate',
    );
    expect(
      escalated.map((r) => [r.actor_type, r.reason, r.before_summary, r.after_summary]),
    ).toEqual([
      [
        'system',
        'JOB_FAILED',
        expect.objectContaining({ state: 'OFFERING' }),
        { state: 'MANUAL_DISPATCH', authority: 'fulfillment.matching-job' },
      ],
    ]);
    // nothing more happens to it
    expect(summaryOf(await run(worker.dispatchRetry))).toMatchObject({ scanned: 0 });
    world.resetClock();
  });

  test('review items 2 and 3: a CREATED request that fails past the limit gets one JOB_FAILED marker, is listed, and stops accumulating errors', async () => {
    const t = world.technician();
    world.poolCandidates.splice(0, world.poolCandidates.length, t.technicianId);
    const { app } = world.build();
    const created = await inTx((tx) =>
      app.commands.createServiceRequest(tx, {
        actor: user(randomUUID()),
        operationId: randomUUID(),
        propertyId: randomUUID(),
        diagnosis: { caseId: randomUUID(), status: 'CUSTOMER_DECISION', tradeCode: 'PLUMBING' },
        urgency: 'STANDARD',
        windows: BOOKED_BLOCKS,
        postalCode: '77406',
        scope: SCOPE,
        serviceRegionId: FIXTURE_REGION,
      }),
    );
    const id = created.aggregateId;
    // the start command's unit of work fails late, so it rolls back
    const failing = {
      transaction: <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
        db().transaction(async (tx) => {
          let touched = false;
          const watched: Transaction = {
            query: (sql, params) => {
              if (sql.includes('UPDATE fulfillment.service_requests')) touched = true;
              return tx.query(sql, params);
            },
          };
          const result = await work(watched);
          if (touched as boolean) throw new Error('the start failed after its statements');
          return result;
        }),
    };
    const worker = world.buildWorker({ database: failing });
    for (const minutes of [0, 2, 5]) {
      world.setNow(new Date(NOW.getTime() + minutes * MIN));
      await run(worker.matchServiceRequest);
    }
    expect(await attemptsOf(id)).toEqual(['JOB_ERROR_START', 'JOB_ERROR_START', 'JOB_ERROR_START']);
    expect(await stateOf(id)).toBe('CREATED');
    expect(
      await countRows(
        "SELECT count(*) AS n FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1 AND decision_code = 'JOB_FAILED'",
        [id],
      ),
    ).toBe(1);
    const listed = await app.queries.listOpenDispatchExceptions();
    expect(listed.find((e) => e.service_request_id === id)).toMatchObject({
      state: 'CREATED',
      reason: 'JOB_FAILED',
    });
    // the marker excludes it in SQL: later runs scan nothing and record nothing more
    world.setNow(new Date(NOW.getTime() + 600 * MIN));
    expect(summaryOf(await run(worker.matchServiceRequest))).toMatchObject({ scanned: 0 });
    expect(await attemptsOf(id)).toHaveLength(3);
  });

  test('D-13: UnfulfilledRequestEscalation is deferred while OD-W4-10 is unresolved; a fixture threshold proves the mechanics', async () => {
    const a = world.technician();
    const stalled = await readyToOffer([a.technicianId]);
    const deferred = world.buildWorker();
    expect((await run(deferred.unfulfilledRequestEscalation)).summary).toEqual({
      deferred: 'OD-W4-10',
    });
    expect(UNFULFILLED_AFTER).toEqual({ kind: 'unresolved', decision: 'OD-W4-10' });
    expect(await stateOf(stalled.requestId)).toBe('OFFERING');

    // the database stamps state changes with its own clock: put the job's clock ahead of it
    const ahead = new Date(Date.now() + 3 * 86_400_000);
    world.setNow(ahead);
    const tooLong = world.buildWorker({ unfulfilled: { afterMs: 86_400_000 } });
    expect(summaryOf(await run(tooLong.unfulfilledRequestEscalation)).failed).toBe(0);
    expect(await stateOf(stalled.requestId)).toBe('MANUAL_DISPATCH');
    expect(await eventNames(stalled.requestId)).toEqual(['manual_dispatch_required']);
    const reason = await db().transaction((tx) =>
      tx.query<{ reason_codes: string[] }>(
        "SELECT reason_codes FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1 AND decision_code = 'MANUAL_DISPATCH'",
        [stalled.requestId],
      ),
    );
    expect(reason.rows[0]?.reason_codes).toEqual(['UNFULFILLED_THRESHOLD']);

    // a request younger than the threshold is left alone
    const young = await readyToOffer([world.technician().technicianId]);
    const generous = world.buildWorker({ unfulfilled: { afterMs: 30 * 86_400_000 } });
    await run(generous.unfulfilledRequestEscalation);
    expect(await stateOf(young.requestId)).toBe('OFFERING');
    world.resetClock();
  });

  test('D-15: the ETA and reminder values are governed placeholders, and their jobs are not built', () => {
    expect(ETA_SOURCE).toEqual({ kind: 'unresolved', decision: 'OD-W4-06' });
    expect(REMINDER_LEAD).toEqual({ kind: 'unresolved', decision: 'OD-W4-07' });
    const worker = world.buildWorker();
    expect(Object.keys(worker).sort()).toEqual([
      'consumers',
      'dispatchRetry',
      'expireJobOffers',
      'matchServiceRequest',
      'unfulfilledRequestEscalation',
    ]);
    expect(
      [
        worker.expireJobOffers,
        worker.matchServiceRequest,
        worker.dispatchRetry,
        worker.unfulfilledRequestEscalation,
      ].map((job) => job.name),
    ).toEqual([
      EXPIRE_JOB_OFFERS_JOB_NAME,
      MATCH_SERVICE_REQUEST_JOB_NAME,
      DISPATCH_RETRY_JOB_NAME,
      UNFULFILLED_REQUEST_ESCALATION_JOB_NAME,
    ]);
  });

  test('a job stops between units of work when the signal aborts or the run bound is reached', async () => {
    const a = world.technician();
    const b = world.technician();
    await readyToOffer([a.technicianId]);
    await readyToOffer([b.technicianId]);
    const worker = world.buildWorker();
    const result = await worker.dispatchRetry.run({
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: 30_000,
      boundReached: () => true,
    });
    expect(result.outcome).toBe('interrupted');
    expect(
      await countRows(
        'SELECT count(*) AS n FROM fulfillment.job_offers WHERE technician_id = ANY($1::uuid[])',
        [[a.technicianId, b.technicianId]],
      ),
    ).toBe(0);
  });
});
