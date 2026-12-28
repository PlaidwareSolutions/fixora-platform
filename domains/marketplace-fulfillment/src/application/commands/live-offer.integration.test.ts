import { randomUUID } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { isAppError } from '@fixora/platform-errors';
import { runWithContext } from '@fixora/platform-observability';
import { readOutboxEvents } from '@fixora/platform-outbox/testing';
import type { ScheduledJob } from '@fixora/platform-scheduler';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { useTestDatabase } from '../../infrastructure/repositories/fulfillment.test-support.js';
import { ALL, type Active, FIXTURE, NOW } from './application.test-support.js';
import {
  SYSTEM_EXPIRY,
  SYSTEM_MATCHING,
  type WorldOptions,
  type createWorld,
} from './part-b.test-support.js';
import { fingerprint, proofWorld } from './proving.test-support.js';

/**
 * `OfferJob` on a request whose offer a technician can still accept, on PostgreSQL: whatever keeps the
 * command from making another offer, the live one is neither withdrawn nor is the request escalated.
 * Without a live offer it ends in manual dispatch as before. Policy values are test data only.
 */
const MIN = 60_000;
const ROUNDS = 5;
type Values = Readonly<Record<string, number | string>>;
const matchingWith = (values: Values): Active => ({
  ...ALL,
  'fulfillment.matching': { ...FIXTURE['fulfillment.matching'], ...values },
});
const without = (name: keyof typeof FIXTURE): Active =>
  Object.fromEntries(Object.entries(ALL).filter(([key]) => key !== name));
const down = () => Promise.reject(new Error('source down'));

interface Row {
  readonly name: string;
  readonly options: WorldOptions;
  /** The reason the request is escalated for when nobody holds a live offer. */
  readonly reason: string;
  /** The source is down rather than decided: the job retries later instead of escalating. */
  readonly unavailable?: true;
  /** The policy is at fault: said in a warning, because the request waits and nothing lists it. */
  readonly fault?: true;
}
/** Everything that keeps the command from making an offer and that says nothing of an open one. */
const ROWS: readonly Row[] = [
  {
    name: 'no active matching version',
    options: { active: without('fulfillment.matching') },
    reason: 'NO_ACTIVE_POLICY',
    fault: true,
  },
  {
    name: 'a version of another market only',
    options: { policyOptions: { matchScope: { geography: { market: 'ELSEWHERE' } } } },
    reason: 'NO_ACTIVE_POLICY',
    fault: true,
  },
  {
    name: 'the policy source down',
    options: { policyOptions: { onEvaluate: down } },
    reason: 'POLICY_UNAVAILABLE',
    fault: true,
    unavailable: true,
  },
  {
    name: 'the decided values unreadable',
    options: {
      active: matchingWith({ maxSimultaneousOffers: 2 }),
      policyOptions: { valuesFail: true },
    },
    reason: 'POLICY_UNAVAILABLE',
    fault: true,
    unavailable: true,
  },
  {
    name: 'a version with an unusable number',
    options: { active: matchingWith({ maxSimultaneousOffers: 0 }) },
    reason: 'VALUES_INVALID',
    fault: true,
  },
  {
    name: 'a version with an unknown ordering rule',
    options: { active: matchingWith({ orderingRule: 'UNKNOWN' }) },
    reason: 'ORDERING_RULE_UNKNOWN',
    fault: true,
  },
  {
    name: 'two offers allowed and no freshness version',
    options: {
      active: Object.fromEntries(
        Object.entries(matchingWith({ maxSimultaneousOffers: 2 })).filter(
          ([name]) => name !== 'fulfillment.eligibility-freshness',
        ),
      ),
    },
    reason: 'NO_ACTIVE_POLICY',
    fault: true,
  },
  {
    name: 'two offers allowed and the eligibility source down',
    options: {
      active: matchingWith({ maxSimultaneousOffers: 2 }),
      pool: { assess: down, assessOne: down },
    },
    reason: 'ELIGIBILITY_UNDETERMINED',
    unavailable: true,
  },
  {
    name: 'two offers allowed and the next candidate gone',
    options: {
      active: matchingWith({ maxSimultaneousOffers: 2 }),
      pool: { assess: () => Promise.resolve([]), assessOne: () => Promise.resolve(null) },
    },
    reason: 'NO_ELIGIBLE_CANDIDATE',
  },
];

describe('OfferJob and a live offer', { timeout: 120_000 }, () => {
  const { db, inTx: bare } = useTestDatabase(testing, { beforeAll, afterAll });
  const world = proofWorld({ db, bare, readOutbox: readOutboxEvents });
  const { inTx, user } = world;
  const print = fingerprint(db, readOutboxEvents);
  type App = ReturnType<ReturnType<typeof createWorld>['build']>['app'];

  beforeEach(async () => {
    // the jobs scan every request
    await db().transaction(async (tx) => {
      await tx.query(
        "UPDATE fulfillment.job_offers SET state = 'WITHDRAWN' WHERE state IN ('CREATED', 'OFFERED')",
      );
      await tx.query(
        "UPDATE fulfillment.service_requests SET state = 'CANCELLED' WHERE state = 'OFFERING'",
      );
    });
    world.resetClock();
  });

  const CALLERS = [
    { caller: 'staff', actor: () => user(randomUUID()), mode: {} },
    { caller: 'the job', actor: SYSTEM_MATCHING, mode: { retryUnavailable: true } },
  ] as const;
  type Caller = (typeof CALLERS)[number];
  const offerJob = (app: App, requestId: string, by: Caller = CALLERS[0], operationId?: string) =>
    inTx((tx) =>
      app.commands.offerJob(tx, {
        actor: by.actor(),
        operationId: operationId ?? randomUUID(),
        requestId,
        ...by.mode,
      }),
    );
  const accept = (app: App, userId: string, offerId: string) =>
    inTx((tx) =>
      app.commands.acceptJobOffer(tx, { actor: user(userId), operationId: randomUUID(), offerId }),
    );
  const refusal = async (work: Promise<unknown>) => {
    try {
      await work;
    } catch (error) {
      if (isAppError(error)) return { code: error.code, details: error.details };
      throw error;
    }
    return 'not refused';
  };
  const OPEN = { code: 'FULFILLMENT_OPEN_OFFER_EXISTS', details: { other_admission: false } };
  const states = async (requestId: string) => ({
    request: (await world.loadRequest(requestId)).state,
    offers: (await world.offersOf(requestId)).map((o) => o.state).sort(),
  });

  /** `a` holds a live offer made by the command; `b` is admitted and not offered yet. */
  async function offered() {
    const a = world.technician();
    const b = world.technician();
    const { requestId } = await world.seedOffering([a.technicianId, b.technicianId], {
      offers: false,
    });
    const { app } = world.build();
    await offerJob(app, requestId);
    const offerId = (await world.offersOf(requestId))[0]?.id;
    if (offerId === undefined) throw new Error('no offer');
    return { a, b, requestId, offerId, app };
  }

  describe.each(CALLERS)('called by $caller', (by) => {
    test('the allowed number is reached: refused, nothing is written', async () => {
      const { requestId, app } = await offered();
      const before = await print(requestId);
      expect(await refusal(offerJob(app, requestId, by))).toEqual(OPEN);
      expect(await print(requestId)).toBe(before);
    });

    test.each(ROWS)(
      '$name: the live offer stays, nothing is written, and it can be accepted',
      async ({ options, reason, unavailable, fault }) => {
        const { a, requestId, offerId, app } = await offered();
        const before = await print(requestId);
        const logged = world.logs.length;
        const answer = await refusal(offerJob(world.build(options).app, requestId, by));
        if (unavailable === true && by.caller === 'the job') {
          expect(answer).toMatchObject({ code: 'FULFILLMENT_PORT_UNAVAILABLE' });
        } else {
          expect(answer).toEqual(OPEN);
          expect(
            world.logs
              .slice(logged)
              .filter((r) => r.level === 'warn')
              .map((r) => [r.message, r.service_request_id, r.reason_code]),
          ).toEqual(
            fault === true
              ? [['fulfillment: no further offer, the policy could not be used', requestId, reason]]
              : [],
          );
        }
        expect(await print(requestId)).toBe(before);
        await accept(app, a.userId, offerId);
        expect(await states(requestId)).toEqual({ request: 'ASSIGNED', offers: ['ACCEPTED'] });
      },
    );
  });

  test.each(ROWS)('$name, and no offer: manual dispatch, as before', async (row) => {
    const t = world.technician();
    const { requestId } = await world.seedOffering([t.technicianId], { offers: false });
    const result = await offerJob(world.build(row.options).app, requestId);
    expect(result.data).toMatchObject({ routedTo: 'MANUAL_DISPATCH', reason: row.reason });
    expect(await states(requestId)).toEqual({ request: 'MANUAL_DISPATCH', offers: [] });
  });

  test('as many tried as the policy allows while one is live: that one is waited for, and a person is asked after it', async () => {
    const { requestId, offerId, b, a, app } = await offered();
    await inTx((tx) =>
      app.commands.declineJobOffer(tx, {
        actor: user(a.userId),
        operationId: randomUUID(),
        offerId,
      }),
    );
    await offerJob(app, requestId);
    const one = world.build({ active: matchingWith({ maxCandidatesTried: 1 }) }).app;
    const before = await print(requestId);
    expect(await refusal(offerJob(one, requestId))).toEqual(OPEN);
    expect(await print(requestId)).toBe(before);
    const next = (await world.offersOf(requestId)).find((o) => o.state === 'OFFERED');
    await inTx((tx) =>
      app.commands.declineJobOffer(tx, {
        actor: user(b.userId),
        operationId: randomUUID(),
        offerId: next?.id ?? '',
      }),
    );
    expect((await offerJob(one, requestId)).data).toMatchObject({
      routedTo: 'MANUAL_DISPATCH',
      reason: 'MAX_CANDIDATES_REACHED',
    });
  });

  test('more offers allowed: a second is made as before; with nobody left both stay', async () => {
    const { requestId } = await offered();
    const more = world.build({ active: matchingWith({ maxSimultaneousOffers: 3 }) }).app;
    expect((await offerJob(more, requestId)).data.offer?.state).toBe('OFFERED');
    const before = await print(requestId);
    expect(await refusal(offerJob(more, requestId))).toEqual(OPEN);
    expect(await print(requestId)).toBe(before);
  });

  test('a refused press is not used up: the same operation id works once the offer is closed', async () => {
    const { a, requestId, offerId, app } = await offered();
    const operationId = randomUUID();
    const none = world.build({ active: without('fulfillment.matching') }).app;
    expect(await refusal(offerJob(none, requestId, CALLERS[0], operationId))).toEqual(OPEN);
    await inTx((tx) =>
      app.commands.declineJobOffer(tx, {
        actor: user(a.userId),
        operationId: randomUUID(),
        offerId,
      }),
    );
    expect((await offerJob(app, requestId, CALLERS[0], operationId)).data.offer?.state).toBe(
      'OFFERED',
    );
  });

  test('a person still takes the request over the live offer by escalating it', async () => {
    const { requestId, app } = await offered();
    await inTx((tx) =>
      app.commands.escalateManualDispatch(tx, {
        actor: user(randomUUID()),
        operationId: randomUUID(),
        requestId,
        reasonCode: 'TECHNICIAN_UNRESPONSIVE',
      }),
    );
    expect(await states(requestId)).toEqual({ request: 'MANUAL_DISPATCH', offers: ['WITHDRAWN'] });
  });

  describe('expiry', () => {
    const none = () => world.build({ active: without('fulfillment.matching') }).app;

    test('one millisecond before its expiry the offer is live; at it, it is not', async () => {
      const { requestId } = await offered();
      world.setNow(new Date(NOW.getTime() + 120 * MIN - 1));
      expect(await refusal(offerJob(none(), requestId))).toEqual(OPEN);
      world.setNow(new Date(NOW.getTime() + 120 * MIN));
      expect((await offerJob(none(), requestId)).data).toMatchObject({
        routedTo: 'MANUAL_DISPATCH',
        reason: 'NO_ACTIVE_POLICY',
      });
      expect(await states(requestId)).toEqual({
        request: 'MANUAL_DISPATCH',
        offers: ['WITHDRAWN'],
      });
    });

    test('past its expiry and not closed yet, under a policy: still refused, as before', async () => {
      const { requestId, app } = await offered();
      world.setNow(new Date(NOW.getTime() + 121 * MIN));
      expect(await refusal(offerJob(app, requestId))).toEqual(OPEN);
      expect(await states(requestId)).toEqual({ request: 'OFFERING', offers: ['OFFERED'] });
    });
  });

  describe('races', () => {
    /** Runs the tasks with their reads done before either writes, by holding the request row. */
    async function together(
      requestId: string,
      tasks: readonly (() => Promise<unknown>)[],
      blocking: number,
    ): Promise<PromiseSettledResult<unknown>[]> {
      let release = (): void => undefined;
      const free = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked = (): void => undefined;
      const held = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const holder = db().transaction(async (tx) => {
        await tx.query('SELECT 1 FROM fulfillment.service_requests WHERE id = $1 FOR UPDATE', [
          requestId,
        ]);
        locked();
        await free;
      });
      await held;
      const running = Promise.allSettled(tasks.map((task) => task()));
      for (let i = 0; i < 100; i += 1) {
        const { rows } = await db().transaction((tx) =>
          tx.query<{ n: string }>(
            "SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
          ),
        );
        if (Number(rows[0]?.n) >= blocking) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      release();
      await holder;
      return running;
    }

    test('accepted at the same moment (5 rounds): the acceptance always wins', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const { a, requestId, offerId, app } = await offered();
        const none = world.build({ active: without('fulfillment.matching') }).app;
        const tasks = [() => accept(app, a.userId, offerId), () => offerJob(none, requestId)];
        const [accepted, late] =
          round % 2 === 0
            ? await together(requestId, tasks, 1)
            : await Promise.allSettled(tasks.map((task) => task()));
        expect(accepted?.status, `round ${String(round)}`).toBe('fulfilled');
        expect(late?.status).toBe('rejected');
        expect(await states(requestId)).toEqual({ request: 'ASSIGNED', offers: ['ACCEPTED'] });
      }
    });

    test('closed by its expiry at the same moment (5 rounds): one outcome, never an open offer in manual dispatch', async () => {
      for (let round = 0; round < ROUNDS; round += 1) {
        const { requestId, offerId, app } = await offered();
        world.setNow(new Date(NOW.getTime() + 121 * MIN));
        const none = world.build({ active: without('fulfillment.matching') }).app;
        const results = await together(
          requestId,
          [
            () =>
              inTx((tx) =>
                app.commands.expireJobOffer(tx, {
                  actor: SYSTEM_EXPIRY(),
                  operationId: randomUUID(),
                  offerId,
                }),
              ),
            () => offerJob(none, requestId),
          ],
          2,
        );
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect([
          { request: 'OFFERING', offers: ['EXPIRED'] },
          { request: 'MANUAL_DISPATCH', offers: ['WITHDRAWN'] },
        ]).toContainEqual(await states(requestId));
        world.resetClock();
      }
    });

    test('an offer made while another call finds no policy (6 rounds): a made offer is never withdrawn', async () => {
      for (let round = 0; round < ROUNDS + 1; round += 1) {
        const a = world.technician();
        const { requestId } = await world.seedOffering([a.technicianId], { offers: false });
        const { app } = world.build();
        const none = world.build({ active: without('fulfillment.matching') }).app;
        const tasks = [() => offerJob(app, requestId), () => offerJob(none, requestId)];
        if (round % 2 === 0) await together(requestId, tasks, 2);
        else await Promise.allSettled(tasks.map((task) => task()));
        expect([
          { request: 'OFFERING', offers: ['OFFERED'] },
          { request: 'MANUAL_DISPATCH', offers: [] },
        ]).toContainEqual(await states(requestId));
      }
    });
  });

  test('the worker: an offer made by staff between its selection and its step is kept, and the step counts as overtaken', async () => {
    const a = world.technician();
    const { requestId } = await world.seedOffering([a.technicianId], { offers: false });
    const { app } = world.build();
    // transactions of one run: 1 the list, 2 the failures so far, 3 the step
    let calls = 0;
    const racing = {
      transaction: async <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
        calls += 1;
        if (calls === 3) await offerJob(app, requestId);
        return db().transaction(work);
      },
    };
    const worker = world.buildWorker({
      database: racing,
      active: without('fulfillment.matching'),
    });
    const run = (job: ScheduledJob) => {
      const correlationId = randomUUID();
      return runWithContext(
        { request_id: `job-${randomUUID()}`, correlation_id: correlationId },
        () =>
          job.run({
            signal: new AbortController().signal,
            correlationId,
            runBoundMs: 30_000,
            boundReached: () => false,
          }),
      );
    };
    expect((await run(worker.dispatchRetry)).summary).toMatchObject({
      scanned: 1,
      done: 0,
      failed: 0,
      superseded: 1,
      escalated: 0,
    });
    expect(await states(requestId)).toEqual({ request: 'OFFERING', offers: ['OFFERED'] });
    // once it has lapsed the job goes on as before: no policy, so a person is asked
    world.setNow(new Date(NOW.getTime() + 121 * MIN));
    const later = world.buildWorker({ active: without('fulfillment.matching') });
    await run(later.expireJobOffers);
    await run(later.dispatchRetry);
    expect(await states(requestId)).toEqual({ request: 'MANUAL_DISPATCH', offers: ['EXPIRED'] });
  });
});
