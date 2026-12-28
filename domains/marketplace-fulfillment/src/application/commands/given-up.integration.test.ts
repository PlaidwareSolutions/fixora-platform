import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { findRepositoryRoot, loadEventContracts } from '@fixora/platform-events';
import { runWithContext } from '@fixora/platform-observability';
import { createOutbox } from '@fixora/platform-outbox';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import type { ScheduledJob } from '@fixora/platform-scheduler';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { fulfillmentDecisionRepository } from '../../infrastructure/repositories/fulfillment-decision-repository.js';
import { useTestDatabase } from '../../infrastructure/repositories/fulfillment.test-support.js';
import { BOOKED_BLOCKS, FIXTURE_REGION, NOW, SCOPE } from './application.test-support.js';
import { createWorld } from './part-b.test-support.js';

/**
 * A request a job could not send to a person (specification section 16) on PostgreSQL: it is never out
 * of every job and out of the staff list at once, whatever its state and whenever it was marked.
 */
const root = findRepositoryRoot(dirname(fileURLToPath(import.meta.url)));
if (root === undefined) throw new Error('no repository root');
const outbox = createOutbox({ contracts: loadEventContracts({ repositoryRoot: root }) });
const MIN = 60_000;
const RETRY = { maxConsecutiveFailures: 3, backoffBaseMs: MIN, backoffMaxMs: 10 * MIN };

const run = (job: ScheduledJob) =>
  runWithContext({ request_id: `job-${randomUUID()}`, correlation_id: randomUUID() }, () =>
    job.run({
      signal: new AbortController().signal,
      correlationId: randomUUID(),
      runBoundMs: 30_000,
      boundReached: () => false,
    }),
  );

describe('a request a job could not send to a person', () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = createWorld({ db, bare, outbox, readOutbox: readOutboxEvents });
  const { inTx, user } = world;
  let minutes = 0;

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
    minutes = 0;
  });
  const later = (by: number) => {
    minutes += by;
    world.setNow(new Date(NOW.getTime() + minutes * MIN));
  };

  /** The connection is lost as soon as one of these commands claims its operation. */
  const losing = (commands: readonly string[]) => ({
    transaction: <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
      db().transaction((tx) =>
        work({
          query: (sql, params) =>
            (params ?? []).some((p) => typeof p === 'string' && commands.includes(p))
              ? Promise.reject(new Error('the connection was lost'))
              : tx.query(sql, params),
        }),
      ),
  });
  type Worker = ReturnType<typeof world.buildWorker>;
  const worker = (commands: readonly string[] = []) =>
    world.buildWorker({ retry: RETRY, database: losing(commands) });

  const rows = async (sql: string, id: string) =>
    (await db().transaction((tx) => tx.query<{ v: string }>(sql, [id]))).rows.map((r) => r.v);
  const attemptsOf = (id: string) =>
    rows(
      'SELECT outcome_code AS v FROM fulfillment.dispatch_attempts WHERE service_request_id = $1 ORDER BY attempt_number',
      id,
    );
  const markers = async (id: string) =>
    (
      await rows(
        "SELECT decision_code AS v FROM fulfillment.fulfillment_decisions WHERE service_request_id = $1 AND decision_code = 'JOB_FAILED'",
        id,
      )
    ).length;
  const stateOf = async (id: string) => (await world.loadRequest(id)).state;
  const listed = async (id: string) =>
    (await world.build().app.queries.listOpenDispatchExceptions()).find(
      (e) => e.service_request_id === id,
    );

  async function created(): Promise<string> {
    const { app } = world.build();
    const result = await inTx((tx) =>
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
    return result.aggregateId;
  }
  const start = (requestId: string) =>
    inTx((tx) =>
      world.build().app.commands.startMatching(tx, {
        actor: user(randomUUID()),
        operationId: randomUUID(),
        requestId,
      }),
    );
  const pool = () => {
    const t = world.technician();
    world.poolCandidates.push(t.technicianId);
    return t;
  };
  async function matching(): Promise<string> {
    pool();
    const id = await created();
    await start(id);
    return id;
  }
  const offering = async (): Promise<string> =>
    (await world.seedOffering([world.technician().technicianId], { offers: false })).requestId;
  /** An offer that is past its expiry and not closed yet. */
  async function lapsed(): Promise<string> {
    const id = await offering();
    await run(worker().dispatchRetry);
    later(121);
    return id;
  }

  /** The marker alone, as an earlier version of the job left it. */
  const mark = (id: string) =>
    db().transaction((tx) =>
      fulfillmentDecisionRepository.appendDecision(tx, {
        serviceRequestId: id,
        decisionCode: 'JOB_FAILED',
        reasonCodes: ['JOB_FAILED'],
        evaluatedAt: NOW,
      }),
    );

  const CASES = [
    {
      name: 'MATCHING, the candidates failed',
      seed: matching,
      job: (w: Worker) => w.matchServiceRequest,
      step: 'GenerateMatchCandidates',
      error: 'JOB_ERROR_GENERATE',
      state: 'MATCHING',
      after: 'OFFERING',
    },
    {
      name: 'OFFERING, the offer failed',
      seed: offering,
      job: (w: Worker) => w.dispatchRetry,
      step: 'OfferJob',
      error: 'JOB_ERROR_OFFER',
      state: 'OFFERING',
      after: 'OFFERING',
    },
    {
      name: 'OFFERING, the expiry of an offer failed',
      seed: lapsed,
      job: (w: Worker) => w.expireJobOffers,
      step: 'ExpireJobOffer',
      error: 'JOB_ERROR_EXPIRE',
      state: 'OFFERING',
      after: 'OFFERING',
    },
  ] as const;

  describe.each(CASES)('$name', ({ seed, job, step, error, state, after }) => {
    const BOTH = [step, 'EscalateManualDispatch'];
    /** Three failed steps, and the move to a person failed too. */
    async function givenUp(): Promise<string> {
      const id = await seed();
      for (let i = 0; i < 3; i += 1) {
        if (i > 0) later(5);
        // counted as given to staff when it is marked
        const escalated = i === 2 ? 1 : 0;
        const { summary } = await run(job(worker(BOTH)));
        expect(summary).toMatchObject({ scanned: 1, failed: 1, escalated });
      }
      expect((await attemptsOf(id)).slice(-3)).toEqual([error, error, error]);
      expect(await stateOf(id)).toBe(state);
      return id;
    }

    test('staff see it at once, and the job tries the move again after the backoff', async () => {
      const id = await givenUp();
      expect(await listed(id)).toMatchObject({ state, reason: 'JOB_FAILED' });
      expect((await run(job(worker([step])))).summary).toMatchObject({ scanned: 0 });
      later(5);
      expect((await run(job(worker([step])))).summary).toMatchObject({ failed: 1, escalated: 0 });
      expect(await stateOf(id)).toBe('MANUAL_DISPATCH');
      expect(await listed(id)).toMatchObject({ state: 'MANUAL_DISPATCH', reason: 'JOB_FAILED' });
      later(600);
      expect((await run(job(worker()))).summary).toMatchObject({ scanned: 0 });
    });

    test('the step works again: the request goes on by itself', async () => {
      const id = await givenUp();
      later(5);
      expect((await run(job(worker()))).summary).toMatchObject({ failed: 0 });
      expect(await stateOf(id)).toBe(after);
      expect((await attemptsOf(id)).at(-1)).not.toBe(error);
    });

    test('the move keeps failing: one try per backoff, one marker, and it stays listed', async () => {
      const id = await givenUp();
      const before = (await attemptsOf(id)).length;
      let runs = 0;
      for (let i = 0; i < 120; i += 1) {
        later(1);
        runs += ((await run(job(worker(BOTH)))).summary as { scanned: number }).scanned;
      }
      // 4 and 8 minutes after the third and fourth failure, then every 10
      expect(runs).toBe(12);
      expect((await attemptsOf(id)).length - before).toBe(12);
      expect(await markers(id)).toBe(1);
      expect(await listed(id)).toMatchObject({ state });
    });

    test('two workers at once: one marker, and one move to a person', async () => {
      const id = await seed();
      for (let i = 0; i < 3; i += 1) {
        await Promise.all([run(job(worker(BOTH))), run(job(worker(BOTH)))]);
        later(11);
      }
      expect(await markers(id)).toBe(1);
      expect(await listed(id)).toMatchObject({ state });
      await Promise.all([run(job(worker([step]))), run(job(worker([step])))]);
      expect(await stateOf(id)).toBe('MANUAL_DISPATCH');
      const moved = (await attemptsOf(id)).filter((a) => a === 'ESCALATED_JOB_FAILED');
      expect(moved).toHaveLength(1);
      const events = (await world.eventsOfRequest(id)).filter((e) =>
        e.event_type.endsWith('manual_dispatch_required'),
      );
      expect(events).toHaveLength(1);
    });
  });

  describe('one request in trouble does not hold up the offers of the others', () => {
    test('the expiry of one offer waits out its backoff: another lapsed offer is closed', async () => {
      const failing = await offering();
      await run(worker().dispatchRetry);
      // the offer of the other request is made, and so lapses, half a minute later
      later(0.5);
      const other = await offering();
      await run(worker().dispatchRetry);
      const w = losing([]);
      const broken = (await world.offersOf(failing))[0]?.id;
      const database = {
        transaction: <T>(work: (tx: Transaction) => Promise<T>): Promise<T> =>
          w.transaction((tx) =>
            work({
              query: (sql, params) =>
                (params ?? []).includes('ExpireJobOffer') && (params ?? []).includes(broken ?? '')
                  ? Promise.reject(new Error('the connection was lost'))
                  : tx.query(sql, params),
            }),
          ),
      };
      const expire = () => run(world.buildWorker({ retry: RETRY, database }).expireJobOffers);
      later(119.6);
      expect((await expire()).summary).toMatchObject({ scanned: 1, failed: 1 });
      // the first one waits out its minute, the other has lapsed since
      later(0.5);
      expect((await expire()).summary).toMatchObject({ scanned: 1, done: 1 });
      expect((await world.offersOf(other)).map((o) => o.state)).toEqual(['EXPIRED']);
      expect((await world.offersOf(failing)).map((o) => o.state)).toEqual(['OFFERED']);
    });

    test('one request is marked as given up: a lapsed offer of another is closed', async () => {
      const marked = await created();
      await mark(marked);
      const other = await lapsed();
      await run(worker().expireJobOffers);
      expect((await world.offersOf(other)).map((o) => o.state)).toEqual(['EXPIRED']);
    });
  });

  test('CREATED, which has no way to a person: listed, out of the jobs until staff start it, then in them again', async () => {
    pool();
    const id = await created();
    for (let i = 0; i < 3; i += 1) {
      await run(worker(['StartMatching']).matchServiceRequest);
      later(5);
    }
    expect(await markers(id)).toBe(1);
    expect(await listed(id)).toMatchObject({ state: 'CREATED', reason: 'JOB_FAILED' });
    later(600);
    expect((await run(worker().matchServiceRequest)).summary).toMatchObject({ scanned: 0 });
    await start(id);
    expect(await listed(id)).toMatchObject({ state: 'MATCHING' });
    await run(worker().matchServiceRequest);
    expect(await stateOf(id)).toBe('OFFERING');
    expect((await world.offersOf(id)).map((o) => o.state)).toEqual(['OFFERED']);
    // a technician holds an offer: nobody has to act, and its expiry is still closed
    expect(await listed(id)).toBeUndefined();
    later(121);
    expect(await listed(id)).toBeDefined();
    await run(worker().expireJobOffers);
    expect((await world.offersOf(id)).map((o) => o.state)).toEqual(['EXPIRED']);
  });

  test('a marked request has its place on the page, also behind fifty older ones', async () => {
    const older: string[] = [];
    for (let i = 0; i < 50; i += 1) older.push(await offering());
    later(1);
    const id = await created();
    await mark(id);
    // one in MATCHING is still in the jobs: it is listed by age, and takes nobody's place
    const inTheJobs = await matching();
    await mark(inTheJobs);
    const page = (await world.build().app.queries.listOpenDispatchExceptions()).map(
      (e) => e.service_request_id,
    );
    expect(page).toHaveLength(50);
    // shown oldest first; the newest of the others gave it the place
    expect(page.at(-1)).toBe(id);
    expect(page).not.toContain(inTheJobs);
    expect(older.filter((other) => page.includes(other))).toHaveLength(49);
  });

  describe('marked before this change', () => {
    test('MATCHING: staff see it, also with automatic matching switched off, and the job takes it up', async () => {
      const id = await matching();
      await mark(id);
      await run(world.buildWorker({ retry: RETRY, wired: false }).matchServiceRequest);
      expect(await listed(id)).toMatchObject({ state: 'MATCHING', reason: 'JOB_FAILED' });
      await run(worker().matchServiceRequest);
      expect(await stateOf(id)).toBe('OFFERING');
      expect(await listed(id)).toBeUndefined();
    });

    test('OFFERING without an offer: staff see it, and the job offers it', async () => {
      const id = await offering();
      await mark(id);
      expect(await listed(id)).toMatchObject({ state: 'OFFERING', reason: 'JOB_FAILED' });
      await run(worker().dispatchRetry);
      expect((await world.offersOf(id)).map((o) => o.state)).toEqual(['OFFERED']);
    });

    test('OFFERING with a lapsed offer: staff see it, and the job closes the offer', async () => {
      const id = await lapsed();
      await mark(id);
      expect(await listed(id)).toMatchObject({ state: 'OFFERING' });
      await run(worker().expireJobOffers);
      expect((await world.offersOf(id)).map((o) => o.state)).toEqual(['EXPIRED']);
    });

    test('placed or cancelled since: not listed', async () => {
      for (const state of ['ASSIGNED', 'SCHEDULED', 'CANCELLED', 'UNFULFILLED']) {
        const id = await offering();
        await mark(id);
        await db().transaction((tx) =>
          tx.query('UPDATE fulfillment.service_requests SET state = $2 WHERE id = $1', [id, state]),
        );
        expect(await listed(id), state).toBeUndefined();
      }
    });
  });
});
